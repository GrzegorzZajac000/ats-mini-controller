// Ported from dbdexter-dev/meteor_decode (MIT licence) jpeg/huffman.c, jpeg/huffman.h, jpeg/jpeg.c, jpeg/jpeg.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript over flat typed arrays (a block is 64 values at an offset); the bit reader (utils.c, not ported) is own and reads zeros past the end of the data; C's 16- and 32-bit wrap-around is kept with Int16Array stores and `| 0`; the "last quality" static is dropped (a zero quality is refused before decoding).
//
// LRPT's JPEG-like MCUs: Huffman-coded 8×8 blocks with the T.81
// luminance tables, the DC predictor from 0 at every packet, dequantised by
// the packet's quality factor and inverse-DCT'd in Q14 fixed point.

const EOB = 0x00;

const DC_PREFIX_SIZE = [2, 3, 3, 3, 3, 3, 4, 5, 6, 7, 8, 9];
const AC_TABLE_SIZE = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
const AC_TABLE = new Uint8Array([
  1, 2,
  3,
  0, 4, 17,
  5, 18, 33,
  49, 65,
  6, 19, 81, 97,
  7, 34, 113,
  20, 50, 129, 145, 161,
  8, 35, 66, 177, 193,
  21, 82, 209, 240,
  36, 51, 98, 114,
  130,
  9, 10, 22, 23, 24, 25, 26, 37, 38, 39, 40, 41, 42, 52, 53, 54, 55, 56, 57,
  58, 67, 68, 69, 70, 71, 72, 73, 74, 83, 84, 85, 86, 87, 88, 89, 90, 99, 100,
  101, 102, 103, 104, 105, 106, 115, 116, 117, 118, 119, 120, 121, 122, 131,
  132, 133, 134, 135, 136, 137, 138, 146, 147, 148, 149, 150, 151, 152, 153,
  154, 162, 163, 164, 165, 166, 167, 168, 169, 170, 178, 179, 180, 181, 182,
  183, 184, 185, 186, 194, 195, 196, 197, 198, 199, 200, 201, 202, 210, 211,
  212, 213, 214, 215, 216, 217, 218, 225, 226, 227, 228, 229, 230, 231, 232,
  233, 234, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250,
]);

const POW2 = Array.from({ length: 41 }, (_, k) => 2 ** k);

/**
 * `n` (0…32) bits from `bytes` at byte `at`, bit `bit` (MSB first; bit + n ≤ 40),
 * as an unsigned number; zeros past `end`.
 */
function readBits(bytes, at, bit, n, end) {
  if (n <= 0) return 0;
  let v = 0;
  for (let i = 0; i < 5; i++) v = v * 256 + (at + i < end ? bytes[at + i] : 0);
  return Math.floor(v / POW2[40 - bit - n]) % POW2[n];
}

function dcCategory(codeword) {
  if (codeword >> 14 === 0) return 0;
  if (codeword >> 13 < 7) return (codeword >> 13) - 1;
  if (codeword >> 12 < 0xf) return 6;
  if (codeword >> 11 < 0x1f) return 7;
  if (codeword >> 10 < 0x3f) return 8;
  if (codeword >> 9 < 0x7f) return 9;
  if (codeword >> 8 < 0xff) return 10;
  if (codeword >> 7 < 0x1ff) return 11;
  return -1;
}

/**
 * Huffman-decodes `count` blocks from `src` (at byte `from`, at most `maxlen`
 * bytes) into `dst` (Int16Array, block i at i·64, coefficients in zig-zag
 * order). Returns 0, as the port does, also when it stops early on bad data.
 */
export function huffmanDecode(dst, src, from, count, maxlen) {
  const end = Math.min(src.length, from + Math.max(0, maxlen));
  let at = from;
  let bitIdx = 0;
  let bytecount = 0;
  let dcCoeff = 0;
  for (let i = 0; i < count; i++) {
    const base = i * 64;
    const dcInfo = readBits(src, at, bitIdx, 32, end);
    const cat = dcCategory(Math.floor(dcInfo / 65536));
    if (cat < 0) return 0;
    const prefix = DC_PREFIX_SIZE[cat];
    if (cat) {
      const sign = Math.floor(dcInfo / 2 ** (31 - prefix)) & 1;
      const extra = Math.floor(dcInfo / 2 ** (31 - prefix - cat + 1)) & ((1 << (cat - 1)) - 1);
      dcCoeff += extra + (sign ? 1 << (cat - 1) : 1 - (1 << cat));
    }
    dst[base] = dcCoeff;
    bitIdx += prefix + cat;
    at += bitIdx >> 3;
    bytecount += bitIdx >> 3;
    bitIdx &= 7;
    // Corrupted data that codes run 0 / size 1 over and over must not run past the packet.
    if (bytecount >= maxlen) break;

    for (let r = 1; r < 64; r++) {
      const acBuf = readBits(src, at, bitIdx, 32, end);
      let first = 0;
      let idx = 0;
      let acInfo = 0;
      let j = 2;
      for (; j < AC_TABLE_SIZE.length; j++) {
        acInfo = Math.floor(acBuf / 2 ** (32 - j));
        const d = acInfo - first;
        if (d >= 0 && d < AC_TABLE_SIZE[j]) {
          acInfo = AC_TABLE[idx + d];
          break;
        }
        first = (first + AC_TABLE_SIZE[j]) * 2;
        idx += AC_TABLE_SIZE[j];
      }
      bitIdx += j;

      if (acInfo === EOB) {
        for (; r < 64; r++) dst[base + r] = 0;
      } else {
        let run = (acInfo >> 4) & 0x0f;
        const acCat = acInfo & 0x0f;
        const sign = readBits(src, at, bitIdx, 1, end);
        const extra = readBits(src, at, bitIdx + 1, acCat - 1, end);
        const coeff = acCat > 0 ? extra + (sign ? 1 << (acCat - 1) : 1 - (1 << acCat)) : 0;
        for (; run > 0 && r < 63; run--, r++) dst[base + r] = 0;
        dst[base + r] = coeff;
        bitIdx += acCat;
      }
      at += bitIdx >> 3;
      bytecount += bitIdx >> 3;
      bitIdx &= 7;
      if (bytecount >= maxlen) break;
    }
    if (bytecount >= maxlen) break;
  }
  return 0;
}

