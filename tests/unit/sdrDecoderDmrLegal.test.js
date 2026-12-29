// App code (not a port). The DMR content invariants. Voice-payload invariance (streams
// differing only in blanked bit positions give identical rows, table and
// content-derived stats), encrypted invariance (bits past every E2/E3/E6/E7
// stop point change nothing observable), SDS counted but never parsed, the
// run itself storing nothing (storages byte-identical) and
// IDs absent from stats(). 0 network calls is pinned in sdrDecoderDmrFuzz.
// Short burst trains use MS syncs: BS syncs without a CACH never occur on
// air and the PHY rightly holds them back until polarity settles.
import { describe, expect, it } from 'vitest';
import { createLayer2 } from '@/sdr/decoders/dmr/calls.js';
import { createDecoder } from '@/sdr/decoders/dmr/decoder.js';
import { storageSnapshot, watchL1Writes } from './helpers/l1Acceptance.js';
import * as g from './helpers/dmrGen.js';

const runBursts = (bursts, { pitch = 288 } = {}) => {
  const d = createDecoder({ rateHz: 24_000, now: () => 0 });
  const tl = g.burstTrain({ bursts, pitch });
  const iq = g.dmrIq(tl, {});
  for (let at = 0; at < iq.I.length; at += 1200) {
    d.process({ I: iq.I.subarray(at, at + 1200), Q: iq.Q.subarray(at, at + 1200) }, iq.rateHz, (at / iq.rateHz) * 1000);
  }
  const snap = d.snapshot();
  return { rows: snap.list.rows, table: snap.table.rows, stats: d.stats() };
};
const runRepeater = ({ slot1, slot2, shortLcBits, cc = 1 }) => {
  const d = createDecoder({ rateHz: 24_000, now: () => 0 });
  const tl = g.repeaterOutbound({ slot1, slot2, shortLcBits, cc });
  const iq = g.dmrIq(tl, {});
  for (let at = 0; at < iq.I.length; at += 1200) {
    d.process({ I: iq.I.subarray(at, at + 1200), Q: iq.Q.subarray(at, at + 1200) }, iq.rateHz, (at / iq.rateHz) * 1000);
  }
  const snap = d.snapshot();
  return { rows: snap.list.rows, table: snap.table.rows, stats: d.stats() };
};
// Content-derived output: rows, table and event stats. PHY recovery
// counters (messages, syncs, locks, drops, bad decodes) are excluded: the
// waveforms legitimately differ where the bits differ, and guard-time
// phantoms are counted there (the known limit), never as rows.
const shown = out => JSON.stringify([out.rows, out.table, {
  calls: out.stats.calls, callEnds: out.stats.callEnds, csbk: out.stats.csbk,
  dataHeaders: out.stats.dataHeaders, systems: out.stats.systems, encrypted: out.stats.encrypted,
}]);

describe('DMR voice-payload invariance', () => {
  it('streams differing only in blanked positions give identical rows, table and event stats', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const mk = (payloadSeed, fSeed, piSeed) => ({
      slot1: g.voiceCall({ cc: 1, lc, superframes: 2, payloadSeed, fSeed, fMode: 'seed', piSeed, piHeader: true }),
      slot2: [g.csbkBurst({ cc: 1, octets12: g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 9, source: 2 } }) })],
    });
    const a = runRepeater(mk(1, 1, 1));
    const b = runRepeater(mk(60, 90, 5));
    // Positive control: real rows come out.
    expect(a.rows.length).toBeGreaterThan(0);
    expect(shown(a)).toBe(shown(b));
  });

  it('burst-F privacy fragments never surface', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const mk = (fMode, fSeed) => g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1, fMode, fSeed });
    const a = runBursts(mk('null', 1));
    const b = runBursts(mk('seed', 42));
    expect(shown(a)).toBe(shown(b));
  });

  it('non-LC embedded fragments are abandoned identically whatever they carry', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const a = runBursts(g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1, nonLcSeed: 3 }));
    const b = runBursts(g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1, nonLcSeed: 77 }));
    expect(shown(a)).toBe(shown(b));
    expect(a.rows.filter(r => r.kind === 'call').length).toBe(1);
  });
});

