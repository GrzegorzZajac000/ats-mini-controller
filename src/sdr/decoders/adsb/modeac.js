// Clean-room implementation of SSR Mode A/C reply detection, written
// from a specification built on ICAO Annex 10 Vol. IV and detection
// theory textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the Mode A/C clean-room specification
// (the receiver, at any rate from 2.0 MS/s, coexistence, rows). It runs on the
// same magnitude buffer as ppm.js: framing F1/F2 20.3 µs apart, the 13
// code positions, the empty slots, the quiet gaps, then the phantom
// defences (the quiet gap and the Mode S exclusion span).

/** Receiver rule 1 (tunable): the framing level over the noise floor. */
export const MAC_MIN_SNR_DB = 8;
/**
 * Receiver rule 1 on the matched framing levels (tuned): both
 * F1 and F2 at least 10 dB over the floor. The 8 dB gate alone let pairs
 * of noise spikes 20.3 µs apart through at ~5-20 per second of pure
 * noise at every rate; 10 dB stops them and stays under the ~13 dB
 * practical floor for reading a code at all.
 */
export const MAC_FRAME_SNR_DB = 10;
/**
 * Receiver rule 7 (tuned): a gap is quiet below 0.36× the
 * frame level, read as the mean level Q_i (noise-corrected). It is
 * stricter than the presence edge because a gap's mean averages over
 * fewer samples than a pulse's matched amplitude is read with.
 */
export const MAC_QUIET_RATIO = 0.36;
/**
 * Receiver rule 2 (tuned): the framing balance between F1 and
 * F2. The spec's 3 dB assumed aligned noiseless windows; at 2.4 MS/s a
 * 0.45 µs pulse straddles samples, and at 17 dB pulse SNR the two
 * single-pulse magnitude estimates spread ±1.8 dB (measured p1/p99
 * −2/+5 dB), so 3 dB clips ~13 % of true replies. 6 dB keeps a
 * gross-mismatch prune (unrelated pulses pair at any ratio) while
 * passing true framing (p99 5.4 dB at 17 dB pulse SNR); phantoms are
 * still rejected by the quiet gaps (rule 7) and the Mode S
 * exclusion span.
 */
export const MAC_BALANCE_DB = 6;
/**
 * Receiver rule 5 (tuned): a position is present at 0.45× the
 * frame level. The spec's half-level assumes aligned windows; the
 * matched amplitude here is unbiased but its single-pulse noise at
 * 17 dB pulse SNR (±0.1 of full scale) plus the ±0.5 dB per-pulse
 * spread put weak-but-real pulses just under one half. 0.45 keeps
 * true pulses (98 % exact in the test budget) while noise stays ~5 σ below the edge.
 */
export const MAC_PRESENCE_RATIO = 0.45;
/** Receiver rule 4: the sub-sample phases tried, in samples. */
export const MAC_PHASES = Object.freeze([-0.4, -0.2, 0, 0.2, 0.4]);
const PHASE0 = MAC_PHASES.indexOf(0);
/** The grid step, in µs. */
export const MAC_STEP_US = 1.45;
/** The pulse length, in µs. */
export const MAC_PULSE_US = 0.45;
/** A reply's span F1..SPI end, in µs. */
export const MAC_SPAN_US = 25.1;
/** The code bit of each reply position (1..13); -1 is X, -2 F1, -3 F2, -4 empty, -5 SPI. */
const POS_BIT = Object.freeze([-2, 3, 9, 4, 10, 5, 11, -1, 6, 0, 7, 1, 8, 2, -3, -4, -4, -5]);
/** The (C1 C2 C4) patterns for k = 1..5. */
const C_ORDER = Object.freeze(['001', '011', '010', '110', '100']);

/**
 * The pressure altitude a code would give as a Mode C
 * reply, or null when it is not an Appendix row (D1 set, an illegal C
 * pattern, or below −1 000 ft: 0040 and 0060). Exactly 1 278 of the
 * 4 096 codes are valid.
 */
export function gillhamToFeet(code) {
  const c = code | 0;
  if (c & 1) return null;
  const bit = k => (c >> k) & 1;
  const g = [bit(1), bit(2), bit(9), bit(10), bit(11), bit(6), bit(7), bit(8)];
  const cs = `${bit(3)}${bit(4)}${bit(5)}`;
  const idx = C_ORDER.indexOf(cs);
  if (idx < 0) return null;
  const k = idx + 1;
  let b = g[0];
  let n = b;
  for (let i = 1; i < 8; i++) {
    b ^= g[i];
    n = n * 2 + b;
  }
  const n100 = n % 2 === 1 ? 6 - k : k;
  const feet = 500 * n + 100 * n100 - 1300;
  return feet < -1000 ? null : feet;
}

