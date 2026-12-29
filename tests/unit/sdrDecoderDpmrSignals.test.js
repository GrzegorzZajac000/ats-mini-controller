// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The dPMR receiver on synthetic
// 4FSK in 6.25 kHz (starting values, tuned
// against this generator only): a full item (header + superframe + end)
// through process() decodes to the same rows as the bit path, survives a
// carrier offset and noise, acquires mid-transmission, holds through
// missed frames and drops the lock, and reads a packet-data header off
// the air. The signals are built HERE from the clean-room specification (nothing from
// src/sdr/decoders): the 4FSK phase path at 24 kS/s. IDs are made up.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/dpmr/decoder.js';
import { demodulate } from '@/sdr/decoders/dpmr/phy.js';
import * as g from './helpers/dpmrGen.js';

const CALLED = 2100123;
const CALLING = 2100456;
const RATE = 24_000;

const feedIq = (dec, iq, atMs = 0, step = 6000) => {
  for (let at = 0; at < iq.I.length; at += step) {
    dec.process(
      { I: iq.I.subarray(at, at + step), Q: iq.Q.subarray(at, at + step) },
      RATE,
      atMs + (at / RATE) * 1000,
    );
  }
};
const kinds = snap => snap.list.rows.map(r => r.kind);

describe('dPMR receiver on 4FSK', () => {
  it('decodes a full item off the air to the same rows as the bit path', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    const iq = g.dpmrIq(item);
    const air = createDecoder({});
    feedIq(air, iq);
    const airRows = air.snapshot().list.rows;
    expect(kinds(air.snapshot())).toEqual(['call', 'end']);
    expect(airRows[0]).toMatchObject({ src: CALLING, dst: CALLED });
    expect(air.stats().cchOk).toBe(4);

    const bits = createDecoder({});
    bits.writeBits(item, 0);
    expect(JSON.stringify(airRows)).toBe(JSON.stringify(bits.snapshot().list.rows));
  });

  it('the demodulator recovers the bit stream exactly on a clean signal', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    const iq = g.dpmrIq(item);
    const { bits } = demodulate(iq.I, iq.Q, { rateHz: RATE });
    expect(bits.slice(0, item.length)).toEqual(item);
  });

  it('survives a carrier offset and noise', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    const iq = g.dpmrIq(item, { offsetHz: 60, noiseStd: 0.05, seed: 21 });
    const dec = createDecoder({});
    feedIq(dec, iq);
    expect(kinds(dec.snapshot())).toEqual(['call', 'end']);
    expect(dec.snapshot().list.rows[0]).toMatchObject({ src: CALLING, dst: CALLED });
  });

  it('acquires mid-transmission on an FS2 opener', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    // Cut the header off: the receiver joins at the first payload frame.
    const cut = item.slice(392);
    const iq = g.dpmrIq(cut);
    const dec = createDecoder({});
    feedIq(dec, iq);
    expect(dec.stats().cchOk).toBe(4);
    expect(kinds(dec.snapshot())).toEqual(['end']);
  });

  it('joins a looping transmission mid-loop off the symbol grid (a browser join)', () => {
    // Six loops, joined 101 bits in: half a symbol off the grid, the first
    // sync word cut. The old one-shot 60-symbol grid never locked here;
    // the lockless retry re-acquires over half a second, which spans a
    // whole loop, so the next header sync sets the grid.
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    const loop = [...item, ...item, ...item, ...item, ...item, ...item];
    const iq = g.dpmrIq(loop);
    const cut = { I: iq.I.subarray(505), Q: iq.Q.subarray(505) };
    const dec = createDecoder({});
    feedIq(dec, cut);
    expect(dec.stats().headersOk).toBeGreaterThanOrEqual(1);
    const call = dec.snapshot().list.rows.find(r => r.kind === 'call');
    expect(call).toMatchObject({ src: CALLING, dst: CALLED });
  });

  it('holds through missed frames, then drops the lock and recovers', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    // Corrupt all four payload frames beyond the CRC (flip 12 bits each).
    const broken = [...item];
    for (let f = 0; f < 4; f++) {
      for (let k = 0; k < 12; k++) broken[392 + f * 384 + 24 + k * 6] ^= 1;
    }
    const dec = createDecoder({});
    dec.writeBits(broken, 0);
    const s = dec.stats();
    expect(s.cchOk).toBe(0);
    expect(s.cchBad).toBe(4);
    // Four misses stay under the hold count: no drop yet, the END still lands.
    expect(s.drops).toBe(0);
    expect(kinds(dec.snapshot())).toEqual(['call', 'end']);
  });

  it('drops after a long garbage run and locks the next item', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    const garbage = Array.from({ length: 12 * 384 }, (_, i) => (i * 11 + 5) % 3 === 0 ? 1 : 0);
    const dec = createDecoder({});
    dec.writeBits([...item.slice(0, 392), ...garbage], 0);
    expect(dec.stats().drops).toBeGreaterThanOrEqual(1);
    dec.writeBits(item, 5000);
    const snap = dec.snapshot();
    expect(snap.list.rows.filter(r => r.kind === 'call')).toHaveLength(2);
  });

  it('reads a packet-data header off the air', () => {
    const bits = [...g.packetHeaderFrame(g.buildMi({ mt: 0, m: 4, called: CALLED, calling: 555 })), ...g.endFrame()];
    const iq = g.dpmrIq(bits);
    const dec = createDecoder({});
    feedIq(dec, iq);
    expect(kinds(dec.snapshot())).toEqual(['data', 'end']);
  });
});

