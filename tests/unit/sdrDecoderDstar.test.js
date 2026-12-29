// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The D-STAR receiver on the bit
// path (tests/unit/helpers/dstarGen.js): headers
// open field-exact call rows, data-packet headers count without parsing,
// slow-data bytes accumulate on the open call, the terminator and the 1 s
// timeout close it, blanked bits change nothing observable, and
// callsigns sit on live rows only, never in stats(). Callsigns
// in examples are made up.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/dstar/decoder.js';
import { dataBytesOf, isSyncPosition } from '@/sdr/decoders/dstar/phy.js';
import * as g from './helpers/dstarGen.js';

const runBits = (bits, atMs = 1000) => {
  const bursts = [];
  const dec = createDecoder({ onBurst: b => bursts.push(b) });
  dec.writeBits(bits, atMs);
  return { dec, bursts, snap: dec.snapshot(), stats: dec.stats() };
};
const kinds = snap => snap.list.rows.map(r => r.kind);

describe('D-STAR headers', () => {
  it('a voice header opens a field-exact call row', () => {
    const header = g.buildHeader({ own1: 'SQ1ABC', companion: 'CQCQCQ' });
    const { snap, stats } = runBits(g.shortPacket(header));
    expect(kinds(snap)).toEqual(['call']);
    const row = snap.list.rows[0];
    expect(row).toMatchObject({
      kind: 'call', from: 'SQ1ABC', to: 'CQCQCQ', via: 'direct', direct: true,
      slowFrames: 1, slowLast: '01 02 03', ended: true,
    });
    expect(row.text).toContain('SQ1ABC');
    expect(row.text).toContain('CQCQCQ');
    expect(row.text).toContain('End of transmission');
    expect(typeof row.durationMs).toBe('number');
    expect(Object.keys(row).sort()).toEqual(['atMs', 'direct', 'durationMs', 'ended', 'from', 'key', 'kind', 'labels', 'slowFrames', 'slowLast', 'text', 'to', 'via']);
    expect(stats.calls).toBe(1);
    expect(stats.headersOk).toBe(1);
  });

  it('a repeater-routed header names the route and is not direct', () => {
    const header = g.buildHeader({ dstRpt: 'SR1ABC A', depRpt: 'SR1ABC G', flag1: 0x40 });
    const { snap } = runBits(g.shortPacket(header));
    expect(snap.list.rows[0]).toMatchObject({ direct: false, via: 'SR1ABC A/SR1ABC G' });
  });

  it('a data-packet header (Flag 1 bit 7) counts without parsing', () => {
    const header = g.buildHeader({ flag1: 0x80 });
    const { snap, stats } = runBits(g.shortPacket(header));
    expect(kinds(snap)).toEqual(['data']);
    expect(snap.list.rows[0]).toMatchObject({ kind: 'data', ended: true });
    expect(snap.list.rows[0].text).toContain('not parsed');
    expect(stats.dataHeaders).toBe(1);
    expect(stats.calls).toBe(0);
  });

  it('a P_FCS-broken header opens nothing', () => {
    const header = g.buildHeader({});
    const broken = [...header];
    broken[10] ^= 0x04;
    const pkt = g.shortPacket(broken);
    const { snap, stats } = runBits(pkt);
    expect(snap.list.rows).toEqual([]);
    expect(stats.headersOk).toBe(0);
    expect(stats.headersBad).toBeGreaterThan(0);
  });

  it('slow-data bytes accumulate on the open call across the 21-frame cycle', () => {
    expect(isSyncPosition(0)).toBe(true);
    expect(isSyncPosition(21)).toBe(true);
    expect(isSyncPosition(1)).toBe(false);
    const header = g.buildHeader({});
    const frames = [{ sync: true }];
    for (let i = 1; i < 22; i++) frames.push({ data: [i & 0xff, 0x00, 0x00] });
    const { snap, stats } = runBits(g.voicePacket(header, frames));
    const row = snap.list.rows[0];
    // Frames 1–20 are user frames; frame 21 is sync again.
    expect(row.slowFrames).toBe(20);
    expect(row.slowLast).toBe('14 00 00');
    expect(row.ended).toBe(true);
    expect(stats.slowData).toBe(20);
    expect(stats.syncOk).toBe(2);
  });

  it('dataBytesOf reads the first data bit as the MSB', () => {
    const frame = [...new Array(72).fill(0), 1, 0, 0, 0, 0, 0, 0, 1, ...new Array(16).fill(0)];
    expect(dataBytesOf(frame)).toEqual([0x81, 0x00, 0x00]);
  });

  it('a header without a terminator stays open; the 1 s timeout closes it', () => {
    const header = g.buildHeader({});
    const pkt = g.shortPacket(header).slice(0, 64 + 15 + 660 + 96);
    const dec = createDecoder({});
    dec.writeBits(pkt, 5000);
    expect(dec.snapshot().list.rows[0].ended).toBe(false);
    dec.writeBits([], 7000);
    const row = dec.snapshot().list.rows[0];
    expect(row.ended).toBe(true);
    expect(row.durationMs).toBeNull();
    expect(row.text).toContain('timed out');
    expect(dec.stats().timeouts).toBe(1);
  });

  it('a new header while a call is open ends it as replaced, counted apart from timeouts', () => {
    const open = g.shortPacket(g.buildHeader({ own1: 'SQ1AAA' })).slice(0, 64 + 15 + 660 + 96);
    const next = g.shortPacket(g.buildHeader({ own1: 'SQ1BBB' }));
    const dec = createDecoder({});
    let t = 5000;
    dec.writeBits(open, t);
    // Noise until the lock drops (a lock reads no headers); the call has
    // not timed out yet: it still waits when the next header comes.
    const rand = g.rng(3);
    for (let i = 0; i < 40 && dec.stats().drops === 0; i++) {
      t += 50;
      dec.writeBits(Array.from({ length: 240 }, () => (rand() < 0.5 ? 1 : 0)), t);
    }
    expect(dec.stats()).toMatchObject({ drops: 1, timeouts: 0 });
    expect(dec.snapshot().list.rows[0].ended).toBe(false);
    dec.writeBits(next, t + 50);
    const [first, second] = dec.snapshot().list.rows;
    expect(first).toMatchObject({ from: 'SQ1AAA', ended: true, durationMs: null });
    expect(first.text).not.toContain('timed out');
    expect(first.labels.at(-1)).toEqual(['SdrDecoderDstar.rows.replaced']);
    expect(second).toMatchObject({ from: 'SQ1BBB' });
    expect(dec.stats()).toMatchObject({ replaced: 1, timeouts: 0 });
  });

  it('two packets in one chunk open two calls', () => {
    const a = g.shortPacket(g.buildHeader({ own1: 'SQ1AAA' }));
    const b = g.shortPacket(g.buildHeader({ own1: 'SQ1BBB' }));
    const { snap, stats } = runBits([...a, ...b]);
    expect(kinds(snap)).toEqual(['call', 'call']);
    expect(snap.list.rows.map(r => r.from)).toEqual(['SQ1AAA', 'SQ1BBB']);
    expect(stats.calls).toBe(2);
    expect(stats.ends).toBe(2);
  });

  it('flipping every blanked bit changes nothing observable', () => {
    const header = g.buildHeader({});
    // All-zero voice and slow-data: flipped to all-ones, still far from
    // the terminator tail and the M-sequences, so no parser verdict moves.
    const frames = [{ sync: true }, { data: [0x00, 0x00, 0x00] }, { data: [0x00, 0x00, 0x00] }];
    const pkt = g.voicePacket(header, frames);
    const base = runBits(pkt);
    const flipped = [...pkt];
    const headLen = 64 + 15 + 660;
    for (let f = 0; f < 3; f++) {
      const at = headLen + f * 96;
      for (let i = 0; i < 72; i++) flipped[at + i] ^= 1; // voice bits, every frame
      // Slow-data bytes of user frames only: the sync-substituted word of
      // frame 0 is detected and counted, never blanked, so it stays.
      if (f !== 0) for (let i = 72; i < 96; i++) flipped[at + i] ^= 1;
    }
    const other = runBits(flipped);
    // labels is the text's translatable twin: it carries the bytes too.
    const strip = rows => rows.map(({ slowLast, text, labels, ...rest }) => rest);
    expect(strip(other.snap.list.rows)).toEqual(strip(base.snap.list.rows));
    expect(other.stats).toEqual(base.stats);
    // The bytes are still carried: the flipped packet reports FF.
    expect(other.snap.list.rows[0].slowLast).toBe('FF FF FF');
  });

  it('seeded noise locks nothing and opens no rows', () => {
    const rand = g.rng(20261031);
    const noise = Array.from({ length: 4800 }, () => (rand() > 0.5 ? 1 : 0));
    const { snap, stats } = runBits(noise);
    expect(snap.list.rows).toEqual([]);
    expect(stats.headersOk).toBe(0);
    expect(stats.locks).toBe(0);
  });

  it('rows are frozen and the stats carry no callsigns', () => {
    const { snap, stats } = runBits(g.shortPacket(g.buildHeader({ own1: 'SQ1ABC' })));
    for (const row of snap.list.rows) expect(Object.isFrozen(row)).toBe(true);
    expect(Object.isFrozen(snap.list.rows)).toBe(true);
    expect(JSON.stringify(stats)).not.toContain('SQ1ABC');
  });

  it('the table groups one row per (kind, from, to)', () => {
    const a = g.shortPacket(g.buildHeader({ own1: 'SQ1AAA' }));
    const b = g.shortPacket(g.buildHeader({ own1: 'SQ1AAA' }));
    const { snap } = runBits([...a, ...b]);
    expect(snap.table.columns.map(c => c.key)).toEqual(['kind', 'from', 'to', 'lastAtMs', 'count']);
    expect(snap.table.rows).toHaveLength(1);
    expect(snap.table.rows[0].cells).toMatchObject({ kind: 'call', from: 'SQ1AAA', to: 'CQCQCQ', count: 2 });
  });
});

