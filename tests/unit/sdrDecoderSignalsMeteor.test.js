// App code (not a port).
// The LRPT generator, MCU builder and SGP4 fixtures, checked
// against the standards they read (CCSDS 131.0/132.0/133.0, ITU-T T.81) with
// readers written here, not against any decoder of the app.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AC_BITS, AC_VALS, DC_BITS, DC_VALS, K1_LUMINANCE, MCUS_PER_PACKET, ZIGZAG,
  blockPixels, encodeMcus, huffmanCodes, mcuAcPattern, mcuDcGradient, quantTable, referencePixels,
} from './helpers/lrptJpeg.js';
import {
  LRPT, RS_GENERATOR, T_DUAL, contentBlocks, convEncode, fromDualBasis, gfMul, gfPow, lrptLoop, lrptPass,
  modulate, pnSequence, qpskSymbols, rrc, rsEncodeBlock, toDualBasis,
} from './helpers/lrptGen.js';
import { OBSERVER, PASSES, POINTS, REFUSALS, SGP4_PROVENANCE, TLES } from './helpers/sgp4Fixtures.js';

// --- test-side readers -------------------------------------------------------

function bitReader(bytes) {
  let pos = 0;
  return {
    bit() {
      const b = (bytes[pos >> 3] >> (7 - (pos & 7))) & 1;
      pos++;
      return b;
    },
    bits(n) {
      let v = 0;
      for (let i = 0; i < n; i++) v = (v << 1) | this.bit();
      return v;
    },
    get pos() { return pos; },
  };
}

// A decoding table from BITS / HUFFVAL (T.81 F.2.2.3's MINCODE / MAXCODE / VALPTR).
function decoderOf(bits, vals) {
  const mincode = [];
  const maxcode = [];
  const valptr = [];
  let code = 0;
  let k = 0;
  for (let l = 0; l < 16; l++) {
    if (bits[l] === 0) maxcode[l] = -1;
    else {
      valptr[l] = k;
      mincode[l] = code;
      code += bits[l];
      k += bits[l];
      maxcode[l] = code - 1;
    }
    code <<= 1;
  }
  return r => {
    let c = r.bit();
    for (let l = 0; l < 16; l++) {
      if (maxcode[l] >= 0 && c <= maxcode[l]) return vals[valptr[l] + c - mincode[l]];
      c = (c << 1) | r.bit();
    }
    throw new Error('bad code');
  };
}

const extend = (v, t) => (t === 0 ? 0 : v < 1 << (t - 1) ? v - (1 << t) + 1 : v);

function decodeMcus(bytes, count) {
  const r = bitReader(bytes);
  const dc = decoderOf(DC_BITS, DC_VALS);
  const ac = decoderOf(AC_BITS, AC_VALS);
  const blocks = [];
  let pred = 0;
  for (let b = 0; b < count; b++) {
    const blk = new Int16Array(64);
    const t = dc(r);
    pred += extend(r.bits(t), t);
    blk[0] = pred;
    for (let k = 1; k < 64;) {
      const rs = ac(r);
      const run = rs >> 4;
      const size = rs & 15;
      if (size === 0) {
        if (run === 15) {
          k += 16;
          continue;
        }
        break; // EOB
      }
      k += run;
      blk[ZIGZAG[k]] = extend(r.bits(size), size);
      k++;
    }
    blocks.push(blk);
  }
  return { blocks, bitsUsed: r.pos };
}

const HELPERS = path.resolve(__dirname, 'helpers');
const ASM = [0x1a, 0xcf, 0xfc, 0x1d];

// Undo the randomiser and split one CADU (no RS decoding: the generator's clean CADUs).
function readCadu(cadu) {
  const pn = pnSequence(1020);
  const block = cadu.slice(4).map((b, i) => b ^ pn[i]);
  return {
    version: block[0] >> 6,
    vcid: block[1] & 0x3f,
    counter: (block[2] << 16) | (block[3] << 8) | block[4],
    fhp: ((block[8] & 7) << 8) | block[9],
    zone: block.slice(10, 892),
    block,
  };
}

