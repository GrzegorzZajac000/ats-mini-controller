// The generic, protocol-free
// FEC library (fec/blockCode.js, bptc.js, crc.js) checked against the
// DMR code parameters of the clean-room specification. Every constant below is copied from
// that specification; none comes from anywhere else.
// The encoders in the tests are written from the equations (polynomial
// division, the spec's matrix layouts), not from the library's tables.
import { describe, expect, it } from 'vitest';
import { createBlockCode } from '@/sdr/decoders/fec/blockCode.js';
import { createBptc } from '@/sdr/decoders/fec/bptc.js';
import { checksumMod, crcBits } from '@/sdr/decoders/fec/crc.js';
import { createRs } from '@/sdr/decoders/fec/rs.js';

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
const popcount = v => { let c = 0; for (let x = v >>> 0; x; x &= x - 1) c++; return c; };
const hexRows = s => Uint32Array.from(s.trim().split(/\s+/).map(h => parseInt(h, 16)));
/** `hex` as bits, first digit's MSB first, exactly `count` bits. */
const bitsOfHex = (hex, count) => {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = (parseInt(hex[i >> 2], 16) >> (3 - (i & 3))) & 1;
  return out;
};
const hexOfBits = bits => {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) {
    let v = 0;
    for (let j = 0; j < 4; j++) v = (v << 1) | (bits[i + j] ?? 0);
    s += v.toString(16).toUpperCase();
  }
  return s;
};
const bitsOfBytes = bytes => Uint8Array.from(bytes.flatMap(b => Array.from({ length: 8 }, (_, i) => (b >> (7 - i)) & 1)));
const asciiBits = text => bitsOfBytes([...text].map(c => c.charCodeAt(0)));
const toBytes = hex => Uint8Array.from(hex.match(/../g).map(h => parseInt(h, 16)));

// Rows (BO-1 hex), dmin, radius and the radius + 1 counts, from the specification.
const CODES = {
  'Golay(20,8)': { n: 20, k: 8, radius: 3, dmin: 8, rows: '803DA 40D99 206CD 10367 08DC6 04A97 0293E 018EB', over: { patterns: 4845, miscorrected: 0, detected: 4845 } },
  'QR(16,7,6)': { n: 16, k: 7, radius: 2, dmin: 6, rows: '804F 411E 21B7 11E2 09C9 04E5 0273', over: { patterns: 560, miscorrected: 0, detected: 560 } },
  'Hamming(17,12,3)': { n: 17, k: 12, radius: 1, dmin: 3, rows: '1001B 0801F 0401D 0201C 0100E 00807 00411 0021A 0010D 00094 0004A 00025', over: { patterns: 136, miscorrected: 69, detected: 67 } },
  'Hamming(15,11,3)': { n: 15, k: 11, radius: 1, dmin: 3, rows: '4009 200D 100F 080E 0407 020A 0105 008B 004C 0026 0013', over: { patterns: 105, miscorrected: 105, detected: 0 } },
  'Hamming(13,9,3)': { n: 13, k: 9, radius: 1, dmin: 3, rows: '100F 080E 0407 020A 0105 008B 004C 0026 0013', over: { patterns: 78, miscorrected: 66, detected: 12 } },
  'Hamming(16,11,4)': { n: 16, k: 11, radius: 1, dmin: 4, rows: '8013 401A 201F 101C 080E 0415 020B 0116 0099 004D 0027', over: { patterns: 120, miscorrected: 0, detected: 120 } },
  'Hamming(7,4,3)': { n: 7, k: 4, radius: 1, dmin: 3, rows: '45 27 16 0B', over: { patterns: 21, miscorrected: 21, detected: 0 } },
};
const build = name => {
  const c = CODES[name];
  return createBlockCode({ n: c.n, k: c.k, generator: hexRows(c.rows), radius: c.radius });
};
/** All error patterns of exactly `w` bits in an n-bit word. */
function* patterns(n, w, from = 0, acc = 0) {
  if (w === 0) { yield acc >>> 0; return; }
  for (let i = from; i <= n - w; i++) yield* patterns(n, w - 1, i + 1, (acc | (1 << i)) >>> 0);
}

