// App code (not a port).
// Follows: Cospas-Sarsat C/S T.001 Issue 4 Rev. 1 sections 2.2-2.3 (sources
// record section 2.2): a
// 160 ms unmodulated carrier, then 400 bit/s biphase-L phase modulation of
// +-1.1 rad (+-1 % rate), bit sync = 15 ones, frame sync 000101111 (normal)
// or 011010000 (self-test). The record does not give the level convention of
// biphase-L; the 15-ones preamble settles it (a 15-zeros preamble is the
// inverted line), so both polarities are accepted.
// The burst demodulator, on a segment of IQ that already holds one burst
// whose carrier a spectrum search found at fHz:
//   1. mix to baseband, integrate in boxes of D samples (about 12 kS/s) and
//      keep running sums, so any half-bit integral is two lookups;
//   2. find the burst start and the bit clock with a non-coherent search for
//      the known 24-bit preamble + frame sync over seven clock rates (+-1 %);
//   3. a bit's two half-bit sums add up to the carrier (the modulation is
//      symmetric), so the carrier phase is a straight line through the
//      preamble and every bit: fit it, then detect each bit coherently
//      (the phase difference of the halves is 2.2 rad: the decision
//      variable is the imaginary part of H1 - H2 against that carrier);
//   4. refine start and clock on the coherent decision energy, check the
//      24 sync bits, and hand the bits on (BCH and fields are the caller's).

const TWO_PI = 2 * Math.PI;
const BIT_RATE = 400;
const CARRIER_S = 0.16;
const TARGET_RATE = 12_000;
const SYNC_NORMAL = [0, 0, 0, 1, 0, 1, 1, 1, 1];
const SYNC_SELF = [0, 1, 1, 0, 1, 0, 0, 0, 0];
const PREAMBLE = new Array(15).fill(1);
const WORD_N = Object.freeze([...PREAMBLE, ...SYNC_NORMAL]);
const WORD_S = Object.freeze([...PREAMBLE, ...SYNC_SELF]);
const SIGN_N = Float64Array.from(WORD_N, b => (b ? 1 : -1));
const SIGN_S = Float64Array.from(WORD_S, b => (b ? 1 : -1));
const SCALES = [-0.01, -0.0067, -0.0033, 0, 0.0033, 0.0067, 0.01].map(x => 1 + x);
const MAX_SYNC_ERRORS = 2;
const EDGES = 2;
const EDGE_SLACK = 300;
const FRAME_SHORT = 112;
const FRAME_LONG = 144;

/** Samples the demodulator needs after a burst's carrier starts (carrier + a long frame + 1 % + a margin). */
export const BURST_SPAN_S = CARRIER_S + (FRAME_LONG / BIT_RATE) * 1.011 + 0.04;

const unwrapTo = (ph, pred) => ph + TWO_PI * Math.round((pred - ph) / TWO_PI);

/** Weighted least-squares line phase = a + b t. */
function fitLine(ts, phs, ws) {
  let sw = 0; let swt = 0; let swp = 0; let swtt = 0; let swtp = 0;
  for (let i = 0; i < ts.length; i++) {
    sw += ws[i]; swt += ws[i] * ts[i]; swp += ws[i] * phs[i];
    swtt += ws[i] * ts[i] * ts[i]; swtp += ws[i] * ts[i] * phs[i];
  }
  const den = sw * swtt - swt * swt;
  if (!(sw > 0) || !(Math.abs(den) > 1e-18)) return { a: sw > 0 ? swp / sw : 0, b: 0 };
  const b = (sw * swtp - swt * swp) / den;
  return { a: (swp - b * swt) / sw, b };
}

/**
 * @param {Float32Array} I
 * @param {Float32Array} Q
 * @param {number} rateHz sample rate of I and Q
 * @param {number} fHz carrier frequency relative to the segment's centre
 * @returns {{ bits: Uint8Array, soft: Float64Array, selfTest: boolean, syncErrors: number, startSample: number, freqOffsetHz: number }[]} verified candidates, best first
 */