function readPackets(cadus) {
  const frames = cadus.map(readCadu);
  const stream = new Uint8Array(frames.length * 882);
  frames.forEach((f, k) => stream.set(f.zone, k * 882));
  expect(frames[0].fhp).toBe(0);
  const out = [];
  for (let at = 0; at + 6 <= stream.length;) {
    const apid = ((stream[at] & 7) << 8) | stream[at + 1];
    const seq = ((stream[at + 2] & 0x3f) << 8) | stream[at + 3];
    const len = ((stream[at + 4] << 8) | stream[at + 5]) + 1;
    out.push({ at, apid, seq, secondary: (stream[at] & 0x08) !== 0, body: stream.subarray(at + 6, at + 6 + len) });
    at += 6 + len;
  }
  // Every first-header pointer names a packet start inside its zone (or none).
  const starts = new Set(out.map(p => p.at));
  frames.forEach((f, k) => {
    if (f.fhp === 0x7ff) {
      for (let x = k * 882; x < (k + 1) * 882; x++) expect(starts.has(x)).toBe(false);
    } else {
      expect(starts.has(k * 882 + f.fhp)).toBe(true);
      for (let x = k * 882; x < k * 882 + f.fhp; x++) expect(starts.has(x)).toBe(false);
    }
  });
  return { frames, packets: out };
}

const trace = a => {
  let s = 0;
  let p = a;
  for (let i = 0; i < 8; i++) {
    s ^= p;
    p = gfMul(p, p);
  }
  return s;
};

// --- T.81 MCUs ---------------------------------------------------------------

