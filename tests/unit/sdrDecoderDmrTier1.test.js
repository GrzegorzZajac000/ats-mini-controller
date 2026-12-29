// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// Tier I continuous transmission reports
// mode 'tier1'; rate-3/4 and rate-1 blocks decode through their CRC judges;
// encrypted payloads are counted, never stored or reported.
import { describe, expect, it } from 'vitest';
import { createLayer2 } from '@/sdr/decoders/dmr/calls.js';
import { createDecoder } from '@/sdr/decoders/dmr/decoder.js';
import { createRowStore } from '@/sdr/decoders/dmr/rows.js';
import * as g from './helpers/dmrGen.js';

const layerBurst = (b, i, { slot = 1, cc = 1, tc = null, tier1 = false, direct = true, atMs = null } = {}) => ({
  atMs: atMs ?? 1000 + i * 60, slot, sync: b.meta.sync ?? null,
  kind: b.meta.kind === 'voice' ? 'voice' : 'data', superframe: b.meta.letter ?? null, cc,
  dataType: b.meta.kind === 'voice' ? null : b.meta.dt,
  emb: null,
  cach: tc !== null ? { at: 1, tc, lcss: 1, payload17: 0 } : null,
  bits: Uint8Array.from(b.bits), direct, syncLost: false, tier1, tc,
  errors: { sync: 0, slotType: 0, emb: 0, tact: 0 },
});

const runLayer = bursts => {
  const events = [];
  const store = createRowStore();
  const layer = createLayer2({
    emit: ev => {
      events.push(ev);
      store.onEvent(ev);
    },
  });
  for (const b of bursts) {
    layer.onBurst(b);
    layer.tick(b.atMs);
  }
  return { events, rows: store.snapshot().list.rows, table: store.snapshot().table.rows, stats: layer.stats() };
};

const feedIq = (d, iq, startMs = 0) => {
  for (let at = 0; at < iq.I.length; at += 1200) {
    d.process({ I: iq.I.subarray(at, at + 1200), Q: iq.Q.subarray(at, at + 1200) }, iq.rateHz, startMs + (at / iq.rateHz) * 1000);
  }
};

const octets = seed => {
  const r = g.rng(seed);
  return Array.from({ length: 18 }, () => Math.floor(r() * 256));
};

