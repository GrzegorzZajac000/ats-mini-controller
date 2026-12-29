// App code (not a port).
// Seeded bit flips,
// truncations and garbage never make the `sarsat` parsers or the decoder
// throw, and what they return keeps its shape. Messages are random bit
// strings here (no builder: the point is that nothing is trusted).
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/sarsat/decoder.js';
import { bch1, bch2 } from '@/sdr/decoders/sarsat/bch.js';
import { parseBeacon } from '@/sdr/decoders/sarsat/message.js';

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

describe('sarsat fuzz', () => {
  it('bch1, bch2 and parseBeacon survive 20 000 random, flipped and truncated inputs', () => {
    const r = rng(2024);
    for (let n = 0; n < 20_000; n++) {
      const long = r() < 0.5;
      const len = r() < 0.5 ? (long ? 144 : 112) : Math.floor(r() * 200);
      const bits = Array.from({ length: len }, () => (r() < 0.5 ? 1 : 0));
      if (r() < 0.2 && bits.length) bits[Math.floor(r() * bits.length)] = Math.floor(r() * 5) - 1; // not a bit
      const input = r() < 0.2 ? Uint8Array.from(bits.map(b => b & 1)) : bits;
      for (const fn of [
        () => bch1(input.length === 82 ? input : bits.slice(0, 82)),
        () => bch2(bits.slice(0, 38)),
        () => parseBeacon(input, { long, selfTest: r() < 0.3 }),
      ]) {
        const out = fn();
        expect(out).toBeTypeOf('object');
        if ('ok' in out) expect(typeof out.ok).toBe('boolean');
        else expect(Object.hasOwn(out, 'error') || typeof out.hexId === 'string').toBe(true);
      }
    }
    expect(bch1(null).ok).toBe(false);
    expect(bch2(undefined).ok).toBe(false);
    expect(bch1([1, 0]).ok).toBe(false);
    expect(parseBeacon(undefined).error).toBeDefined();
    expect(parseBeacon('abc', { long: true }).error).toBeDefined();
  });

  it('the decoder takes garbage blocks: NaN, Infinity, empty, huge values, odd lengths, a rate change, a time jump', () => {
    const r = rng(77);
    const d = createDecoder({ rateHz: 120_000, now: () => 0 });
    let at = 0;
    for (let n = 0; n < 60; n++) {
      const len = [0, 1, 7, 500, 8192, 8192, 20_000][Math.floor(r() * 7)];
      const I = new Float32Array(len);
      const Q = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const k = r();
        I[i] = k < 0.02 ? NaN : k < 0.04 ? Infinity : k < 0.06 ? -1e30 : r() * 2 - 1;
        Q[i] = r() * 2 - 1;
      }
      const rate = r() < 0.1 ? [96_000, 0, NaN, 240_000][Math.floor(r() * 4)] : 120_000;
      expect(() => d.process({ I, Q }, rate, r() < 0.2 ? at + 5000 : at)).not.toThrow();
      at += (len / 120_000) * 1000;
    }
    expect(() => d.process(null, 120_000, 0)).not.toThrow();
    expect(() => d.process({ I: new Float32Array(10) }, 120_000, 0)).not.toThrow();
    expect(() => d.process({ I: [1, 2], Q: [1, 2] }, 120_000, 0)).not.toThrow();
    expect(() => d.setSettings({ receiverGrid: 'JO91', other: {} })).not.toThrow();
    expect(() => d.setSettings(undefined)).not.toThrow();
    const view = d.snapshot();
    expect(Array.isArray(view.table.rows)).toBe(true);
    expect(typeof d.stats().messages).toBe('number');
    expect(() => { d.reset(); d.dispose(); }).not.toThrow();
  });
});
