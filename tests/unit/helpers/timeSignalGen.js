// App code (not a port).
// Time-signal IQ for the tests, from the broadcasters' own descriptions: one
// symbol list per minute, then per-second amplitude shapes at 2 kS/s. Imports
// nothing from src/.
export const RATE = 2_000;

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

const parts = ms => {
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear() % 100, month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(),
    weekday: d.getUTCDay(), dayOfYear: Math.floor((ms - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000) + 1,
  };
};
const put = (bits, value, pairs) => {
  let rest = value;
  for (const [at, weight] of pairs) if (rest >= weight) { bits[at] = 1; rest -= weight; }
};
const tensUnits = v => (Math.floor(v / 10) << 4) | (v % 10);
const putBcd = (bits, value, seconds) => {
  // seconds: low bit first
  const packed = tensUnits(value);
  seconds.forEach((s, i) => { if ((packed >> i) & 1) bits[s] = 1; });
};
const parity = (bits, from, to) => {
  let sum = 0;
  for (let i = from; i <= to; i++) sum += bits[i];
  return sum % 2;
};

/** Minute `ms` (UTC), as DCF77 sends it one minute before, CET. */
export function dcfMinute(ms) {
  const p = parts(ms + 3_600_000);
  const bits = new Array(59).fill(0);
  bits[18] = 1; // Z2: winter time
  bits[20] = 1;
  putBcd(bits, p.minute, [21, 22, 23, 24, 25, 26, 27]);
  bits[28] = parity(bits, 21, 27);
  putBcd(bits, p.hour, [29, 30, 31, 32, 33, 34]);
  bits[35] = parity(bits, 29, 34);
  putBcd(bits, p.day, [36, 37, 38, 39, 40, 41]);
  [1, 2, 3, 4, 5, 6, 0].forEach((d, i) => { if (d === p.weekday) { const iso = i + 1; [42, 43, 44].forEach((s, k) => { if ((iso >> k) & 1) bits[s] = 1; }); } });
  putBcd(bits, p.month, [45, 46, 47, 48, 49]);
  putBcd(bits, p.year, [50, 51, 52, 53, 54, 55, 56, 57]);
  bits[58] = parity(bits, 36, 57);
  return bits;
}

/** A and B bits of the minute before `ms` (UTC), in winter (UTC = UK time). */
export function msfMinute(ms) {
  const p = parts(ms);
  const a = new Array(60).fill(0);
  const b = new Array(60).fill(0);
  put(a, p.year, [[17, 80], [18, 40], [19, 20], [20, 10], [21, 8], [22, 4], [23, 2], [24, 1]]);
  put(a, p.month, [[25, 10], [26, 8], [27, 4], [28, 2], [29, 1]]);
  put(a, p.day, [[30, 20], [31, 10], [32, 8], [33, 4], [34, 2], [35, 1]]);
  put(a, p.weekday, [[36, 4], [37, 2], [38, 1]]);
  put(a, p.hour, [[39, 20], [40, 10], [41, 8], [42, 4], [43, 2], [44, 1]]);
  put(a, p.minute, [[45, 40], [46, 20], [47, 10], [48, 8], [49, 4], [50, 2], [51, 1]]);
  for (let s = 53; s <= 58; s++) a[s] = 1;
  const oddOver = (from, to) => 1 - parity(a, from, to);
  b[54] = oddOver(17, 24);
  b[55] = oddOver(25, 35);
  b[56] = oddOver(36, 38);
  b[57] = oddOver(39, 51);
  return { a, b };
}

const P = 'P';
export function wwvbMinute(ms) {
  const p = parts(ms);
  const bits = new Array(60).fill(0);
  [0, 9, 19, 29, 39, 49, 59].forEach(s => { bits[s] = P; });
  put(bits, p.minute, [[1, 40], [2, 20], [3, 10], [5, 8], [6, 4], [7, 2], [8, 1]]);
  put(bits, p.hour, [[12, 20], [13, 10], [15, 8], [16, 4], [17, 2], [18, 1]]);
  put(bits, p.dayOfYear, [[22, 200], [23, 100], [25, 80], [26, 40], [27, 20], [28, 10], [30, 8], [31, 4], [32, 2], [33, 1]]);
  put(bits, p.year, [[45, 80], [46, 40], [47, 20], [48, 10], [50, 8], [51, 4], [52, 2], [53, 1]]);
  return bits;
}

export function jjyMinute(ms) {
  const p = parts(ms + 9 * 3_600_000);
  const bits = new Array(60).fill(0);
  [0, 9, 19, 29, 39, 49, 59].forEach(s => { bits[s] = P; });
  put(bits, p.minute, [[1, 40], [2, 20], [3, 10], [5, 8], [6, 4], [7, 2], [8, 1]]);
  put(bits, p.hour, [[12, 20], [13, 10], [15, 8], [16, 4], [17, 2], [18, 1]]);
  put(bits, p.dayOfYear, [[22, 200], [23, 100], [25, 80], [26, 40], [27, 20], [28, 10], [30, 8], [31, 4], [32, 2], [33, 1]]);
  bits[36] = [12, 13, 15, 16, 17, 18].reduce((sum, s) => sum + bits[s], 0) % 2;
  bits[37] = [1, 2, 3, 5, 6, 7, 8].reduce((sum, s) => sum + bits[s], 0) % 2;
  put(bits, p.year, [[41, 80], [42, 40], [43, 20], [44, 10], [45, 8], [46, 4], [47, 2], [48, 1]]);
  return bits;
}