describe('D-STAR on noise after a call, memory, rates', () => {
  it('an unterminated call followed by noise: the lock drops, the timeout ends the row, text stays bounded', () => {
    const header = g.buildHeader({});
    const pkt = g.voicePacket(header, [{ sync: true }, { data: [1, 2, 3] }]);
    const unterminated = pkt.slice(0, pkt.length - g.TERMINATOR.length);
    const dec = createDecoder({});
    let t = 1000;
    dec.writeBits(unterminated, t);
    const rand = g.rng(1);
    // 60 s of random bits in 100 ms chunks, written in stream time.
    for (let s = 0; s < 600; s++) {
      t += 100;
      dec.writeBits(Array.from({ length: 480 }, () => (rand() < 0.5 ? 1 : 0)), t);
    }
    const s = dec.stats();
    expect(s.drops).toBeGreaterThanOrEqual(1);
    const row = dec.snapshot().list.rows[0];
    expect(row.ended).toBe(true);
    // Only frames heard before the lock dropped count; the text carries the last slow-data only.
    expect(row.slowFrames).toBeLessThan(50);
    expect(row.text.length).toBeLessThan(200);
    expect(row.text.match(/slow-data/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });

  it('slow-data shows only the latest bytes (the count rides slowFrames)', () => {
    const header = g.buildHeader({});
    const frames = [{ sync: true }];
    for (let i = 1; i < 40; i++) frames.push(i % 21 === 0 ? { sync: true } : { data: [i & 0xff, 0, 0] });
    const { snap } = runBits(g.voicePacket(header, frames));
    const row = snap.list.rows[0];
    expect(row.slowFrames).toBeGreaterThan(30);
    expect(row.text.match(/slow-data/g)).toHaveLength(1);
    expect(row.text).toContain(row.slowLast);
  });

  it('keeps a bounded bit buffer over a long stream', async () => {
    const { createDstarPhy } = await import('@/sdr/decoders/dstar/phy.js');
    const phy = createDstarPhy({});
    const rand = g.rng(5);
    let peak = 0;
    for (let s = 0; s < 400; s++) {
      phy.writeBits(Array.from({ length: 480 }, () => (rand() < 0.5 ? 1 : 0)), s * 100);
      peak = Math.max(peak, phy.buffered());
    }
    // 192 000 bits went in; the buffer holds at most a few frames' worth.
    expect(peak).toBeLessThan(20_000);
  });

  it('ignores rates too low for one sample per bit without throwing', () => {
    const dec = createDecoder({});
    for (const rate of [1, 3, 2399, 0, -5, NaN]) {
      expect(() => dec.process({ I: new Float32Array(100), Q: new Float32Array(100) }, rate, 1000)).not.toThrow();
    }
    expect(dec.snapshot().list.rows).toEqual([]);
  });
});