describe('dPMR re-acquires after an earlier lock', () => {
  it('a prior lock does not stop a later off-grid join from locking (lock state, not a lock count)', () => {
    const a = g.dpmrIq(g.transmissionItem({ mi: g.buildMi({ mt: 0, called: 111, calling: 222 }) }));
    const itemB = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: 333, calling: 444 }) });
    const b = g.dpmrIq(Array(30).fill(itemB).flat(), { seed: 11 });
    const run = prior => {
      const dec = createDecoder({});
      let t = 0;
      const feed = iq => {
        for (let at = 0; at < iq.I.length; at += 6000) {
          dec.process({ I: iq.I.subarray(at, at + 6000), Q: iq.Q.subarray(at, at + 6000) }, RATE, t);
          t += 250;
        }
      };
      if (prior) feed(a);
      // 1005 samples in: off the symbol grid, the first sync word cut.
      feed({ I: b.I.subarray(1005), Q: b.Q.subarray(1005) });
      return dec.snapshot().list.rows.filter(r => r.kind === 'call' && r.src === 444).length;
    };
    const without = run(false);
    expect(without).toBeGreaterThan(15);
    expect(run(true)).toBeGreaterThanOrEqual(without - 2);
  }, 60_000);
});

// A block-rate change starts a new demodulator; bits it emits are
// never joined with bits still buffered from the old rate.
describe('dPMR block-rate change', () => {
  const feedAt = (dec, iq, rate, atMs) => {
    for (let at = 0; at < iq.I.length; at += 4800) {
      dec.process({ I: iq.I.subarray(at, at + 4800), Q: iq.Q.subarray(at, at + 4800) }, rate, atMs + (at / rate) * 1000);
    }
  };
  const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });

  it('positive control: the whole item at the second rate decodes its header', () => {
    const frames = [];
    const dec = createDecoder({ onBurst: b => frames.push(b.frame) });
    feedAt(dec, g.dpmrIq(item, { rateHz: 48_000 }), 48_000, 0);
    expect(frames).toContain('message');
  });

  it('a header split across a rate change is never decoded, and the counters survive', () => {
    for (const k of [140, 180, 250]) {
      const frames = [];
      const dec = createDecoder({ onBurst: b => frames.push(b.frame) });
      feedAt(dec, g.dpmrIq(item.slice(0, k)), RATE, 0);
      const before = dec.stats();
      feedAt(dec, g.dpmrIq(item.slice(k), { rateHz: 48_000 }), 48_000, (k / 4.8));
      expect(frames).not.toContain('message');
      expect(dec.snapshot().list.rows.filter(r => r.kind === 'call')).toEqual([]);
      for (const [key, v] of Object.entries(before)) {
        if (typeof v === 'number') expect(dec.stats()[key]).toBeGreaterThanOrEqual(v);
      }
    }
  });
});
