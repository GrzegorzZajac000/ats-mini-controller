// App code (not a port).
// The 121.5 / 243 MHz homing signal as the audio an AM receiver gives, for the
// tests. From ETSI EN
// 300 152 V1.2.1 §8.2.4 / §8.2.5.4: amplitude
// modulation by a swept audio tone, sweeping downward from at most 1 600 Hz
// to a lowest frequency above 300 Hz (total range at least 700 Hz), 2 to 4
// sweeps a second, modulation duty cycle 33 to 55 %. AIM 6-2 calls it a
// "distinctive downward swept audio tone". The record has no source for the
// modulation depth on the audio level, so the amplitude is a parameter.
// Imports nothing.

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

/** The EN 300 152 limits the defaults sit inside. */
export const ELT_LIMITS = Object.freeze({ highMaxHz: 1600, lowMinHz: 300, rangeMinHz: 700, rateMinHz: 2, rateMaxHz: 4, dutyMin: 0.33, dutyMax: 0.55 });

/**
 * `seconds` of audio at `rateHz`.
 * - hiHz / loHz: the sweep's ends; sweepRateHz: sweeps a second; duty: the share of each period that carries the tone
 *   (the sweep occupies it, the rest is carrier only: silence at the audio).
 * - direction: 'down' (high to low, the real one) or 'up' (a wrong-way control).
 * - activeFromS / activeToS: the signal is present only between them (an episode in a quiet record).
 * - snrDb: the tone's power (while on) over white noise power in `snrBandHz` of audio; null for no noise.
 * Returns { samples, rateHz, truth: { periods: [{ startS, endS }], hiHz, loHz, sweepRateHz, duty, direction } }.
 */
export function eltSweep({
  seconds = 10, rateHz = 48_000, hiHz = 1500, loHz = 450, sweepRateHz = 3, duty = 0.45, direction = 'down',
  activeFromS = 0, activeToS = Infinity, amp = 0.3, snrDb = 10, snrBandHz = 3000, seed = 1,
} = {}) {
  const n = Math.round(seconds * rateHz);
  const out = new Float32Array(n);
  const period = 1 / sweepRateHz;
  const on = duty * period;
  const u = rng(seed);
  let phase = u() * 2 * Math.PI;
  const periods = [];
  for (let i = 0; i < n; i++) {
    const t = i / rateHz;
    if (t < activeFromS || t >= activeToS) continue;
    const local = (t - activeFromS) % period;
    if (local >= on) continue;
    const x = local / on;
    const f = direction === 'down' ? hiHz - (hiHz - loHz) * x : loHz + (hiHz - loHz) * x;
    phase += (2 * Math.PI * f) / rateHz;
    out[i] = amp * Math.sin(phase);
  }
  for (let t = activeFromS; t < Math.min(seconds, activeToS) - 1e-9; t += period) periods.push({ startS: t, endS: Math.min(t + on, seconds) });
  if (snrDb !== null) {
    const sigma = Math.sqrt(((amp * amp) / 2 / 10 ** (snrDb / 10)) * (rateHz / 2 / snrBandHz));
    const g = rng(seed ^ 0x9e3779b9);
    for (let i = 0; i < n; i++) out[i] += sigma * Math.sqrt(-2 * Math.log(1 - g())) * Math.cos(2 * Math.PI * g());
  }
  return { samples: out, rateHz, truth: { periods, hiHz, loHz, sweepRateHz, duty, direction, activeFromS, activeToS } };
}
