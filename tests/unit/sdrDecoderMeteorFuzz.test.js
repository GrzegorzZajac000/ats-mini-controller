// App code (not a port).
// Seeded bit flips and truncations at every
// layer of the meteor frame decoder (VCDU / M_PDU parser, packets, the
// Huffman / JPEG decoder, channel assembly, the soft-symbol front) never
// throw, and what comes out stays well formed. RS-valid CADUs carry the
// corrupted content, so it reaches the parsers instead of stopping at RS.

import { describe, expect, it } from 'vitest';
import { LRPT, cadu, contentBlocks, convEncode, imagePacket, lrptPass, packZones, rng, vcduData } from './helpers/lrptGen.js';
import { encodeMcus } from './helpers/lrptJpeg.js';
import { createMpduParser, MPDU_SIZE } from '@/sdr/decoders/meteor/mpdu.js';
import { avhrrDecode } from '@/sdr/decoders/meteor/packet.js';
import { huffmanDecode } from '@/sdr/decoders/meteor/jpeg.js';
import { createChannel } from '@/sdr/decoders/meteor/channel.js';
import { createFrameDecoder } from '@/sdr/decoders/meteor/decoder.js';

const concat = arrays => {
  const out = new Uint8Array(arrays.reduce((s, a) => s + a.length, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.length; }
  return out;
};

const hard = bits => {
  const out = new Int8Array(bits.length);
  for (let k = 0; k < bits.length; k++) out[k] = 1 - 2 * bits[k] > 0 ? 64 : -64;
  return out;
};

/** Flips `count` seeded bits of `bytes` (a copy) from byte `from`. */
function flip(bytes, count, g, from = 0) {
  const out = bytes.slice();
  for (let i = 0; i < count; i++) {
    const at = from + Math.floor(g.uniform() * (out.length - from));
    out[at] ^= 1 << Math.floor(g.uniform() * 8);
  }
  return out;
}

function checkRows(deltas) {
  for (const d of deltas) {
    expect(d.width).toBe(1568);
    expect(d.data.length).toBe(d.width * d.rows);
    expect(Number.isInteger(d.from) && d.from >= 0).toBe(true);
  }
}

/** A clean image packet stream for 3 channels and `rows` MCU rows. */
function packets(rows = 2) {
  const out = [];
  let seq = 0;
  for (let row = 0; row < rows; row++) {
    [64, 65, 66].forEach((apid, ci) => {
      for (let p = 0; p < LRPT.packetsPerLine; p++) out.push(imagePacket({ apid, seq: seq++, mcuId: p * 14, qf: 80, mcuBytes: encodeMcus(contentBlocks(ci, row, p)) }));
    });
    out.push(imagePacket({ apid: 70, seq: seq++, mcuId: 0, qf: 80, mcuBytes: new Uint8Array(20) }));
  }
  return out;
}

/** Corrupted packets framed into RS-valid CADUs, decoded as clean soft symbols. */
function decodeFramed(pkts) {
  const zones = packZones(pkts);
  const cadus = zones.map((z, k) => cadu(vcduData({ counter: k, fhp: z.fhp, data: z.data })));
  const fd = createFrameDecoder();
  fd.push(hard(convEncode(concat(cadus)).bits));
  fd.push(new Int8Array(40_000));
  return fd;
}

describe('meteor fuzz: never throws', () => {
  it('bit flips inside packets (headers, lengths, MCU ids, quality, Huffman data) after RS', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const g = rng(seed);
      const pkts = packets(2).map(p => (g.uniform() < 0.4 ? flip(p, 1 + Math.floor(g.uniform() * 6), g) : p));
      let fd;
      expect(() => { fd = decodeFramed(pkts); }).not.toThrow();
      expect(fd.stats().framesOk).toBeGreaterThan(0);
      checkRows(fd.takeRows());
    }
  });

  it('truncated and over-long packets, garbage zones and first-header pointers after RS', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const g = rng(100 + seed);
      const pkts = packets(1).map(p => {
        const r = g.uniform();
        if (r < 0.2) return p.subarray(0, 7 + Math.floor(g.uniform() * (p.length - 7)));
        if (r < 0.3) {
          const q = p.slice();
          q[4] = 0xff; // a packet length far past any buffer
          q[5] = 0xff;
          return q;
        }
        return p;
      });
      const zones = packZones(pkts).map(z => (g.uniform() < 0.3 ? { fhp: Math.floor(g.uniform() * 2048), data: z.data.map(b => (g.uniform() < 0.05 ? Math.floor(g.uniform() * 256) : b)) } : z));
      const cadus = zones.map((z, k) => cadu(vcduData({ counter: k, fhp: z.fhp, data: z.data, vcid: g.uniform() < 0.1 ? 0 : LRPT.vcid })));
      const fd = createFrameDecoder();
      expect(() => {
        fd.push(hard(convEncode(concat(cadus)).bits));
        fd.push(new Int8Array(40_000));
      }).not.toThrow();
      checkRows(fd.takeRows());
    }
  });

  it('the M_PDU parser on random VCDUs (always terminates, never overflows its packet)', () => {
    const g = rng(7);
    const parser = createMpduParser();
    expect(parser.packet.length).toBe(MPDU_SIZE);
    for (let n = 0; n < 2_000; n++) {
      const v = new Uint8Array(1024).map(() => Math.floor(g.uniform() * 256));
      let steps = 0;
      for (;;) {
        const r = parser.reconstruct(v, 4);
        expect(['proceed', 'fragment', 'parsed']).toContain(r);
        if (r === 'proceed') break;
        steps += 1;
        expect(steps).toBeLessThan(2 * 882);
      }
    }
  });

  it('Huffman / JPEG on random, flipped and cut segments', () => {
    const g = rng(9);
    const strip = new Uint8Array(14 * 64);
    const good = concat([new Uint8Array([0, 0, 0, 0xff, 0xf0, 80]), encodeMcus(contentBlocks(2, 0, 3))]);
    for (let n = 0; n < 900; n++) {
      const kind = n % 3;
      const seg = kind === 0 ? new Uint8Array(6 + Math.floor(g.uniform() * 200)).map(() => Math.floor(g.uniform() * 256)) : kind === 1 ? flip(good, 1 + Math.floor(g.uniform() * 8), g, 5) : good.subarray(0, Math.floor(g.uniform() * good.length));
      expect(() => avhrrDecode(strip, seg, 0, seg.length)).not.toThrow();
      expect(() => avhrrDecode(strip, seg, 0, 4096)).not.toThrow(); // a length past the data: zeros are read
      for (const v of strip) expect(v >= 0 && v <= 255).toBe(true);
    }
    expect(() => huffmanDecode(new Int16Array(14 * 64), new Uint8Array(0), 0, 14, 0)).not.toThrow();
  }, 30_000);

  it('channel assembly on random MCU ids and sequence counts', () => {
    const g = rng(11);
    const ch = createChannel(67, { maxLines: 64 });
    const strip = new Uint8Array(14 * 64).fill(200);
    for (let n = 0; n < 5_000; n++) {
      expect(() => ch.appendStrip(g.uniform() < 0.2 ? null : strip, Math.floor(g.uniform() * 256), Math.floor(g.uniform() * 16384))).not.toThrow();
      if (n % 50 === 0) checkRows(ch.takeRows());
    }
    expect(ch.lines).toBeLessThanOrEqual(64 * 8);
    expect(ch.truncated).toBe(true);
  });

  it('the soft front: random symbols, a pass with symbols dropped and inserted', () => {
    const g = rng(13);
    const fd = createFrameDecoder();
    expect(() => {
      for (let n = 0; n < 20; n++) fd.push(new Int8Array(10_007).map(() => Math.round(127 * (2 * g.uniform() - 1))));
    }).not.toThrow();
    const pass = lrptPass({ mcuRows: 3 });
    const soft = hard(pass.coded);
    const cut = concat([soft.subarray(0, 30_001), soft.subarray(30_100, 70_000), new Int8Array(57), soft.subarray(70_000)]);
    const fd2 = createFrameDecoder();
    expect(() => {
      fd2.push(new Int8Array(cut.buffer));
      fd2.push(new Int8Array(40_000));
    }).not.toThrow();
    // The CADUs away from the cuts still decode.
    expect(fd2.stats().framesOk).toBeGreaterThanOrEqual(pass.cadus.length - 4);
    checkRows(fd2.takeRows());
  });
});
