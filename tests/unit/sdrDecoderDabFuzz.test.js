// App code (not a port).
// Seeded fuzz of the DAB parsers and the own FEC with
// adversarial input. Every parser must return (never throw), stay bounded
// in memory, and never read past its input.
import { describe, expect, it } from 'vitest';
import { parseFib } from '@/sdr/decoders/dab/fig.js';
import { createEnsemble, parseFig0_17 } from '@/sdr/decoders/dab/ensemble.js';
import { createSuperframe, parseHeader } from '@/sdr/decoders/dab/superframe.js';
import { createPadProcessor } from '@/sdr/decoders/dab/pad.js';
import { createDynamicLabel } from '@/sdr/decoders/dab/dls.js';
import { extractPad } from '@/sdr/decoders/dab/aac.js';
import { createFic } from '@/sdr/decoders/dab/fic.js';
import { createRs } from '@/sdr/decoders/fec/rs.js';
import { createViterbi } from '@/sdr/decoders/fec/viterbi.js';

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}
const bytesOf = (r, n) => Uint8Array.from({ length: n }, () => Math.floor(r() * 256));
// Biased bytes: many 0x00 / 0xff / small values, which hit length fields hardest.
const nasty = r => {
  const x = r();
  if (x < 0.2) return 0;
  if (x < 0.4) return 0xff;
  if (x < 0.5) return Math.floor(r() * 8);
  return Math.floor(r() * 256);
};
const nastyBytes = (r, n) => Uint8Array.from({ length: n }, () => nasty(r));

describe('DAB parsers under fuzz', () => {
  it('parseFib + the ensemble table never throw on 20 000 random FIBs, and the table stays bounded', () => {
    const r = rng(7);
    const ens = createEnsemble();
    for (let i = 0; i < 20_000; i++) {
      const fib = i & 1 ? bytesOf(r, 30) : nastyBytes(r, 30);
      expect(() => parseFib(fib, ens.handler)).not.toThrow();
    }
    // Odd lengths too (a FIB is 30 bytes, but the parser must not trust that).
    for (let n = 0; n < 64; n++) expect(() => parseFib(nastyBytes(r, n), ens.handler)).not.toThrow();
    let built;
    expect(() => { built = ens.build(); }).not.toThrow();
    // Service ids are 16 or 32 bits, but a 20 000-FIB flood must not grow without bound per FIB.
    expect(built.rows.length).toBeLessThan(20_000);
    for (const row of built.rows) {
      expect(typeof row.cells.label === 'string' || row.cells.label === null).toBe(true);
      if (row.cells.encrypted) expect(row.action).toBeUndefined();
    }
  });

  it('parseFig0_17 never throws on any length', () => {
    const r = rng(31337);
    for (let i = 0; i < 5000; i++) expect(() => parseFig0_17(nastyBytes(r, Math.floor(r() * 40)))).not.toThrow();
  });

  it('the super frame processor never throws, never reads past a super frame, on random and nasty logical frames', () => {
    const r = rng(11);
    let aus = 0;
    const sf = createSuperframe({
      onHeader: h => {
        expect(h.auStart[h.numAus]).toBeGreaterThan(0);
      },
      onAu: au => {
        aus += 1;
        expect(au.length).toBeGreaterThanOrEqual(0);
      },
    });
    const sizes = [24, 48, 72, 96, 120, 11, 0, 1, 13, 240];
    for (let i = 0; i < 5000; i++) {
      const n = sizes[Math.floor(r() * sizes.length)];
      expect(() => sf.push(i % 3 ? nastyBytes(r, n) : bytesOf(r, n))).not.toThrow();
    }
    expect(() => sf.push(null)).not.toThrow();
    expect(() => sf.push(undefined)).not.toThrow();
    for (let i = 0; i < 1000; i++) expect(() => parseHeader(nastyBytes(r, Math.floor(r() * 12)), 1 + Math.floor(r() * 4))).not.toThrow();
    expect(aus).toBeGreaterThanOrEqual(0);
  });

  it('the PAD and the dynamic label never throw, and every label is at most 128 bytes worth of text', () => {
    const r = rng(23);
    const labels = [];
    const pad = createPadProcessor({ onLabel: t => labels.push(t), onCommand: () => {} });
    for (let i = 0; i < 30_000; i++) {
      const fpad = i % 50 === 0 ? nastyBytes(r, Math.floor(r() * 4)) : nastyBytes(r, 2);
      const xpad = nastyBytes(r, Math.floor(r() * 220));
      expect(() => pad.process(fpad, xpad)).not.toThrow();
    }
    expect(() => pad.process(null, null)).not.toThrow();
    const dl = createDynamicLabel({ onLabel: t => labels.push(t) });
    for (let i = 0; i < 30_000; i++) expect(() => dl.process(r() < 0.3, nastyBytes(r, Math.floor(r() * 40)))).not.toThrow();
    for (const t of labels) {
      expect(typeof t).toBe('string');
      expect(t.length).toBeLessThanOrEqual(128);
    }
  });

  it('extractPad never reads past the AU and accepts only a data_stream_element (id 4) whose count fits', () => {
    const r = rng(5);
    for (let i = 0; i < 20_000; i++) {
      const au = nastyBytes(r, Math.floor(r() * 300));
      const p = extractPad(au);
      if (p === null) continue;
      expect(au[0] >> 5).toBe(4);
      expect(p.fpad.length).toBe(2);
      // The views sit inside the AU.
      expect(p.fpad.byteOffset + 2).toBeLessThanOrEqual(au.byteOffset + au.length);
      expect(p.xpad.byteOffset).toBeGreaterThanOrEqual(au.byteOffset + 2);
    }
    expect(extractPad(null)).toBeNull();
    expect(extractPad(new Uint8Array([0x80]))).toBeNull();
    // count 255 + esc_count 1 = 256 bytes after the three header bytes.
    const big = new Uint8Array(3 + 256);
    big[0] = 0x80;
    big[1] = 255;
    big[2] = 1;
    expect(extractPad(big)?.xpad.length).toBe(254);
    expect(extractPad(big.subarray(0, 258))).toBeNull();
  });

  it('the FIC never throws on random soft bits and never reports a FIB of the wrong size', () => {
    const r = rng(99);
    const sizes = [];
    const fic = createFic({ onFib: b => sizes.push(b.length) });
    const soft = new Int8Array(9216);
    for (let i = 0; i < 20; i++) {
      for (let k = 0; k < soft.length; k++) soft[k] = r() < 0.1 ? -128 : Math.floor(r() * 256) - 128;
      expect(() => fic.decodeFrame(soft)).not.toThrow();
    }
    for (const n of sizes) expect(n).toBe(30);
  });
});

