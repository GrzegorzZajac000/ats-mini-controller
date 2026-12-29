// App code (not a port).
// Hand-built LRPT image MCUs: 8×8 grey blocks written bit by
// bit from ITU-T T.81's baseline sequential syntax (F.1.2: DC difference
// categories, AC run/size symbols, EOB, ZRL; F.1.2.1.1 / F.1.2.2.1 value
// bits) and the Annex K example tables (K.1 luminance quantisation, K.3
// luminance DC, K.5 luminance AC), Huffman codes generated as Annex C.
// Imports nothing (an independent reading; never src/sdr/decoders/**).
//
// LRPT facts used here that are unverified (no source yet):
//   - 14 MCUs per image packet (MCUS_PER_PACKET);
//   - the quantisation rule: Q = clamp(floor((K1[k] · s + 50) / 100), 1, 255)
//     with s = QF < 50 ? floor(5000 / QF) : 200 − 2·QF (the IJG scaling of
//     Table K.1 by a quality factor QF carried in the packet; QUANT_RULE);
//   - the DC predictor starts at 0 at every packet (T.81 resets it at a
//     restart; LRPT packets are treated as one restart interval each);
//   - no 0xFF byte stuffing inside a packet (STUFFING = false), the last byte
//     padded with 1 bits (T.81 F.1.2.3).
//
// Bit layout of one block (T.81 F.1.2, MSB first, no markers):
//   [DC code: HUFFSIZE(cat) bits of HUFFCODE(cat)] [cat bits: diff, or diff − 1 when negative, low cat bits]
//   then for k = 1 … 63 in zig-zag order, each non-zero AC coefficient after r zeros:
//     while r > 15: [ZRL 0xF0 code, 11 bits 11111111001]  r −= 16
//     [code of RS = r·16 + size] [size value bits]
//   and when the last non-zero coefficient is before k = 63: [EOB 0x00 code, 4 bits 1010]
// Blocks follow one another with no padding; the packet's last byte is padded with 1s.

export const MCUS_PER_PACKET = 14; // unverified
export const STUFFING = false; // unverified (no 0xFF00 stuffing)
export const QUANT_RULE = 'IJG scaling of T.81 Table K.1 by QF'; // unverified

/** T.81 Table K.1, luminance quantisation, natural (row-major) order. */
export const K1_LUMINANCE = Object.freeze([
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
]);

