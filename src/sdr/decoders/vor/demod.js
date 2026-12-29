// App code (not a port).
// ICAO Annex 10 Vol I §3.3 (VOR) and §3.1.3 (localizer); Kayton and
// Fried, Avionics Navigation Systems (the rotating-pattern reading).
//
// The VOR / localizer demodulator:
// complex IQ at ~32 kS/s → AM envelope |IQ|, normalised by its own mean (so
// depths are fractions of the carrier) →
//  (a) the 30 Hz variable: leaky quadrature correlation of the envelope
//      (decimated by box averaging to ~1 kHz) with a 30 Hz phasor;
//  (b) the 30 Hz reference: the 9 960 Hz subcarrier mixed down, low-passed,
//      differentiated in phase (a polar discriminator at ~4 kS/s), averaged to
//      ~1 kHz and correlated with the same phasor;
//  (c) the audio (1 020 Hz ident) at ~8 kS/s through `onAudio`;
//  (d) 90/150 Hz levels for a localizer.
// The radial is the phase lag of (a) behind (b). A leaky window (tau 0.5 s) is
// the sliding window: a common frequency error of the two 30 Hz
// signals cancels in their difference.
import { BUTTER4_Q, createBiquad, groupDelaySeconds, lowpassCoefficients } from './dsp.js';

const TWO_PI = 2 * Math.PI;
/** Annex 10 §3.3.5: the subcarrier and the variable/reference frequency. */
export const SUBCARRIER_HZ = 9_960;
export const VARIABLE_HZ = 30;
/** The frequencies of the localizer tones, §3.1.3.5. */
export const LOC_LOW_HZ = 90;
export const LOC_HIGH_HZ = 150;
/**
 * Annex 10 §3.3.1 says the variable and reference phases differ by the
 * bearing and are in phase on the magnetic meridian; it does NOT state which
 * of them lags (unverified). A rotating pattern reaches a
 * receiver at bearing B a time B/360 of a revolution after it points north, so
 * the 30 Hz AM LAGS the 30 Hz FM reference by the bearing; this constant is
 * that reading, decided by the test generator (tests/unit/sdrDecoderVor
 * .test.js) and to be checked against a real VOR.
 */
export const VARIABLE_LAGS_REFERENCE = true;
/** Correlation window (leaky integrator time constant), seconds. */
export const TAU_S = 0.5;
/** No verdict before this much signal (the window is not filled). */
export const WARMUP_S = 1.0;
/** Detection thresholds. */
export const MIN_TONE_SNR_DB = 8; // a tone bin over its neighbour bins
export const MIN_VOR_DEPTH = 0.08; // nominal 0.30, observed 0.25–0.35 (§3.3.5.3)
export const MIN_LOC_DEPTH = 0.08; // nominal 0.20 (§3.1.3.5)
export const MIN_DEVIATION_HZ = 200; // nominal 480
const CLAMP_HZ = 1_500;

const osc = hz => ({ hz, c: 1, s: 0, rc: 0, rs: 0 });
function rotation(o, rateHz) {
  o.rc = Math.cos((TWO_PI * o.hz) / rateHz);
  o.rs = Math.sin((TWO_PI * o.hz) / rateHz);
}
function renorm(o) {
  const m = Math.hypot(o.c, o.s) || 1;
  o.c /= m;
  o.s /= m;
}

/**
 * @param {{ rateHz: number, onAudio?: (samples: Float32Array, atMs: number) => void }} options
 * @returns {{ process(I: Float32Array, Q: Float32Array, atMs?: number): void, state(): object, reset(): void }}
 */