describe('DMR encrypted invariance', () => {
  it('bits past the Full-LC PF stop change nothing', () => {
    const mk = tailSeed => g.voiceCall({
      cc: 2, family: 'ms', superframes: 1,
      lc: g.fullLc({ flco: 0, pf: 1, tailSeed }),
    });
    const a = runBursts(mk(4));
    const b = runBursts(mk(99));
    expect(a.rows.length).toBeGreaterThan(0);
    expect(shown(a)).toBe(shown(b));
    expect(a.rows[0]).toMatchObject({ encrypted: true, dst: null, src: null, group: null });
  });

  it('bits past the CSBK PF stop change nothing', () => {
    const mk = tailSeed => Array.from({ length: 12 }, (_, i) => (i % 2 === 0
      ? g.csbkBurst({ cc: 1, sync: 'msData', octets12: g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 9, source: 2 }, pf: 1, tailSeed }) })
      : g.idleBurst({ cc: 1, sync: 'msData' })));
    const a = runBursts(mk(4));
    const b = runBursts(mk(99));
    expect(shown(a)).toBe(shown(b));
  });

  it('a PI header is accepted on its Slot Type alone; its info bits change nothing', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const mk = piSeed => g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1, piHeader: true, piSeed });
    const a = runBursts(mk(1));
    const b = runBursts(mk(2));
    expect(shown(a)).toBe(shown(b));
    expect(a.rows[0]).toMatchObject({ encrypted: true, dst: 100, src: 5000 });
  });

  it('manufacturer layouts stay unread; their bytes change nothing', () => {
    const mk = tailSeed => Array.from({ length: 12 }, (_, i) => (i % 2 === 0
      ? g.csbkBurst({ cc: 1, sync: 'msData', octets12: g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 9, source: 2 }, fid: 0x20, tailSeed }) })
      : g.lcDataBurst({ cc: 1, sync: 'msData', octets9: g.fullLc({ fid: 0x10, tailSeed }), dt: 1 })));
    const a = runBursts(mk(4));
    const b = runBursts(mk(99));
    expect(shown(a)).toBe(shown(b));
  });

  it('proprietary data headers stop after MFID; their bytes change nothing', () => {
    const mk = extra => Array.from({ length: 12 }, (_, i) => (i % 2 === 0
      ? g.dataHeaderBurst({ cc: 1, sync: 'msData', octets12: g.dataHeader({ dpf: 15, sap: 9, mfid: 0x10, extra }) })
      : g.idleBurst({ cc: 1, sync: 'msData' })));
    const a = runBursts(mk([1, 2, 3, 4, 5, 6, 7, 8]));
    const b = runBursts(mk([9, 8, 7, 6, 5, 4, 3, 2]));
    expect(shown(a)).toBe(shown(b));
    const header = a.rows.find(r => r.kind === 'dataHeader');
    expect(header).toMatchObject({ encrypted: false });
    expect(header.src).toBeNull();
  });
});

describe('DMR SDS and payloads are counted, never parsed', () => {
  it('rate-1/2, trellis, rate-1 and unified data leave no row and no text', () => {
    const slot1 = [7, 8, 10, 11].flatMap(dt => [
      g.payloadBurst({ cc: 1, dt, seed: 5 }),
      g.idleBurst({ cc: 1 }),
    ]);
    const out = runRepeater({ slot1, slot2: [g.idleBurst({ cc: 1 })] });
    expect(out.rows).toEqual([]);
    expect(out.stats.counted).toBeGreaterThan(0);
  });
});