export function demodBurst(I, Q, rateHz, fHz) {
  const D = Math.max(1, Math.round(rateHz / TARGET_RATE));
  const rd = rateHz / D;
  const Tb = rd / BIT_RATE;
  const m = Math.floor(Math.min(I.length, Q.length) / D);
  if (!(rd > 4000) || m < Math.ceil(30 * Tb) || !Number.isFinite(fHz)) return [];

  // 1. mix and box-integrate; Pr/Pi are running sums, P[j] = sum of the first j boxes.
  const Pr = new Float64Array(m + 1);
  const Pi = new Float64Array(m + 1);
  const cr = Math.cos(-TWO_PI * fHz / rateHz);
  const ci = Math.sin(-TWO_PI * fHz / rateHz);
  let wr = 1;
  let wi = 0;
  for (let j = 0; j < m; j++) {
    let sr = 0;
    let si = 0;
    for (let q = 0, idx = j * D; q < D; q++, idx++) {
      const xr = I[idx];
      const xi = Q[idx];
      sr += xr * wr - xi * wi;
      si += xr * wi + xi * wr;
      const nr = wr * cr - wi * ci;
      wi = wr * ci + wi * cr;
      wr = nr;
    }
    Pr[j + 1] = Pr[j] + sr;
    Pi[j + 1] = Pi[j] + si;
    if ((j & 63) === 63) {
      const mag = Math.hypot(wr, wi);
      wr /= mag;
      wi /= mag;
    }
  }

  const pre = u => { const i = u | 0; return Pr[i] + (u - i) * (Pr[i + 1] - Pr[i]); };
  const pim = u => { const i = u | 0; return Pi[i] + (u - i) * (Pi[i + 1] - Pi[i]); };
  // The sum over [u0, u0 + len), as [re, im].
  const sumOf = (u0, len) => [pre(u0 + len) - pre(u0), pim(u0 + len) - pim(u0)];
  // Carrier phase points: the unmodulated preamble as five 25 ms chunks that end `gap` boxes before `end`.
  const chunk = Math.round(0.025 * rd);
  const preamble = (end, gap) => {
    const pts = { t: [], p: [], w: [] };
    for (let c = 0; c < 5; c++) {
      const a = end - gap - (5 - c) * chunk;
      if (a < 0) continue;
      const [re, im] = sumOf(a, chunk);
      pts.t.push((a + chunk / 2) / rd);
      pts.p.push(pts.p.length ? unwrapTo(Math.atan2(im, re), pts.p[pts.p.length - 1]) : Math.atan2(im, re));
      pts.w.push(re * re + im * im);
    }
    return pts;
  };
  // The coherent decision variable of the bit that starts at u0: Im((H1 - H2) e^(-j theta)).
  const decide = (u0, step, line) => {
    const half = step / 2;
    const th = line.a + line.b * ((u0 + half) / rd);
    const [r1, i1] = sumOf(u0, half);
    const [r2, i2] = sumOf(u0 + half, half);
    return (i1 - i2) * Math.cos(th) - (r1 - r2) * Math.sin(th);
  };

  // 2. the burst start. The carrier is 160 ms of constant amplitude; the
  // modulated part's carrier component is cos(1.1) = 0.45 of it, so the
  // magnitude of the 40 ms coherent sum falls by half where the data starts,
  // whatever the data are. The edge is only good to about 80 boxes.
  const L = Math.round(0.04 * rd);
  if (m < 2 * L + Math.ceil(30 * Tb)) return [];
  const edge = new Float64Array(m + 1);
  for (let s = L; s + L <= m; s++) {
    edge[s] = Math.hypot(Pr[s] - Pr[s - L], Pi[s] - Pi[s - L]) - Math.hypot(Pr[s + L] - Pr[s], Pi[s + L] - Pi[s]);
  }
  const edges = [];
  for (let c = 0; c < EDGES; c++) {
    let best = 0;
    let at = -1;
    for (let s = L; s + L <= m; s++) if (edge[s] > best) { best = edge[s]; at = s; }
    if (at < 0) break;
    edges.push(at);
    for (let s = Math.max(0, at - 2 * L); s <= Math.min(m, at + 2 * L); s++) edge[s] = 0;
  }
  // The carrier phase is a straight line in time: fitted on the preamble and
  // run on into the data, where the 24-bit word is searched for COHERENTLY
  // within +-300 boxes of the edge, over seven clock rates (the non-coherent
  // half-bit product has an SNR of only 1.5 per bit at 35 dB-Hz and cannot
  // place a 24-bit word to better than half a bit).
  const starts = [];
  for (const at of edges) {
    const pts = preamble(at, Math.round(0.02 * rd));
    if (pts.t.length < 3) continue;
    const ref = fitLine(pts.t, pts.p, pts.w);
    let bestS = -1;
    let bestScore = -1;
    for (const sc of SCALES) {
      const step = Tb * sc;
      const smax = Math.floor(m - 24 * step - 2);
      for (let s = Math.max(0, at - EDGE_SLACK); s <= Math.min(smax, at + EDGE_SLACK); s++) {
        let mn = 0;
        let ms = 0;
        for (let k = 0; k < 24; k++) {
          const d = decide(s + k * step, step, ref);
          mn += SIGN_N[k] * d;
          ms += SIGN_S[k] * d;
        }
        const score = Math.max(Math.abs(mn), Math.abs(ms));
        if (score > bestScore) { bestScore = score; bestS = s; }
      }
    }
    if (bestS >= 0) starts.push(bestS);
  }

  // 3-4. coherent verification of each.
  const out = [];
  for (const s0 of starts) {
    const got = verify(s0);
    if (got) out.push(got);
    if (got && got.syncErrors === 0) break;
  }
  out.sort((a, b) => a.syncErrors - b.syncErrors);
  return out;

  function verify(s0) {
    const pts = preamble(s0, Math.round(0.005 * rd));
    if (pts.t.length < 3) return null;
    const n0 = pts.t.length;
    let line = fitLine(pts.t, pts.p, pts.w);
    // The phase line again, from the preamble and every bit's two halves added (the data cancel).
    const fitAll = (step, start) => {
      const ts = pts.t.slice(0, n0);
      const phs = pts.p.slice(0, n0);
      const ws = pts.w.slice(0, n0);
      for (let k = 0; k < FRAME_SHORT && start + (k + 1) * step + 1 < m; k++) {
        const [re, im] = sumOf(start + k * step, step);
        const t = (start + (k + 0.5) * step) / rd;
        ts.push(t);
        phs.push(unwrapTo(Math.atan2(im, re), line.a + line.b * t));
        ws.push(re * re + im * im);
      }
      return fitLine(ts, phs, ws);
    };
    line = fitAll(Tb, s0);
    const energy = (start, step, count) => {
      let e = 0;
      for (let k = 0; k < count; k++) e += Math.abs(decide(start + k * step, step, line));
      return e;
    };
    // Coherent refinement of the start and the clock on the energy of all
    // 112 short-frame bits (a clock error of 0.1 % moves the last bit by
    // 0.11 bit, which a 40-bit window cannot see).
    let bestStart = s0;
    let bestStep = Tb;
    let bestE = -1;
    const tryTiming = (start, step) => {
      if (start < 1 || start + FRAME_SHORT * step + 2 >= m) return;
      const e = energy(start, step, FRAME_SHORT);
      if (e > bestE) { bestE = e; bestStart = start; bestStep = step; }
    };
    for (let sc = 0.988; sc <= 1.0121; sc += 0.002) {
      for (let dt = -2; dt <= 2.01; dt += 0.5) tryTiming(s0 + dt, Tb * sc);
    }
    line = fitAll(bestStep, bestStart);
    const centreStart = bestStart;
    const centreStep = bestStep;
    bestE = -1;
    for (let ds = -0.0012; ds <= 0.00121; ds += 0.0004) {
      for (let dt = -0.75; dt <= 0.76; dt += 0.25) tryTiming(centreStart + dt, centreStep * (1 + ds));
    }
    line = fitAll(bestStep, bestStart);

    // Decisions.
    const count = Math.min(FRAME_LONG, Math.floor((m - 2 - bestStart) / bestStep));
    if (count < FRAME_SHORT) return null;
    const d = Float64Array.from({ length: count }, (_, k) => decide(bestStart + k * bestStep, bestStep, line));
    let errN = 0;
    let errS = 0;
    for (let k = 0; k < 24; k++) {
      const hard = d[k] > 0 ? 1 : 0;
      if (hard !== WORD_N[k]) errN++;
      if (hard !== WORD_S[k]) errS++;
    }
    const [syncErrors, selfTest, pol] = [[errN, false, 1], [24 - errN, false, -1], [errS, true, 1], [24 - errS, true, -1]]
      .sort((x, y) => x[0] - y[0])[0];
    if (syncErrors > MAX_SYNC_ERRORS) return null;
    return {
      bits: Uint8Array.from(d, v => ((v > 0) === (pol > 0) ? 1 : 0)),
      soft: d.map(Math.abs),
      selfTest,
      syncErrors,
      startSample: Math.round((bestStart - CARRIER_S * rd) * D),
      freqOffsetHz: line.b / TWO_PI,
    };
  }
}