describe('lrptJpeg: T.81 baseline MCUs', () => {
  it('carries the Annex K tables and builds a complete prefix code from them', () => {
    expect(AC_VALS).toHaveLength(AC_BITS.reduce((s, b) => s + b, 0));
    expect(DC_VALS).toHaveLength(DC_BITS.reduce((s, b) => s + b, 0));
    for (const [bits] of [[DC_BITS], [AC_BITS]]) {
      const kraft = bits.reduce((s, n, l) => s + n / 2 ** (l + 1), 0);
      expect(kraft).toBeLessThan(1); // the all-ones code is reserved (C.2)
    }
    const dc = huffmanCodes(DC_BITS, DC_VALS);
    const ac = huffmanCodes(AC_BITS, AC_VALS);
    // Values printed in Tables K.3 and K.5.
    expect(dc.get(0)).toEqual({ code: 0b00, size: 2 });
    expect(dc.get(1)).toEqual({ code: 0b010, size: 3 });
    expect(dc.get(11)).toEqual({ code: 0b111111110, size: 9 });
    expect(ac.get(0x00)).toEqual({ code: 0b1010, size: 4 });
    expect(ac.get(0x01)).toEqual({ code: 0b00, size: 2 });
    expect(ac.get(0xf0)).toEqual({ code: 0b11111111001, size: 11 });
    expect(ac.get(0xfa)).toEqual({ code: 0xfffe, size: 16 });
  });

  it('scales Table K.1 by the quality factor (QF 50 = K.1, QF 100 = all ones)', () => {
    expect(quantTable(50)).toEqual(K1_LUMINANCE);
    expect(quantTable(100).every(q => q === 1)).toBe(true);
    const q20 = quantTable(20);
    const q80 = quantTable(80);
    for (let k = 0; k < 64; k++) expect(q20[k]).toBeGreaterThanOrEqual(q80[k]);
  });

  it('a DC-only gradient decodes back exactly and gives flat blocks', () => {
    const g = mcuDcGradient({ qf: 80, from: -40, step: 6 });
    expect(g.blocks).toHaveLength(MCUS_PER_PACKET);
    const { blocks, bitsUsed } = decodeMcus(g.bytes, g.blocks.length);
    expect(blocks).toEqual(g.blocks);
    // Padding: the rest of the last byte is 1 bits.
    const lastBits = g.bytes.length * 8 - bitsUsed;
    expect(lastBits).toBeLessThan(8);
    expect(g.bytes.at(-1) & ((1 << lastBits) - 1)).toBe((1 << lastBits) - 1);
    const q0 = quantTable(80)[0];
    g.blocks.forEach((blk, b) => {
      const want = Math.min(255, Math.max(0, Math.round(128 + (blk[0] * q0) / 8)));
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) expect(g.pixels[y * g.width + b * 8 + x]).toBe(want);
    });
  });

  it('an AC pattern (with a run past 15 zeros) decodes back exactly; its pixels follow the IDCT', () => {
    const a = mcuAcPattern({ qf: 70, dc: 3, index: 1, value: 6 });
    expect(decodeMcus(a.bytes, a.blocks.length).blocks).toEqual(a.blocks);
    const z = mcuAcPattern({ qf: 70, dc: -2, index: 40, value: 4, extra: [2, 63] });
    expect(decodeMcus(z.bytes, z.blocks.length).blocks).toEqual(z.blocks);
    // Index 1 is the first horizontal frequency (natural index 1): columns vary, rows do not.
    const px = blockPixels(a.blocks[0], quantTable(70));
    for (let y = 1; y < 8; y++) for (let x = 0; x < 8; x++) expect(px[y * 8 + x]).toBe(px[x]);
    expect(px[0]).toBeGreaterThan(px[7]);
    const q = quantTable(70);
    const expected = Math.round(128 + (3 * q[0]) / 8 + 6 * q[1] * (Math.SQRT1_2 / 2) * (1 / 2) * Math.cos(Math.PI / 16));
    expect(Math.abs(px[0] - expected)).toBeLessThanOrEqual(1);
  });

  it('referencePixels lays blocks side by side, 8 lines', () => {
    const g = mcuDcGradient({ count: 3 });
    const px = referencePixels(g.blocks, g.qf);
    expect(px).toHaveLength(8 * 24);
    expect(px).toEqual(g.pixels);
    expect(encodeMcus(g.blocks)).toEqual(g.bytes);
  });
});

// --- CCSDS 131.0-B ------------------------------------------------------------

