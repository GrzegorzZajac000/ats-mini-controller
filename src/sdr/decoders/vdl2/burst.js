// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// The D8PSK Gray map, the burst (reserved symbol, TL, header FEC,
// data, pad), the rows and the interleaver, and descrambling:
// the symbols after the unique word → the TL-bit AVLC stream.
import { RS_K, createScrambler, decodeHeader, headerParity, rsDecode } from './fec.js';

/** Table 6-1 inverted: n → X Y Z (X sent first). */
export const GRAY_BITS = Object.freeze([
  [0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1], [1, 0, 0],
]);
/** Table 6-1: X Y Z (as a 3-bit value, X the most significant) → n. */
export const GRAY_N = Object.freeze((() => {
  const out = new Array(8);
  GRAY_BITS.forEach(([x, y, z], n) => { out[(x << 2) | (y << 1) | z] = n; });
  return out;
})());

/**
 * The unique word as written, each triplet read X Y Z (one
 * place to swap the reading if a real capture never correlates).
 */
export const UW_TRIPLETS = Object.freeze('000 010 011 110 000 001 101 110 001 100 011 111 101 111 100 010'.split(' '));
export const UW_READ_XYZ = true;
/** Its phase changes n (0 3 2 4 0 1 6 4 1 7 2 5 6 5 7 3). */
export const UW_N = Object.freeze(UW_TRIPLETS.map(t => {
  const s = UW_READ_XYZ ? t : [...t].reverse().join('');
  return GRAY_N[parseInt(s, 2)];
}));

export const HEADER_BITS = 25;
export const ROW_BITS = RS_K * 8; // 1992
export const MAX_TL = 131_071;

/** The checks sent for a block of n real octets. */
export const checksSent = n => (n <= 2 ? 0 : n <= 30 ? 2 : n <= 67 ? 4 : 6);

/** The rows for TL bits: `[{ n, checks }]`, the octets on air N and the symbols after the UW. */
export function layout(tl) {
  const c = Math.ceil(tl / ROW_BITS);
  const rows = [];
  let octets = 0;
  for (let i = 0; i < c; i++) {
    const n = i < c - 1 ? RS_K : Math.ceil((tl - ROW_BITS * (c - 1)) / 8);
    const checks = checksSent(n);
    rows.push({ n, checks });
    octets += n + checks;
  }
  return { rows, octets, symbols: Math.ceil((HEADER_BITS + 8 * octets) / 3) };
}

/** The receiver side of the interleaver: on-air octets → rows → RS → the TL data bits. */
export function deinterleave(tl, onAir, counts) {
  const { rows } = layout(tl);
  const cws = rows.map(() => new Uint8Array(255));
  let at = 0;
  for (let j = 0; j < 255; j++) {
    rows.forEach((row, i) => {
      if (j < row.n || (j >= RS_K && j - RS_K < row.checks)) cws[i][j] = onAir[at++] ?? 0;
    });
  }
  const bits = new Uint8Array(tl);
  let k = 0;
  rows.forEach((row, i) => {
    if (row.checks > 0) {
      const erasures = [];
      for (let m = row.checks; m < 6; m++) erasures.push(RS_K + m);
      const r = rsDecode(cws[i], row.n, erasures);
      if (r < 0) counts.rsFail += 1;
      else counts.rsFixed += r;
    }
    for (let j = 0; j < row.n && k < tl; j++) for (let b = 7; b >= 0 && k < tl; b--) bits[k++] = (cws[i][j] >> b) & 1;
  });
  return bits;
}

/** The 25 header bits a transmitter sends for TL. */
function headerWord(tl) {
  const v = [0, 0, 0];
  for (let i = 0; i < 17; i++) v.push((tl >> i) & 1);
  const p = headerParity(v);
  for (let r = 4; r >= 0; r--) v.push((p >> r) & 1);
  return v;
}

/**
 * A header that needed a correction (or had none that fits)
 * is not trusted, because a double error is corrected into a wrong TL. The
 * burst then runs until its power fades, and TL is chosen among the values
 * whose burst length matches the symbols seen (−3 … +1), by the smallest
 * Hamming distance from the received header, at most HEADER_MAX_DISTANCE.
 */
export const HEADER_MAX_DISTANCE = 3;

export function tlFromLength(header, symbols) {
  const n0 = Math.max(1, Math.floor((3 * symbols - 25) / 8));
  let best = null;
  for (let tl = Math.max(1, Math.floor(8 * (n0 - 12) * 0.97)); tl <= 8 * (n0 + 2) && tl <= MAX_TL; tl++) {
    const sym = layout(tl).symbols;
    if (sym < symbols - 3 || sym > symbols + 1) continue;
    const w = headerWord(tl);
    let d = 0;
    for (let i = 0; i < HEADER_BITS; i++) d += w[i] !== header[i] ? 1 : 0;
    const off = Math.abs(sym - symbols);
    if (d <= HEADER_MAX_DISTANCE && (!best || d < best.d || (d === best.d && off < best.off))) best = { tl, d, off };
  }
  return best?.tl ?? 0;
}

/**
 * Takes the symbols after the unique word one by one (`push(n)` with n
 * already in the burst's sense) and answers 0 (more), 1 (done: `bits()`
 * holds the TL bits) or -1 (abort). In length mode (C2-a) `fade(symbols)`
 * ends the burst when its power is gone.
 */
export function createBurstAssembler(counts) {
  const pn = createScrambler();
  let raw = [];
  let tl = 0;
  let need = 0;
  let pushed = 0;
  let byLength = false;
  let out = null;
  const maxSymbols = layout(MAX_TL).symbols;

  function finish() {
    const { octets: count } = layout(tl);
    const octets = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      let v = 0;
      for (let b = 0; b < 8; b++) v = (v << 1) | (raw[HEADER_BITS + 8 * i + b] ?? 0);
      octets[i] = v;
    }
    out = deinterleave(tl, octets, counts);
    return 1;
  }

  return {
    get tl() { return tl; },
    get lengthMode() { return byLength; },
    push(n) {
      pushed += 1;
      for (const b of GRAY_BITS[n & 7]) raw.push(b ^ pn.next());
      if (!tl && !byLength && raw.length >= HEADER_BITS) {
        const h = decodeHeader(raw);
        if (h && !h.corrected) {
          tl = h.tl;
          need = layout(tl).symbols;
        } else byLength = true;
      }
      if (byLength) return pushed > maxSymbols ? -1 : 0;
      if (tl && pushed >= need) return finish();
      return 0;
    },
    /** The burst's power is gone; `symbols` is the count before the fade. */
    fade(symbols) {
      if (!byLength) return -1;
      tl = tlFromLength(raw.slice(0, HEADER_BITS), symbols);
      if (!tl) {
        counts.headerFail += 1;
        return -1;
      }
      return finish();
    },
    bits: () => out,
    reset() {
      pn.reset();
      raw = [];
      tl = 0;
      need = 0;
      pushed = 0;
      byLength = false;
      out = null;
    },
  };
}
