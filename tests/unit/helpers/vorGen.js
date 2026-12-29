// App code (not a port).
// VOR and ILS localizer IQ for the tests. An independent reading of ICAO Annex 10 Vol I 7th ed.
//   VOR  §3.3.5: the carrier is amplitude modulated 30 % by a 30 Hz tone and
//        30 % by a 9 960 Hz subcarrier that is frequency modulated at 30 Hz
//        with deviation ratio 16 (480 Hz); §3.3.6: the 1 020 Hz ident, about
//        7 wpm, depth about 10 %; the voice channel (ATIS) up to 30 % depth.
//   ILS  §3.1.3: a localizer carries 90 Hz and 150 Hz at 20 % each and a
//        1 020 Hz ident, no subcarrier.
// Phase convention (§3.3.1, an observer at bearing B from the station): the
// pattern rotates clockwise at 30 Hz, so the observer sees the 30 Hz AM
// maximum LATER than the reference maximum by B degrees: the AM lags the FM
// reference by the radial, in phase along magnetic north. The sign of that lag
// is "unverified" (the Annex does not state it in the
// text read); this file takes the rotating-pattern reading and the decoder
// under test must agree with it. A conventional VOR (cvor) carries the
// reference on the FM subcarrier and the variable as the AM; a Doppler VOR
// (dvor) swaps the roles: the AM is the reference and the FM subcarrier is
// the variable (§3.3.5.1), which presents the same observable (AM lags FM by
// the radial). Imports nothing from src/sdr/decoders.
import { MORSE_CODE, morseWindows } from './talkOffCorpus.js';
import { speechLike } from './dtmfGen.js';

export const VOR_RATE_HZ = 32_000;
const TWO_PI = 2 * Math.PI;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `seconds` of IQ at `rateHz`.
 * - kind: 'cvor' | 'dvor' | 'localizer' | 'am30' (30 Hz AM only, no subcarrier) | 'noise' (no carrier at all).
 * - radialDeg: the observer's bearing from the station, clockwise from magnetic north.
 * - ident: letters keyed on a 1 020 Hz tone (`identPitchHz`) at `identDepth` of the carrier, `wpm`,
 *   first at `leadS`, repeated `identRepeats` times, a new one every `identPeriodS` seconds.
 * - cnrDb: carrier power over noise power in 25 kHz.
 * - offsetHz: carrier offset from the channel centre.
 * - voice: depth (0 ... 1) of speech-like audio peaks on the carrier, 300 ... 3 000 Hz (ATIS: 0.3).
 * - ddm: localizer only: the 90 Hz depth is 0.20 + ddm / 2 and the 150 Hz depth 0.20 - ddm / 2.
 * Returns { I, Q, rateHz, truth }.
 */
export function vorSignal({
  radialDeg = 0, kind = 'cvor', ident = '', wpm = 7, identRepeats = 3, identPeriodS = 10, identDepth = 0.1, identPitchHz = 1020,
  leadS = 1, cnrDb = 15, offsetHz = 0, voice = 0, ddm = 0, rateHz = VOR_RATE_HZ, seconds = 35, seed = 1,
} = {}) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const u = rng(seed);
  const theta = (radialDeg * Math.PI) / 180;
  const w30 = TWO_PI * 30;
  const carrier = kind === 'noise' ? 0 : 1;
  const sigma = Math.sqrt(((rateHz / 25_000) * 10 ** (-cnrDb / 10)) / 2);

  // Ident key-down windows, 5 ms raised-cosine edges.
  const windows = [];
  if (ident) {
    const one = morseWindows(ident, wpm, 0).windows;
    for (let r = 0; r < identRepeats; r++) for (const [a, b] of one) windows.push([leadS + r * identPeriodS + a, leadS + r * identPeriodS + b]);
  }
  const edge = 0.005 * rateHz;
  let wi = 0;

  let speech = null;
  if (voice > 0) {
    speech = speechLike(seconds, seed + 7, { rateHz });
    let peak = 1e-9;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(speech[i]));
    for (let i = 0; i < n; i++) speech[i] = (speech[i] / peak) * voice;
  }

  const gauss = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(TWO_PI * u());
  const carrierPhase0 = u() * TWO_PI;
  const p90 = u() * TWO_PI;
  const p150 = u() * TWO_PI;
  const wOff = (TWO_PI * offsetHz) / rateHz;
  for (let i = 0; i < n; i++) {
    const t = i / rateHz;
    let m = 0;
    if (kind === 'cvor') {
      m += 0.3 * Math.cos(w30 * t - theta);
      m += 0.3 * Math.cos(TWO_PI * 9960 * t + 16 * Math.sin(w30 * t));
    } else if (kind === 'dvor') {
      m += 0.3 * Math.cos(w30 * t);
      m += 0.3 * Math.cos(TWO_PI * 9960 * t + 16 * Math.sin(w30 * t + theta));
    } else if (kind === 'am30') {
      m += 0.3 * Math.cos(w30 * t - theta);
    } else if (kind === 'localizer') {
      m += (0.2 + ddm / 2) * Math.cos(TWO_PI * 90 * t + p90) + (0.2 - ddm / 2) * Math.cos(TWO_PI * 150 * t + p150);
    }
    if (kind !== 'noise') {
      while (wi < windows.length && t > windows[wi][1] + 0.006) wi++;
      if (wi < windows.length) {
        const [a, b] = windows[wi];
        if (t >= a && t <= b) {
          const g = Math.max(0, Math.min(1, (i - a * rateHz) / edge, (b * rateHz - i) / edge));
          m += identDepth * g * Math.sin(TWO_PI * identPitchHz * t);
        }
      }
      if (speech) m += speech[i];
    }
    const amp = carrier * (1 + m);
    const ph = carrierPhase0 + wOff * i;
    I[i] = amp * Math.cos(ph) + sigma * gauss();
    Q[i] = amp * Math.sin(ph) + sigma * gauss();
  }
  return { I, Q, rateHz, truth: { kind, radialDeg, ident, wpm, offsetHz, cnrDb, voice, identStartsS: ident ? Array.from({ length: identRepeats }, (_, r) => leadS + r * identPeriodS) : [] } };
}

/** The letters of an ident must be in the Morse table. */
export function isKeyable(text) {
  return [...String(text).toUpperCase()].every(ch => MORSE_CODE[ch]);
}