describe('lrptGen: CCSDS channel coding', () => {
  it('T (Annex F) is the trace definition ℓk = Tr(z·α^(117k)), and the two bases convert both ways', () => {
    for (let r = 0; r < 8; r++) {
      const z = gfPow(7 - r);
      let row = 0;
      for (let k = 0; k < 8; k++) row |= trace(gfMul(z, gfPow(117 * k))) << (7 - k);
      expect(row).toBe(T_DUAL[r]);
    }
    for (let b = 0; b < 256; b++) {
      expect(fromDualBasis(toDualBasis(b))).toBe(b);
      expect(toDualBasis(fromDualBasis(b))).toBe(b);
    }
    // Linear over GF(2).
    expect(toDualBasis(0x53 ^ 0xa6)).toBe(toDualBasis(0x53) ^ toDualBasis(0xa6));
  });

  it('RS(255,223): every interleaved word has α^(11j), j = 112 … 143, as roots', () => {
    expect(RS_GENERATOR).toHaveLength(33);
    const r = lrptPass({ mcuRows: 1, channels: [64] });
    const pn = pnSequence(1020);
    for (const cadu of r.cadus.slice(0, 3)) {
      const block = cadu.slice(4).map((b, i) => b ^ pn[i]);
      for (let w = 0; w < 4; w++) {
        const word = [];
        for (let i = 0; i < 255; i++) word.push(fromDualBasis(block[w + 4 * i]));
        for (let j = 112; j <= 143; j++) {
          const root = gfPow(11 * j);
          let acc = 0;
          for (const c of word) acc = gfMul(acc, root) ^ c; // Horner, first byte = highest power
          expect(acc).toBe(0);
        }
      }
    }
  });

  it('RS interleave: a data byte changes only its own word\'s check bytes', () => {
    const data = new Uint8Array(892).map((_, i) => (i * 37) & 0xff);
    const a = rsEncodeBlock(data);
    const changed = data.slice();
    changed[5] ^= 0x40; // word 1
    const b = rsEncodeBlock(changed);
    for (let i = 892; i < 1020; i++) {
      if ((i - 892) % 4 === 1) continue;
      expect(b[i]).toBe(a[i]);
    }
    expect([...b.slice(892)].some((v, i) => i % 4 === 1 && v !== a[892 + i])).toBe(true);
  });

  it('the randomiser starts FF 48 0E C0 9A and repeats every 255 bytes', () => {
    const pn = pnSequence(600);
    expect([...pn.slice(0, 5)]).toEqual([0xff, 0x48, 0x0e, 0xc0, 0x9a]);
    expect([...pn.slice(255, 510)]).toEqual([...pn.slice(0, 255)]);
  });

  it('the K = 7 code: a lone 1 gives G1 = 1111001 and G2 = 1011011 (G2 inverted)', () => {
    const { bits } = convEncode(Uint8Array.of(0x80, 0x00));
    const c1 = [];
    const c2 = [];
    for (let k = 0; k < 7; k++) {
      c1.push(bits[2 * k]);
      c2.push(bits[2 * k + 1]);
    }
    expect(c1.join('')).toBe('1111001');
    expect(c2.map(b => b ^ 1).join('')).toBe('1011011');
    const plain = convEncode(Uint8Array.of(0x80, 0x00), { invertG2: false }).bits;
    expect(plain[1]).toBe(1);
    expect(bits[1]).toBe(0);
    expect(LRPT.invertG2).toBe(true);
  });
});

// --- frames, packets, pictures ----------------------------------------------

describe('lrptGen: VCDU, M_PDU and image packets', () => {
  it('CADUs open with the ASM and carry a counting VCDU; packets parse back to the reference pixels', () => {
    const r = lrptPass({ mcuRows: 2, channels: [64, 65, 66], qf: 75 });
    for (const c of r.cadus) expect([...c.slice(0, 4)]).toEqual(ASM);
    const { frames, packets } = readPackets(r.cadus);
    frames.forEach((f, k) => {
      expect(f.version).toBe(1);
      expect(f.vcid).toBe(LRPT.vcid);
      expect(f.counter).toBe(k);
    });
    const image = packets.filter(p => p.apid !== LRPT.idleApid);
    expect(image).toHaveLength(2 * 3 * 14);
    const planes = {};
    for (const p of image) {
      expect(p.secondary).toBe(true);
      const mcuId = p.body[8];
      const qf = p.body[13];
      expect(qf).toBe(75);
      expect([p.body[11], p.body[12]]).toEqual([0xff, 0xf0]);
      const { blocks } = decodeMcus(p.body.subarray(14), MCUS_PER_PACKET);
      const plane = (planes[p.apid] ??= new Uint8Array(LRPT.imageWidth * 16));
      const row = Math.floor(p.seq / 14);
      const px = referencePixels(blocks, qf);
      for (let y = 0; y < 8; y++) plane.set(px.subarray(y * 112, y * 112 + 112), (row * 8 + y) * LRPT.imageWidth + mcuId * 8);
    }
    for (const apid of [64, 65, 66]) {
      const ref = r.reference[`apid${apid}`];
      expect(ref.width).toBe(1568);
      expect(ref.lines).toBe(16);
      expect(planes[apid]).toEqual(ref.data);
    }
    expect(r.lostPackets).toBe(0);
  });

  it('channel content: a DC gradient, an AC pattern, and a ZRL run, as documented', () => {
    expect(contentBlocks(0, 0, 0).every(b => b.slice(1).every(v => v === 0))).toBe(true);
    expect(contentBlocks(1, 0, 0)[0][1]).not.toBe(0);
    expect(contentBlocks(2, 0, 0)[0][63]).not.toBe(0);
  });

  it('a dropped packet leaves its 112 × 8 px black, a sequence gap, and lostPackets', () => {
    const r = lrptPass({ mcuRows: 2, channels: [64, 65], dropPackets: [{ apid: 65, row: 1, packet: 3 }] });
    expect(r.lostPackets).toBe(1);
    const ref = r.reference.apid65;
    for (let y = 8; y < 16; y++) {
      expect(ref.data.subarray(y * 1568 + 3 * 112, y * 1568 + 4 * 112).every(v => v === 0)).toBe(true);
      expect(ref.data.subarray(y * 1568 + 2 * 112, y * 1568 + 3 * 112).some(v => v !== 0)).toBe(true);
    }
    const seqs = readPackets(r.cadus).packets.filter(p => p.apid === 65).map(p => p.seq);
    expect(seqs).toHaveLength(27);
    expect(seqs).not.toContain(14 + 3);
    expect(seqs).toContain(14 + 4);
  });
});