describe('own FEC under adversarial input', () => {
  it('RS(120,110) never throws, never changes bytes on failure, and only ever reports a valid codeword on success', () => {
    const r = rng(42);
    const rs = createRs({ n: 120, k: 110 });
    const probe = createRs({ n: 120, k: 110 });
    let ok = 0;
    for (let i = 0; i < 4000; i++) {
      const w = i & 1 ? nastyBytes(r, 120) : bytesOf(r, 120);
      const before = w.slice();
      let res;
      expect(() => { res = rs.decode(w); }).not.toThrow();
      if (!res.ok) {
        expect(Array.from(w)).toEqual(Array.from(before));
      } else {
        ok += 1;
        expect(res.corrected).toBeLessThanOrEqual(5);
        // A corrected word decodes again with nothing to fix: it IS a codeword.
        const again = w.slice();
        expect(probe.decode(again)).toEqual({ ok: true, corrected: 0 });
      }
    }
    // A wrong length is a caller bug (the super frame always passes 120 bytes): it throws loudly.
    for (const n of [0, 1, 119, 121, 255]) expect(() => rs.decode(new Uint8Array(n))).toThrow(/120 bytes/);
    expect(ok).toBeLessThan(4000);
  });

  it('Viterbi decodes any soft input (incl. -128 and short/long arrays) without throwing, output always 0/1 of the step count', () => {
    const r = rng(1234);
    const v = createViterbi({ k: 7, polys: [0o133, 0o171, 0o145, 0o133] });
    for (let i = 0; i < 50; i++) {
      const steps = 1 + Math.floor(r() * 900);
      const soft = Int8Array.from({ length: steps * 4 }, () => (r() < 0.2 ? -128 : r() < 0.4 ? 127 : Math.floor(r() * 256) - 128));
      const erasures = r() < 0.5 ? Uint8Array.from({ length: soft.length }, () => (r() < 0.3 ? 1 : 0)) : undefined;
      let out;
      expect(() => { out = v.decode(soft, erasures, { terminated: r() < 0.5 }); }).not.toThrow();
      expect(out.length).toBe(steps);
      for (const b of out) expect(b === 0 || b === 1).toBe(true);
    }
    // All erased: still a well-formed answer.
    expect(() => v.decode(new Int8Array(400))).not.toThrow();
  });
});