/** The median of every 4th sample (the ppm.js estimate, standalone). */
function medianStride(a) {
  const n = Math.max(1, Math.ceil(a.length / 4));
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = a[i * 4];
  w.sort();
  return w[n >> 1] || 1e-9;
}

/** Whether position q of a decoded reply is present. */
function decodedHas(y, q) {
  if (q === 0 || q === 14) return true;
  if (q === 7) return y.x;
  if (q === 17) return y.spi;
  if (q === 15 || q === 16) return false;
  const b = POS_BIT[q];
  return b >= 0 && ((y.code >> b) & 1) === 1;
}

/**
 * The detector for one sample rate. `scan(mag, from, to, onReply, opts)`
 * walks the magnitude buffer and calls `onReply({ atSample, code, spi,
 * x, garbled, confidence })` for each reply; `atSample` is in `mag`
 * coordinates. `opts` carries `{ exclude, absBase, nfAt, nfSpan }`:
 * the Mode S exclusion spans (absolute samples), the absolute
 * index of `mag[0]`, the noise floor at an absolute sample (without
 * it the scan's own median is used), and how many samples after one
 * its floor still applies to (without it the floor is re-read per
 * sample, as before). The detector keeps three spans of history and
 * its reports across calls, so a reply split across blocks is found
 * once; `reset()` clears both.
 */
