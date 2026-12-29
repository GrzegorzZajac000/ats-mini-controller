// App code (not a port).
// Follows: J. Miller G3RUH, "9600 Baud Packet Radio Modem Design" (TAPR 7th
// Computer Networking Conference, 1988) and the G3RUH 9600 baud modem manual
// (Issue 3.7, 1996) §2: a 17-stage scrambler with taps for 1 + X^12 + X^17,
// the unscrambler uses the same taps; direct FSK at +-3 kHz peak; receive
// filter of about 6 kHz; a digital PLL for the bit clock.
// The front end of the `packet9600` decoder:
// a polar discriminator on the 48 kS/s IQ, a 2nd-order low-pass at
// 5.5 kHz (the matched filter's stand-in), a DC tracker for the carrier
// offset and its Doppler, and a digital PLL that decides one bit every
// 1/9600 s from the zero crossings. No allocation after creation.

const BAUD = 9600;
const TWO_PI = 2 * Math.PI;
const CUTOFF_HZ = 5500;
// The DC (carrier offset) tracker follows the mean of the filtered
// discriminator with a time constant of this many bits, after a fast start
// (a cumulative mean) whenever a carrier appears.
const DC_BITS = 64;
const DC_FLOOR_N = 1;
// A carrier appears when the short power average (0.5 ms) is this many times
// the slow one (20 ms rising, 2 ms falling).
const CARRIER_STEP = 4;
const FAST_MS = 0.5;
const SLOW_UP_MS = 20;
const SLOW_DOWN_MS = 2;
const RETRIGGER_MS = 4;
const DPLL_GAIN = 0.3;

/**
 * The G3RUH descriptor: a self-synchronising descrambler,
 * out[n] = in[n] xor in[n-12] xor in[n-17]. Give it one bit at a time. It
 * is right after 17 bits whatever its state was; inverting the input
 * inverts the output (three taps).
 */
export function createDescrambler() {
  // The last 17 input bits; bit 0 is the newest.
  let h = 0;
  return bit => {
    const b = bit ? 1 : 0;
    const out = b ^ ((h >>> 11) & 1) ^ ((h >>> 16) & 1);
    h = ((h << 1) | b) & 0x1ffff;
    return out;
  };
}

/**
 * createG3ruh({ rateHz, onLevel }) → { process(I, Q), reset(), rateHz }
 * onLevel(bit) gets one recovered air bit (its polarity is whatever the
 * receiver's tone sense gives; NRZI after descrambling does not care).
 */
export function createG3ruh({ rateHz = 48_000, onLevel } = {}) {
  const rate = rateHz;
  const inc = BAUD / rate;
  const scale = rate / TWO_PI;
  // Biquad low-pass (Butterworth, Q = 1/sqrt(2)).
  const w0 = (TWO_PI * Math.min(CUTOFF_HZ, rate * 0.45)) / rate;
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = (1 - Math.cos(w0)) / 2 / a0;
  const b1 = (1 - Math.cos(w0)) / a0;
  const b2 = b0;
  const a1 = (-2 * Math.cos(w0)) / a0;
  const a2 = (1 - alpha) / a0;
  const fastK = 1 / Math.max(1, (FAST_MS / 1000) * rate);
  const upK = 1 / ((SLOW_UP_MS / 1000) * rate);
  const downK = 1 / ((SLOW_DOWN_MS / 1000) * rate);
  const dcK = 1 / (DC_BITS * (rate / BAUD));
  const retrigger = Math.round((RETRIGGER_MS / 1000) * rate);

  let pI = 0;
  let pQ = 0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  let dc = 0;
  let dcN = 0;
  let pf = 0;
  let ps = 0;
  let since = 0;
  let prevY = 0;
  let ph = 0;
  let decided = false;

  function reset() {
    pI = 0; pQ = 0; x1 = 0; x2 = 0; y1 = 0; y2 = 0; dc = 0; dcN = 0; pf = 0; ps = 0; since = 0; prevY = 0; ph = 0; decided = false;
  }

  return {
    rateHz: rate,
    reset,
    process(I, Q) {
      const n = Math.min(I.length, Q.length);
      for (let i = 0; i < n; i++) {
        const re = I[i];
        const im = Q[i];
        // Polar discriminator: the angle of z[n] * conj(z[n-1]).
        const d = Math.atan2(im * pI - re * pQ, re * pI + im * pQ) * scale;
        const p = re * re + im * im;
        pI = re;
        pQ = im;
        // Carrier step: restart the DC mean.
        pf += fastK * (p - pf);
        ps += (p > ps ? upK : downK) * (p - ps);
        since += 1;
        if (since > retrigger && pf > CARRIER_STEP * ps) {
          dcN = 0;
          since = 0;
        }
        // Low-pass.
        const y = b0 * d + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1;
        x1 = d;
        y2 = y1;
        y1 = y;
        // DC: a cumulative mean, then an exponential one.
        dcN += 1;
        dc += Math.max(1 / (dcN + DC_FLOOR_N), dcK) * (y - dc);
        const v = y - dc;
        // Digital PLL: edges at phase 0, decisions at 0.5.
        const before = ph;
        ph += inc;
        if ((prevY < 0) !== (v < 0)) {
          const frac = prevY / (prevY - v); // where in (n-1, n] the zero crossing lies
          let e = before + frac * inc;
          e -= Math.floor(e + 0.5);
          ph -= DPLL_GAIN * e;
        }
        if (!decided && ph >= 0.5) {
          decided = true;
          const t = (0.5 - before) / inc;
          const at = prevY + Math.max(0, Math.min(1, t)) * (v - prevY);
          onLevel?.(at > 0 ? 1 : 0);
        }
        if (ph >= 1) {
          ph -= 1;
          decided = false;
        }
        prevY = v;
      }
    },
  };
}
