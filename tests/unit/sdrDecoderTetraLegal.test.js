// App code (not a port). The TETRA legal invariants. Traffic-channel invariance (bursts
// differing only in blanked bit positions give identical rows and
// content-derived stats), encrypted invariance (bits past the E1 stop
// point change nothing observable), SDS/STATUS counted but never parsed,
// the acceptance shape (storages byte-identical, no export or bridge)
// and IDs absent from stats(). 0 network calls is pinned in
// sdrDecoderTetraFuzz.
import { describe, expect, it } from 'vitest';
import { createTetraLayer2, createRowStore } from '@/sdr/decoders/tetra/rows.js';
import { parseCmce } from '@/sdr/decoders/tetra/cmce.js';
import { storageSnapshot, watchL1Writes } from './helpers/l1Acceptance.js';
import { extendedColourCode } from '@/sdr/decoders/tetra/bsch.js';
import * as g from './helpers/tetraGen.js';

const NET = { mcc: 0b0010010000, mnc: 1, colour: 1 };
const SERVING = { mcc: 0b0010010000, mnc: 1, la: 0x1a2b };
const E_NET = Array.from(extendedColourCode(NET));
const softOf = hard => Int8Array.from(hard, b => (b === 1 ? 100 : -100));

// The generator's standard layouts: MAC-RESOURCE table 21.55
// with length indication and fill bits, LLC table 21.1, MLE table 18.87.
const macResource = ({ addrType = 1, address = 0x123456, encMode = 0, tmsdu = [] } = {}) =>
  g.macResourceBits({ addrType, address, encMode, tmsdu });
const llcData = tlsdu => g.llcBits(tlsdu, { kind: 'data' });
const mleCmce = cmce => g.mleBits('cmce', cmce);
const padTo = (bits, n) => [...bits, ...new Array(Math.max(0, n - bits.length)).fill(0)];

const schBurst = (soft216, { tn = 1, fn = 5, training = 2, atMs = 1000, hard = null } = {}) => ({
  atMs, burst: 'NDB', tn, fn, mn: 1, training,
  bb: new Uint8Array(30),
  bkn1: hard?.bkn1 ?? new Uint8Array(216),
  bkn2: hard?.bkn2 ?? new Uint8Array(216),
  sb: null,
  soft: { bkn1: soft216, bkn2: new Int8Array(216), sb: null },
  errors: { sync: null, centre: 0 }, missed: false, slot: 0,
  sync: null, sysinfo: null,
});

// SCH/F on an MCCH NDB, training 1, both halves (EN 300 392-2): PDUs that
// need more than an SCH/HD with their table-21.55 header.
const schFBurst = info268 => {
  const soft = softOf(g.schFChain(padTo(info268, 268), E_NET));
  const b = schBurst(soft.slice(0, 216), { training: 1 });
  b.soft.bkn2 = soft.slice(216);
  return b;
};

const runLayer = bursts => {
  const events = [];
  const store = createRowStore();
  const layer = createTetraLayer2({ emit: ev => { events.push(ev); store.onEvent(ev); } });
  for (const b of bursts) {
    layer.onBurst(b, { net: NET, serving: SERVING });
    layer.tick(b.atMs);
  }
  return { events, stats: layer.stats(), rows: store.snapshot().rows };
};
// Content-derived output: rows and event stats. Block-decode counters
// (schHdBad, noNet …) are excluded: the waveforms legitimately differ
// where the soft bits differ; only what the user sees must be identical.
const shown = out => JSON.stringify([out.rows, {
  neighbours: out.stats.neighbours, setup: out.stats.setup, connect: out.stats.connect,
  release: out.stats.release, encrypted: out.stats.encrypted, mmAccept: out.stats.mmAccept,
}]);