// --- modulation ---------------------------------------------------------------

// A test-side matched filter (RRC, ±6 symbols) sampled at symbol k's centre.
function matchedSample(x, sps, centre, alpha = LRPT.rrcAlpha) {
  let acc = 0;
  let norm = 0;
  for (let m = Math.ceil(centre - 6 * sps); m <= Math.floor(centre + 6 * sps); m++) {
    if (m < 0 || m >= x.length) continue;
    const h = rrc((m - centre) / sps, alpha);
    acc += x[m] * h;
    norm += h * h;
  }
  return acc / norm;
}

describe('lrptGen: (O)QPSK modulation', () => {
  it('QPSK: matched-filter samples at the symbol centres give back every symbol', () => {
    const sym = qpskSymbols(convEncode(pnSequence(64)).bits);
    const w = modulate({ ...sym, rateHz: 288_000 });
    expect(w.sps).toBe(4);
    for (let k = 10; k < sym.i.length - 10; k++) {
      expect(Math.sign(matchedSample(w.i, 4, 4 * k))).toBe(sym.i[k]);
      expect(Math.sign(matchedSample(w.q, 4, 4 * k))).toBe(sym.q[k]);
      expect(Math.abs(matchedSample(w.i, 4, 4 * k) - sym.i[k])).toBeLessThan(0.1);
    }
  });

  it('OQPSK: Q is delayed half a symbol', () => {
    const sym = qpskSymbols(convEncode(pnSequence(64)).bits);
    const w = modulate({ ...sym, rateHz: 288_000, oqpsk: true });
    let atHalf = 0;
    let atZero = 0;
    for (let k = 10; k < sym.q.length - 10; k++) {
      if (Math.sign(matchedSample(w.q, 4, 4 * k + 2)) === sym.q[k]) atHalf++;
      if (Math.sign(matchedSample(w.q, 4, 4 * k)) === sym.q[k]) atZero++;
      expect(Math.sign(matchedSample(w.i, 4, 4 * k))).toBe(sym.i[k]);
    }
    expect(atHalf).toBe(sym.q.length - 20);
    expect(atZero).toBeLessThan(atHalf * 0.85);
  });

  it('Es/N0 is per symbol in the symbol-rate bandwidth', () => {
    const sym = qpskSymbols(convEncode(pnSequence(400)).bits);
    const clean = modulate({ ...sym, rateHz: 150_000 });
    const noisy = modulate({ ...sym, rateHz: 150_000, snrDb: 6, seed: 9 });
    let n = 0;
    for (let m = 0; m < clean.i.length; m++) n += (noisy.i[m] - clean.i[m]) ** 2 + (noisy.q[m] - clean.q[m]) ** 2;
    n /= clean.i.length;
    const es = clean.signalPower * clean.sps;
    expect(10 * Math.log10(es / n)).toBeCloseTo(6, 0);
    expect(Math.abs(10 * Math.log10(es / n) - 6)).toBeLessThan(0.15);
  });

  it('Doppler and its rate rotate the clean signal by the stated phase; ppm stretches the symbol clock', () => {
    const sym = qpskSymbols(convEncode(pnSequence(64)).bits);
    const clean = modulate({ ...sym, rateHz: 150_000 });
    const d = modulate({ ...sym, rateHz: 150_000, dopplerHz: 3500, dopplerRateHzS: 40 });
    for (const m of [100, 517, 1000]) {
      const t = m / 150_000;
      const ph = 2 * Math.PI * (3500 * t + 20 * t * t);
      expect(d.i[m]).toBeCloseTo(clean.i[m] * Math.cos(ph) - clean.q[m] * Math.sin(ph), 4);
      expect(d.q[m]).toBeCloseTo(clean.i[m] * Math.sin(ph) + clean.q[m] * Math.cos(ph), 4);
    }
    const fast = modulate({ ...sym, rateHz: 150_000, ppm: 50 });
    expect(fast.sps).toBeCloseTo(150_000 / (72_000 * (1 + 50e-6)), 9);
  });

  it('lrptPass: options shape the output (lead-in, OQPSK, a refused 80k mode)', () => {
    const r = lrptPass({ mcuRows: 1, channels: [64], leadInSec: 0.1, snrDb: 10, mode: 'oqpsk72' });
    expect(r.rateHz).toBe(150_000);
    expect(r.symbolRateHz).toBe(72_000);
    expect(r.i.length).toBeGreaterThan(15_000 + (r.cadus.length * 8192 * 150_000) / 72_000);
    expect(() => lrptPass({ mode: 'oqpsk80i' })).toThrow(RangeError);
  });
});