export function createModeAcDetector({ fs }) {
  const spu = fs / 1e6;
  const spanS = MAC_SPAN_US * spu;
  const f2S = 20.3 * spu;
  const stepS = MAC_STEP_US * spu;
  // What is read past `hi` for the last starts, ⌈span⌉ + 2.
  const tailS = Math.ceil(spanS) + 2;
  // The history kept across blocks (beyond the specification's minimum): a
  // candidate is reported only once a whole span of starts after it has
  // been evaluated (the reply that explains it as a phantom, or garbles
  // it, may start up to a span later), and it is then re-judged with a
  // whole span of starts before it too. Three spans cover both.
  const keepS = Math.ceil(3 * spanS) + 4;
  // Pass-1 windows at integer starts k: a window [k + off, k + off +
  // pulse) always covers the same taps with the same weights, so each
  // one is a fixed list of (offset from k, weight / window length),
  // built here from fs. Index 2q is F1 at MAC_PHASES[q], 2q + 1 F2.
  const pulseS = MAC_PULSE_US * spu;
  const tapsFor = off => {
    const a = off;
    const b = off + pulseS;
    const offs = [];
    const ws = [];
    for (let j = Math.floor(a); j <= Math.ceil(b) - 1; j++) {
      const ov = Math.min(b, j + 1) - Math.max(a, j);
      if (ov > 0) {
        offs.push(j);
        ws.push(ov / pulseS);
      }
    }
    return { offs: Int32Array.from(offs), ws: Float64Array.from(ws) };
  };
  const winList = [];
  for (const phi of MAC_PHASES) winList.push(tapsFor(phi), tapsFor(phi + f2S));
  const NW = winList.length;
  const TW = Math.max(...winList.map(t => t.offs.length));
  // Flat: window w's taps at [w * TW, w * TW + tapN[w]).
  const tapN = Int32Array.from(winList.map(t => t.offs.length));
  const tapOff = new Int32Array(NW * TW);
  const tapW = new Float64Array(NW * TW);
  winList.forEach((t, w) => {
    tapOff.set(t.offs, w * TW);
    tapW.set(t.ws, w * TW);
  });
  if (TW > 3) throw new Error('modeac: a pulse window spans more than three samples');
  const minTap = Math.min(...winList.map(t => t.offs[0]));
  /** Window w's mean at integer start k (k + minTap ≥ 0). */
  const winMean = (buf, k, w) => {
    const o = w * TW;
    const n = tapN[w];
    let m = 0;
    for (let t = 0; t < n; t++) m += tapW[o + t] * buf[k + tapOff[o + t]];
    return m;
  };
  const snrMin = 10 ** (MAC_MIN_SNR_DB / 20);
  const frameMin = 10 ** (MAC_FRAME_SNR_DB / 20);
  const balLo = 10 ** (-MAC_BALANCE_DB / 20);
  const balHi = 10 ** (MAC_BALANCE_DB / 20);
  let carry = new Float32Array(0);
  let carryAbs = 0;
  let maxReported = -Infinity;
  // Reusable scratch: pass-1 hits ([k, bt, bs, weak] × n), the peak
  // mask, and the candidate index (k order), score order, and marks.
  // Flat numbers, no per-candidate objects: a busy sky makes tens of
  // thousands of them per scan.
  let preBuf = new Float64Array(0);
  let fullBuf = new Float32Array(0);
  let peakMask = new Uint8Array(0);
  let candIdx = new Int32Array(0);
  let candOrd = new Int32Array(0);
  let takeGen = new Int32Array(0);
  let takeVal = new Float64Array(0);
  let takeStamp = 0;

  function reset() {
    carry = new Float32Array(0);
    carryAbs = 0;
    maxReported = -Infinity;
  }

  function scan(mag, from, to, onReply, opts = {}) {
    const absBase = opts.absBase ?? 0;
    const exclude = opts.exclude;
    const nfAt = opts.nfAt;
    // How many samples after an absolute sample its floor still
    // applies to (the caller knows its own windowing, as in ppm.scan).
    // Without it the threshold is re-read per sample, as before.
    const nfSpan = opts.nfSpan;
    const lo = Math.max(0, from);
    const hi = Math.min(mag.length, to);
    // The carry is the previous scan's tail; the new region starts
    // where it ends (the caller resends overlap, which is skipped so
    // the buffer stays contiguous). Unreported tail candidates are
    // re-evaluated now that their span is whole; reported ones are
    // skipped through maxReported. Reads run past `hi` for the span
    // tail; only starts before `hi` are reported.
    const magIdx = carry.length > 0 ? carryAbs + carry.length - absBase : lo;
    const fromIdx = Math.min(hi, Math.max(lo, magIdx));
    const hiRead = Math.min(mag.length, hi + tailS);
    const n = Math.max(0, hiRead - fromIdx);
    // The scan buffer is reused across scans (grown, never shrunk):
    // a busy stream scans tens of blocks per second and the 65 k
    // zeroed allocation per scan showed up in the budget.
    if (fullBuf.length < carry.length + n) fullBuf = new Float32Array(carry.length + n);
    const full = fullBuf.subarray(0, carry.length + n);
    full.set(carry, 0);
    if (n > 0) full.set(mag.subarray(fromIdx, hiRead), carry.length);
    const fullAbs0 = carry.length > 0 ? carryAbs : absBase + lo;
    const flat = nfAt ? 0 : medianStride(full);

    /**
     * The pulse amplitude over [s, s + dur): the overlap-weighted sum
     * over the noise mean (the Rayleigh mean ≈ 1.064× the floor),
     * divided by the weight energy. A 0.45 µs pulse straddling two
     * samples loses nothing here: the weights follow the sub-sample
     * offset, so F1 and F2 read alike however they straddle. The
     * plain mean divides by the weight sum instead and reads an
     * evenly split pulse at half height.
     */
    const ampAt = (s, durUs, nf) => {
      const a = s;
      const b = s + durUs * spu;
      const j0 = Math.max(0, Math.floor(a));
      const j1 = Math.min(full.length - 1, Math.ceil(b) - 1);
      let sum = 0;
      let wsum = 0;
      let w2 = 0;
      for (let j = j0; j <= j1; j++) {
        const ov = Math.min(b, j + 1) - Math.max(a, j);
        if (ov > 0) {
          sum += ov * full[j];
          wsum += ov;
          w2 += ov * ov;
        }
      }
      if (w2 <= 0) return 0;
      return Math.max(0, (sum - 1.064 * nf * wsum) / w2);
    };
    const meanAt = (s, durUs) => {
      const a = s;
      const b = s + durUs * spu;
      const j0 = Math.max(0, Math.floor(a));
      const j1 = Math.min(full.length - 1, Math.ceil(b) - 1);
      let sum = 0;
      for (let j = j0; j <= j1; j++) {
        const ov = Math.min(b, j + 1) - Math.max(a, j);
        if (ov > 0) sum += ov * full[j];
      }
      return sum / (durUs * spu);
    };
    const pulseAt = (t0, i, nf) => ampAt(t0 + i * stepS, MAC_PULSE_US, nf);
    // The quiet level Q_i is the mean over the gap (noise-corrected),
    // not the matched amplitude: dividing by the weight energy suits a
    // pulse that fills its window, but in an empty gap it only scales
    // the noise up (about 2× for a one-sample window split across two
    // samples at 2.0 MS/s), and real replies then fail rule 7.
    const gapAt = (t0, i, nf) => Math.max(0, meanAt(t0 + (i * MAC_STEP_US + 0.75) * spu, 0.5) - 1.064 * nf);

    // The carry's starts were never evaluated whole (kMax stops a span
    // short of the end), so they are scanned again whatever `lo` says;
    // maxReported keeps them from reporting twice.
    const kMin = carry.length > 0 ? 0 : Math.max(0, Math.ceil(absBase + lo - fullAbs0));
    const kMax = Math.floor(Math.min(full.length - 0.5 - spanS, absBase + hi - fullAbs0) - 1);
    // Pass 1: the framing gate and the joint phase of every passing
    // start. Pass 2 keeps local maxima of the joint score, so one
    // reply yields one candidate (rule 9): sidelobes a sample away
    // would otherwise report, then garble, each other.
    // Pass-1 hits as flat [k, bt, bs, weak] quadruples in k order.
    const preCap = Math.max(0, kMax - kMin + 1);
    if (preBuf.length < preCap * 4) preBuf = new Float64Array(preCap * 4);
    let preCount = 0;
    let thr = 0;
    let thrUntil = -1;
    // The phase-0 gate runs at every start: its two windows as local
    // 3-tap constants (a window ≤ 1.44 samples covers at most three;
    // unused taps weigh 0), so the hot loop reads no tables.
    const g = (w, t) => (t < tapN[w] ? [tapOff[w * TW + t], tapW[w * TW + t]] : [tapOff[w * TW], 0]);
    const [a0, wa0] = g(2 * PHASE0, 0);
    const [b0, wb0] = g(2 * PHASE0, 1);
    const [c0, wc0] = g(2 * PHASE0, 2);
    const [a1, wa1] = g(2 * PHASE0 + 1, 0);
    const [b1, wb1] = g(2 * PHASE0 + 1, 1);
    const [c1, wc1] = g(2 * PHASE0 + 1, 2);
    const three = wc0 !== 0 || wc1 !== 0;
    // The last tap of each window: a start whose F1 taps all read under
    // thr and whose F2 taps all read under 4·thr fails the gate, so the
    // loop jumps to the first start that can reach the next loud sample
    // (n1 for F1, n2 for F2). Exact: it skips only starts the gate drops.
    const last0 = Math.max(a0, b0, three ? c0 : b0);
    const last1 = Math.max(a1, b1, three ? c1 : b1);
    const fullLen = full.length;
    let n1 = -1;
    let n2 = -1;
    for (let k = kMin; k <= kMax; k++) {
      if (k > thrUntil) {
        thr = Math.max(1e-9, nfAt ? nfAt(fullAbs0 + k) : flat) * snrMin;
        thrUntil = nfSpan ? k + nfSpan(fullAbs0 + k) : nfAt ? k : Infinity;
        n1 = -1;
        n2 = -1;
      }
      // Each search stops at the last tap of this noise window's last
      // start: thr may change after it, and the jump never passes it.
      if (n1 < k + a0) {
        const lim = Math.min(fullLen, thrUntil + last0 + 1);
        n1 = k + a0;
        while (n1 < lim && full[n1] < thr) n1++;
      }
      if (n2 < k + a1) {
        const lim = Math.min(fullLen, thrUntil + last1 + 1);
        const t4 = 4 * thr;
        n2 = k + a1;
        while (n2 < lim && full[n2] < t4) n2++;
      }
      const kj = Math.min(n1 - last0, n2 - last1, thrUntil + 1, kMax + 1);
      if (kj > k) {
        k = kj - 1;
        continue;
      }
      // F1 and F2 means at phase 0 (meanAt's window, so the gate and
      // the joint phase below read the same numbers). The window and
      // the 20.3 µs offset are in µs: nothing here assumes a rate
      // (tap indices fixed for 2.4 MS/s read the wrong samples
      // at every other rate).
      // Phase-0 taps start at or after k, so they never read below the
      // buffer (kMax keeps a whole span inside it above).
      let p0 = wa0 * full[k + a0] + wb0 * full[k + b0];
      if (three) p0 += wc0 * full[k + c0];
      // With F1 quiet, F2 counts only as a weak side (≥ 4× thr). A
      // window mean never exceeds its largest tap (the weights sum to
      // 1), so three comparisons settle the common, all-quiet case.
      if (p0 < thr) {
        const t4 = 4 * thr;
        if (full[k + a1] < t4 && full[k + b1] < t4 && full[k + c1] < t4) continue;
      }
      let p14 = wa1 * full[k + a1] + wb1 * full[k + b1];
      if (three) p14 += wc1 * full[k + c1];
      // A framing pulse destroyed by overlap interference reads noise
      // while the other stands: still a candidate, but it can only
      // ever report as garbled (rule 1 fails). The strong side must
      // clear 4× the floor so noise spikes never enter here. The
      // common case (both sides quiet) exits on two comparisons.
      const p0ok = p0 >= thr;
      const p14ok = p14 >= thr;
      if (!p0ok && !p14ok) continue;
      const weak = (p0ok && !p14ok && p0 >= 4 * thr) || (p14ok && !p0ok && p14 >= 4 * thr) ? (p0 < p14 ? 1 : 2) : 0;
      if (!weak && (!p0ok || !p14ok)) continue;
      // The joint phase: where the reply starts. Levels are read
      // per pulse at their own best phase below: a 0.45 µs pulse
      // straddling two samples loses up to ~5 dB in a fixed window,
      // while F1 and F2 straddle differently. meanAt clamps at the
      // buffer start, so k = 0 needs no special case.
      // meanAt clamps at the buffer start; the taps cannot, so the
      // first starts (k + minTap < 0) take the general loop.
      const fast = k + minTap >= 0;
      let bt = k;
      let bs = -Infinity;
      for (let q = 0; q < MAC_PHASES.length; q++) {
        const phi = MAC_PHASES[q];
        let s;
        if (q === PHASE0) s = p0 + p14;
        else if (fast) s = winMean(full, k, 2 * q) + winMean(full, k, 2 * q + 1);
        else s = meanAt(k + phi, MAC_PULSE_US) + meanAt(k + phi + f2S, MAC_PULSE_US);
        if (s > bs) {
          bs = s;
          bt = k + phi;
        }
      }
      const o = preCount * 4;
      preBuf[o] = k;
      preBuf[o + 1] = bt;
      preBuf[o + 2] = bs;
      preBuf[o + 3] = weak;
      preCount++;
    }
    if (peakMask.length < preCount) peakMask = new Uint8Array(preCount);
    for (let i = 0; i < preCount; i++) {
      const o = i * 4;
      const k = preBuf[o];
      const bs = preBuf[o + 2];
      const l = i > 0 && preBuf[o - 4] === k - 1 ? preBuf[o - 2] : -Infinity;
      const r = i + 1 < preCount && preBuf[o + 4] === k + 1 ? preBuf[o + 6] : -Infinity;
      peakMask[i] = bs >= l && bs > r ? 1 : 0;
    }
    let candCount = 0;
    for (let i = 0; i < preCount; i++) if (peakMask[i]) candCount++;
    if (candIdx.length < candCount) {
      candIdx = new Int32Array(candCount);
      candOrd = new Int32Array(candCount);
    }
    {
      let ci = 0;
      for (let i = 0; i < preCount; i++) if (peakMask[i]) candIdx[ci++] = i;
    }
    for (let ci = 0; ci < candCount; ci++) candOrd[ci] = candIdx[ci];
    // Score order matters only among candidates closer than the rule-9
    // window: each run of such neighbours (in time order) is sorted on
    // its own, which gives the same takes as one global sort. Most runs
    // hold one candidate.
    {
      const win = 0.7 * spu;
      const byScore = (a, b) => preBuf[b * 4 + 2] - preBuf[a * 4 + 2];
      let s0 = 0;
      for (let ci = 1; ci <= candCount; ci++) {
        if (ci < candCount && preBuf[candIdx[ci] * 4 + 1] - preBuf[candIdx[ci - 1] * 4 + 1] < win) continue;
        if (ci - s0 > 1) candOrd.subarray(s0, ci).sort(byScore);
        s0 = ci;
      }
    }
    // Rule 9 by score: keep the strongest candidate in each 0.7 µs
    // window (sidelobes a sample away share the energy and would
    // otherwise garble each other); garbled pairs start ≥1 µs apart.
    // The exclusion span is checked next, before the expensive decode:
    // Mode S energy spawns thousands of junk candidates and every one
    // of them is dropped here, before reading its levels. Both lists
    // are time-ordered, so one sweep does it. kept9 still runs over the
    // excluded candidates, so suppression at a span edge is unchanged.
    // The window lookup is bucketed: the took list grows into the
    // tens of thousands in a busy sky.
    {
      const win = 0.7 * spu;
      // Direct cells instead of a map: takens stand at least a window
      // apart, so a 0.35 µs cell holds at most one, and the ±3 cells
      // around a candidate cover its window with margin to spare. The
      // predicate is the same distance check as before.
      const cellW = win / 2;
      const origin = Math.floor((fullAbs0 + kMin - 0.5) / cellW) - 4;
      const nCells = Math.ceil((kMax - kMin + 1) / cellW) + 9;
      if (takeGen.length < nCells) {
        takeGen = new Int32Array(nCells);
        takeVal = new Float64Array(nCells);
        takeStamp = 0;
      }
      takeStamp++;
      if (takeStamp > 1e9) {
        takeGen.fill(0);
        takeStamp = 1;
      }
      const stamp = takeStamp;
      // Score order; the takeover marks live on the pre index
      // (bit 2), so the sweep below still walks k order.
      for (let oi = 0; oi < candCount; oi++) {
        const pi = candOrd[oi];
        const t = fullAbs0 + preBuf[pi * 4 + 1];
        const b = Math.floor(t / cellW) - origin;
        let near = false;
        for (let d = -3; d <= 3; d++) {
          const c = b + d;
          if (c < 0 || c >= nCells || takeGen[c] !== stamp) continue;
          if (Math.abs(t - takeVal[c]) < win) {
            near = true;
            break;
          }
        }
        if (!near) {
          takeGen[b] = stamp;
          takeVal[b] = t;
          peakMask[pi] |= 2;
        }
      }
    }
    {
      const sp = (exclude ? exclude.slice() : []).sort((a, b) => a[0] - b[0]);
      let si = 0;
      for (let ci = 0; ci < candCount; ci++) {
        const pi = candIdx[ci];
        if (!(peakMask[pi] & 2)) continue;
        const t = fullAbs0 + preBuf[pi * 4 + 1];
        while (si < sp.length && sp[si][1] <= t) si++;
        if (!(si < sp.length && sp[si][0] < t + spanS)) peakMask[pi] |= 4;
      }
    }
    const evals = [];
    // Scratch for one candidate's 17 joint-gap levels, reused across
    // candidates: the prune loop fills it, the counts re-read it.
    const gapBuf = new Float64Array(17);
    for (let ci = 0; ci < candCount; ci++) {
      const pi = candIdx[ci];
      // Bits 2 and 4 are the kept9 win and the span sweep above.
      if ((peakMask[pi] & 6) !== 6) continue;
      const bt = preBuf[pi * 4 + 1];
      const bs = preBuf[pi * 4 + 2];
      const weak = preBuf[pi * 4 + 3];
      // Every level is the noise-corrected matched amplitude: the
      // overlap-weighted sum over the noise mean, divided by the
      // weight energy. F1 and F2 read alike however they straddle,
      // and no best-phase search is needed.
      const nfB = Math.max(1e-9, nfAt ? nfAt(fullAbs0 + Math.round(bt)) : flat);
      const f1 = Math.max(1e-9, ampAt(bt, MAC_PULSE_US, nfB));
      const f2 = Math.max(1e-9, ampAt(bt + f2S, MAC_PULSE_US, nfB));
      // With one side destroyed the mean would drag the threshold
      // into the noise; the surviving side sets the level.
      const F = weak ? Math.max(f1, f2) : (f1 + f2) / 2;
      const edge = MAC_PRESENCE_RATIO * F;
      // Rule 2: without the balance this is not a clean framing pair
      // (the garble rule counts rules 1-2 alone). It is still evaluated: inside an
      // overlap the imbalance is the garbling itself, and the pair is
      // reported garbled whatever its checks say. Alone it is dropped.
      const balanced = f1 / f2 >= balLo && f1 / f2 <= balHi;
      // Rule 1 on the matched framing levels: the phase-0 gate
      // above is only a cheap prefilter at MAC_MIN_SNR_DB. A candidate
      // below this is never reported and never garbles another.
      const framed = weak ? true : Math.min(f1, f2) >= frameMin * nfB;
      // Cheap prune: a true reply's gaps are clean; Mode S energy is
      // not. Three dirty joint gaps already fail rule 7. The gap
      // levels are kept: the quiet-gap counts below re-read the same
      // values instead of measuring twice.
      let early = 0;
      for (let i = 0; i <= 16; i++) {
        const g = gapAt(bt, i, nfB);
        gapBuf[i] = g;
        if (g >= MAC_QUIET_RATIO * F && ++early >= 3) break;
      }
      let pres = 0;
      const lv = new Float64Array(18);
      for (let i = 0; i < 18; i++) {
        const m = early < 3 ? pulseAt(bt, i, nfB) : meanAt(bt + i * stepS, MAC_PULSE_US);
        lv[i] = m;
        if (m >= edge) pres |= 1 << i;
      }
      let code = 0;
      for (let i = 1; i <= 13; i++) {
        const b = POS_BIT[i];
        if (b >= 0 && (pres & (1 << i)) !== 0) code |= 1 << b;
      }
      const x = (pres & (1 << 7)) !== 0;
      const spi = (pres & (1 << 17)) !== 0;
      const emptyOk = (pres & (1 << 15)) === 0 && (pres & (1 << 16)) === 0;
      let nq = 0;
      if (early < 3) {
        for (let i = 0; i <= 16; i++) if (gapBuf[i] >= MAC_QUIET_RATIO * F) nq++;
      } else {
        nq = early;
      }
      // Second pass: re-estimate the frame level from everything the
      // first decode calls present (framing included). The median
      // ignores one weak pulse or one noisy high; the threshold
      // follows it.
      let code2 = code;
      let F2l = F;
      let edge2 = edge;
      let emptyOk2 = emptyOk;
      let nq2 = nq;
      {
        const pl = [f1, f2];
        for (let i = 1; i <= 13; i++) if ((pres & (1 << i)) !== 0) pl.push(lv[i]);
        if (x) pl.push(lv[7]);
        if (spi) pl.push(lv[17]);
        pl.sort((a, b) => a - b);
        const med = pl.length % 2 ? pl[pl.length >> 1] : (pl[(pl.length >> 1) - 1] + pl[pl.length >> 1]) / 2;
        if (med > 0 && pl.length >= 3) {
          F2l = med;
          edge2 = MAC_PRESENCE_RATIO * med;
          let pres2 = 0;
          for (let i = 0; i < 18; i++) if (lv[i] >= edge2) pres2 |= 1 << i;
          let c2 = 0;
          for (let i = 1; i <= 13; i++) {
            const b = POS_BIT[i];
            if (b >= 0 && (pres2 & (1 << i)) !== 0) c2 |= 1 << b;
          }
          code2 = c2;
          emptyOk2 = (pres2 & (1 << 15)) === 0 && (pres2 & (1 << 16)) === 0;
          nq2 = 0;
          if (early < 3) {
            for (let i = 0; i <= 16; i++) if (gapBuf[i] >= MAC_QUIET_RATIO * F2l) nq2++;
          } else {
            nq2 = early;
          }
        }
      }
      const passAll = framed && !weak && balanced && emptyOk2 && nq2 === 0;
      let conf = Infinity;
      for (let i = 1; i <= 13; i++) {
        const c = Math.abs(lv[i] - edge2) / F2l;
        if (c < conf) conf = c;
      }
      for (const i of [15, 16, 17]) {
        const c = Math.abs(lv[i] - edge2) / F2l;
        if (c < conf) conf = c;
      }
      evals.push({ t0abs: fullAbs0 + bt, F: F2l, code: code2, x, spi, passAll, framed, conf, pres, bs, lv });
    }
    // Rule 9, then the exclusion span, then phantoms, in two kinds.
    // P1 (structured, e.g. C2/SPI): every present pulse of X lands on
    // a decoded pulse of Y one grid multiple away: X adds no energy
    // of its own. P2 (parasitic): exactly one framing pulse of X
    // coincides with Y's while X's body is weak (a real reply's F2
    // plus a noise spike, or the reverse): X rides Y's pulse. P2
    // needs Y clean, so two overlapping real replies (both dirty)
    // still garble each other, and a 20.3 µs chain is never P1 (X's
    // F1 maps before Y's start).
    // kept9 and the span sweep already ran before the decode; every
    // evaluated candidate stands.
    const kept = evals;
    const explained = (x, y, kk, p) => {
      const q = p + kk;
      return q >= 0 && q <= 17 && decodedHas(y, q);
    };
    // The solid replies, indexed by start time: a phantom's other half
    // is one grid multiple away, so each x looks up 34 grid offsets
    // instead of pairing with every candidate. Same predicate, no
    // O(n²). Bucket half-width 0.45 µs covers the 0.3 µs tolerance.
    const solids = kept.filter(y => y.passAll);
    const QB = 0.9 * spu;
    const buckets = new Map();
    for (const y of solids) {
      const b = Math.round(y.t0abs / QB);
      let arr = buckets.get(b);
      if (!arr) buckets.set(b, (arr = []));
      arr.push(y);
    }
    // A start is estimated to a fraction of a sample (phase steps and
    // the peak pick), so the grid tolerance is 0.3 µs or 0.8 samples,
    // whichever is wider (a fixed 0.3 µs is 0.61 samples at
    // 2.048 MS/s and let off-grid phantoms through). It stays under
    // half the 1.45 µs step at every rate from 2.0 MS/s.
    const gridTolUs = Math.max(0.3, 0.8 / spu);
    const gridAt = (x, kk) => {
      const target = x.t0abs - (kk * MAC_STEP_US * spu);
      const b = Math.round(target / QB);
      const tolS = gridTolUs * spu;
      for (let d = -1; d <= 1; d++) {
        const arr = buckets.get(b + d);
        if (!arr) continue;
        for (const y of arr) {
          if (y === x) continue;
          const dtUs = (x.t0abs - y.t0abs) / spu;
          if (Math.abs(dtUs) >= MAC_SPAN_US) continue;
          if (Math.abs(dtUs - kk * MAC_STEP_US) > gridTolUs) continue;
          return y;
        }
      }
      return null;
    };
    // A phantom is built from another reply's pulses plus at most a
    // noise spike: every one of its strong positions lands on a
    // decoded pulse of a solid reply one grid multiple away. Strong
    // clears both the noise floor and a quarter of the reply's own
    // framing, so one inflated pulse cannot hide the rest and a noise
    // spike never counts. The other reply must be solid: every pulse
    // it claims reads strong, so a garbage decode explains nothing. A
    // real overlapping reply always has strong pulses of its own. A
    // 20.3 µs chain is never suppressed: its F1 maps before the
    // other's start.
    const floorAt = t => Math.max(1e-9, nfAt ? nfAt(Math.round(t)) : flat);
    // Solid depends only on y, so it is computed once: the pair loop
    // re-derived it for every x.
    const solidOf = new Map();
    for (const y of solids) {
      const loudY = Math.max(4 * floorAt(y.t0abs), 0.25 * Math.max(y.lv[0], y.lv[14]));
      let solid = true;
      for (let p = 0; p < 18; p++) {
        const b = POS_BIT[p];
        const claimed = p === 0 || p === 14 || (b >= 0 && ((y.code >> b) & 1)) || (p === 7 && y.x) || (p === 17 && y.spi);
        if (claimed && y.lv[p] < loudY) {
          solid = false;
          break;
        }
      }
      solidOf.set(y, solid ? loudY : 0);
    }
    const dropped = new Set();
    for (const x of kept) {
      const loud = Math.max(4 * floorAt(x.t0abs), 0.25 * Math.max(x.lv[0], x.lv[14]));
      let pMin = 18;
      let pMax = -1;
      for (let p = 0; p < 18; p++) {
        if (x.lv[p] >= loud) {
          if (p < pMin) pMin = p;
          pMax = p;
        }
      }
      if (pMax < 0) continue;
      // kk is bounded by the frame: x's earliest strong maps at or
      // after y's start, its latest at or before y's end.
      const klo = Math.max(-pMin, -17);
      const khi = Math.min(17 - pMax, 17);
      for (let kk = klo; kk <= khi; kk++) {
        if (kk === 0) continue;
        const y = gridAt(x, kk);
        if (!y || !solidOf.get(y)) continue;
        let ok = true;
        for (let p = pMin; p <= pMax; p++) {
          if (x.lv[p] < loud) continue;
          if (!explained(x, y, kk, p)) {
            ok = false;
            break;
          }
        }
        if (ok) {
          dropped.add(x);
          break;
        }
      }
    }
    // A candidate with another framing pair inside its span is
    // garbled, whatever its own checks say; a clean one stands alone.
    // Phantoms (P1/P2) are gone already, so they garble nothing.
    // Only framing pairs (rules 1-2) take part in the garble rule: a pair of weak
    // noise candidates must not garble each other into a report.
    const live = kept.filter(c => c.framed && !dropped.has(c));
    // live is time-ordered, so one sliding window finds every framing
    // pair inside each span: no O(n²). Ghosts are few; they keep
    // their loop.
    let nlo = 0;
    let nhi = 0;
    for (let i = 0; i < live.length; i++) {
      const c = live[i];
      if (nhi < i + 1) nhi = i + 1;
      while (nhi < live.length && live[nhi].t0abs - c.t0abs < spanS) nhi++;
      while (c.t0abs - live[nlo].t0abs >= spanS) nlo++;
      c.neighbor = nhi - nlo - 1 > 0;
    }
    // Only candidates with a whole span of evaluated starts after them
    // are final; later ones wait for the next block (kept in the carry).
    const reportUntil = fullAbs0 + kMax - spanS;
    for (const c of live) {
      if (c.t0abs > reportUntil) break;
      const neighbor = c.neighbor;
      if (c.t0abs <= maxReported + 0.5 * spu) continue;
      if (!c.passAll && !neighbor) continue;
      const garbled = neighbor;
      onReply({ atSample: Math.round(c.t0abs - absBase), code: c.code, spi: c.spi, x: c.x, garbled, confidence: c.conf });
      if (c.t0abs > maxReported) maxReported = c.t0abs;
    }
    // Reports already out are never repeated: the next scan re-reads
    // the carry, and maxReported skips what it already reported.
    const carryLen = Math.min(keepS, full.length);
    carry = carryLen > 0 ? full.slice(full.length - carryLen) : new Float32Array(0);
    carryAbs = fullAbs0 + full.length - carryLen;
  }

  return { scan, reset };
}