/** T.81 Figure A.6: zig-zag index k → natural index. */
export const ZIGZAG = Object.freeze([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

/** T.81 Table K.3 (luminance DC): BITS (codes of length 1 … 16) and HUFFVAL. */
export const DC_BITS = Object.freeze([0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
export const DC_VALS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

/** T.81 Table K.5 (luminance AC): BITS and HUFFVAL (162 symbols). */
export const AC_BITS = Object.freeze([0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d]);
export const AC_VALS = Object.freeze([
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
]);

/** T.81 Annex C (Figures C.1–C.3): symbol → { code, size }. */
export function huffmanCodes(bits, vals) {
  const table = new Map();
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) table.set(vals[k++], { code: code++, size: len });
    code <<= 1;
  }
  return table;
}

const DC_CODES = huffmanCodes(DC_BITS, DC_VALS);
const AC_CODES = huffmanCodes(AC_BITS, AC_VALS);

/** The quantisation table (natural order) for a quality factor 1 … 100 (QUANT_RULE, unverified). */
export function quantTable(qf) {
  const q = Math.min(100, Math.max(1, Math.round(qf)));
  const s = q < 50 ? Math.floor(5000 / q) : 200 - 2 * q;
  return K1_LUMINANCE.map(v => Math.min(255, Math.max(1, Math.floor((v * s + 50) / 100))));
}

/** The size category of a value (T.81 Table F.1 / F.2). */
export function category(v) {
  let a = Math.abs(v);
  let s = 0;
  while (a > 0) {
    s++;
    a >>= 1;
  }
  return s;
}

function bitWriter() {
  const out = [];
  let acc = 0;
  let n = 0;
  return {
    put(value, size) {
      for (let i = size - 1; i >= 0; i--) {
        acc = (acc << 1) | ((value >> i) & 1);
        if (++n === 8) {
          out.push(acc);
          if (STUFFING && acc === 0xff) out.push(0);
          acc = 0;
          n = 0;
        }
      }
    },
    bytes() {
      if (n > 0) this.put((1 << (8 - n)) - 1, 8 - n); // pad with 1 bits (F.1.2.3)
      return Uint8Array.from(out);
    },
  };
}

function putValue(w, v, size) {
  if (size === 0) return;
  w.put(v < 0 ? v - 1 + (1 << size) : v, size);
}

/**
 * Entropy-codes blocks of QUANTISED coefficients (each 64 values, natural
 * order; DC at index 0) as one packet's MCU data. The DC predictor starts
 * at 0. Returns the bytes.
 */
export function encodeMcus(blocks) {
  const w = bitWriter();
  let prev = 0;
  for (const block of blocks) {
    const diff = block[0] - prev;
    prev = block[0];
    const dc = category(diff);
    const dcCode = DC_CODES.get(dc);
    if (!dcCode) throw new RangeError(`DC difference ${diff} out of range`);
    w.put(dcCode.code, dcCode.size);
    putValue(w, diff, dc);
    let run = 0;
    let last = 0;
    for (let k = 63; k >= 1; k--) {
      if (block[ZIGZAG[k]] !== 0) {
        last = k;
        break;
      }
    }
    for (let k = 1; k <= last; k++) {
      const v = block[ZIGZAG[k]];
      if (v === 0) {
        run++;
        continue;
      }
      while (run > 15) {
        const zrl = AC_CODES.get(0xf0);
        w.put(zrl.code, zrl.size);
        run -= 16;
      }
      const size = category(v);
      const code = AC_CODES.get(run * 16 + size);
      if (!code) throw new RangeError(`AC value ${v} out of range`);
      w.put(code.code, code.size);
      putValue(w, v, size);
      run = 0;
    }
    if (last < 63) {
      const eob = AC_CODES.get(0x00);
      w.put(eob.code, eob.size);
    }
  }
  return w.bytes();
}

const IDCT_C = (() => {
  // C[x][u] = c(u)/2 · cos((2x+1)uπ/16), c(0) = 1/√2 (T.81 A.3.3).
  const c = new Float64Array(64);
  for (let x = 0; x < 8; x++) {
    for (let u = 0; u < 8; u++) c[x * 8 + u] = (u === 0 ? Math.SQRT1_2 : 1) / 2 * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
  return c;
})();

/** One block's reference pixels: dequantise, the T.81 A.3.3 IDCT, +128, round, clamp. */
export function blockPixels(block, qt) {
  const out = new Uint8Array(64);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let s = 0;
      for (let v = 0; v < 8; v++) {
        for (let u = 0; u < 8; u++) {
          const coef = block[v * 8 + u];
          if (coef !== 0) s += IDCT_C[x * 8 + u] * IDCT_C[y * 8 + v] * coef * qt[v * 8 + u];
        }
      }
      out[y * 8 + x] = Math.min(255, Math.max(0, Math.round(s + 128)));
    }
  }
  return out;
}

/** The reference pixels of a row of blocks: 8 lines × (8 · blocks.length) px, row-major. */
export function referencePixels(blocks, qf) {
  const qt = quantTable(qf);
  const width = blocks.length * 8;
  const out = new Uint8Array(width * 8);
  blocks.forEach((block, b) => {
    const px = blockPixels(block, qt);
    for (let y = 0; y < 8; y++) out.set(px.subarray(y * 8, y * 8 + 8), y * width + b * 8);
  });
  return out;
}

function packet(blocks, qf) {
  return { blocks, qf, bytes: encodeMcus(blocks), pixels: referencePixels(blocks, qf), width: blocks.length * 8 };
}

/**
 * The DC-only gradient: `count` blocks whose quantised DC goes from `from`
 * by `step` (no AC). → { blocks, qf, bytes, pixels (8 × 8·count), width }.
 */
export function mcuDcGradient({ qf = 80, from = -40, step = 6, count = MCUS_PER_PACKET } = {}) {
  const blocks = [];
  for (let i = 0; i < count; i++) {
    const b = new Int16Array(64);
    b[0] = from + i * step;
    blocks.push(b);
  }
  return packet(blocks, qf);
}

/**
 * The AC pattern: every block has DC `dc` and the coefficient at zig-zag
 * index `index` (1 … 63) set to `value` (sign alternating block to block),
 * plus `extra` more zig-zag indices with `value / 2` (rounded). With index > 16
 * the run of zeros exercises ZRL. → as mcuDcGradient.
 */
export function mcuAcPattern({ qf = 80, dc = 0, index = 1, value = 6, extra = [], count = MCUS_PER_PACKET } = {}) {
  const blocks = [];
  for (let i = 0; i < count; i++) {
    const b = new Int16Array(64);
    b[0] = dc;
    const sign = i % 2 === 0 ? 1 : -1;
    b[ZIGZAG[index]] = sign * value;
    for (const k of extra) b[ZIGZAG[k]] = sign * Math.round(value / 2);
    blocks.push(b);
  }
  return packet(blocks, qf);
}