describe('lrptGen: the fake\'s loop', () => {
  it('is whole samples, ≥ 8 MCU rows, tail-biting and seamless', () => {
    const loop = lrptLoop({ channels: [64, 65, 66] });
    expect(loop.periodSamples).toBe(loop.i.length);
    expect(Number.isInteger((loop.cadus.length * LRPT.symbolsPerCadu * 150_000) / 72_000)).toBe(true);
    expect(loop.reference.apid64.lines).toBeGreaterThanOrEqual(64);
    // Tail-biting: encoding the loop twice from its end state repeats exactly.
    const stream = new Uint8Array(loop.cadus.length * 1024);
    loop.cadus.forEach((c, k) => stream.set(c, k * 1024));
    const { state } = convEncode(stream);
    const twice = new Uint8Array(stream.length * 2);
    twice.set(stream);
    twice.set(stream, stream.length);
    const { bits } = convEncode(twice, { state });
    expect(bits.subarray(bits.length / 2)).toEqual(bits.subarray(0, bits.length / 2));
    // Seamless: the samples across the wrap match a straight modulation of three copies.
    const sym = qpskSymbols(bits);
    const n = sym.i.length;
    const three = { i: new Float32Array(n * 1.5), q: new Float32Array(n * 1.5) };
    for (let k = 0; k < n * 1.5; k++) {
      three.i[k] = sym.i[k % n];
      three.q[k] = sym.q[k % n];
    }
    const straight = modulate({ ...three, rateHz: 150_000 });
    const P = loop.periodSamples;
    for (const m of [P - 3, P - 1]) {
      expect(straight.i[m]).toBeCloseTo(loop.i[m], 4);
      expect(straight.q[m]).toBeCloseTo(loop.q[m], 4);
    }
    for (const m of [0, 2]) expect(straight.i[P + m]).toBeCloseTo(loop.i[m], 4);
    expect(() => lrptLoop({ mcuRows: 4 })).toThrow(RangeError);
  });

  it('works at 250 kS/s and in OQPSK', () => {
    const loop = lrptLoop({ rateHz: 250_000, mode: 'oqpsk72', channels: [64] });
    expect(Number.isInteger(loop.periodSamples)).toBe(true);
    expect(loop.periodSamples).toBe(Math.round((loop.cadus.length * 8192 * 250_000) / 72_000));
  });
});