describe('Tier I mode reporting', () => {
  // Four MS CACHs carrying one Null Short LC (LCSS 1, 3, 3, 2, AT = 1, TC
  // alternating) latch Tier I; a noisy guard's reads never assemble one.
  const nullCachBursts = (cc, sync, firstTc = 0) => {
    const payloads = g.shortLcPayloads(g.shortLc()).map(p => g.bitsToInt(p, 0, 17));
    return [1, 3, 3, 2].map((lcss, i) => {
      const b = layerBurst(g.idleBurst({ cc, sync }), i, { tc: (firstTc + i) % 2 });
      b.msCach = { at: 1, tc: (firstTc + i) % 2, lcss, payload17: payloads[i], errors: 0, ok: true };
      return b;
    });
  };

  it('a CRC-valid Short LC from MS CACHs latches Tier I; the next call gains mode tier1', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const header = layerBurst(g.lcDataBurst({ cc: 2, octets9: lc, dt: 1, sync: 'msData' }), 4);
    const { events, rows, stats } = runLayer([...nullCachBursts(2, 'msData'), header]);
    expect(stats.tier1Bursts).toBe(2); // the 4th CACH burst and the header
    expect(stats.tier1Calls).toBe(1);
    expect(events.filter(e => e.type === 'call' && e.mode === 'tier1').length).toBeGreaterThan(0);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'call', direct: 'yes' });
    expect(rows[0].text).toContain('Tier I direct mode');
  });

  it('garbage MS CACH reads never latch: no mode, no Tier I text', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const idles = [0, 1, 2, 3, 4, 5].map(i => {
      const b = layerBurst(g.idleBurst({ cc: 2, sync: 'msData' }), i, { tc: i % 2 });
      b.msCach = { at: 1, tc: i % 2, lcss: [1, 3, 0, 2, 1, 2][i], payload17: 0x1234 + i, errors: 0, ok: true };
      return b;
    });
    const header = layerBurst(g.lcDataBurst({ cc: 2, octets9: lc, dt: 1, sync: 'msData' }), 6);
    const { rows, stats } = runLayer([...idles, header]);
    expect(stats.tier1Bursts).toBe(0);
    expect(stats.tier1Calls).toBe(0);
    expect(rows).toHaveLength(1);
    expect(rows[0].text).toBe('Group call 100 from 5000');
  });

  it('a repeater SYNC clears the latch: later calls carry no mode', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const repeater = [layerBurst(g.idleBurst({ cc: 2, sync: 'bsData' }), 4)];
    const fresh = [layerBurst(g.lcDataBurst({ cc: 2, octets9: lc, dt: 1, sync: 'msData' }), 5)];
    const { events } = runLayer([...nullCachBursts(2, 'msData'), ...repeater, ...fresh]);
    const starts = events.filter(e => e.type === 'call' && e.action === 'start');
    expect(starts.length).toBe(1);
    expect(starts[0].mode).toBeNull();
  });

  it('Tier II direct mode (no CACH) never latches: no mode, no Tier I text', () => {
    const call = g.voiceCall({ cc: 2, family: 'ms', lc: g.fullLc({ dst: 100, src: 5000 }), superframes: 1 });
    const d = createDecoder({ rateHz: 24_000, now: () => 0 });
    feedIq(d, g.dmrIq(g.burstTrain({ bursts: call }), {}));
    const snap = d.snapshot();
    expect(snap.list.rows).toHaveLength(1);
    expect(snap.list.rows[0].text).toBe('Group call 100 from 5000');
    expect(snap.table.rows[0].cells.mode).toBeUndefined();
    expect(d.stats().tier1Bursts).toBe(0);
  }, 60_000);

  it('a Tier I voice train end to end: direct calls flagged Tier I, table carries the mode', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const chan = g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1 });
    const d = createDecoder({ rateHz: 24_000, now: () => 0 });
    feedIq(d, g.dmrIq(g.tier1Outbound({ chan1: chan, chan2: chan }), {}));
    const snap = d.snapshot();
    const calls = snap.list.rows.filter(r => r.kind === 'call');
    expect(calls.length).toBeGreaterThan(0);
    for (const row of calls) {
      expect(row.direct).toBe('yes');
      expect(row.text).toContain('Tier I direct mode');
    }
    for (const trow of snap.table.rows) expect(trow.cells.mode).toBe('tier1');
    expect(d.stats().tier1Bursts).toBeGreaterThan(0);
    expect(d.stats().tier1Calls).toBeGreaterThan(0);
  }, 60_000);
});