describe('blockCode: the DMR codes', () => {
  it.each(Object.keys(CODES))('%s: systematic, minimum distance as the specification counts it, every codeword decodes clean', name => {
    const { n, k, dmin } = CODES[name];
    const code = build(name);
    let min = Infinity;
    for (let data = 0; data < 1 << k; data++) {
      const word = code.encode(data);
      expect(word >>> (n - k)).toBe(data); // codeword = data << (n − k) | parity
      expect(word < 2 ** n).toBe(true);
      if (data) min = Math.min(min, popcount(word));
      const back = code.decode(word);
      expect(back).toMatchObject({ ok: true, data, corrected: 0 });
    }
    expect(min).toBe(dmin);
  });

  it.each(Object.keys(CODES))('%s: corrects every pattern within its radius, on every codeword', name => {
    const { n, k, radius } = CODES[name];
    const code = build(name);
    for (let data = 0; data < 1 << k; data++) {
      const word = code.encode(data);
      for (let w = 1; w <= radius; w++) {
        for (const e of patterns(n, w)) {
          const r = code.decode((word ^ e) >>> 0);
          if (!(r.ok && r.data === data && r.corrected === w && r.word === word)) throw new Error(`${name}: data ${data} error ${e.toString(2)} -> ${JSON.stringify(r)}`);
        }
      }
    }
  });

  it.each(Object.keys(CODES))('%s: radius + 1 patterns are counted as the specification counts them (miscorrected vs detected)', name => {
    const { n, k, radius, over } = CODES[name];
    const code = build(name);
    // Linear code: the counts are the same for every codeword; check two.
    for (const data of [0, (1 << k) - 1, 0x2b % (1 << k)]) {
      const word = code.encode(data);
      let total = 0;
      let miscorrected = 0;
      let detected = 0;
      for (const e of patterns(n, radius + 1)) {
        total++;
        const r = code.decode((word ^ e) >>> 0);
        if (r.ok) {
          // Never the right word: a miscorrection reports corrected bits and a different word.
          expect(r.word).not.toBe(word);
          expect(r.corrected).toBeGreaterThan(0);
          miscorrected++;
        } else {
          detected++;
          expect(r.corrected).toBe(0);
        }
      }
      expect({ patterns: total, miscorrected, detected }).toEqual(over);
    }
  });

  it('Hamming(16,11,4) detects every 2-bit error', () => {
    const code = build('Hamming(16,11,4)');
    for (let data = 0; data < 2048; data += 7) for (const e of patterns(16, 2)) expect(code.decode((code.encode(data) ^ e) >>> 0).ok).toBe(false);
  });

  it('the cyclic codes agree with their generator polynomials (independent of the rows)', () => {
    // (15,11) x^4+x+1, (7,4) x^3+x+1, (17,12) x^5+x^2+1; MSB of the word = highest power.
    const mod = (word, poly, degree) => {
      let r = word;
      for (let i = 31; i >= degree; i--) if ((r >>> i) & 1) r ^= poly << (i - degree);
      return r >>> 0;
    };
    for (const [name, poly, degree] of [['Hamming(15,11,3)', 0b10011, 4], ['Hamming(7,4,3)', 0b1011, 3], ['Hamming(17,12,3)', 0b100101, 5]]) {
      const code = build(name);
      for (let data = 0; data < 1 << CODES[name].k; data++) expect(mod(code.encode(data), poly, degree), name).toBe(0);
    }
    // The (13,9) rows are the last nine rows of the (15,11) code.
    expect(CODES['Hamming(13,9,3)'].rows).toBe(CODES['Hamming(15,11,3)'].rows.split(' ').slice(2).join(' '));
  });

  it('bit-array words and integer words are the same code (index 0 = MSB)', () => {
    const code = build('Golay(20,8)');
    const data = 0xa5;
    const word = code.encode(data);
    const bitsIn = Uint8Array.from({ length: 8 }, (_, i) => (data >> (7 - i)) & 1);
    const wordBits = code.encode(bitsIn);
    expect(wordBits).toBeInstanceOf(Uint8Array);
    expect(wordBits.length).toBe(20);
    expect(Array.from(wordBits, (b, i) => b << (19 - i)).reduce((a, b) => a | b, 0)).toBe(word);
    wordBits[3] ^= 1;
    wordBits[11] ^= 1;
    const r = code.decode(wordBits);
    expect(r.ok).toBe(true);
    expect(r.corrected).toBe(2);
    expect(Array.from(r.data)).toEqual(Array.from(bitsIn));
    expect(Array.from(r.word)).toEqual(Array.from(code.encode(bitsIn)));
  });

  it('worked examples: Slot Type, EMB and TACT', () => {
    const golay = build('Golay(20,8)');
    expect(golay.encode(0x11)).toBe(0x11b8c);
    expect(golay.encode(0x12)).toBe(0x12a59);
    expect(golay.encode(0x13)).toBe(0x132b2);
    const qr = build('QR(16,7,6)');
    // CC 1, PI 0, LCSS 00 / 01 / 10 / 11: data = 0001 0 LCSS
    expect([0, 1, 2, 3].map(l => qr.encode(0b0001000 | l).toString(16))).toEqual(['11e2', '1391', '1507', '1774']);
    expect(build('Hamming(7,4,3)').encode(0b1110).toString(2).padStart(7, '0')).toBe('1110100');
    // The acceptance rules: Slot Type <= 3 corrected bits, EMB <= 2, TACT <= 1 (all inside the radius).
    expect(golay.decode(0x11b8c ^ 0b10100100).corrected).toBe(3);
  });

  it('rejects what is not a systematic code or cannot be corrected up to its radius', () => {
    expect(() => createBlockCode({ n: 7, k: 4, generator: Uint32Array.from([0x45, 0x27, 0x16]), radius: 1 })).toThrow(/rows/i);
    expect(() => createBlockCode({ n: 7, k: 4, generator: Uint32Array.from([0x05, 0x27, 0x16, 0x0b]), radius: 1 })).toThrow(/systematic/i);
    expect(() => createBlockCode({ n: 7, k: 4, generator: hexRows('45 27 16 0B'), radius: 2 })).toThrow(/radius/i); // dmin 3 corrects 1
    expect(() => createBlockCode({ n: 40, k: 4, generator: hexRows('45 27 16 0B'), radius: 1 })).toThrow();
  });
});