const Q_SHIFT = 14;
const Q_1SQRT2 = 0x2d41;

/** Standard 50 % quality JPEG luminance table (the port's _quant), natural order. */
const QUANT = new Uint8Array([
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]);

/** Zig-zag index → natural index (the port's _zigzag_lut). */
const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

const s16 = v => (v << 16) >> 16;
/** Cosine table, Q14 (the port's _cos_lut), [u][i]. */
const COS = [
  [0x4000, 0x3ec5, 0x3b21, 0x3537, 0x2d41, 0x238e, 0x187e, 0x0c7c],
  [0x4000, 0x3537, 0x187e, 0xf384, 0xd2bf, 0xc13b, 0xc4df, 0xdc72],
  [0x4000, 0x238e, 0xe782, 0xc13b, 0xd2bf, 0x0c7c, 0x3b21, 0x3537],
  [0x4000, 0x0c7c, 0xc4df, 0xdc72, 0x2d41, 0x3537, 0xe782, 0xc13b],
  [0x4000, 0xf384, 0xc4df, 0x238e, 0x2d41, 0xcac9, 0xe782, 0x3ec5],
  [0x4000, 0xdc72, 0xe782, 0x3ec5, 0xd2bf, 0xf384, 0x3b21, 0xcac9],
  [0x4000, 0xcac9, 0x187e, 0x0c7c, 0xd2bf, 0x3ec5, 0xc4df, 0x238e],
  [0x4000, 0xc13b, 0x3b21, 0xcac9, 0x2d41, 0xdc72, 0x187e, 0xf384],
].map(row => row.map(s16));

// qmul(alpha_i, cos[u][i]) for every (i, u): AC[i·8 + u].
const AC = new Int16Array(64);
for (let i = 0; i < 8; i++) {
  const alpha = i ? 0x4000 : Q_1SQRT2;
  for (let u = 0; u < 8; u++) AC[i * 8 + u] = s16((alpha * COS[u][i]) >> Q_SHIFT);
}

function quantization(quality, k) {
  const ratio = quality < 50 ? Math.trunc(5000 / quality) : 200 - 2 * quality;
  return Math.max(1, Math.trunc((Math.trunc((QUANT[k] * ratio) / 50) + 1) / 2));
}

// The table for the last quality factor (packets of a pass share one).
const qtab = new Int32Array(64);
let qtabFor = -1;

const block = new Int16Array(64);
const work = new Int32Array(64);
const row = new Int32Array(8);

/**
 * One block: `src` (Int16Array, zig-zag order at `srcAt`) unzigzagged,
 * dequantised by quality `q` (> 0) and inverse-DCT'd into `dst` (8×8 grey,
 * row stride `stride`, at `dstAt`).
 */
export function jpegDecode(dst, dstAt, stride, src, srcAt, q) {
  for (let k = 0; k < 64; k++) block[ZIGZAG[k]] = src[srcAt + k];
  if (q !== qtabFor) {
    for (let k = 0; k < 64; k++) qtab[k] = quantization(q, k);
    qtabFor = q;
  }
  for (let k = 0; k < 64; k++) block[k] = block[k] * qtab[k];
  // IDCT, columns: work[j][u] = Σ_i qmul(α_i, cos[u][i]) · src[j][i].
  work.fill(0);
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      const s = block[j * 8 + i];
      for (let u = 0; u < 8; u++) work[j * 8 + u] = (work[j * 8 + u] + AC[i * 8 + u] * s) | 0;
    }
  }
  // IDCT, rows, then −512…512 → 0…255.
  for (let j = 0; j < 8; j++) {
    row.fill(0);
    for (let i = 0; i < 8; i++) {
      const w = work[i * 8 + j];
      for (let v = 0; v < 8; v++) row[v] = (row[v] + Math.floor((w * AC[i * 8 + v]) / 16384)) | 0;
    }
    for (let i = 0; i < 8; i++) {
      const p = (Math.trunc(row[i] / 4) >> Q_SHIFT) + 128;
      dst[dstAt + i * stride + j] = p < 0 ? 0 : p > 255 ? 255 : p;
    }
  }
}