describe('rate-3/4 and rate-1 messages', () => {
  it('a confirmed rate-3/4 message completes: one data row with exact metadata', () => {
    const user = Array.from({ length: 28 }, (_, i) => (i * 7 + 3) & 255);
    const msg = g.dataMessage({ dpf: 3, gi: 1, dst: 77, src: 78, userOctets: user, coding: 'threeQuarter' });
    expect(msg.bf).toBe(2);
    const bursts = g.dataMessageBursts(msg, { cc: 1, sync: 'msData' }).map((b, i) => layerBurst(b, i));
    const { rows, stats } = runLayer(bursts);
    const data = rows.filter(r => r.kind === 'data');
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      slot: 1, cc: 1, kind: 'data', group: 'yes', src: 78, dst: 77,
      encrypted: false, direct: 'yes', text: 'Confirmed rate-3/4 data: 2 blocks, 28 octets',
    });
    expect(stats.dataBlocksOk).toBe(2);
    expect(stats.dataMessagesOk).toBe(1);
  });

  it('an unconfirmed rate-3/4 message completes without per-block CRCs', () => {
    const user = Array.from({ length: 30 }, (_, i) => (i * 11 + 5) & 255);
    const msg = g.dataMessage({ dpf: 2, dst: 9, src: 10, userOctets: user, coding: 'threeQuarter' });
    const bursts = g.dataMessageBursts(msg, { cc: 1, sync: 'msData' }).map((b, i) => layerBurst(b, i));
    const { rows, stats } = runLayer(bursts);
    expect(rows.filter(r => r.kind === 'data')).toHaveLength(1);
    expect(rows.find(r => r.kind === 'data').text).toBe(`Rate-3/4 data: ${msg.bf} blocks, 32 octets`); // 30 user + 2 pads
    expect(stats.dataMessagesOk).toBe(1);
  });

  it('a confirmed rate-1 message completes with its own mask', () => {
    const user = Array.from({ length: 40 }, (_, i) => (i * 13 + 1) & 255);
    const msg = g.dataMessage({ dpf: 3, dst: 5, src: 6, userOctets: user, coding: 'one' });
    const bursts = g.dataMessageBursts(msg, { cc: 1, sync: 'msData' }).map((b, i) => layerBurst(b, i));
    const { rows, stats } = runLayer(bursts);
    const data = rows.filter(r => r.kind === 'data');
    expect(data).toHaveLength(1);
    expect(data[0].text).toContain('Confirmed rate-1 data');
    expect(stats.dataMessagesOk).toBe(1);
  });

  it('damaged info bits fail the judge: no row, the block is counted (negative control)', () => {
    const user = Array.from({ length: 28 }, (_, i) => (i * 7 + 3) & 255);
    const msg = g.dataMessage({ dpf: 3, gi: 1, dst: 77, src: 78, userOctets: user, coding: 'threeQuarter' });
    const bursts = g.dataMessageBursts(msg, { cc: 1, sync: 'msData' }).map((b, i) => layerBurst(b, i));
    bursts[1].bits = Uint8Array.from(bursts[1].bits);
    // Past what the trellis corrects: the CRC-9 fails this copy, its twin
    // never comes, and the message never completes.
    for (const p of [5, 20, 44, 63, 90, 11, 77, 33, 55, 88, 170, 188, 183, 195, 200, 240]) bursts[1].bits[p] ^= 1;
    const { rows, stats } = runLayer(bursts);
    expect(rows.filter(r => r.kind === 'data')).toHaveLength(0);
    expect(stats.dataBlocksBad).toBeGreaterThan(0);
    expect(stats.dataMessagesOk).toBe(0);
  });

  it('diversity: a failed first copy plus a passing twin consumes once, and counts the fallback', () => {
    const user = Array.from({ length: 12 }, (_, i) => (i * 3 + 9) & 255);
    const msg = g.dataMessage({ dpf: 3, dst: 1, src: 2, userOctets: user, coding: 'threeQuarter' });
    expect(msg.bf).toBe(1);
    const header = layerBurst(g.dataHeaderBurst({ cc: 1, octets12: msg.headerOctets12, sync: 'msData' }), 0);
    const bad = layerBurst(g.trellisBurst({ cc: 1, octets18: msg.blocks[0].octets, sync: 'msData' }), 1, { tc: 0, tier1: true });
    bad.bits = Uint8Array.from(bad.bits);
    // Heavy damage: past what the trellis corrects, so the CRC-9 (not the
    // trellis) fails this copy; a lone flipped bit would decode clean.
    for (const p of [5, 20, 44, 63, 90, 11, 77, 33, 55, 88, 170, 188, 183, 195, 200, 240]) bad.bits[p] ^= 1;
    const good = layerBurst(g.trellisBurst({ cc: 1, octets18: msg.blocks[0].octets, sync: 'msData' }), 2, { tc: 1, tier1: true });
    const { rows, stats } = runLayer([header, bad, good]);
    expect(rows.filter(r => r.kind === 'data')).toHaveLength(1);
    expect(stats.dataBlocksOk).toBe(1);
    expect(stats.diversityFallbacks).toBe(1);
    expect(stats.dataBlocksBad).toBe(0);
  });

  it('Tier I twins (same octets, other channel) are counted, never appended twice', () => {
    const user = Array.from({ length: 30 }, (_, i) => (i * 17 + 2) & 255);
    const msg = g.dataMessage({ dpf: 2, dst: 1, src: 2, userOctets: user, coding: 'threeQuarter' });
    expect(msg.bf).toBe(2);
    const parts = g.dataMessageBursts(msg, { cc: 1, sync: 'msData' });
    // Interleaved as on air: each block then its diversity copy one burst later.
    const bursts = [
      layerBurst(parts[0], 0),
      layerBurst(parts[1], 1, { tc: 0, tier1: true }),
      layerBurst(parts[1], 2, { tc: 1, tier1: true }),
      layerBurst(parts[2], 3, { tc: 0, tier1: true }),
      layerBurst(parts[2], 4, { tc: 1, tier1: true }),
    ];
    const { rows, stats } = runLayer(bursts);
    expect(rows.filter(r => r.kind === 'data')).toHaveLength(1);
    expect(stats.dataBlocksOk).toBe(2);
    expect(stats.dataDuplicates).toBe(2);
  });

  it('a standalone confirmed block with a passing CRC-9 is reported alone with its serial', () => {
    const data = Array.from({ length: 16 }, (_, i) => (i * 5 + 8) & 255);
    const blk = g.confirmedBlock({ data, serial: 9, mask: g.TRELLIS_MASKS.rate34 });
    const { rows } = runLayer([layerBurst(g.trellisBurst({ cc: 1, octets18: blk, sync: 'msData' }), 0)]);
    const found = rows.filter(r => r.kind === 'data');
    expect(found).toHaveLength(1);
    expect(found[0].text).toBe('Confirmed rate-3/4 data: 1 block, 16 octets, serial 9');
  });

  it('a Tier I data train end to end: both channels complete, one row, the rest counted', () => {
    const user = Array.from({ length: 28 }, (_, i) => (i * 7 + 3) & 255);
    const msg = g.dataMessage({ dpf: 3, gi: 1, dst: 77, src: 78, userOctets: user, coding: 'threeQuarter' });
    const chan = g.dataMessageBursts(msg, { cc: 1, sync: 'msData' });
    const d = createDecoder({ rateHz: 24_000, now: () => 0 });
    feedIq(d, g.dmrIq(g.tier1Outbound({ chan1: chan, chan2: chan }), {}));
    const snap = d.snapshot();
    const data = snap.list.rows.filter(r => r.kind === 'data');
    expect(data).toHaveLength(1);
    expect(data[0].text).toBe('Confirmed rate-3/4 data: 2 blocks, 28 octets');
    expect(data[0].mode).toBeUndefined(); // list rows keep the frozen shape
    expect(snap.table.rows.find(r => r.cells.kind === 'data').cells.mode).toBe('tier1');
    expect(d.stats().dataMessages).toBe(2); // both channels decoded, one row above: the rest counted, not reported
  }, 60_000);
});

