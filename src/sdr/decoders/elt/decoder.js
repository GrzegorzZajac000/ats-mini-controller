// App code (not a port).
// Follows: ETSI EN 300 152 V1.2.1 (1999-10) §8.2.4 / §8.2.5.4 (the 121.5 MHz
// homing signal: amplitude modulation by an audio tone swept DOWNWARD from at
// most 1 600 Hz to a lowest frequency above 300 Hz, total range at least
// 700 Hz, 2 to 4 sweeps a second); AIM 6-2 ("distinctive downward swept audio
// tone").
// The `elt` decoder on the AM
// audio of a VFO at 48 kHz. Nothing is decoded: it hears the sweep.
//   1. the audio is cut to about 8 kHz by a triangular (sinc²) decimator;
//   2. every 10 ms a 16 ms Hann-windowed DFT over 250–2000 Hz gives the
//      dominant tone (parabolic peak interpolation) and whether it is a tone
//      at all (the peak against the band's median, and its share of the
//      band's power);
//   3. frames of one tone that keeps moving make a segment, and a segment
//      that falls, by a straight line, over at least about 500 Hz inside the
//      standard's limits is one sweep;
//   4. four sweeps in a row, 0.2–0.65 s apart and evenly, are an episode;
//      the episode ends after 2 s without a sweep.
// One row per episode: its start, end, sweep stats and the VFO frequency.
// Steady tones, speech, music, Morse, DTMF and selcall do not fall in a line
// that repeats 2–4 times a second, which the talk-off corpus checks.

const TARGET_RATE = 8000;
const WINDOW_MS = 16;
const HOP_MS = 10;
const BAND_LO_HZ = 250;
const BAND_HI_HZ = 2000;
// A tone: the peak at least this many times the band's median (13 dB), and
// the five bins around it hold at least this share of the band's power.
const PEAK_OVER_MEDIAN = 20;
const PEAK_SHARE = 0.45;
const MIN_AMPLITUDE = 0.002;
// Frames of one segment: the tone may jump at most this far between hops
// (the fastest sweep of the standard moves about 160 Hz a hop), and may miss
// one hop.
const MAX_JUMP_HZ = 260;
const MAX_MISSED = 1;
const MIN_SEGMENT_FRAMES = 5;
// One sweep: falls 1.2–30 kHz/s along a line, over at least 450 Hz as fitted
// (the window smears the ends), starting at most 1 800 Hz and ending at least
// 220 Hz (the standard: at most 1 600 Hz and above 300 Hz).
const MIN_FALL_HZ_S = 1200;
const MAX_FALL_HZ_S = 30_000;
const MIN_SPAN_HZ = 450;
const MAX_START_HZ = 1800;
const MIN_END_HZ = 220;
const MAX_RESIDUAL_HZ = 110;
// Sweeps in an episode: start to start 0.2–0.65 s (2–4 a second with margin),
// and each interval within 30 % of the one before.
const MIN_PERIOD_MS = 200;
const MAX_PERIOD_MS = 650;
const PERIOD_EVEN = 0.3;
const CHAIN_MIN = 4;
const EPISODE_GAP_MS = 2000;
const MAX_ROWS = 200;