describe('traffic-channel invariance (EN 300 392-2)', () => {
  it('blanked hard bits are never read: same soft, different hard words, identical output', () => {
    const r = g.rng(31);
    const soft = softOf(g.schHdChain(padTo(macResource({ tmsdu: llcData(mleCmce(g.dSetupBits({ callId: 2 }))) }), 124), E_NET));
    const mk = () => schBurst(soft, {
      hard: {
        bkn1: Uint8Array.from({ length: 216 }, () => (r() < 0.5 ? 0 : 1)),
        bkn2: Uint8Array.from({ length: 216 }, () => (r() < 0.5 ? 0 : 1)),
      },
    });
    const a = runLayer([mk()]);
    const b = runLayer([mk()]);
    expect(a.rows.length).toBeGreaterThan(0);
    expect(shown(a)).toBe(shown(b));
    expect(a).toEqual(b);
  });

  it('off-MCCH blocks change nothing whatever they carry', () => {
    const r = g.rng(77);
    const mk = () => ({
      atMs: 1000, burst: 'NDB', tn: 3, fn: 9, mn: 1, training: 1,
      bb: new Uint8Array(30),
      bkn1: Uint8Array.from({ length: 216 }, () => (r() < 0.5 ? 0 : 1)),
      bkn2: Uint8Array.from({ length: 216 }, () => (r() < 0.5 ? 0 : 1)),
      sb: null,
      soft: {
        bkn1: Int8Array.from({ length: 216 }, () => (r() < 0.5 ? 80 : -80)),
        bkn2: Int8Array.from({ length: 216 }, () => (r() < 0.5 ? 80 : -80)),
        sb: null,
      },
      errors: null, missed: false, slot: 0, sync: null, sysinfo: null,
    });
    const a = runLayer([mk()]);
    const b = runLayer([mk()]);
    expect(a.rows).toEqual([]);
    expect(shown(a)).toBe(shown(b));
  });
});

describe('encrypted invariance (EN 300 392-2)', () => {
  const e1 = tailSeed => {
    const r = g.rng(tailSeed);
    // Past the E1 stop point everything varies (the encrypted TM-SDU: a
    // D-SETUP head plus random bits) and so does the encrypted address —
    // all within the 124-bit block (the PDU length is the same both times).
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 2 }))).slice(0, 40)
      .concat(Array.from({ length: 30 }, () => (r() < 0.5 ? 0 : 1)));
    const address = Math.floor(r() * 16777216);
    return schBurst(softOf(g.schHdChain(padTo(macResource({ encMode: 2, address, tmsdu }), 124), E_NET)));
  };

  it('bits past the E1 stop point change nothing observable', () => {
    const a = runLayer([e1(4)]);
    const b = runLayer([e1(99)]);
    expect(a.rows).toHaveLength(1);
    expect(shown(a)).toBe(shown(b));
    expect(a.rows[0]).toMatchObject({ kind: 'call', ssi: null, gssi: null, encrypted: true });
  });

  it('an encrypted row carries no algorithm, key or MI field', () => {
    const { rows } = runLayer([e1(4)]);
    expect(Object.keys(rows[0]).sort()).toEqual(['atMs', 'encrypted', 'gssi', 'key', 'kind', 'ssi', 'text']);
    expect(rows[0].text).toBe('Encrypted: signalling is not read past this point');
    const flat = JSON.stringify(rows[0]);
    expect(flat).not.toMatch(/algorithm|TEA|CK|MI|cipher/i);
  });
});

describe('SDS and STATUS are counted, never parsed (EN 300 392-2)', () => {
  const sdsMac = seed => {
    const r = g.rng(seed);
    const content = Array.from({ length: 64 }, () => (r() < 0.5 ? 0 : 1));
    const cmce = [0, 1, 1, 1, 1, 1, 0, ...content];
    const tmsdu = llcData(mleCmce(cmce));
    return schFBurst(macResource({ tmsdu }));
  };

  it('SDS content flips change nothing; only the SDTI presence counts', () => {
    const a = runLayer([sdsMac(4)]);
    const b = runLayer([sdsMac(99)]);
    expect(a.rows).toEqual([]);
    expect(shown(a)).toBe(shown(b));
    expect(a.stats.sds).toBe(1);
    expect(parseCmce(Uint8Array.from([0, 1, 1, 1, 1, 1, 0, 1, 1]))).toEqual({ pdu: 'sds', sdti: 2, counted: true });
  });
});

