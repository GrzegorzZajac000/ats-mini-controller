// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// The message layer: source coding and unpacking,
// the K = 32 convolutional code and interleave, the sync
// merge, and sequential decoding with the Fano algorithm (the
// algorithm as in Lin and Costello, "Error Control Coding", ch. 13).
import {
  WSPR_CODED_BITS, WSPR_INFO_BITS, WSPR_M1_RANGE, WSPR_MAX_N, WSPR_ORDER, WSPR_POLY, WSPR_SYMBOLS, WSPR_SYNC,
} from './constants.js';

const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ ';
/** A spec choice: only powers ending in 0, 3 or 7 dBm are accepted. */
const POWER_ENDS = new Set([0, 3, 7]);

const charValue = c => ALNUM.indexOf(c);
const isDigit = v => v >= 0 && v <= 9;
const isLetterOrSpace = v => v >= 10 && v <= 36;

/** The callsign's six values, or null when it is not a type-1 callsign. */
function callValues(call) {
  let s = String(call ?? '').toUpperCase().trim();
  if (s.length < 3 || /[^0-9A-Z]/.test(s)) return null;
  if (!/[0-9]/.test(s[2])) s = ` ${s}`;
  if (s.length > 6) return null;
  const v = [...s.padEnd(6, ' ')].map(charValue);
  if (v[1] === 36 || !isDigit(v[2]) || v[0] < 0 || v[1] < 0) return null;
  if (!v.slice(3).every(isLetterOrSpace)) return null;
  return v;
}

/** The 50 information bits (MSB first), or null. */
export function packMessage(call, grid, dBm) {
  const v = callValues(call);
  const g = String(grid ?? '').toUpperCase();
  if (!v || !/^[A-R]{2}[0-9]{2}$/.test(g) || !Number.isInteger(dBm) || dBm < 0 || dBm > 60) return null;
  let n = v[0];
  n = n * 36 + v[1];
  n = n * 10 + v[2];
  for (let k = 3; k < 6; k++) n = 27 * n + (v[k] - 10);
  const [l1, l2] = [g.charCodeAt(0) - 65, g.charCodeAt(1) - 65];
  const [l3, l4] = [g.charCodeAt(2) - 48, g.charCodeAt(3) - 48];
  const m = ((179 - 10 * l1 - l3) * 180 + 10 * l2 + l4) * 128 + dBm + 64;
  const bits = new Uint8Array(WSPR_INFO_BITS);
  for (let k = 0; k < 28; k++) bits[k] = Math.floor(n / 2 ** (27 - k)) % 2;
  for (let k = 0; k < 22; k++) bits[28 + k] = (m >>> (21 - k)) & 1;
  return bits;
}

/** The message of 50 information bits, or null when it fails a type-1 rule. */
export function unpackMessage(bits) {
  let n = 0;
  for (let k = 0; k < 28; k++) n = n * 2 + bits[k];
  let m = 0;
  for (let k = 0; k < 22; k++) m = m * 2 + bits[28 + k];
  if (n > WSPR_MAX_N) return null;
  const dBm = (m % 128) - 64;
  const m1 = Math.floor(m / 128);
  if (dBm < 0 || dBm > 60 || !POWER_ENDS.has(dBm % 10)) return null;
  if (m1 < WSPR_M1_RANGE[0] || m1 > WSPR_M1_RANGE[1]) return null;
  const a = 179 - Math.floor(m1 / 180);
  const r = m1 % 180;
  const [l1, l3, l2, l4] = [Math.floor(a / 10), a % 10, Math.floor(r / 10), r % 10];
  if (l1 > 17 || l2 > 17) return null;
  const grid = `${String.fromCharCode(65 + l1, 65 + l2)}${l3}${l4}`;
  const v = new Array(6);
  for (let k = 5; k >= 3; k--) {
    v[k] = (n % 27) + 10;
    n = Math.floor(n / 27);
  }
  v[2] = n % 10;
  n = Math.floor(n / 10);
  v[1] = n % 36;
  v[0] = Math.floor(n / 36);
  if (v[0] > 36 || v[1] === 36 || !isDigit(v[2])) return null;
  const call = v.map(x => ALNUM[x]).join('').trim();
  // A space inside the callsign (between letters) is not a callsign.
  if (call.includes(' ') || call.length < 3) return null;
  return { call, grid, dBm };
}