// --- BPTC -----------------------------------------------------

const ham1511 = build('Hamming(15,11,3)');
const ham139 = build('Hamming(13,9,3)');
/** Matrix cells (r, c) in message order I(95)…I(0); position p = (181·i) mod 196 for i = 1 + 15r + c. */
function dmr196() {
  const infoCells = [];
  for (let r = 0; r < 9; r++) for (let c = 0; c < 11; c++) if (r > 0 || c > 2) infoCells.push(r * 15 + c);
  const order = new Int16Array(196).fill(-1); // order[p] = cell index, -1 for the reserved extra bit R(3)
  for (let i = 1; i < 196; i++) order[(181 * i) % 196] = i - 1;
  return createBptc({ rows: 13, cols: 15, rowCode: ham1511, colCode: ham139, infoCells, order });
}

describe('bptc: BPTC(196,96) and the other DMR matrices', () => {
  const bptc = dmr196();
  const INFO = bitsOfHex('00000000000912D687F3B7F0', 96);
  const TX = bitsOfHex('028F083403680F981A203F20FD8174813A004405401BB00AE', 196);

  it('the Voice LC Header example encodes bit for bit', () => {
    expect(bptc.infoLength).toBe(96);
    expect(bptc.length).toBe(196);
    const tx = bptc.encode(INFO);
    expect(hexOfBits(tx)).toBe('028F083403680F981A203F20FD8174813A004405401BB00AE');
    const r = bptc.decode(tx);
    expect(r.ok).toBe(true);
    expect(r.corrected).toBe(0);
    expect(hexOfBits(r.info)).toBe('00000000000912D687F3B7F0');
  });

  it('places I(95) at position 136 and I(0) at 191, R(3) at 0', () => {
    for (const [index, p] of [[0, 136], [95, 191]]) {
      const info = new Uint8Array(96);
      info[index] = 1;
      const tx = bptc.encode(info);
      expect(tx[p]).toBe(1);
    }
    expect(bptc.encode(new Uint8Array(96))[0]).toBe(0);
  });

  it('restores every 1- and 2-error pattern of the 195 cells (exhaustive) and 3-error samples', () => {
    const cellPositions = [];
    for (let p = 0; p < 196; p++) if (bptc.cellOf(p) >= 0) cellPositions.push(p);
    expect(cellPositions.length).toBe(195);
    const check = flips => {
      const rx = Uint8Array.from(TX);
      for (const p of flips) rx[p] ^= 1;
      const r = bptc.decode(rx);
      if (!(r.ok && hexOfBits(r.info) === '00000000000912D687F3B7F0')) throw new Error(`positions ${flips}: ${JSON.stringify({ ok: r.ok })}`);
      expect(r.corrected).toBeGreaterThanOrEqual(flips.length);
    };
    for (const a of cellPositions) check([a]);
    for (let i = 0; i < cellPositions.length; i++) for (let j = i + 1; j < cellPositions.length; j++) check([cellPositions[i], cellPositions[j]]);
    const rand = rng(84);
    for (let t = 0; t < 4000; t++) {
      const set = new Set();
      while (set.size < 3) set.add(cellPositions[Math.floor(rand() * 195)]);
      check([...set]);
    }
  }, 60_000); // about 23 000 decodes: slow on a busy machine, nothing here measures time

  it('beyond that it may return ok with a wrong word, which is why a CRC/RS must follow (reported)', () => {
    const rand = rng(1984);
    const cells = Array.from({ length: 196 }, (_, p) => p).filter(p => bptc.cellOf(p) >= 0);
    const stat = {};
    for (const errors of [4, 5]) {
      let restored = 0;
      let wrong = 0;
      for (let t = 0; t < 5000; t++) {
        const rx = Uint8Array.from(TX);
        const set = new Set();
        while (set.size < errors) set.add(cells[Math.floor(rand() * cells.length)]);
        for (const p of set) rx[p] ^= 1;
        const r = bptc.decode(rx);
        if (r.ok && hexOfBits(r.info) === '00000000000912D687F3B7F0') restored++;
        else if (r.ok) wrong++;
      }
      stat[errors] = { restored, wrong };
      expect(restored).toBeGreaterThan(4900); // the specification: 99.96 % and 99.8 %
    }
    // Reported, not asserted: the specification measured 7 and 32 wrong per 20 000.
    expect(stat[4].wrong).toBeLessThan(25);
    expect(stat[5].wrong).toBeLessThan(60);
  });

  it('an uncorrectable matrix is ok: false (a column that cannot be decoded stays as received)', () => {
    const rx = Uint8Array.from(TX);
    for (let p = 1; p < 40; p++) rx[p] ^= 1;
    const r = bptc.decode(rx);
    expect(r.ok).toBe(false);
  });

  it('validates its parameters', () => {
    const base = { rows: 13, cols: 15, rowCode: ham1511, colCode: ham139, infoCells: [0, 1], order: new Int16Array(196).fill(-1) };
    expect(() => createBptc({ ...base, rowCode: ham139 })).toThrow(/rowCode/);
    expect(() => createBptc({ ...base, infoCells: [200] })).toThrow(/infoCells/);
    expect(() => createBptc({ ...base, infoCells: [0, 0] })).toThrow(/infoCells/);
  });

  it('the 8 x 16 embedded-LC matrix and the 4 x 17 Short LC matrix are the same product-code engine', () => {
    // Even parity over a column: the (n, n−1) single parity code, detection only.
    const parity = n => createBlockCode({ n, k: n - 1, generator: Uint32Array.from({ length: n - 1 }, (_, j) => (1 << (n - 1 - j)) | 1), radius: 0 });
    // Rows 0 and 1 hold 11 LC bits each, rows 2–6 hold 10 LC bits then one CS bit; transmit column by column, top to bottom.
    const lcBits = bitsOfBytes([0, 0, 0, 0, 0, 0x09, 0x12, 0xd6, 0x87]);
    const cs = checksumMod([0, 0, 0, 0, 0, 0x09, 0x12, 0xd6, 0x87], 31);
    expect(cs).toBe(4); // 376 mod 31
    const info = [];
    let at = 0;
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 11; col++) {
        if (row >= 2 && col === 10) info.push((cs >> (6 - row)) & 1);
        else info.push(lcBits[at++]);
      }
    }
    expect(at).toBe(72);
    const infoCells = [];
    for (let row = 0; row < 7; row++) for (let col = 0; col < 11; col++) infoCells.push(row * 16 + col);
    const order = Int16Array.from({ length: 128 }, (_, p) => (p % 8) * 16 + Math.floor(p / 8));
    const emb = createBptc({ rows: 8, cols: 16, rowCode: build('Hamming(16,11,4)'), colCode: parity(8), infoCells, order });
    const tx = emb.encode(Uint8Array.from(info));
    const frag = f => hexOfBits(tx.subarray(32 * f, 32 * f + 32));
    expect([0, 1, 2, 3].map(frag)).toEqual(['03000F00', '050C0006', '030F0905', '06060605']);
    const back = emb.decode(tx);
    expect(back.ok).toBe(true);
    expect(Array.from(back.info)).toEqual(info);
    for (let p = 0; p < 128; p++) { // every single error in the 128 bits is restored
      const rx = Uint8Array.from(tx);
      rx[p] ^= 1;
      const r = emb.decode(rx);
      expect(r.ok && Array.from(r.info).join('') === info.join('')).toBe(true);
    }

    // Rows 0–2 hold 12 info bits (Hamming(17,12)), row 3 even column parity; 68 bits column by column.
    const sl = bitsOfHex('200A864', 28); // 28 bits: the example's SLCO + data (0x200A864 is 28 bits, seven digits)
    const crc8 = crcBits({ width: 8, poly: 0x07, init: 0, xorOut: 0 });
    const slCrc = crc8(sl);
    expect(slCrc).toBe(0xa7);
    const shortInfo = Uint8Array.from([...sl, ...Array.from({ length: 8 }, (_, i) => (slCrc >> (7 - i)) & 1)]);
    const shortCells = [];
    for (let row = 0; row < 3; row++) for (let col = 0; col < 12; col++) shortCells.push(row * 17 + col);
    const shortOrder = Int16Array.from({ length: 68 }, (_, p) => (p % 4) * 17 + Math.floor(p / 4));
    const short = createBptc({ rows: 4, cols: 17, rowCode: build('Hamming(17,12,3)'), colCode: parity(4), infoCells: shortCells, order: shortOrder });
    const stx = short.encode(shortInfo);
    // Payload 1 = TX 0–16 … payload 4 = TX 51–67.
    expect([0, 1, 2, 3].map(f => Array.from(stx.subarray(17 * f, 17 * f + 17)).join(''))).toEqual(['01010011110000000', '11000000011000000', '00011001100011111', '11010110001101010']);
  });
});

