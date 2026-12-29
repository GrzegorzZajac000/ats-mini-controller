// App code (not a port).
// ITU-T Q.23/Q.24 DTMF on a VFO's 48 kHz audio:
// pairs of samples are averaged
// (48 → 24 kHz; −0.05 dB at 1633 Hz, −12 dB from 20 kHz), a windowed-sinc
// low-pass (Hamming, 31 taps, 3.3 kHz) keeps every 3rd (8 kHz), a ring holds
// the last 20 ms, and every 5 ms the Hann-weighted window goes to detector.js.
// Digits of one burst make one row; a burst ends 1.5 s after its last digit
// (rows: { key, atMs, freqHz, text, digits, durationMs }, oldest first).
// Rows are exported like any decoder's.
import { DTMF_KEYS, DTMF_RECEIVER, createDetector } from './detector.js';

const TARGET_RATE = 8000;
const CUTOFF_HZ = 3300;
const FIR_TAPS = 31;
const MAX_ROWS = 200;
const MID = (FIR_TAPS - 1) / 2;
const HIST = 4096;

function lowPass(rate) {
  const taps = new Float32Array(FIR_TAPS);
  const mid = (FIR_TAPS - 1) / 2;
  const fc = Math.min(CUTOFF_HZ, rate * 0.45) / rate;
  let sum = 0;
  for (let i = 0; i < FIR_TAPS; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FIR_TAPS - 1)));
    sum += taps[i];
  }
  for (let i = 0; i < FIR_TAPS; i++) taps[i] /= sum;
  return taps;
}

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  const rows = [];
  let serial = 0;
  let dropped = 0;
  let messages = 0;
  let digitsTotal = 0;
  const makeView = () => Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
  let view = makeView();
  let dirty = false;
  let burst = null;
  let chain = null;

  function onDigit({ key, startMs, endMs }) {
    if (!burst) burst = { startMs, endMs, text: '' };
    burst.text += DTMF_KEYS[key];
    burst.endMs = endMs;
    digitsTotal += 1;
  }

  function finishBurst() {
    const b = burst;
    burst = null;
    serial += 1;
    messages += 1;
    rows.push(Object.freeze({
      key: `d${serial}`,
      atMs: Math.round(b.startMs),
      freqHz,
      text: b.text,
      digits: b.text.length,
      durationMs: Math.round(b.endMs - b.startMs),
    }));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    dirty = true;
  }

  function makeChain(rate) {
    const m = Math.max(1, Math.round(rate / TARGET_RATE));
    const fs = rate / m;
    // An even factor starts with the pair average (the FIR then runs at rate / 2).
    const pairs = m % 2 === 0;
    const firRate = pairs ? rate / 2 : rate;
    const detector = createDetector(fs, onDigit);
    return {
      rate, fs, detector, pairs,
      m: pairs ? m / 2 : m,
      taps: lowPass(firRate),
      half: 0,
      acc: 0,
      // Input history, written once a sample; its tail moves to the front when full.
      hist: new Float32Array(HIST),
      histAt: FIR_TAPS - 1,
      phase: 0,
      ring: new Float32Array(detector.size),
      ringAt: 0,
      filled: 0,
      sinceHop: 0,
      win: new Float32Array(detector.size),
      // FIR delay and the window's half length, in ms, behind the input sample time.
      lagMs: (pairs ? 500 / rate : 0) + ((FIR_TAPS - 1) / 2) * (1000 / firRate) + ((detector.size - 1) / 2) * (1000 / fs),
    };
  }
  chain = makeChain(rateHz);

  function window(c, centreMs) {
    const { ring, ringAt, win, detector } = c;
    const n = ring.length;
    const hann = detector.hann;
    let energy = 0;
    for (let i = 0, j = ringAt; i < n; i++, j = j + 1 === n ? 0 : j + 1) {
      const v = ring[j] * hann[i];
      win[i] = v;
      energy += v * v;
    }
    detector.analyse(win, energy, centreMs);
    if (burst && !detector.open && centreMs - burst.endMs >= DTMF_RECEIVER.burstEndMs) finishBurst();
  }

  return {
    process(block, blockRate, atMs) {
      const rate = blockRate > 0 && Number.isFinite(blockRate) ? blockRate : chain.rate;
      if (rate !== chain.rate) chain = makeChain(rate);
      const c = chain;
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const msPer = 1000 / rate;
      const { taps, hist, m, ring } = c;
      const size = ring.length;
      const hop = c.detector.hop;
      let at = c.histAt;
      let phase = c.phase;
      const pairs = c.pairs;
      let half = c.half;
      let acc = c.acc;
      for (let i = 0; i < block.length; i++) {
        let v = block[i];
        if (pairs) {
          if (half === 0) {
            acc = v;
            half = 1;
            continue;
          }
          v = (acc + v) * 0.5;
          half = 0;
        }
        // NaN or ±Infinity is not cleaned here: it only spoils the FIR's next
        // outputs and the windows that hold them (which then fail every test).
        if (at === HIST) {
          hist.copyWithin(0, HIST - (FIR_TAPS - 1));
          at = FIR_TAPS - 1;
        }
        hist[at++] = v;
        if (++phase < m) continue;
        phase = 0;
        // Symmetric taps: fold the two halves (hist[o …) is the last FIR_TAPS, oldest first).
        const o = at - FIR_TAPS;
        let s = taps[MID] * hist[o + MID];
        for (let k = 0; k < MID; k++) s += taps[k] * (hist[o + k] + hist[o + FIR_TAPS - 1 - k]);
        ring[c.ringAt] = s;
        c.ringAt = c.ringAt + 1 === size ? 0 : c.ringAt + 1;
        if (c.filled < size) c.filled += 1;
        if (++c.sinceHop >= hop) {
          c.sinceHop = 0;
          if (c.filled === size) window(c, t0 + i * msPer - c.lagMs);
        }
      }
      c.histAt = at;
      c.phase = phase;
      c.half = half;
      c.acc = acc;
    },
    snapshot() {
      if (dirty) {
        dirty = false;
        view = makeView();
      }
      return view;
    },
    stats() {
      return { messages, digits: digitsTotal };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
    },
    reset() {
      chain = makeChain(chain.rate);
      burst = null;
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      burst = null;
      view = makeView();
    },
  };
}