describe('privacy stop points for rate-3/4 and rate-1', () => {
  it('an encrypted call: DT 8/10 payloads are counted, never stored or reported', () => {
    // One payload per run, arriving mid-call while the privacy flag holds
    // (a payload ends the speech item, so a second one would be standalone).
    for (const secret of [
      g.trellisBurst({ cc: 2, octets18: octets(3), sync: 'msData' }),
      g.rate1Burst({ cc: 2, data22: octets(4).slice(0, 16).concat(octets(4).slice(0, 6)), serial: 2, sync: 'msData' }),
    ]) {
      const lc = g.fullLc({ so: g.serviceOptions({ privacy: true }), dst: 9, src: 10 });
      const header = g.lcDataBurst({ cc: 2, octets9: lc, dt: 1, sync: 'msData' });
      const voiceA = g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1, header: false, terminator: false })[0];
      const bursts = [
        layerBurst(header, 0, { slot: 1, cc: 2 }),
        layerBurst(voiceA, 1, { slot: 1, cc: 2 }),
        layerBurst(secret, 2, { slot: 1, cc: 2 }),
      ];
      const { rows, stats } = runLayer(bursts);
      expect(rows.filter(r => r.kind === 'call')[0]).toMatchObject({ encrypted: true });
      expect(rows.filter(r => r.kind === 'data')).toHaveLength(0);
      expect(stats.payloadCounted).toBeGreaterThan(0);
      expect(stats.dataBlocksOk).toBe(0);
      expect(stats.encryptedCalls).toBeGreaterThan(0);
    }
  });

  it('streams differing only in DT 8/10 info bits of an encrypted call give identical output', () => {
    const mk = seed => {
      const lc = g.fullLc({ so: g.serviceOptions({ privacy: true }), dst: 9, src: 10 });
      const call = g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1 });
      const payloads = [
        g.trellisBurst({ cc: 2, octets18: octets(seed), sync: 'msData' }),
        g.trellisBurst({ cc: 2, octets18: octets(seed + 50), sync: 'msData' }),
      ];
      return [...call, ...payloads];
    };
    const run = trains => {
      const d = createDecoder({ rateHz: 24_000, now: () => 0 });
      feedIq(d, g.dmrIq(g.burstTrain({ bursts: trains }), {}));
      const snap = d.snapshot();
      return JSON.stringify([snap.list.rows, snap.table.rows, d.stats()]);
    };
    const a = run(mk(3));
    const b = run(mk(90));
    expect(JSON.parse(a)[0].length).toBeGreaterThan(0); // positive control: real rows come out
    expect(a).toBe(b);
  }, 120_000);
});
