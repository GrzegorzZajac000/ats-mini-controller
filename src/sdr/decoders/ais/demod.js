// App code (not a port).
// Follows: ITU-R M.1371-5 Annex 2 (channels 87B / 88B at 161.975 and
// 162.025 MHz, GMSK BT 0.4 at 9600 bit/s, NRZI); textbook DSP (windowed-sinc
// low-pass, a polar FM discriminator, a zero-crossing DPLL for bit timing).
// The AIS front end: IQ centred on
// 162.000 MHz is mixed to −25 kHz (A) and +25 kHz (B) in one rotator,
// low-passed and decimated to about 48 kS/s, FM-discriminated, smoothed over
// three samples and sliced at mid-bit by a DPLL that pulls its phase toward
// each zero crossing. The sliced line levels go to `onLevel(channel, level)`.

export const CHANNEL_OFFSET_HZ = 25_000;
export const AIS_BAUD = 9600;
const CUTOFF_HZ = 6500;
const TAPS = 33;
const DPLL_GAIN = 0.2;
// The stick's frequency error is a DC offset on the discriminator. The
// slicer learns it decision-directed: the median of the 1 decisions and the
// median of the 0 decisions at mid-bit, their midpoint is the eye's centre.
// Only while a carrier stands GATE over the noise floor, so noise between
// bursts leaves it alone; it carries over to the next burst.
const EYE_STEP = 0.01;
const EYE_START = 0.6;
const GATE = 8; // 9 dB

/** A Hamming-windowed sinc low-pass, unity gain at DC. */
function lowPass(rateHz, cutoffHz, taps) {
  const h = new Float32Array(taps);
  const mid = (taps - 1) / 2;
  const fc = cutoffHz / rateHz;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    h[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

/** One channel after the filter: discriminator, smoothing, eye centre, DPLL slicer. */
function createSlicer(outRate, emit) {
  const step = AIS_BAUD / outRate;
  let pI = 0;
  let pQ = 0;
  let d1 = 0;
  let d2 = 0;
  let prev = 0;
  let phase = 0;
  let floor = -1;
  let power = 0;
  let hi = EYE_START;
  let lo = -EYE_START;
  return {
    push(i, q) {
      const d = Math.atan2(q * pI - i * pQ, i * pI + q * pQ);
      pI = i;
      pQ = q;
      // Power over about 16 samples; the floor follows its minimum down at
      // once and creeps up over about a second (AIS bursts leave gaps).
      power += (i * i + q * q - power) / 16;
      if (floor < 0 || power < floor) floor = power;
      else floor += (power - floor) * 2e-5;
      const p = power;
      const centre = (hi + lo) / 2;
      const v = d + d1 + d2 - centre;
      d2 = d1;
      d1 = d;
      const next = phase + step;
      if (phase < 0.5 && next >= 0.5) {
        const x = prev + ((0.5 - phase) / step) * (v - prev);
        const one = x > 0;
        if (p > floor * GATE) {
          // Sign steps (a running median): a burst's ragged edges move it little.
          if (one) hi += x + centre > hi ? EYE_STEP : -EYE_STEP;
          else lo += x + centre > lo ? EYE_STEP : -EYE_STEP;
        }
        emit(one ? 1 : 0);
      }
      if ((prev > 0) !== (v > 0)) {
        const f = prev === v ? 0 : prev / (prev - v);
        let err = phase + f * step;
        err -= Math.round(err);
        phase = next - DPLL_GAIN * err;
      } else {
        phase = next;
      }
      if (phase >= 1) phase -= 1;
      else if (phase < 0) phase += 1;
      prev = v;
    },
    reset() {
      pI = pQ = d1 = d2 = prev = phase = 0;
      floor = -1;
      power = 0;
      hi = EYE_START;
      lo = -EYE_START;
    },
  };
}

/**
 * @param {{ rateHz: number, onLevel: (channel: 0|1, level: 0|1) => void }} options
 * channel 0 is A (161.975 MHz), 1 is B (162.025 MHz).
 */
export function createAisDemod({ rateHz, onLevel }) {
  const decim = Math.max(1, Math.round(rateHz / 48_000));
  const outRate = rateHz / decim;
  const h = lowPass(rateHz, CUTOFF_HZ, TAPS);
  const H = TAPS - 1;
  const w = (2 * Math.PI * CHANNEL_OFFSET_HZ) / rateHz;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  let c = 1;
  let s = 0;
  let aI = new Float32Array(H + 1024);
  let aQ = new Float32Array(H + 1024);
  let bI = new Float32Array(H + 1024);
  let bQ = new Float32Array(H + 1024);
  let skip = 0;
  const sliceA = createSlicer(outRate, lv => onLevel(0, lv));
  const sliceB = createSlicer(outRate, lv => onLevel(1, lv));

  function grow(n) {
    if (aI.length >= H + n) return;
    const size = H + n;
    for (const key of ['aI', 'aQ', 'bI', 'bQ']) {
      const old = { aI, aQ, bI, bQ }[key];
      const next = new Float32Array(size);
      next.set(old.subarray(0, H));
      if (key === 'aI') aI = next;
      else if (key === 'aQ') aQ = next;
      else if (key === 'bI') bI = next;
      else bQ = next;
    }
  }

  return {
    outRate,
    process(I, Q) {
      const n = I.length;
      grow(n);
      for (let k = 0; k < n; k++) {
        const x = I[k];
        const y = Q[k];
        const xc = x * c;
        const ys = y * s;
        const yc = y * c;
        const xs = x * s;
        // A: × e^{+jωn} brings −25 kHz to DC; B: × e^{−jωn} brings +25 kHz.
        aI[H + k] = xc - ys;
        aQ[H + k] = yc + xs;
        bI[H + k] = xc + ys;
        bQ[H + k] = yc - xs;
        const nc = c * cw - s * sw;
        s = s * cw + c * sw;
        c = nc;
      }
      // Keep the rotator on the unit circle.
      const g = 1.5 - 0.5 * (c * c + s * s);
      c *= g;
      s *= g;
      let j = skip;
      for (; j < n; j += decim) {
        let ai = 0;
        let aq = 0;
        let bi = 0;
        let bq = 0;
        for (let t = 0; t <= H; t++) {
          const coef = h[t];
          const m = j + t;
          ai += coef * aI[m];
          aq += coef * aQ[m];
          bi += coef * bI[m];
          bq += coef * bQ[m];
        }
        sliceA.push(ai, aq);
        sliceB.push(bi, bq);
      }
      skip = j - n;
      aI.copyWithin(0, n, n + H);
      aQ.copyWithin(0, n, n + H);
      bI.copyWithin(0, n, n + H);
      bQ.copyWithin(0, n, n + H);
    },
    reset() {
      aI.fill(0);
      aQ.fill(0);
      bI.fill(0);
      bQ.fill(0);
      c = 1;
      s = 0;
      skip = 0;
      sliceA.reset();
      sliceB.reset();
    },
  };
}