// --- CRCs and the checksum ----------------------

describe('crc: the CRC readings match the specification\'s check values and examples', () => {
  const CHECK = asciiBits('123456789');
  it('check values over "123456789"', () => {
    expect(crcBits({ width: 16, poly: 0x1021, init: 0, xorOut: 0xffff })(CHECK)).toBe(0xce3c);
    expect(crcBits({ width: 8, poly: 0x07, init: 0, xorOut: 0 })(CHECK)).toBe(0xf4);
    expect(crcBits({ width: 9, poly: 0x059, init: 0, xorOut: 0x1ff })(CHECK)).toBe(0x0e3);
    expect(crcBits({ width: 32, poly: 0x04c11db7, init: 0, xorOut: 0 })(CHECK)).toBe(0x89a1897f);
    expect(crcBits({ width: 7, poly: 0x27, init: 0, xorOut: 0 })(CHECK)).toBe(0x7c);
  });

  it('a CSBK: the register after each octet, the final CRC and its masked form', () => {
    const octets = toBytes('BD00C00500000912D687');
    const bits = bitsOfBytes(Array.from(octets));
    const reg = crcBits({ width: 16, poly: 0x1021, init: 0, xorOut: 0 });
    const after = [];
    for (let i = 1; i <= 10; i++) after.push(reg(bits, 0, 8 * i).toString(16).toUpperCase().padStart(4, '0'));
    expect(after).toEqual('7676 6851 65E2 8EA6 D646 EDBB 06AA F8B5 70AC 33F8'.split(' '));
    const crc = crcBits({ width: 16, poly: 0x1021, init: 0, xorOut: 0xffff })(bits, 0, 80);
    expect(crc).toBe(0xcc07);
    expect(crc ^ 0xa5a5).toBe(0x69a2); // the CSBK mask
  });

  it('the Short LC CRC-8 and the 24-bit destination hash', () => {
    const crc8 = crcBits({ width: 8, poly: 0x07, init: 0, xorOut: 0 });
    expect(crc8(bitsOfHex('200A864', 28))).toBe(0xa7);
    expect(crc8(bitsOfHex('000009', 24))).toBe(0x3f);
  });

  it('reads a sub-range, accepts any bit count, and validates its parameters', () => {
    const crc = crcBits({ width: 16, poly: 0x1021, init: 0, xorOut: 0xffff });
    const padded = Uint8Array.from([1, 0, 1, ...CHECK, 0, 1]);
    expect(crc(padded, 3, 3 + CHECK.length)).toBe(0xce3c);
    expect(crc(new Uint8Array(0))).toBe(0xffff);
    expect(() => crcBits({ width: 0, poly: 1, init: 0, xorOut: 0 })).toThrow();
    expect(() => crcBits({ width: 33, poly: 1, init: 0, xorOut: 0 })).toThrow();
    expect(() => crcBits({ width: 8, poly: 0x107, init: 0, xorOut: 0 })).toThrow(/poly/);
  });

  it('checksumMod: the 5-bit LC checksum is the octet sum mod 31', () => {
    expect(checksumMod([0, 0, 0, 0, 0, 9, 18, 214, 135], 31)).toBe(4);
    expect(checksumMod(Uint8Array.from([255, 255, 255, 255, 255, 255, 255, 255, 255]), 31)).toBe((255 * 9) % 31);
    expect(() => checksumMod([1], 0)).toThrow();
  });
});