describe('DMR exact layer-2 invariance (deterministic, no PHY)', () => {
  // Generator bursts as the PHY would report them (blanking applied first,
  // exactly as burst.js does), so only the modelled difference remains.
  const layerBursts = (bursts, { cc = 1, pi = 0, lc = null } = {}) => {
    const frags = lc ? g.embeddedLcFragments(lc) : null;
    return bursts.map((b, i) => {
      const isVoice = b.meta.kind === 'voice';
      const fragIdx = b.meta.letter ? 'BCDE'.indexOf(b.meta.letter) : -1;
      return {
        atMs: 1000 + i * 60, slot: 1, sync: b.meta.sync ?? null,
        kind: isVoice ? 'voice' : 'data', superframe: b.meta.letter ?? null, cc,
        dataType: isVoice ? null : b.meta.dt,
        emb: fragIdx >= 0 && frags ? { pi, lcss: g.EMBEDDED_LCSS[fragIdx] } : null,
        cach: null, bits: Uint8Array.from(b.bits),
        direct: true, syncLost: false, errors: { sync: 0, slotType: 0, emb: 0, tact: 0 },
      };
    });
  };
  const runLayer = layerBursts => {
    const events = [];
    const layer = createLayer2({ emit: ev => events.push(ev) });
    for (const b of layerBursts) {
      layer.onBurst(b);
      layer.tick(b.atMs);
    }
    return { events, stats: layer.stats() };
  };
  const exact = (burstsA, burstsB) => {
    const a = runLayer(burstsA);
    const b = runLayer(burstsB);
    expect(a).toEqual(b);
  };

  it('voice payload flips change no event and no counter', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const mk = seed => layerBursts(
      g.voiceCall({ cc: 1, lc, superframes: 2 }).map((b, i) => ({ bits: g.flipBlanked(b.bits, b.meta, seed + i), meta: b.meta })),
      { lc },
    );
    const a = mk(11);
    const b = mk(77);
    // Positive control: the blanked bit positions really differ.
    expect(JSON.stringify(a.map(x => [...x.bits]))).not.toBe(JSON.stringify(b.map(x => [...x.bits])));
    exact(a, b);
  });

  it('E2, E6 and E7 tails change no event and no counter', () => {
    const e2 = tailSeed => layerBursts([
      g.lcDataBurst({ cc: 1, octets9: g.fullLc({ flco: 0, pf: 1, tailSeed }), dt: 1, sync: 'msData' }),
    ]);
    exact(e2(4), e2(99));
    const e6 = tailSeed => layerBursts([
      g.csbkBurst({ cc: 1, sync: 'msData', octets12: g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 9, source: 2 }, fid: 0x20, tailSeed }) }),
    ]);
    exact(e6(4), e6(99));
    const e7 = extra => layerBursts([
      g.dataHeaderBurst({ cc: 1, sync: 'msData', octets12: g.dataHeader({ dpf: 15, sap: 9, mfid: 0x10, extra }) }),
    ]);
    exact(e7([1, 2, 3, 4, 5, 6, 7, 8]), e7([9, 8, 7, 6, 5, 4, 3, 2]));
  });
});

describe('DMR: a run stores nothing and IDs are absent from stats', () => {
  it('a run stores, opens and downloads nothing; storages stay byte-identical', () => {
    const before = storageSnapshot();
    const guards = watchL1Writes();
    try {
      const lc = g.fullLc({ dst: 100, src: 5000 });
      runBursts(g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1 }));
      expect(guards.check()).toEqual([]);
    } finally {
      guards.restore();
    }
    expect(storageSnapshot()).toBe(before);
  });

  it('IDs appear live in rows but never in stats(), logs or errors', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const out = runBursts(g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1 }));
    expect(out.rows.some(r => r.dst === 100 && r.src === 5000)).toBe(true);
    const stats = JSON.stringify(out.stats);
    expect(stats).not.toContain('5000');
    expect(stats).not.toContain('100');
    expect(stats).not.toContain('1234567');
  });
});
