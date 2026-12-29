// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
// The receiver of the clean-room specification: the AM envelope of the channel's
// complex baseband, a 300 Hz one-pole high-pass, a 5 ms RMS AGC, a down-mix
// by 1800 Hz, a low-pass, the one-bit differential phase d[n] =
// Im(b[n]·conj(b[n − one bit])), a DPLL at 2400 bit/s sampling d half a bit
// from its zero crossings, and the tone rule (2400 Hz = the same bit, 1200 Hz
// = a change, from a 1). The low-pass (the specification allows "a short FIR") is two
// running sums, one of rate/3000 samples (a null on the 1200 Hz tone's
// image at −3000 Hz) and one of a bit (rate/2400; the 2400 Hz tone's image
// at −4200 Hz falls ~30 dB down): ±600 Hz passes at −1.5 dB.

export const ACARS_BAUD = 2400;
const MIX_HZ = 1800;
const HP_HZ = 300;
const AGC_S = 0.005;
// The loop gains of the DPLL.
const PHASE_GAIN = 1 / 8;
const FREQ_GAIN = 1 / 256;
const FREQ_LIMIT = 0.005;
// The pre-key is one steady tone, so d has no crossing to time
// on; after a run of SNAP_RUN "same" decisions the next crossing (the bit
// sync's first change) sets the phase outright and clears the frequency term.
const SNAP_RUN = 16;

/**
 * @param {{ rateHz: number, onBit: (bit: number, change: number) => void }} options
 * onBit gets each decoded bit and whether its tone was 1200 Hz (a change).
 */
export function createMskDemod({ rateHz, onBit }) {
  const rate = rateHz;
  const sps = rate / ACARS_BAUD;
  const lag = Math.max(1, Math.round(sps));
  const l1 = Math.max(1, Math.round(rate / 3000));
  const l2 = lag;
  const hpA = 1 - Math.exp((-2 * Math.PI * HP_HZ) / rate);
  const agcA = 1 - Math.exp(-1 / (AGC_S * rate));
  const rotC = Math.cos((-2 * Math.PI * MIX_HZ) / rate);
  const rotS = Math.sin((-2 * Math.PI * MIX_HZ) / rate);
  const step0 = 1 / sps;

  // Delay lines: the two running sums and the one-bit lag.
  const r1 = new Float64Array(2 * l1);
  const r2 = new Float64Array(2 * l2);
  const rd = new Float64Array(2 * lag);
  let s = {};

  function reset() {
    r1.fill(0);
    r2.fill(0);
    rd.fill(0);
    s = { lp: 0, pw: 1e-6, cr: 1, ci: 0, a1r: 0, a1i: 0, a2r: 0, a2i: 0, i1: 0, i2: 0, id: 0, n: 0, d: 0, p: 0, freq: 0, prev: 1, run: 0, decided: 0 };
  }
  reset();

  function process(I, Q) {
    let { lp, pw, cr, ci, a1r, a1i, a2r, a2i, i1, i2, id, n, d: dPrev, p, freq, prev, run, decided } = s;
    const len = I.length;
    for (let k = 0; k < len; k++) {
      const x = I[k];
      const y = Q[k];
      const env = Math.sqrt(x * x + y * y);
      lp += hpA * (env - lp);
      const hp = env - lp;
      pw += agcA * (hp * hp - pw);
      const a = hp / Math.sqrt(pw > 1e-12 ? pw : 1e-12);
      // Down-mix: a rotating phasor, renormalised now and then.
      const br = a * cr;
      const bi = a * ci;
      const t = cr * rotC - ci * rotS;
      ci = cr * rotS + ci * rotC;
      cr = t;
      if ((++n & 1023) === 0) {
        const m = 1 / Math.sqrt(cr * cr + ci * ci);
        cr *= m;
        ci *= m;
      }
      // Running sum 1.
      a1r += br - r1[i1];
      a1i += bi - r1[i1 + 1];
      r1[i1] = br;
      r1[i1 + 1] = bi;
      i1 += 2;
      if (i1 === r1.length) i1 = 0;
      // Running sum 2.
      a2r += a1r - r2[i2];
      a2i += a1i - r2[i2 + 1];
      r2[i2] = a1r;
      r2[i2 + 1] = a1i;
      i2 += 2;
      if (i2 === r2.length) i2 = 0;
      // One-bit differential phase.
      const or = rd[id];
      const oi = rd[id + 1];
      rd[id] = a2r;
      rd[id + 1] = a2i;
      id += 2;
      if (id === rd.length) id = 0;
      const d = a2i * or - a2r * oi;
      // DPLL: crossings of d sit on bit boundaries (phase 0); decide at 0.5,
      // once a bit (a correction that steps back over 0.5 never decides twice).
      const st = step0 * (1 + freq);
      let pn = p + st;
      if ((d < 0) !== (dPrev < 0) && d !== dPrev) {
        let e = p + (dPrev / (dPrev - d)) * st;
        e -= Math.round(e);
        if (run >= SNAP_RUN) {
          pn -= e;
          freq = 0;
          run = 0;
        } else {
          pn -= e * PHASE_GAIN;
          let f = freq - e * FREQ_GAIN;
          if (f > FREQ_LIMIT) f = FREQ_LIMIT;
          else if (f < -FREQ_LIMIT) f = -FREQ_LIMIT;
          freq = f;
        }
        if (pn < 0) {
          pn += 1;
          decided = 1;
        }
      }
      if (!decided && pn >= 0.5) {
        decided = 1;
        const back = (pn - 0.5) / st;
        const v = back >= 1 ? dPrev : d - back * (d - dPrev);
        const change = v < 0 ? 1 : 0;
        prev ^= change;
        run = change ? 0 : run + 1;
        onBit(prev, change);
      }
      if (pn >= 1) {
        pn -= 1;
        decided = 0;
      }
      p = pn;
      dPrev = d;
    }
    s = { lp, pw, cr, ci, a1r, a1i, a2r, a2i, i1, i2, id, n, d: dPrev, p, freq, prev, run, decided };
  }

  return { process, reset };
}