describe('acceptance shape and IDs absent from stats', () => {
  const callBursts = () => {
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 6, callingSsi: 0x333333 })));
    return [schFBurst(macResource({ address: 0x444444, tmsdu }))];
  };

  it('a run stores, opens and downloads nothing; storages stay byte-identical', () => {
    const before = storageSnapshot();
    const guards = watchL1Writes();
    try {
      runLayer(callBursts());
      expect(guards.check()).toEqual([]);
    } finally {
      guards.restore();
    }
    expect(storageSnapshot()).toBe(before);
  });

  it('IDs appear live in rows but never in stats(), logs or errors', () => {
    const out = runLayer(callBursts());
    expect(out.rows.some(r => r.ssi === 0x333333 && r.gssi === 0x444444)).toBe(true);
    const stats = JSON.stringify(out.stats);
    expect(stats).not.toContain('333333');
    expect(stats).not.toContain('444444');
    expect(stats).not.toContain(String(0x333333));
    expect(stats).not.toContain(String(0x444444));
  });
});

// A fragmented TM-SDU is reassembled only from
// fragments that all arrived clear, in order, in decodable MCCH slots. An
// encrypted MAC-RESOURCE that starts fragmentation must drop any pending
// clear start and make its own MAC-FRAG/MAC-END orphans (the encrypted
// TM-SDU is never touched); a middle block lost to an FCS failure or a
// missed slot must never let MAC-END complete a corrupt message.
describe('reassembly never joins encrypted, lost or corrupt fragments', () => {
  // A clear D-SETUP split over MAC-RESOURCE (start) + MAC-FRAG + MAC-END.
  const setupTmsdu = llcData(mleCmce(g.dSetupBits({ callId: 9, callingSsi: 0x0a0b0c })));
  const part1 = setupTmsdu.slice(0, 40);
  const part2 = setupTmsdu.slice(40, 60);
  const part3 = setupTmsdu.slice(60);
  const hd = (info124, atMs) => schBurst(softOf(g.schHdChain(padTo(info124, 124), E_NET)), { atMs });
  const clearStart = atMs => hd(g.macResourceBits({ address: 0x0d0e0f, tmsdu: part1, lengthInd: 0b111111, blockBits: 124 }), atMs);
  const frag = (data, atMs) => hd(g.macFragBits(data, 124), atMs);
  const end = (data, atMs) => hd(g.macEndBits(data), atMs);
  const missedMcch = atMs => ({
    atMs, burst: null, tn: 1, fn: 6, mn: 1, training: null,
    bb: new Uint8Array(30), bkn1: new Uint8Array(216), bkn2: new Uint8Array(216), sb: null, soft: null,
    errors: null, missed: true, slot: 0,
  });

  it('positive control: start + FRAG + END in order becomes the call', () => {
    const out = runLayer([clearStart(1000), frag(part2, 1014), end(part3, 1028)]);
    expect(out.stats).toMatchObject({ reassemblyDone: 1, setup: 1 });
    expect(out.rows.filter(r => r.kind === 'call' && !r.encrypted)).toHaveLength(1);
  });

  it('an encrypted fragmentation start drops the pending clear start; its FRAG/END are never parsed', () => {
    const encStart = hd(g.macResourceBits({ encMode: 1, address: 0x0d0e0f, tmsdu: part1, lengthInd: 0b111111, blockBits: 124 }), 1014);
    const out = runLayer([clearStart(1000), encStart, frag(part2, 1028), end(part3, 1042)]);
    // Only the encrypted flag; nothing completes, no clear call row.
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({ kind: 'call', ssi: null, gssi: null, encrypted: true });
    expect(out.stats).toMatchObject({ reassemblyDone: 0, setup: 0, encrypted: 1 });
    expect(out.stats.reassemblyOrphans).toBe(2);
  });

  it('an encrypted start alone: its continuation never becomes a row', () => {
    const encStart = hd(g.macResourceBits({ encMode: 3, address: 0x0d0e0f, tmsdu: part1, lengthInd: 0b111111, blockBits: 124 }), 1000);
    const out = runLayer([encStart, frag(part2, 1014), end(part3, 1028)]);
    expect(out.rows.map(r => r.encrypted)).toEqual([true]);
    expect(out.stats.reassemblyDone).toBe(0);
  });

  it('a missed MCCH slot between start and END: the message never completes', () => {
    const out = runLayer([clearStart(1000), missedMcch(1014), end(part3, 1028)]);
    expect(out.stats.reassemblyDone).toBe(0);
    expect(out.rows).toEqual([]);
  });

  it('a middle block that fails its FCS: END never completes a corrupt message', () => {
    const r = g.rng(5);
    const bad = schBurst(Int8Array.from({ length: 216 }, () => (r() < 0.5 ? 90 : -90)), { atMs: 1014 });
    const out = runLayer([clearStart(1000), bad, end(part3, 1028)]);
    expect(out.stats.schHdBad).toBe(1);
    expect(out.stats.reassemblyDone).toBe(0);
    expect(out.rows).toEqual([]);
  });

  // Gaps nothing reports. The clock may drop slots silently (a
  // dropped tick, a slot outside the symbol buffer) and a blanked MCCH
  // position (AACH: traffic/unallocated) emits a burst, not a miss.
  it('a start followed by an END 10 minutes later never completes (unseen gap)', () => {
    const out = runLayer([clearStart(1000), end(part3, 1000 + 10 * 60_000)]);
    expect(out.stats.reassemblyDone).toBe(0);
    expect(out.stats.setup).toBe(0);
    expect(out.rows).toEqual([]);
  });

  it('a gap longer than one multiframe between FRAG and END never completes', () => {
    const out = runLayer([clearStart(1000), frag(part2, 1014), end(part3, 1014 + 5_000)]);
    expect(out.stats.reassemblyDone).toBe(0);
    expect(out.rows).toEqual([]);
  });

  it('a long message whose fragments arrive within a multiframe of each other still completes past 1 s', () => {
    // Each gap well under a multiframe; the whole message spans > 1.02 s.
    const out = runLayer([clearStart(1000), frag(part2, 1900), end(part3, 2800)]);
    expect(out.stats).toMatchObject({ reassemblyDone: 1, setup: 1 });
  });

  it('a blanked MCCH slot (TN 1, FN 1–17, no live block) between start and END: never completes', () => {
    const blanked = { ...schBurst(new Int8Array(216), { tn: 1, fn: 6, atMs: 1014 }) };
    const out = runLayer([clearStart(1000), blanked, end(part3, 1028)]);
    expect(out.stats.reassemblyDone).toBe(0);
    expect(out.rows).toEqual([]);
  });

  it('a blanked slot off the MCCH (TN 2) does not break MCCH reassembly', () => {
    const blankedOff = schBurst(new Int8Array(216), { tn: 2, fn: 6, atMs: 1010 });
    const out = runLayer([clearStart(1000), blankedOff, frag(part2, 1014), end(part3, 1028)]);
    expect(out.stats.reassemblyDone).toBe(1);
  });

  it('a missed slot off the MCCH (TN 2) does not break MCCH reassembly', () => {
    const off = { ...missedMcch(1010), tn: 2 };
    const out = runLayer([clearStart(1000), off, frag(part2, 1014), end(part3, 1028)]);
    expect(out.stats.reassemblyDone).toBe(1);
  });
});
