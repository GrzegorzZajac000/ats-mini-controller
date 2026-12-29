// App code (not a port).
// Follows: textbook OOK envelope detection with an adaptive threshold and
// FM discrimination by the conjugate product (Lyons, "Understanding Digital
// Signal Processing", ch. 13; Proakis, "Digital Communications", ch. 5).
// The ISM analyser's front end:
// complex baseband at 250 kS/s in, pulse trains out, as on/off (OOK) or
// high/low frequency (FSK) intervals in µs. Generic: no protocol here.

/** On threshold over the noise floor (amplitude, ≈ 10 dB). */
export const ON_RATIO = 3.2;
/** A level change counts once it holds this long (µs): shorter is a glitch. */
export const DEBOUNCE_US = 24;
/** The envelope runs on the power averaged over this many samples (16 µs at 250 kS/s). */
export const ENVELOPE_DECIMATION = 4;
/** The floor is learnt for this long before anything is detected (µs). */
export const STARTUP_US = 1_000;
/** A train ends after silence longer than max(GAP_MIN_US, GAP_FACTOR × its longest mark). */
export const GAP_MIN_US = 5_000;
export const GAP_FACTOR = 8;
/** A train needs this many marks to be reported; one longer than MAX_PULSES is cut there. */
export const MIN_PULSES = 8;
export const MAX_PULSES = 4_096;

const ON2 = ON_RATIO * ON_RATIO;

/**
 * @param {{ rateHz: number, modulation?: 'auto'|'ook'|'fsk',
 *   onTrain: (train: { atMs: number, modulation: 'ook'|'fsk', marks: number[], spaces: number[], gapUs: number }) => void }} options
 */
