// A synthetic RDS broadcast for the decoder tests, from IEC 62106 facts:
// offset words, the 0x5B9 generator, differential + biphase coding, a
// 57 kHz suppressed carrier at 1187.5 bit/s. Written apart from
// src/sdr/rds/ (the decoder must not be checked against its own encoder).
// Every generator is phase-continuous across next() calls: time is the
// absolute sample index, so neither the carrier nor the bit clock restarts
// per block (a restart adds spectral junk of the test's own).
const OFFSET = { A: 0x0fc, B: 0x198, C: 0x168, Cp: 0x350, D: 0x1b4 };
const POLY = 0x5b9; // x^10 + x^8 + x^7 + x^5 + x^4 + x^3 + 1
const BIT_RATE = 1187.5;

export function rdsBlock(data, offset) {
  let reg = (data & 0xffff) << 10;
  for (let i = 25; i >= 10; i--) if ((reg >> i) & 1) reg ^= POLY << (i - 10);
  return ((data & 0xffff) << 10) | ((reg & 0x3ff) ^ OFFSET[offset]);
}

/** The 104 bits of a group, MSB first. */
export function groupBits(words, { versionB = false } = {}) {
  const offsets = ['A', 'B', versionB ? 'Cp' : 'C', 'D'];
  const bits = [];
  words.forEach((word, i) => {
    const block = rdsBlock(word, offsets[i]);
    for (let b = 25; b >= 0; b--) bits.push((block >> b) & 1);
  });
  return bits;
}

const blockB = ({ type, tp, pty }, low5) =>
  ((type & 0xf) << 12) | ((tp ? 1 : 0) << 10) | ((pty & 0x1f) << 5) | (low5 & 0x1f);
const chars = (text, at, n) => Array.from({ length: n }, (_, k) => (text.charCodeAt(at + k) || 0x20) & 0xff);

export function group0A(st, segment) {
  const low = ((st.ta ? 1 : 0) << 4) | ((st.ms ? 1 : 0) << 3) | (((st.di >> (3 - segment)) & 1) << 2) | segment;
  const [af1, af2] = st.afPairs[segment] ?? [205, 205];
  const [c1, c2] = chars(st.ps, segment * 2, 2);
  return groupBits([st.pi, blockB({ type: 0, tp: st.tp, pty: st.pty }, low), (af1 << 8) | af2, (c1 << 8) | c2]);
}

export function group2A(st, segment) {
  const [c1, c2, c3, c4] = chars(`${st.rt}\r`, segment * 4, 4);
  return groupBits([st.pi, blockB({ type: 2, tp: st.tp, pty: st.pty }, ((st.ab ?? 0) << 4) | segment), (c1 << 8) | c2, (c3 << 8) | c4]);
}

export function group4A(st, date) {
  const mjd = Math.floor(date.getTime() / 86_400_000) + 40_587;
  const hour = date.getUTCHours();
  const b = blockB({ type: 4, tp: st.tp, pty: st.pty }, (mjd >> 15) & 0x3);
  return groupBits([st.pi, b, ((mjd & 0x7fff) << 1) | (hour >> 4), ((hour & 0xf) << 12) | (date.getUTCMinutes() << 6)]);
}

export function group1A(st, ecc) {
  return groupBits([st.pi, blockB({ type: 1, tp: st.tp, pty: st.pty }, 0), ecc & 0xff, 0]); // variant 0
}

export function group14A(st, piOn) {
  return groupBits([st.pi, blockB({ type: 14, tp: st.tp, pty: st.pty }, 0), 0, piOn & 0xffff]);
}

export const STATION = Object.freeze({
  pi: 0x3201, pty: 10, tp: true, ta: false, ms: true, di: 0b1001, ps: 'RADIO 98',
  rt: 'Now playing: The Artist',
  afPairs: [[227, 104], [118, 136], [205, 205], [205, 205]], // three AFs: 97.9, 99.3, 101.1 MHz
});

/** One cycle: PS × 4, RT × 6, CT, ECC E2, EON × 2 (14 groups, about 1.2 s). */
export function stationBits(st = STATION, date = new Date('2026-10-14T12:43:00Z')) {
  const bits = [];
  for (let s = 0; s < 4; s++) bits.push(...group0A(st, s));
  for (let s = 0; s < 6; s++) bits.push(...group2A(st, s));
  bits.push(...group4A(st, date), ...group1A(st, 0xe2), ...group14A(st, 0x3202), ...group14A(st, 0x3203));
  return bits;
}

/** The subcarrier (+ optional 19 kHz pilot, 1 kHz mono tone, noise), looping over `bits`. */
export function rdsComposite(bits, { rate, level = 0.1, pilot = 0, tone = 0, noise = 0, carrierOffsetHz = 0, seed = 1 }) {
  let n = 0;
  let bitIndex = -1;
  let diff = 0; // the differential encoder never resets, so the loop seam is seamless
  let rng = seed >>> 0;
  const uniform = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
  return {
    next(count) {
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++, n++) {
        const t = n / rate;
        const k = Math.floor(t * BIT_RATE);
        while (bitIndex < k) { bitIndex++; diff ^= bits[bitIndex % bits.length]; }
        const secondHalf = Math.floor(t * BIT_RATE * 2) % 2 === 1;
        let x = level * (diff ? 1 : -1) * (secondHalf ? -1 : 1) * Math.cos(2 * Math.PI * (57_000 + carrierOffsetHz) * t);
        if (pilot) x += pilot * Math.cos(2 * Math.PI * 19_000 * t);
        if (tone) x += tone * Math.sin(2 * Math.PI * 1_000 * t);
        if (noise) x += noise * 2 * (uniform() + uniform() + uniform() - 1.5);
        out[i] = x;
      }
      return out;
    },
  };
}

/** FM: composite (peak 1 = full deviation) → I/Q at the same rate; the phase runs on across calls. */
export function fmModulator({ rate, deviationHz = 75_000, offsetHz = 0 }) {
  let phase = 0;
  return {
    next(composite) {
      const I = new Float32Array(composite.length);
      const Q = new Float32Array(composite.length);
      for (let i = 0; i < composite.length; i++) {
        phase += (2 * Math.PI * (offsetHz + deviationHz * composite[i])) / rate;
        phase -= 2 * Math.PI * Math.round(phase / (2 * Math.PI));
        I[i] = 0.5 * Math.cos(phase);
        Q[i] = 0.5 * Math.sin(phase);
      }
      return { I, Q };
    },
  };
}
