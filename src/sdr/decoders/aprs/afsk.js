// App code (not a port).
// Follows: the Bell 202 tones (mark 1200 Hz, space 2200 Hz, 1200 baud) as
// APRS101 §2 and TAPR AX.25 v2.2 use them; textbook non-coherent FSK
// detection and a first-order digital PLL bit clock.
// The AFSK demodulator: quadrature
// correlators at the two tones over one bit (a sliding boxcar, which is the
// difference's low-pass and the matched filter at once), the two energies
// balanced against each other (an FM receiver's de-emphasis tilts 2200 Hz
// several dB under 1200 Hz), and a DPLL that samples the decision half a
// bit after each zero crossing it expects. No allocation after creation.

const DPLL_GAIN = 0.3;
// How fast each tone's "on" energy is learnt: about 16 bits.
const BALANCE_BITS = 16;
// The largest twist the balance corrects (as a gain share, ≈ ±12 dB).
const BALANCE_MIN = 0.2;
const BALANCE_MAX = 0.8;

/**
 * createAfskDemod({ rateHz, baud, markHz, spaceHz, onLevel }) →
 *   { process(samples), reset(), rateHz }
 * onLevel(level) gets one line level a recovered bit (1 = mark), for an
 * NRZI-decoding HDLC receiver.
 */
export function createAfskDemod({ rateHz = 48_000, baud = 1200, markHz = 1200, spaceHz = 2200, onLevel } = {}) {
  const n = Math.max(4, Math.round(rateHz / baud));
  // Four rings of products: mark cos/sin, space cos/sin.
  const ring = new Float64Array(4 * n);
  const inc = baud / rateHz;
  const wm = (2 * Math.PI * markHz) / rateHz;
  const ws = (2 * Math.PI * spaceHz) / rateHz;
  const rmc = Math.cos(wm);
  const rms = Math.sin(wm);
  const rsc = Math.cos(ws);
  const rss = Math.sin(ws);
  const k = 1 / (BALANCE_BITS * n);
  let mc, ms, sc, ss, smc, sms, ssc, sss, idx, renorm, aM, aS, gm, gs, phase, last, sinceGain;

  function reset() {
    ring.fill(0);
    mc = 1; ms = 0; sc = 1; ss = 0;
    smc = 0; sms = 0; ssc = 0; sss = 0;
    idx = 0;
    renorm = 0;
    aM = 0; aS = 0;
    gm = 0.5; gs = 0.5;
    phase = 0;
    last = false;
    sinceGain = 0;
  }
  reset();

  function process(x) {
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const a = v * mc;
      const b = v * ms;
      const c = v * sc;
      const d = v * ss;
      const j = idx * 4;
      smc += a - ring[j];
      sms += b - ring[j + 1];
      ssc += c - ring[j + 2];
      sss += d - ring[j + 3];
      ring[j] = a;
      ring[j + 1] = b;
      ring[j + 2] = c;
      ring[j + 3] = d;
      if (++idx === n) idx = 0;
      // The oscillators turn by a rotation (no trig per sample).
      const mc2 = mc * rmc - ms * rms;
      ms = ms * rmc + mc * rms;
      mc = mc2;
      const sc2 = sc * rsc - ss * rss;
      ss = ss * rsc + sc * rss;
      sc = sc2;
      if (++renorm === 1024) {
        renorm = 0;
        const fm = 1 / Math.sqrt(mc * mc + ms * ms);
        mc *= fm; ms *= fm;
        const fs = 1 / Math.sqrt(sc * sc + ss * ss);
        sc *= fs; ss *= fs;
      }
      const pm = smc * smc + sms * sms;
      const ps = ssc * ssc + sss * sss;
      // Each tone's level while it is the louder one.
      if (pm > ps) aM += (pm - aM) * k;
      else aS += (ps - aS) * k;
      if (++sinceGain === n) {
        sinceGain = 0;
        const um = Math.sqrt(aM);
        const us = Math.sqrt(aS);
        const sum = um + us;
        gm = sum > 0 ? Math.min(BALANCE_MAX, Math.max(BALANCE_MIN, us / sum)) : 0.5;
        gs = 1 - gm;
      }
      // sign(√pm·gm − √ps·gs), squared to keep the root out.
      const mark = pm * gm * gm > ps * gs * gs;
      phase += inc;
      if (mark !== last) {
        last = mark;
        phase -= DPLL_GAIN * (phase - 0.5);
      }
      if (phase >= 1) {
        phase -= 1;
        onLevel(mark ? 1 : 0);
      }
    }
  }

  return { process, reset, rateHz };
}
