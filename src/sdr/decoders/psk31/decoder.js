// App code (not a port).
// Written from Peter Martinez G3PLX's public PSK31 description (BPSK at
// 31.25 Bd, a 0 bit is a phase reversal and a 1 a steady carrier, the
// reversal shaped by a cosine envelope, varicode with a 00 separator) and
// the textbooks (Proakis, "Digital Communications": the squaring frequency
// detector equivalent to a Costas loop for BPSK, differential detection,
// early/late symbol timing; Lyons, "Understanding DSP": the triangular
// decimator, the recursive oscillator).
// The PSK31/63/125 decoder on a USB/LSB VFO's audio:
// one signal per run at `audioHz` with
// AFC ±AFC_RANGE_HZ. The 48 kHz audio is mixed to complex baseband and
// decimated by a triangular (two-boxcar) filter to SPS samples a symbol;
// until it locks, the AFC searches the spectrum of z² (squaring wipes the
// BPSK modulation) and moves the oscillator onto the signal, then the
// residual rotation of the decisions (their squares) keeps it there; a one-symbol cosine matched filter feeds the timing, which
// keeps the energy of each of the SPS sample phases and decides at the
// strongest (the reversals peak at the bit edges); each decision against
// the last is a bit (Re(y·y*prev) < 0: a reversal, 0). A quality figure
// (how close those products sit to the real axis) gates the text, so noise
// prints nothing. Rows are text lines (textRows.js) carrying the tracked
// audio frequency and the rate. Settings: `rate` (31 | 63 | 125),
// `audioHz`, `freqHz`.
import { varicodeChar } from './varicode.js';
import { createTextRows } from '../textRows.js';

/** Samples a symbol after the decimator (the timing's resolution: 1/16 symbol). */
const SPS = 16;
/** Pull-in of the AFC either side of `audioHz`. */
export const AFC_RANGE_HZ = 50;
// Engineering constants (chosen here, checked by sdrDecoderPsk31.test.js):
const ACQ_N = 256; // acquisition: z² samples searched (0.5 s at 31.25 Bd), every half of that
const ACQ_RATIO = 12; // the spectral line of z² must stand this far above the mean bin
const FINE_AVERAGE = 0.05; // the residual rotation (p² of the decisions) average, per symbol
const FINE_GAIN = 0.03; // oscillator correction per symbol from the residual, once locked
const TIMING_AVERAGE = 0.05; // the per-phase energy average, per symbol
const QUALITY_AVERAGE = 1 / 16; // per symbol
const OPEN_QUALITY = 0.45; // text shows above this quality and timing contrast…
const OPEN_CONTRAST = 0.35;
const CLOSE_QUALITY = 0.3; // …and stops below this quality,
const FADE = 0.05; // or when the symbol energy falls below this share of the locked level
const FADE_SYMBOLS = 3; // for this many symbols

const BAUD = Object.freeze({ 31: 31.25, 63: 62.5, 125: 125 });
const baudOf = rate => BAUD[rate] ?? BAUD[31];

const MF = (() => {
  const w = new Float32Array(SPS);
  let sum = 0;
  for (let k = 0; k < SPS; k++) sum += w[k] = Math.cos((Math.PI * (k - (SPS - 1) / 2)) / SPS);
  for (let k = 0; k < SPS; k++) w[k] /= sum;
  return w;
})();

/**
 * The BPSK demodulator: onBit(bit, locked) once a symbol; `quality` 0…1.
 * @param {{ rateHz: number, baud: number, audioHz: number, onBit: (bit: 0|1, locked: boolean) => void }} options
 */