const parity = x => {
  x ^= x >>> 16;
  x ^= x >>> 8;
  x ^= x >>> 4;
  x ^= x >>> 2;
  x ^= x >>> 1;
  return x & 1;
};

/** 162 code bits from the 50 information bits (31 zero tail bits added). */
export function convEncode(info) {
  const out = new Uint8Array(WSPR_SYMBOLS);
  let reg = 0;
  for (let i = 0; i < WSPR_CODED_BITS; i++) {
    reg = ((reg << 1) | (i < WSPR_INFO_BITS ? info[i] : 0)) >>> 0;
    out[2 * i] = parity(reg & WSPR_POLY[0]);
    out[2 * i + 1] = parity(reg & WSPR_POLY[1]);
  }
  return out;
}

/** The 162 channel symbols (0–3) of a message's information bits. */
export function channelSymbols(info) {
  const code = convEncode(info);
  const sym = new Uint8Array(WSPR_SYMBOLS);
  for (let p = 0; p < WSPR_SYMBOLS; p++) sym[WSPR_ORDER[p]] = WSPR_SYNC[WSPR_ORDER[p]] + 2 * code[p];
  return sym;
}

/** The Fano threshold step and the node-visit cap per decode. */
export const FANO_DELTA = 3;
export const FANO_MAX_STEPS = 81 * 3_000;

/**
 * Sequential decoding. `metric` holds, for code bit k (code order),
 * metric[2k] = its Fano metric if the bit is 0 and metric[2k + 1] if 1 (the
 * rate bias already subtracted). Returns the 50 information bits, or null
 * when the step cap runs out.
 * @param {Float32Array|Float64Array} metric 324 values
 */
export function fanoDecode(metric, { delta = FANO_DELTA, maxSteps = FANO_MAX_STEPS } = {}) {
  const L = WSPR_CODED_BITS;
  const regAt = new Uint32Array(L + 1); // the register at node i (after its i bits)
  const pathM = new Float64Array(L + 1);
  const bestBit = new Uint8Array(L);
  const tried = new Uint8Array(L); // 0: the best branch is being tried, 1: the second
  const branchM = new Float64Array(2 * L);
  const branch = (i, b) => {
    const reg = ((regAt[i] << 1) | b) >>> 0;
    return metric[4 * i + parity(reg & WSPR_POLY[0])] + metric[4 * i + 2 + parity(reg & WSPR_POLY[1])];
  };
  const expand = i => {
    if (i >= WSPR_INFO_BITS) {
      branchM[2 * i] = branch(i, 0);
      branchM[2 * i + 1] = -Infinity;
      bestBit[i] = 0;
    } else {
      const m0 = branch(i, 0);
      const m1 = branch(i, 1);
      const best = m1 > m0 ? 1 : 0;
      bestBit[i] = best;
      branchM[2 * i] = best ? m1 : m0;
      branchM[2 * i + 1] = best ? m0 : m1;
    }
    tried[i] = 0;
  };
  let i = 0;
  let T = 0;
  expand(0);
  for (let step = 0; step < maxSteps; step++) {
    const mf = pathM[i] + branchM[2 * i + tried[i]];
    if (mf >= T) {
      // Move forward.
      const b = tried[i] ? 1 - bestBit[i] : bestBit[i];
      regAt[i + 1] = ((regAt[i] << 1) | b) >>> 0;
      pathM[i + 1] = mf;
      const firstVisit = pathM[i] < T + delta;
      i += 1;
      if (i === L) {
        const out = new Uint8Array(WSPR_INFO_BITS);
        for (let k = 0; k < WSPR_INFO_BITS; k++) out[k] = (regAt[k + 1]) & 1;
        return out;
      }
      if (firstVisit) while (mf >= T + delta) T += delta;
      expand(i);
      continue;
    }
    // Look back.
    for (;;) {
      if (i === 0 || pathM[i - 1] < T) {
        T -= delta;
        tried[i] = 0;
        break;
      }
      i -= 1;
      if (tried[i] === 0 && branchM[2 * i + 1] > -Infinity) {
        tried[i] = 1;
        break;
      }
    }
  }
  return null;
}