// --- SGP4 fixtures -----------------------------------------------------------

const tleChecksumOk = line => {
  let s = 0;
  for (const c of line.slice(0, 68)) {
    if (c >= '0' && c <= '9') s += Number(c);
    else if (c === '-') s += 1;
  }
  return s % 10 === Number(line[68]);
};

describe('sgp4Fixtures (oracle numbers)', () => {
  it('carries its provenance and valid near-earth TLEs', () => {
    expect(SGP4_PROVENANCE).toBe('generated with satellite.js 7.1.0 (MIT)');
    expect(Object.keys(TLES)).toEqual(['meteorLike', 'issLike', 'eccentric']);
    for (const t of Object.values(TLES)) {
      expect(t.line1).toHaveLength(69);
      expect(t.line2).toHaveLength(69);
      expect(tleChecksumOk(t.line1) && tleChecksumOk(t.line2)).toBe(true);
      expect(1440 / Number(t.line2.slice(52, 63))).toBeLessThan(225);
    }
    expect(OBSERVER.grid).toBe('KO02md');
    expect(OBSERVER.latDeg).toBeCloseTo(52.145833, 5);
    expect(OBSERVER.lonDeg).toBeCloseTo(21.041667, 5);
  });

  it('every 60 min from −1440 to +1440, with |r| near the orbit\'s radii', () => {
    for (const [key, pts] of Object.entries(POINTS)) {
      expect(pts.map(p => p.tsinceMin)).toEqual(Array.from({ length: 49 }, (_, k) => -1440 + 60 * k));
      const { perigeeKm, apogeeKm } = TLES[key];
      for (const p of pts) {
        const r = Math.hypot(...p.r);
        expect(r).toBeGreaterThan(perigeeKm - 15);
        expect(r).toBeLessThan(apogeeKm + 15);
        expect(Math.sqrt(398600.4418 / r)).toBeLessThan(Math.hypot(...p.v) * 1.5);
        expect(p.elDeg).toBeGreaterThanOrEqual(-90);
        expect(p.elDeg).toBeLessThanOrEqual(90);
      }
    }
  });

  it('passes are ordered AOS < TCA < LOS inside the 24 h window; refusals are what they say', () => {
    for (const set of Object.values(PASSES)) {
      expect(set.rows.length).toBeGreaterThan(0);
      for (const p of set.rows) {
        expect(p.aosMs).toBeLessThan(p.tcaMs);
        expect(p.tcaMs).toBeLessThan(p.losMs);
        expect(p.aosMs).toBeGreaterThanOrEqual(set.fromMs);
        expect(p.losMs).toBeLessThanOrEqual(set.toMs);
        expect(p.maxElDeg).toBeGreaterThan(0);
        expect(p.aboveMinEl10).toBe(p.maxElDeg >= 10);
      }
    }
    expect(tleChecksumOk(REFUSALS.badChecksum.line2)).toBe(false);
    expect(1440 / Number(REFUSALS.deepSpace.line2.slice(52, 63))).toBeGreaterThanOrEqual(225);
  });
});

describe('independence', () => {
  it('the helpers import nothing from src/sdr/decoders or src/sdr/sat', () => {
    for (const f of ['lrptGen.js', 'lrptJpeg.js', 'sgp4Fixtures.js']) {
      const text = readFileSync(path.join(HELPERS, f), 'utf8');
      const imports = [...text.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]);
      for (const spec of imports) {
        expect(spec).not.toMatch(/sdr\/decoders|sdr\/sat|decoders\/|\.\.\/\.\.\/src/);
      }
      expect(imports.every(s => s === './lrptJpeg.js')).toBe(true);
    }
  });
});