export function createPskDemod({ rateHz, baud, audioHz, onBit }) {
  const D = Math.max(1, Math.round(rateHz / (SPS * baud)));
  const fs2 = rateHz / D;
  const norm = 1 / (D * D);
  let afc = 0;
  let c = 1;
  let s = 0;
  let cw = 1;
  let sw = 0;
  const tune = () => {
    const w = (2 * Math.PI * (audioHz + afc)) / rateHz;
    cw = Math.cos(w);
    sw = Math.sin(w);
  };
  tune();
  let j = 0;
  let aRe = 0, aIm = 0, bRe = 0, bIm = 0, pRe = 0, pIm = 0;
  const ringRe = new Float32Array(SPS);
  const ringIm = new Float32Array(SPS);
  let ringAt = 0;
  // Acquisition (unlocked only): z² holds a spectral line at twice the
  // frequency error; a direct DFT over ±AFC_RANGE_HZ finds it.
  const acqRe = new Float32Array(ACQ_N);
  const acqIm = new Float32Array(ACQ_N);
  let acqAt = 0;
  let acqCount = 0;
  let acquired = false;
  const acqStep = fs2 / (2 * ACQ_N);
  const acqBins = Math.ceil((AFC_RANGE_HZ + 6) / acqStep);
  function acquire() {
    let best = 0;
    let bestK = 0;
    let sum = 0;
    for (let k = -acqBins; k <= acqBins; k++) {
      const w = (-2 * Math.PI * 2 * k * acqStep) / fs2;
      const cw2 = Math.cos(w);
      const sw2 = Math.sin(w);
      let rc = 1, rs = 0, sRe = 0, sIm = 0;
      for (let n = 0, at = acqAt; n < ACQ_N; n++, at = at + 1 === ACQ_N ? 0 : at + 1) {
        sRe += acqRe[at] * rc - acqIm[at] * rs;
        sIm += acqRe[at] * rs + acqIm[at] * rc;
        const t = rc * cw2 - rs * sw2;
        rs = rs * cw2 + rc * sw2;
        rc = t;
      }
      const pw = sRe * sRe + sIm * sIm;
      sum += pw;
      if (pw > best) {
        best = pw;
        bestK = k;
      }
    }
    if (!(best > (ACQ_RATIO * sum) / (2 * acqBins + 1))) {
      acquired = false;
    } else if (Math.abs(bestK) <= 1) {
      // On frequency: the decisions may lock (the residual-rotation loop
      // alone could settle half a symbol's turn off and read every bit inverted).
      acquired = true;
    } else {
      afc = Math.max(-AFC_RANGE_HZ, Math.min(AFC_RANGE_HZ, afc + bestK * acqStep));
      tune();
      fRe = fIm = 0;
      acqCount = 0;
      acquired = false;
    }
  }
  const energy = new Float32Array(SPS);
  let phase = 0;
  let sel = 0;
  let since = 0;
  let yRe = 0, yIm = 0;
  let quality = 0;
  let fRe = 0, fIm = 0;
  let contrast = 0;
  let locked = false;
  let level = 0;
  let faded = 0;

  function symbol(zRe, zIm) {
    if (!locked) {
      acqRe[acqAt] = zRe * zRe - zIm * zIm;
      acqIm[acqAt] = 2 * zRe * zIm;
      acqAt = acqAt + 1 === ACQ_N ? 0 : acqAt + 1;
      if (++acqCount >= ACQ_N && acqCount % (ACQ_N / 2) === 0) acquire();
    }
    // The matched filter over the last symbol.
    ringRe[ringAt] = zRe;
    ringIm[ringAt] = zIm;
    ringAt = (ringAt + 1) % SPS;
    let mRe = 0, mIm = 0;
    for (let k = 0, at = ringAt; k < SPS; k++, at = (at + 1) % SPS) {
      mRe += MF[k] * ringRe[at];
      mIm += MF[k] * ringIm[at];
    }
    energy[phase] += TIMING_AVERAGE * (mRe * mRe + mIm * mIm - energy[phase]);
    const here = phase;
    phase = (phase + 1) % SPS;
    since += 1;
    if (!((here === sel && since >= SPS / 2) || since >= (3 * SPS) / 2)) return;
    since = 0;
    // A differential decision against the last symbol, the residual
    // rotation a symbol (from the squared products) taken out.
    let xRe = mRe * yRe + mIm * yIm;
    let xIm = mIm * yRe - mRe * yIm;
    yRe = mRe;
    yIm = mIm;
    const p2Re = xRe * xRe - xIm * xIm;
    const p2Im = 2 * xRe * xIm;
    const p2 = Math.hypot(p2Re, p2Im);
    if (p2 > 0) {
      fRe += FINE_AVERAGE * (p2Re / p2 - fRe);
      fIm += FINE_AVERAGE * (p2Im / p2 - fIm);
    }
    const rot = Math.atan2(fIm, fRe) / 2;
    const cr = Math.cos(rot);
    const sr = Math.sin(rot);
    const t = xRe * cr + xIm * sr;
    xIm = xIm * cr - xRe * sr;
    xRe = t;
    const mag = Math.hypot(xRe, xIm);
    if (mag > 0) quality += QUALITY_AVERAGE * ((Math.abs(xRe) - Math.abs(xIm)) / mag - quality);
    let best = 0;
    let low = 0;
    for (let k = 1; k < SPS; k++) {
      if (energy[k] > energy[best]) best = k;
      if (energy[k] < energy[low]) low = k;
    }
    sel = best;
    contrast = (energy[best] - energy[low]) / (energy[best] + energy[low] || 1);
    // Lock: open on quality and the reversals' timing contrast, close on
    // quality or when the signal fades.
    const e = mRe * mRe + mIm * mIm;
    if (!locked) {
      if (acquired && quality > OPEN_QUALITY && contrast > OPEN_CONTRAST) {
        locked = true;
        acqCount = 0;
        level = e;
        faded = 0;
      }
    } else if (quality < CLOSE_QUALITY || (e < FADE * level ? ++faded : (faded = 0)) >= FADE_SYMBOLS) {
      locked = false;
      acquired = false;
    } else level += QUALITY_AVERAGE * (e - level);
    const step = (FINE_GAIN * rot * baud) / (2 * Math.PI);
    if (Number.isFinite(step)) {
      afc = Math.max(-AFC_RANGE_HZ, Math.min(AFC_RANGE_HZ, afc + step));
      tune();
    }
    onBit(xRe < 0 ? 0 : 1, locked);
  }

  return {
    process(block) {
      for (let i = 0; i < block.length; i++) {
        const x = Number.isFinite(block[i]) ? block[i] : 0;
        const re = x * c;
        const im = -x * s;
        const nc = c * cw - s * sw;
        s = s * cw + c * sw;
        c = nc;
        // The triangular decimator: each sample counts in this output with
        // weight j + 1 and in the next with D − 1 − j.
        aRe += (j + 1) * re;
        aIm += (j + 1) * im;
        bRe += (D - 1 - j) * re;
        bIm += (D - 1 - j) * im;
        if (++j === D) {
          j = 0;
          const zRe = (aRe + pRe) * norm;
          const zIm = (aIm + pIm) * norm;
          pRe = bRe;
          pIm = bIm;
          aRe = aIm = bRe = bIm = 0;
          const g = 1 / Math.hypot(c, s);
          c *= g;
          s *= g;
          symbol(zRe, zIm);
        }
      }
    },
    get quality() {
      return quality;
    },
    get afcHz() {
      return afc;
    },
    get locked() {
      return locked;
    },
  };
}