// --- RS(12,9) through the UNCHANGED fec/rs.js -----------------------

describe('RS(12,9): fec/rs.js with the DMR parameters, unchanged', () => {
  const rs = createRs({ n: 12, k: 9, gfPoly: 0x11d, fcr: 1, prim: 1 });
  // Written from the specification: g(x) = x^3 + 0E x^2 + 38 x + 40 over GF(2^8) with 0x11D; octet 0 = highest degree.
  const exp = new Uint8Array(512);
  const log = new Int16Array(256);
  for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const mul = (a, b) => (a && b ? exp[log[a] + log[b]] : 0);
  const G = [0x01, 0x0e, 0x38, 0x40];
  function encode(msg) { // systematic: remainder of msg·x^3 by g
    const reg = [...msg, 0, 0, 0];
    for (let i = 0; i < 9; i++) { const c = reg[i]; if (c) for (let j = 1; j < 4; j++) reg[i + j] ^= mul(c, G[j]); }
    return Uint8Array.from([...msg, ...reg.slice(9)]);
  }
  const LC = [0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0x12, 0xd6, 0x87];

  it('the example LC has parity 65 21 66, masked F3 B7 F0 (Voice LC Header) and FC B8 FF (Terminator)', () => {
    const word = encode(LC);
    expect(Array.from(word.subarray(9))).toEqual([0x65, 0x21, 0x66]);
    expect(rs.decode(Uint8Array.from(word))).toEqual({ ok: true, corrected: 0 });
    const masked = (mask) => Array.from(word.subarray(9), (b, i) => b ^ mask[i]);
    expect(masked([0x96, 0x96, 0x96])).toEqual([0xf3, 0xb7, 0xf0]);
    expect(masked([0x99, 0x99, 0x99])).toEqual([0xfc, 0xb8, 0xff]);
  });

  it('a received word is unmasked, then decoded: the wrong mask makes the check fail', () => {
    const word = encode(LC);
    const rxFor = mask => Uint8Array.from([...word.subarray(0, 9), ...Array.from(word.subarray(9), (b, i) => b ^ mask[i])]);
    // Terminator received, tested as a Voice LC Header: undo 96 96 96 instead of 99 99 99.
    const asTerminator = rxFor([0x99, 0x99, 0x99]);
    const wrong = Uint8Array.from(asTerminator.map((b, i) => (i >= 9 ? b ^ 0x96 : b)));
    const right = Uint8Array.from(asTerminator.map((b, i) => (i >= 9 ? b ^ 0x99 : b)));
    expect(rs.decode(right)).toEqual({ ok: true, corrected: 0 });
    // The mask difference 96 ^ 99 = 0F in three octets is three octet errors: never accepted with <= 1 corrected.
    const r = rs.decode(wrong);
    expect(r.ok && r.corrected <= 1).toBe(false);
  });

  it('corrects every single-octet error (exhaustive) and never accepts two octet errors as clean', () => {
    const word = encode(LC);
    for (let pos = 0; pos < 12; pos++) {
      for (let v = 1; v < 256; v++) {
        const rx = Uint8Array.from(word);
        rx[pos] ^= v;
        expect(rs.decode(rx)).toEqual({ ok: true, corrected: 1 });
        expect(Array.from(rx)).toEqual(Array.from(word));
      }
    }
    // dmin 4: with the specification's convention (accept corrected <= 1) a 2-octet error is always rejected or reported as 2 corrected... never "<= 1 and wrong".
    const rand = rng(12);
    for (let t = 0; t < 20000; t++) {
      const a = Math.floor(rand() * 12);
      let b = Math.floor(rand() * 11);
      if (b >= a) b++;
      const rx = Uint8Array.from(word);
      rx[a] ^= 1 + Math.floor(rand() * 255);
      rx[b] ^= 1 + Math.floor(rand() * 255);
      const r = rs.decode(rx);
      const accepted = r.ok && r.corrected <= 1;
      if (accepted) throw new Error(`2-octet error accepted: ${a},${b}`);
    }
  });

  it('the generator polynomial of fec/rs.js is the specification\'s: the encoder above has zero syndromes under it for random messages', () => {
    const rand = rng(9);
    for (let t = 0; t < 500; t++) {
      const msg = Array.from({ length: 9 }, () => Math.floor(rand() * 256));
      expect(rs.decode(encode(msg))).toEqual({ ok: true, corrected: 0 });
    }
  });
});