export function wwvMinute(ms) {
  const p = parts(ms);
  const bits = new Array(60).fill(0);
  [9, 19, 29, 39, 49, 59].forEach(s => { bits[s] = P; });
  bits[0] = 'none';
  [[4, 1], [5, 2], [6, 4], [7, 8]].forEach(([s, w]) => { if ((p.year % 10) & w) bits[s] = 1; });
  [[51, 1], [52, 2], [53, 4], [54, 8]].forEach(([s, w]) => { if (Math.floor(p.year / 10) & w) bits[s] = 1; });
  putBcd(bits, p.minute, [10, 11, 12, 13, 15, 16, 17]);
  putBcd(bits, p.hour, [20, 21, 22, 23, 25, 26]);
  const units = p.dayOfYear % 10;
  const tens = Math.floor(p.dayOfYear / 10) % 10;
  const hundreds = Math.floor(p.dayOfYear / 100);
  [[30, 1], [31, 2], [32, 4], [33, 8]].forEach(([s, w]) => { if (units & w) bits[s] = 1; });
  [[35, 1], [36, 2], [37, 4], [38, 8]].forEach(([s, w]) => { if (tens & w) bits[s] = 1; });
  [[40, 1], [41, 2]].forEach(([s, w]) => { if (hundreds & w) bits[s] = 1; });
  return bits;
}

/** Amplitude at `ms` into a second carrying `sym`: format → (sym, ms) → level. */
export const SHAPES = Object.freeze({
  dcf77: (sym, ms) => (sym !== 'none' && ms < (sym === 1 ? 200 : 100) ? 0.2 : 1),
  msf: (sym, ms) => {
    if (sym === 'M') return ms < 500 ? 0.02 : 1;
    if (ms < 100) return 0.02;
    if (ms < 200) return sym.a ? 0.02 : 1;
    if (ms < 300) return sym.b ? 0.02 : 1;
    return 1;
  },
  wwvb: (sym, ms) => (ms < (sym === P ? 800 : sym === 1 ? 500 : 200) ? 0.15 : 1),
  jjy: (sym, ms) => (ms < (sym === P ? 200 : sym === 1 ? 500 : 800) ? 1 : 0.1),
});

/** IQ of `minutes` (each a list of 60 symbols) with an offset start and noise; `offsetMs` is where seconds fall. */
export function buildIq({ minutes, shape, wwv = false, offsetMs = 370, noise = 0.02, seed = 1, secondsBefore = 0 }) {
  const random = rng(seed);
  const seconds = minutes.flat();
  const total = Math.round(((secondsBefore + seconds.length) * RATE));
  const I = new Float32Array(total);
  const Q = new Float32Array(total);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  for (let n = 0; n < total; n++) {
    const t = (n * 1000) / RATE + offsetMs;
    const sec = Math.floor(t / 1000) - secondsBefore;
    const ms = t % 1000;
    const sym = seconds[sec];
    let amp = 1;
    if (sym !== undefined) {
      if (wwv) {
        const end = sym === P ? 800 : sym === 1 ? 500 : 200;
        const on = sym !== 'none' && ms >= 30 && ms < end;
        amp = 1 + (on ? 0.5 : 0) * Math.sin((2 * Math.PI * 100 * t) / 1000);
      } else {
        amp = shape(sym, ms);
      }
    }
    I[n] = amp + noise * gauss();
    Q[n] = noise * gauss();
  }
  return { I, Q };
}

const bitsOfByte = (b, n = 8) => Array.from({ length: n }, (_, i) => (b >> (n - 1 - i)) & 1);

/** The 112 bits of an e-CzasPL frame (GUM "struktura ramki"): check bytes all zero. */
export function eczasFrame({ utcMs, zoneH = 1 }) {
  const slots = (utcMs - Date.UTC(2000, 0, 1)) / 3000;
  const data = [];
  for (let k = 29; k >= 0; k--) data.push(Math.floor(slots / 2 ** k) % 2);
  data.push(zoneH & 1, (zoneH >> 1) & 1, 0, 0, 0, 0, 0);
  const scrambler = 0x0A47554D2B;
  const scrambled = data.map((b, i) => b ^ (Math.floor(scrambler / 2 ** (36 - i)) % 2));
  return [...bitsOfByte(0x68), ...bitsOfByte(0x0c), ...bitsOfByte(0x55), ...bitsOfByte(0x55), ...bitsOfByte(0x60), ...bitsOfByte(0b101, 3), ...scrambled, ...new Array(32).fill(0)];
}

/** A 225 kHz carrier at 2 kS/s, AM-modulated programme, frames starting on seconds `at` (s). `carrierHz` is the residual offset. */
export function eczasIq({ seconds, frames, carrierHz = 0.4, noise = 0.03, seed = 2 }) {
  const random = rng(seed);
  const total = seconds * RATE;
  const I = new Float32Array(total);
  const Q = new Float32Array(total);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const SLEW = 4;
  const target = new Float32Array(total);
  for (const { at, bits } of frames) {
    const start = at * RATE;
    bits.forEach((bit, k) => {
      if (bit) return;
      for (let s = 0; s < 40; s++) if (start + k * 40 + s < total) target[start + k * 40 + s] = -Math.PI / 4;
    });
  }
  let phase = 0;
  for (let n = 0; n < total; n++) {
    phase += (target[n] - phase) / SLEW;
    const amp = 1 + 0.3 * Math.sin((2 * Math.PI * 311 * n) / RATE);
    const a = phase + (2 * Math.PI * carrierHz * n) / RATE;
    I[n] = amp * Math.cos(a) + noise * gauss();
    Q[n] = amp * Math.sin(a) + noise * gauss();
  }
  return { I, Q };
}