function build(rate) {
  const M = Math.max(1, Math.round(rate / TARGET_RATE));
  const fs = rate / M;
  const N = Math.max(16, Math.round((WINDOW_MS / 1000) * fs));
  const hop = Math.max(1, Math.round((HOP_MS / 1000) * fs));
  const kLo = Math.max(2, Math.ceil((BAND_LO_HZ * N) / fs));
  const kHi = Math.min(Math.floor(N / 2) - 2, Math.floor((BAND_HI_HZ * N) / fs));
  const bins = kHi - kLo + 3; // one extra bin each side, for the interpolation and the share
  const cosT = new Float32Array(bins * N);
  const sinT = new Float32Array(bins * N);
  let wsum = 0;
  const w = new Float32Array(N);
  for (let n = 0; n < N; n++) {
    w[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (n + 0.5)) / N);
    wsum += w[n];
  }
  for (let b = 0; b < bins; b++) {
    const k = kLo - 1 + b;
    for (let n = 0; n < N; n++) {
      cosT[b * N + n] = w[n] * Math.cos((2 * Math.PI * k * n) / N);
      sinT[b * N + n] = -w[n] * Math.sin((2 * Math.PI * k * n) / N);
    }
  }
  // Triangular (two cascaded boxcars of M) decimator weights, sum 1.
  const taps = 2 * M - 1;
  const tri = new Float32Array(taps);
  for (let j = 0; j < taps; j++) tri[j] = (M - Math.abs(j - (M - 1))) / (M * M);
  return { M, fs, N, hop, kLo, kHi, bins, cosT, sinT, wsum, taps, tri };
}

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let rate = rateHz;
  let g = build(rate);
  let inBuf = new Float32Array(2 * g.taps);
  let inPos = 0;
  let inCount = 0; // input samples since the last decimated output
  let buf = new Float32Array(2 * g.N);
  let bufPos = 0;
  let sinceHop = 0;
  let filled = 0;
  let power = new Float64Array(g.bins);
  let scratch = new Float64Array(g.bins);
  let blockAt = now();
  let seg = null;
  let missed = 0;
  let lastSweep = null; // the last qualifying sweep
  let ep = null;
  let serial = 0;
  let dropped = 0;
  let messages = 0;
  const rows = [];
  let dirty = true;
  let view = null;

  function fit(s) {
    const n = s.n;
    const mt = s.st / n;
    const mf = s.sf / n;
    const vt = s.stt - n * mt * mt;
    if (vt <= 0) return null;
    const slope = (s.stf - n * mt * mf) / vt; // Hz per ms
    const sse = Math.max(0, s.sff - n * mf * mf - slope * (s.stf - n * mt * mf));
    return { slope, mt, mf, rms: Math.sqrt(sse / n) };
  }

  function rowOf(e) {
    const rate = e.sweeps > 1 ? (1000 * (e.sweeps - 1)) / (e.lastStart - e.firstStart) : 0;
    const hi = Math.round(e.hiSum / e.sweeps / 10) * 10;
    const lo = Math.round(e.loSum / e.sweeps / 10) * 10;
    return Object.freeze({
      key: e.key,
      atMs: e.startMs,
      endMs: e.endMs,
      freqHz,
      labelKey: 'SdrDecoderElt.detected',
      text: `${hi}-${lo} Hz, ${rate.toFixed(1)}/s`,
      hiHz: hi,
      loHz: lo,
      sweepRateHz: Math.round(rate * 10) / 10,
      sweeps: e.sweeps,
    });
  }

  function publish() {
    if (!ep) return;
    const row = rowOf(ep);
    if (ep.index === -1) {
      rows.push(row);
      ep.index = rows.length - 1;
      if (rows.length > MAX_ROWS) {
        rows.shift();
        dropped += 1;
        ep.index -= 1;
      }
    } else {
      rows[ep.index] = row;
    }
    dirty = true;
  }

  function sweepEnded(s) {
    const f = fit(s);
    if (!f || s.n < MIN_SEGMENT_FRAMES) return;
    const fall = -f.slope * 1000; // Hz/s
    const t0 = s.t0;
    const t1 = s.t1;
    // the regression runs on time since the segment's first frame
    const hi = f.mf - f.slope * f.mt;
    const lo = f.mf + f.slope * (t1 - t0 - f.mt);
    if (fall < MIN_FALL_HZ_S || fall > MAX_FALL_HZ_S) return;
    if (hi - lo < MIN_SPAN_HZ || hi > MAX_START_HZ || lo < MIN_END_HZ || f.rms > MAX_RESIDUAL_HZ) return;
    const sw = { start: t0, end: t1, hi, lo, chain: 1, dt: 0, firstStart: t0, hiSum: hi, loSum: lo, count: 1 };
    const p = lastSweep;
    if (p) {
      const dt = t0 - p.start;
      if (dt >= MIN_PERIOD_MS && dt <= MAX_PERIOD_MS && (p.chain === 1 || Math.abs(dt - p.dt) <= PERIOD_EVEN * dt)) {
        sw.chain = p.chain + 1;
        sw.dt = dt;
        sw.firstStart = p.firstStart;
        sw.hiSum = p.hiSum + hi;
        sw.loSum = p.loSum + lo;
        sw.count = p.count + 1;
      }
    }
    lastSweep = sw;
    if (ep) {
      if (t0 - ep.endMs > EPISODE_GAP_MS) ep = null;
    }
    if (ep) {
      ep.endMs = t1;
      ep.sweeps = sw.chain >= 2 ? Math.max(ep.sweeps, sw.count) : ep.sweeps;
      ep.lastStart = sw.chain >= 2 ? t0 : ep.lastStart;
      if (sw.chain >= 2) {
        ep.hiSum = sw.hiSum;
        ep.loSum = sw.loSum;
        ep.firstStart = sw.firstStart;
      }
      publish();
    } else if (sw.chain >= CHAIN_MIN) {
      serial += 1;
      messages += 1;
      ep = {
        key: `e${serial}`, index: -1, startMs: sw.firstStart, endMs: t1, sweeps: sw.count, firstStart: sw.firstStart, lastStart: t0, hiSum: sw.hiSum, loSum: sw.loSum,
      };
      publish();
    }
  }

  function closeSegment() {
    const s = seg;
    seg = null;
    missed = 0;
    if (s) sweepEnded(s);
  }

  function frame(tMs, f) {
    if (f === null) {
      if (seg && ++missed > MAX_MISSED) closeSegment();
    } else {
      if (seg && Math.abs(f - seg.lastF) > MAX_JUMP_HZ) closeSegment();
      if (!seg) seg = { t0: tMs, t1: tMs, n: 0, st: 0, sf: 0, stt: 0, stf: 0, sff: 0, lastF: f };
      missed = 0;
      seg.t1 = tMs;
      seg.n += 1;
      const dt = tMs - seg.t0;
      seg.st += dt;
      seg.sf += f;
      seg.stt += dt * dt;
      seg.stf += dt * f;
      seg.sff += f * f;
      seg.lastF = f;
    }
    // the episode closes by itself in the row (its end is the last sweep); a
    // new chain after the gap starts a new one
    if (ep && tMs - ep.endMs > EPISODE_GAP_MS) ep = null;
  }

  function analyse(tMs) {
    const { N, bins, cosT, sinT, wsum, fs, kLo } = g;
    const start = bufPos; // oldest sample of the window
    let total = 0;
    let best = -1;
    let bestP = 0;
    for (let b = 0; b < bins; b++) {
      let re = 0;
      let im = 0;
      const o = b * N;
      for (let n = 0; n < N; n++) {
        const x = buf[start + n];
        re += x * cosT[o + n];
        im += x * sinT[o + n];
      }
      const p = re * re + im * im;
      power[b] = p;
      scratch[b] = p;
      total += p;
      if (b >= 1 && b < bins - 1 && p > bestP) {
        bestP = p;
        best = b;
      }
    }
    if (best < 0 || !(bestP > 0)) return frame(tMs, null);
    const amp = (2 * Math.sqrt(bestP)) / wsum;
    if (amp < MIN_AMPLITUDE) return frame(tMs, null);
    scratch.sort();
    const median = scratch[bins >> 1];
    if (!(bestP >= PEAK_OVER_MEDIAN * median)) return frame(tMs, null);
    let near = 0;
    for (let b = Math.max(0, best - 2); b <= Math.min(bins - 1, best + 2); b++) near += power[b];
    if (near < PEAK_SHARE * total) return frame(tMs, null);
    // Parabolic interpolation on the log power of the three bins.
    const a = Math.log(power[best - 1] + 1e-30);
    const c = Math.log(power[best + 1] + 1e-30);
    const m = Math.log(bestP);
    const den = a - 2 * m + c;
    const delta = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
    return frame(tMs, ((kLo - 1 + best + delta) * fs) / N);
  }

  function decimated(x, tMs) {
    buf[bufPos] = x;
    buf[bufPos + g.N] = x;
    bufPos = bufPos + 1 === g.N ? 0 : bufPos + 1;
    if (filled < g.N) filled += 1;
    if (++sinceHop >= g.hop) {
      sinceHop = 0;
      if (filled === g.N) analyse(tMs - WINDOW_MS / 2);
    }
  }

  function remake(nextRate) {
    rate = nextRate;
    g = build(rate);
    inBuf = new Float32Array(2 * g.taps);
    inPos = 0;
    inCount = 0;
    buf = new Float32Array(2 * g.N);
    bufPos = 0;
    sinceHop = 0;
    filled = 0;
    power = new Float64Array(g.bins);
    scratch = new Float64Array(g.bins);
    seg = null;
    missed = 0;
  }

  return {
    process(block, blockRate, atMs) {
      if (!(block instanceof Float32Array)) return;
      if (blockRate > 0 && Number.isFinite(blockRate) && blockRate !== rate) remake(blockRate);
      blockAt = Number.isFinite(atMs) ? atMs : now();
      const { M, taps, tri } = g;
      const msPer = 1000 / rate;
      for (let i = 0; i < block.length; i++) {
        const x = Number.isFinite(block[i]) ? block[i] : 0;
        inBuf[inPos] = x;
        inBuf[inPos + taps] = x;
        inPos = inPos + 1 === taps ? 0 : inPos + 1;
        if (++inCount >= M) {
          inCount = 0;
          let y = 0;
          // inBuf[inPos .. inPos + taps) is oldest first
          for (let j = 0; j < taps; j++) y += inBuf[inPos + j] * tri[taps - 1 - j];
          decimated(y, blockAt + i * msPer);
        }
      }
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) {
        freqHz = next.freqHz;
        if (ep) publish();
      }
    },
    reset() {
      rows.length = 0;
      dropped = 0;
      seg = null;
      missed = 0;
      lastSweep = null;
      ep = null;
      sinceHop = 0;
      filled = 0;
      inBuf.fill(0);
      buf.fill(0);
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      view = null;
    },
  };
}