function pick(settings, base) {
  return {
    rate: BAUD[settings.rate] ? settings.rate : base.rate,
    audioHz: Number.isFinite(settings.audioHz) ? settings.audioHz : base.audioHz,
  };
}

export function createDecoder({ rateHz, settings = {}, now = () => Date.now() } = {}) {
  let conf = pick(settings, { rate: 31, audioHz: 1000 });
  let rate = rateHz;
  let at = 0;
  let open = false;
  let acc = 0;
  let synced = false;
  let chars = 0;
  const rows = createTextRows({ prefix: 'pk', freqHz: settings.freqHz ?? null });
  const extra = new Map(); // row key → { audioHz, rate } when the row began
  let seen = null;
  let view = null;
  let demod;

  function onBit(bit, locked) {
    if (locked !== open) {
      // A new lock waits for the first 00 so a code cut in half is not read.
      open = locked;
      synced = false;
      acc = 0;
    }
    acc = acc >= 0x8000 ? bit : acc * 2 + bit;
    if ((acc & 3) !== 0) return;
    const ascii = acc > 3 && synced ? varicodeChar(acc >> 2) : -1;
    acc = 0;
    synced = true;
    if (!open || ascii < 0) return;
    if (ascii === 10) rows.append('\n', at);
    else if (ascii >= 32 && ascii < 127) rows.append(String.fromCharCode(ascii), at);
    else return;
    chars += 1;
  }

  const make = () => {
    demod = createPskDemod({ rateHz: rate, baud: baudOf(conf.rate), audioHz: conf.audioHz, onBit });
    open = false;
    synced = false;
    acc = 0;
  };
  make();

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        make();
      }
      at = Number.isFinite(atMs) ? atMs : now();
      demod.process(block);
      rows.tick(at + (block.length * 1000) / rate);
    },
    snapshot() {
      const base = rows.view();
      if (base === seen) return view;
      seen = base;
      if (!base) return (view = null);
      const audioHz = Math.round(conf.audioHz + demod.afcHz);
      const out = base.list.rows.map(r => {
        let e = extra.get(r.key);
        if (!e) extra.set(r.key, (e = { audioHz, rate: conf.rate }));
        return Object.freeze({ ...r, audioHz: e.audioHz, rate: e.rate });
      });
      if (extra.size > out.length * 2 + 8) {
        const keep = new Set(out.map(r => r.key));
        for (const k of extra.keys()) if (!keep.has(k)) extra.delete(k);
      }
      view = Object.freeze({ list: Object.freeze({ rows: Object.freeze(out), dropped: base.list.dropped }) });
      return view;
    },
    stats() {
      return { messages: rows.messages, chars, afcHz: Math.round(demod.afcHz), quality: Math.round(demod.quality * 100) / 100 };
    },
    setSettings(next = {}) {
      const changed = pick(next, conf);
      const differs = changed.rate !== conf.rate || changed.audioHz !== conf.audioHz;
      conf = changed;
      if (differs) make();
      if (next.freqHz !== undefined) rows.setFreq(next.freqHz);
    },
    reset() {
      make();
      rows.clear();
      extra.clear();
    },
    dispose() {
      rows.clear();
      extra.clear();
    },
  };
}