export function createVorDemod({ rateHz, onAudio } = {}) {
  const D1 = Math.max(1, Math.round(rateHz / 1000)); // envelope → ~1 kHz
  const rate1 = rateHz / D1;
  const DS = Math.max(1, Math.round(rateHz / 4000)); // subcarrier path → ~4 kHz
  const rateS = rateHz / DS;
  const DD = Math.max(1, Math.round(rateS / rate1)); // discriminator → ~1 kHz
  const DA = Math.max(1, Math.round(rateHz / 8000)); // audio → ~8 kHz
  const alpha1 = 1 / (TAU_S * rate1);
  const alphaC = 1 / (0.5 * rateHz);

  // correlation phasors at rate1 (variable path, neighbours, localizer tones, reference path)
  const AM_HZ = [30, 20, 40, 70, 90, 110, 130, 150, 170];
  const am = AM_HZ.map(hz => osc(hz));
  const fm = [30, 20, 40].map(hz => osc(hz));
  for (const o of [...am, ...fm]) rotation(o, rate1);
  const amZ = AM_HZ.map(() => ({ re: 0, im: 0 }));
  const fmZ = fm.map(() => ({ re: 0, im: 0 }));

  const mixer = osc(SUBCARRIER_HZ);
  rotation(mixer, rateHz);
  const lpCoefficients = BUTTER4_Q.map(q => lowpassCoefficients(1_500, rateHz, q));
  const lpI = lpCoefficients.map(createBiquad);
  const lpQ = lpCoefficients.map(createBiquad);
  const audioLp = BUTTER4_Q.map(q => createBiquad(lowpassCoefficients(2_500, rateHz, q)));

  // Group delays of the two 30 Hz paths, seconds, relative to the end of an
  // envelope box (the instant both are timestamped). Envelope: a box of D1
  // samples is (D1 − 1)/2 samples old. Reference: the low-pass cascade, a box
  // of DS samples ((DS − 1)/2), the discriminator (it reports the frequency
  // half a box before the box end: DS/2), and a box of DD discriminator
  // samples (each DS samples apart: DS (DD − 1)/2).
  const delayAm = (D1 - 1) / 2 / rateHz;
  const delayFm = lpCoefficients.reduce((sum, c) => sum + groupDelaySeconds(c, VARIABLE_HZ, rateHz), 0)
    + ((DS - 1) / 2 + DS / 2 + (DS * (DD - 1)) / 2) / rateHz;

  let seen = 0; // samples at the input rate
  let carrier = 0;
  let boxX = 0;
  let boxN = 0;
  let weight1 = 0; // 1 − (1 − alpha1)^n, the leaky window's fill
  let n1 = 0;
  let sI = 0;
  let sQ = 0;
  let boxS = 0;
  let prevI = 0;
  let prevQ = 0;
  let havePrev = true; // the first discriminator sample is garbage (a zero before it), but the boxes stay aligned
  let dBox = 0;
  let dN = 0;
  let dMean = 0;
  let dCount = 0;
  let audioPhase = 0;
  let audioBuf = new Float32Array(0);

  function reset() {
    seen = 0;
    carrier = 0;
    boxX = 0;
    boxN = 0;
    weight1 = 0;
    n1 = 0;
    sI = sQ = boxS = 0;
    prevI = prevQ = 0;
    havePrev = true;
    dBox = 0;
    dN = 0;
    dMean = 0;
    dCount = 0;
    audioPhase = 0;
    for (const z of [...amZ, ...fmZ]) z.re = z.im = 0;
    for (const o of [...am, ...fm, mixer]) {
      o.c = 1;
      o.s = 0;
    }
    for (const f of [...lpI, ...lpQ, ...audioLp]) f.reset();
  }

  /** One decimated envelope sample into the correlators. */
  function correlate1(x) {
    n1++;
    weight1 = 1 - (1 - alpha1) ** n1;
    for (let k = 0; k < am.length; k++) {
      const o = am[k];
      const z = amZ[k];
      z.re += alpha1 * (x * o.c - z.re);
      z.im += alpha1 * (-x * o.s - z.im);
      const c = o.c * o.rc - o.s * o.rs;
      o.s = o.s * o.rc + o.c * o.rs;
      o.c = c;
    }
  }
  /** One decimated discriminator sample (Hz) into the reference correlators. */
  function correlateF(d) {
    dCount++;
    dMean += (d - dMean) * Math.max(1 / dCount, 1 / (4 * rate1));
    const x = d - dMean;
    for (let k = 0; k < fm.length; k++) {
      const o = fm[k];
      const z = fmZ[k];
      z.re += alpha1 * (x * o.c - z.re);
      z.im += alpha1 * (-x * o.s - z.im);
      const c = o.c * o.rc - o.s * o.rs;
      o.s = o.s * o.rc + o.c * o.rs;
      o.c = c;
    }
  }

  function process(I, Q, atMs = 0) {
    const n = Math.min(I.length, Q.length);
    if (onAudio) {
      const room = Math.ceil(n / DA) + 1;
      if (audioBuf.length < room) audioBuf = new Float32Array(room);
    }
    let na = 0;
    const m0 = mixer;
    for (let i = 0; i < n; i++) {
      const mag = Math.sqrt(I[i] * I[i] + Q[i] * Q[i]);
      seen++;
      carrier += (mag - carrier) * Math.max(1 / seen, alphaC);
      const x = carrier > 1e-12 ? mag / carrier - 1 : 0;

      // (a) the envelope to ~1 kHz by box averaging
      boxX += x;
      if (++boxN === D1) {
        correlate1(boxX / D1);
        boxX = 0;
        boxN = 0;
      }

      // (c) audio to ~8 kHz
      if (onAudio) {
        let y = x;
        for (const f of audioLp) y = f.step(y);
        if (++audioPhase === DA) {
          audioBuf[na++] = y;
          audioPhase = 0;
        }
      }

      // (b) the subcarrier and the two comparison bands: mix down (x · e^{−jΩt})
      let yi = x * m0.c;
      let yq = -x * m0.s;
      for (let k = 0; k < lpI.length; k++) {
        yi = lpI[k].step(yi);
        yq = lpQ[k].step(yq);
      }
      sI += yi;
      sQ += yq;
      const c = m0.c * m0.rc - m0.s * m0.rs;
      m0.s = m0.s * m0.rc + m0.c * m0.rs;
      m0.c = c;
      if (++boxS === DS) {
        const ai = sI / DS;
        const aq = sQ / DS;
        sI = sQ = 0;
        boxS = 0;
        if (havePrev) {
          const dot = ai * prevI + aq * prevQ;
          const cross = aq * prevI - ai * prevQ;
          let d = (Math.atan2(cross, dot) * rateS) / TWO_PI;
          if (d > CLAMP_HZ) d = CLAMP_HZ;
          else if (d < -CLAMP_HZ) d = -CLAMP_HZ;
          dBox += d;
          if (++dN === DD) {
            correlateF(dBox / DD);
            dBox = 0;
            dN = 0;
          }
        }
        prevI = ai;
        prevQ = aq;
        havePrev = true;
      }
    }
    for (const o of [mixer, ...am, ...fm]) renorm(o);
    if (onAudio && na > 0) onAudio(audioBuf.subarray(0, na), atMs);
  }

  const mag2 = z => z.re * z.re + z.im * z.im;
  const db = r => 10 * Math.log10(Math.max(r, 1e-12));

  function state() {
    const none = { kind: 'none', radialDeg: null, qualityPct: 0, refDb: -Infinity, varDb: -Infinity };
    const filled = n1 / rate1;
    if (filled < WARMUP_S || weight1 <= 0) return none;
    const w2 = weight1 * weight1;
    const level = (k) => mag2(amZ[k]) / w2;
    const noiseFloor = (a, b) => Math.max((level(a) + level(b)) / 2, 1e-12);
    const depth30 = 2 * Math.sqrt(level(0));
    const varSnr = level(0) / noiseFloor(1, 2);
    const refLevel = mag2(fmZ[0]) / w2;
    const refSnr = refLevel / Math.max((mag2(fmZ[1]) + mag2(fmZ[2])) / (2 * w2), 1e-12);
    const deviationHz = 2 * Math.sqrt(refLevel);

    if (deviationHz >= MIN_DEVIATION_HZ && depth30 >= MIN_VOR_DEPTH && db(varSnr) >= MIN_TONE_SNR_DB && db(refSnr) >= MIN_TONE_SNR_DB) {
      // arg(ref) − arg(var) = bearing + ω (delay_var − delay_ref); remove the delays of the two paths.
      const lag = Math.atan2(fmZ[0].im, fmZ[0].re) - Math.atan2(amZ[0].im, amZ[0].re) + TWO_PI * VARIABLE_HZ * (delayFm - delayAm);
      let deg = ((VARIABLE_LAGS_REFERENCE ? lag : -lag) * 180) / Math.PI;
      deg = ((deg % 360) + 360) % 360;
      if (deg >= 359.9999999) deg = 0;
      const s = Math.min(varSnr, refSnr);
      return { kind: 'vor', radialDeg: deg, qualityPct: Math.round((100 * s) / (1 + s)), refDb: db(refSnr), varDb: db(varSnr) };
    }
    if (deviationHz < MIN_DEVIATION_HZ) {
      const lowSnr = level(4) / noiseFloor(3, 5);
      const highSnr = level(7) / noiseFloor(6, 8);
      if (2 * Math.sqrt(level(4)) >= MIN_LOC_DEPTH && 2 * Math.sqrt(level(7)) >= MIN_LOC_DEPTH && db(lowSnr) >= MIN_TONE_SNR_DB && db(highSnr) >= MIN_TONE_SNR_DB) {
        const s = Math.min(lowSnr, highSnr);
        return { kind: 'localizer', radialDeg: null, qualityPct: Math.round((100 * s) / (1 + s)), refDb: db(lowSnr), varDb: db(highSnr) };
      }
    }
    return { ...none, refDb: db(refSnr), varDb: db(varSnr), depth30, deviationHz };
  }

  return { process, state, reset };
}