export function createPulseDetector({ rateHz, modulation = 'auto', onTrain }) {
  const usPer = 1e6 / rateHz;
  const envUs = usPer * ENVELOPE_DECIMATION;
  const debounce = Math.max(1, Math.round(DEBOUNCE_US / envUs));
  const fDebounce = Math.max(1, Math.round(DEBOUNCE_US / usPer));
  const startup = Math.round(STARTUP_US / envUs);
  let mode = modulation;
  // The state lives in one object and is copied into locals for each
  // block's loop (a double kept in a closure is boxed on every write).
  const fresh = () => ({
    env: 0, floor: 0, peak: 0, thrOn: Infinity, thrOff: Infinity, acc: 0, accN: 0, sinceThr: 0, warmUp: startup,
    on: false, pend: 0, run: 0,
    pI: 0, pQ: 0, disc: 0, warm: 0, fLo: 0, fHi: 0, centre: 0, hi: false, fPend: 0, fRun: 0,
  });
  const st = fresh();
  let pow = new Float32Array(0);
  // The trains being gathered.
  let marks = [];
  let spaces = [];
  let maxMark = 0;
  let trainAt = 0;
  let fSeq = []; // alternating high/low intervals (µs), starting high
  let burstAt = 0;

  function emit(train) {
    if (train.marks.length >= MIN_PULSES) onTrain(train);
  }

  function endOok(gapUs) {
    if (marks.length > 0 && mode !== 'fsk') emit({ atMs: trainAt, modulation: 'ook', marks, spaces, gapUs });
    marks = [];
    spaces = [];
    maxMark = 0;
  }

  /** A closed frequency interval; a leading low one (the carrier's lead-in) is dropped. */
  function fskInterval(level, len) {
    if (len > 0 && (fSeq.length > 0 || level)) fSeq.push(Math.round(len * usPer));
    // A carrier keyed in frequency for minutes must not grow this
    // without bound; cut at MAX_PULSES marks, as an OOK train is.
    if (fSeq.length >= 2 * MAX_PULSES) endFsk();
  }

  function endFsk() {
    // Marks = high-frequency intervals, spaces = the low ones between them.
    if (mode !== 'ook' && fSeq.length > 0) {
      emit({ atMs: burstAt, modulation: 'fsk', marks: fSeq.filter((_, k) => k % 2 === 0), spaces: fSeq.filter((_, k) => k % 2 === 1), gapUs: 0 });
    }
    fSeq = [];
  }

  /** The envelope changed state after `len` envelope samples in the old one, at `clock` ms. */
  function envelopeEdge(nowOn, len, clock, hi, fRun) {
    const us = Math.round(len * envUs);
    if (nowOn) {
      // A space ended (or the idle before a train).
      if (marks.length > 0) spaces.push(us);
      else trainAt = clock;
      burstAt = clock;
      fSeq = [];
    } else {
      marks.push(us);
      if (us > maxMark) maxMark = us;
      if (marks.length >= MAX_PULSES) endOok(0);
      if (mode !== 'ook') {
        fskInterval(hi, fRun);
        endFsk();
      }
    }
  }

  return {
    setModulation(next) {
      mode = next;
    },
    reset() {
      Object.assign(st, fresh());
      marks = [];
      spaces = [];
      maxMark = 0;
      fSeq = [];
    },
    /** One block of complex baseband; `atMs` is its first sample's stream time. */
    process(I, Q, atMs) {
      const n = I.length;
      const msPer = usPer / 1000;
      const fsk = mode !== 'ook';
      let { env, floor, peak, thrOn, thrOff, acc, accN, sinceThr, warmUp, on, pend, run, pI, pQ, disc, warm, fLo, fHi, centre, hi, fPend, fRun } = st;
      // Pass 1: the power of every sample, summed per envelope step (a
      // tight loop); pass 2 runs the envelope at 1/ENVELOPE_DECIMATION of
      // the rate and the FSK discriminator only over the samples of a step
      // whose carrier is up.
      if (pow.length < n) pow = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const a = I[i];
        const b = Q[i];
        pow[i] = a * a + b * b;
      }
      for (let i = 0; i < n; i++) {
        if (fsk && on) {
          const a = I[i];
          const b = Q[i];
          const p = pow[i];
          // The conjugate product's angle against the burst's centre
          // (cross > centre·p ⇔ Δφ above it: no division per sample).
          const cross = b * pI - a * pQ;
          if ((fRun & 3) === 0) {
            // The centre is halfway between the two tones seen in this burst
            // (the lowest and highest smoothed Δφ; every 4th sample).
            disc += (cross / (p + 1e-20) - disc) * 0.5;
            if (warm > 0) {
              warm -= 1;
              fLo = disc;
              fHi = disc;
            } else if (disc < fLo) fLo = disc;
            else if (disc > fHi) fHi = disc;
            centre = (fLo + fHi) / 2;
          }
          const want = warm > 0 ? hi : cross > centre * p;
          fRun += 1;
          if (want !== hi) {
            fPend += 1;
            if (fPend >= fDebounce) {
              fskInterval(hi, fRun - fPend);
              hi = want;
              fRun = fPend;
              fPend = 0;
            }
          } else fPend = 0;
          pI = a;
          pQ = b;
        } else if (accN === ENVELOPE_DECIMATION - 1) {
          // Keep the previous sample for the first conjugate product of a burst.
          pI = I[i];
          pQ = Q[i];
        }
        acc += pow[i];
        if (++accN < ENVELOPE_DECIMATION) continue;
        env += (acc / accN - env) * 0.25;
        acc = 0;
        accN = 0;
        if (warmUp > 0) {
          // The floor is the mean power of the first STARTUP_US.
          warmUp -= 1;
          floor += (env - floor) / (startup - warmUp);
          peak = floor;
          continue;
        }
        // The floor learns only from what looks like noise (within 6 dB of
        // it, and 16 envelope samples after a mark: its tail must not lift it).
        if (!on && run > 16 && env < floor * 4) floor += (env - floor) * (1 / 256);
        // The level of a mark: followed (not its noisy maximum) while the
        // carrier is up, forgotten slowly while it is down.
        if (on) peak += (env - peak) * (env > peak ? 0.125 : 1 / 128);
        else if (env > peak) peak = env;
        else peak += (env - peak) * (1 / 8192);
        if (++sinceThr >= 8 || thrOn === Infinity) {
          // Half the mark's power: a smoothed edge crosses it as late rising
          // as falling, so widths keep their length; ±15 % hysteresis.
          // Recomputed every 8 envelope samples (they move slowly).
          sinceThr = 0;
          const mid = Math.max(floor * ON2, floor + (peak - floor) * 0.5);
          thrOn = mid * 1.15;
          thrOff = mid * 0.85;
        }
        const want = on ? env > thrOff : env > thrOn;
        run += 1;
        if (want !== on) {
          pend += 1;
          if (pend >= debounce) {
            envelopeEdge(want, run - pend, atMs + (i - pend * ENVELOPE_DECIMATION + 1) * msPer, hi, fRun);
            on = want;
            if (on) {
              hi = false;
              fPend = 0;
              fRun = 0;
              warm = 2;
              disc = 0;
            }
            run = pend;
            pend = 0;
            sinceThr = 8;
          }
        } else pend = 0;
        if (!on && marks.length > 0 && run * envUs > GAP_MIN_US && run * envUs > GAP_FACTOR * maxMark) endOok(Math.round(run * envUs));
      }
      Object.assign(st, { env, floor, peak, thrOn, thrOff, acc, accN, sinceThr, warmUp, on, pend, run, pI, pQ, disc, warm, fLo, fHi, centre, hi, fPend, fRun });
    },
  };
}
