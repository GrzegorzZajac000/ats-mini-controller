// App code (not a port).
// Written from ITU-R M.476-5 §1.2/§1.4 and M.625-4 (100 Bd, 170 Hz shift)
// and textbook non-coherent FSK detection (matched filter per tone, square
// law, early–late gate bit clock).
//
// The shared 100 Bd FSK front end
// (used by NAVTEX/SITOR-B here and by DSC MF/HF). Input is
// complex baseband IQ with the channel's centre (the assigned frequency,
// midway between the two tones) at `centreHz` (0 = DC). Each tone is mixed
// to DC and summed over one bit (a boxcar, the matched filter of a
// rectangular keyed tone); the discriminator is the energy difference
// D = |S_hi|² − |S_lo|². D peaks in magnitude when the boxcar lines up
// with a bit, so an early–late gate (|D| half a bit-quarter before and
// after the decision instant) keeps the bit clock, with a small frequency
// term for a baud error (M.476: ≤ 30 ppm, the tests use ±0.5 %).
//
// Output: onBit(soft, index) once per bit; soft in [−1, 1] is the
// normalised energy difference, POSITIVE for the HIGHER tone (B in
// M.476/M.625, Y the lower). Polarity is resolved by the frame layer
// (a spectrum that arrives mirrored swaps the tones; SITOR checks both
// polarities against the 4B/3Y rule; DSC against its own symbols).
// `index` is the input sample (within the current process() call) at
// which the bit was decided.

export const FSK100_BAUD = 100;
export const FSK100_SHIFT_HZ = 170;

// Engineering constants (tuned on the synthetic signals of
// tests/unit/sdrDecoderNavtex.test.js; not protocol facts).
const PHASE_GAIN = 0.08;
const FREQ_GAIN = 0.002;
const FREQ_LIMIT = 0.02;
const EPS = 1e-20;

/**
 * @param {{ rateHz: number, shiftHz?: number, centreHz?: number, baud?: number,
 *   onBit: (soft: number, index: number) => void }} options
 */
export function createFsk100({ rateHz, shiftHz = FSK100_SHIFT_HZ, centreHz = 0, baud = FSK100_BAUD, onBit }) {
  let rate = rateHz;
  let len = 0; // boxcar length, samples per bit (rounded)
  let half = 0; // early/late offset h (samples)
  let step = 0; // nominal clock step per sample, in bits
  // Per-tone running sums over the last `len` samples, with their rings.
  let hiRe; let hiIm; let loRe; let loIm;
  let sHiRe = 0; let sHiIm = 0; let sLoRe = 0; let sLoIm = 0;
  let ringAt = 0;
  let dRing; // D history (2·half + 1)
  let dAt = 0;
  let phase = 0;
  let freq = 0;
  let filled = 0;
  // Oscillators: rotate by ±(shift/2) about the centre.
  let wHi = 0; let wLo = 0;
  let pHiRe = 1; let pHiIm = 0; let pLoRe = 1; let pLoIm = 0;
  let cHiRe = 1; let cHiIm = 0; let cLoRe = 1; let cLoIm = 0;
  let renorm = 0;

  function build() {
    len = Math.max(4, Math.round(rate / baud));
    half = Math.max(1, Math.round(len / 4));
    step = baud / rate;
    hiRe = new Float64Array(len); hiIm = new Float64Array(len);
    loRe = new Float64Array(len); loIm = new Float64Array(len);
    dRing = new Float64Array(2 * half + 1);
    wHi = (-2 * Math.PI * (centreHz + shiftHz / 2)) / rate;
    wLo = (-2 * Math.PI * (centreHz - shiftHz / 2)) / rate;
    cHiRe = Math.cos(wHi); cHiIm = Math.sin(wHi);
    cLoRe = Math.cos(wLo); cLoIm = Math.sin(wLo);
    reset();
  }

  function reset() {
    hiRe.fill(0); hiIm.fill(0); loRe.fill(0); loIm.fill(0); dRing.fill(0);
    sHiRe = 0; sHiIm = 0; sLoRe = 0; sLoIm = 0;
    ringAt = 0; dAt = 0; phase = 0; freq = 0; filled = 0;
    pHiRe = 1; pHiIm = 0; pLoRe = 1; pLoIm = 0; renorm = 0;
  }

  build();

  return {
    get rateHz() {
      return rate;
    },
    setRate(next) {
      if (next === rate) return;
      rate = next;
      build();
    },
    reset,
    /** Feeds one block (borrowed, never written). */
    process(I, Q) {
      const n = I.length;
      const dLen = dRing.length;
      for (let i = 0; i < n; i++) {
        const x = I[i];
        const y = Q[i];
        // Mix each tone to DC.
        const hr = x * pHiRe - y * pHiIm;
        const hi = x * pHiIm + y * pHiRe;
        const lr = x * pLoRe - y * pLoIm;
        const li = x * pLoIm + y * pLoRe;
        let t = pHiRe * cHiRe - pHiIm * cHiIm;
        pHiIm = pHiRe * cHiIm + pHiIm * cHiRe;
        pHiRe = t;
        t = pLoRe * cLoRe - pLoIm * cLoIm;
        pLoIm = pLoRe * cLoIm + pLoIm * cLoRe;
        pLoRe = t;
        if (++renorm >= 1024) {
          renorm = 0;
          let m = 1 / Math.hypot(pHiRe, pHiIm);
          pHiRe *= m; pHiIm *= m;
          m = 1 / Math.hypot(pLoRe, pLoIm);
          pLoRe *= m; pLoIm *= m;
        }
        // Boxcar over one bit.
        sHiRe += hr - hiRe[ringAt]; sHiIm += hi - hiIm[ringAt];
        sLoRe += lr - loRe[ringAt]; sLoIm += li - loIm[ringAt];
        hiRe[ringAt] = hr; hiIm[ringAt] = hi; loRe[ringAt] = lr; loIm[ringAt] = li;
        if (++ringAt === len) {
          ringAt = 0;
          // Re-sum once per bit: no float drift in the running sums.
          sHiRe = 0; sHiIm = 0; sLoRe = 0; sLoIm = 0;
          for (let k = 0; k < len; k++) {
            sHiRe += hiRe[k]; sHiIm += hiIm[k]; sLoRe += loRe[k]; sLoIm += loIm[k];
          }
        }
        const eHi = sHiRe * sHiRe + sHiIm * sHiIm;
        const eLo = sLoRe * sLoRe + sLoIm * sLoIm;
        const d = (eHi - eLo) / (eHi + eLo + EPS);
        dRing[dAt] = d;
        dAt = dAt + 1 === dLen ? 0 : dAt + 1;
        if (filled < len + dLen) {
          filled += 1;
          continue;
        }
        phase += step * (1 + freq);
        if (phase < 1) continue;
        phase -= 1;
        // dRing[dAt] is now the oldest (n − 2h), the newest is n.
        const early = Math.abs(dRing[dAt]);
        const mid = dRing[(dAt + half) % dLen];
        const late = Math.abs(dRing[(dAt + dLen - 1) % dLen]);
        const e = (late - early) / (late + early + 1e-9);
        // A later peak: decide later (slow the clock a little).
        phase -= e * PHASE_GAIN;
        let f = freq - e * FREQ_GAIN * 0.5;
        if (f > FREQ_LIMIT) f = FREQ_LIMIT;
        else if (f < -FREQ_LIMIT) f = -FREQ_LIMIT;
        freq = f;
        onBit(mid, i);
      }
    },
  };
}
