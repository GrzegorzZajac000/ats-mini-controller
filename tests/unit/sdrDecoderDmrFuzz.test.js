// App code (not a port). 0 leaks: the DMR layer-2 parse surface is
// exactly the shown fields. Nothing
// past a privacy stop point ever leaves a parser (no algorithm, key, MI or
// payload), a seeded bit-flip and truncation fuzz over every block and the
// engine never throws, garbage never yields NaN or unserializable state,
// and the modules make 0 network calls and log nothing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeCsbk, parseCsbk } from '@/sdr/decoders/dmr/csbk.js';
import { createLayer2 } from '@/sdr/decoders/dmr/calls.js';
import { decodeDataHeader, parseDataHeader } from '@/sdr/decoders/dmr/dataHeader.js';
import { decodeEmbeddedLc, decodeShortLc, decodeVoiceLc, parseFullLc, parseShortLc } from '@/sdr/decoders/dmr/lc.js';
import { createRowStore } from '@/sdr/decoders/dmr/rows.js';
import * as g from './helpers/dmrGen.js';

const txOf = bits => {
  const out = new Array(196);
  for (let i = 0; i < 98; i++) out[i] = bits[i] ? 1 : 0;
  for (let i = 0; i < 98; i++) out[98 + i] = bits[166 + i] ? 1 : 0;
  return out;
};

describe('DMR: the parse surface is exactly the shown fields', () => {
  it('Full LC: every shape carries only its documented keys', () => {
    expect(Object.keys(parseFullLc(g.fullLc({ flco: 0, dst: 9, src: 8 }))).sort()).toEqual(
      ['broadcast', 'dst', 'emergency', 'encrypted', 'fid', 'flco', 'group', 'kind', 'ovcm', 'pf', 'priority', 'src']);
    expect(Object.keys(parseFullLc(g.fullLc({ flco: 3, dst: 9, src: 8 }))).sort()).toEqual(
      ['broadcast', 'dst', 'emergency', 'encrypted', 'fid', 'flco', 'group', 'kind', 'ovcm', 'pf', 'priority', 'src']);
    expect(Object.keys(parseFullLc(g.fullLc({ flco: 0, pf: 1, tailSeed: 1 }))).sort()).toEqual(
      ['encrypted', 'flco', 'pf', 'stop']);
    expect(Object.keys(parseFullLc(g.fullLc({ flco: 0, fid: 0x10, tailSeed: 1 }))).sort()).toEqual(
      ['encrypted', 'fid', 'flco', 'manufacturer', 'pf', 'stop']);
    expect(Object.keys(parseFullLc(g.countedOnlyLc({ flco: 5 })))).toEqual(
      expect.arrayContaining(['kind', 'countedLc']));
  });

  it('CSBK: grants, system messages and stops carry only their documented keys', () => {
    const grant = parseCsbk(g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 9, source: 2 } }));
    expect(Object.keys(grant).sort()).toEqual(
      ['csbko', 'dst', 'emergency', 'encrypted', 'fid', 'group', 'lb', 'lpcn', 'op', 'pf', 'slot', 'src']);
    const aloha = parseCsbk(g.csbk({ op: 'cAloha', fields: { sysCode: 0x4193, msAddress: 3 } }));
    expect(Object.keys(aloha).sort()).toEqual(
      ['csbko', 'encrypted', 'fid', 'lb', 'msAddress', 'op', 'pf', 'sysCode']);
    expect(Object.keys(parseCsbk(g.csbk({ op: 'tvGrant', fields: { lpcn: 1, target: 2, source: 3 }, pf: 1, tailSeed: 1 }))).sort()).toEqual(
      ['csbko', 'encrypted', 'lb', 'pf', 'stop']);
    expect(Object.keys(parseCsbk(g.csbk({ op: 'tvGrant', fields: { lpcn: 1, target: 2, source: 3 }, fid: 0x20, tailSeed: 1 }))).sort()).toEqual(
      ['csbko', 'encrypted', 'fid', 'lb', 'manufacturer', 'pf', 'stop']);
  });

  it('data headers carry only their documented keys; DPF 15 stops at MFID', () => {
    expect(Object.keys(parseDataHeader(g.dataHeader({ dpf: 2, dst: 1, src: 2, bf: 1 }))).sort()).toEqual(
      ['a', 'bf', 'dpf', 'dst', 'encrypted', 'gi', 'o8', 'o9', 'sap', 'src', 'type2', 'type4']);
    expect(Object.keys(parseDataHeader(g.dataHeader({ dpf: 15, sap: 9, mfid: 0x10 }))).sort()).toEqual(
      ['dpf', 'encrypted', 'mfid', 'proprietary', 'sap', 'stop']);
  });

  it('no key anywhere but the documented surface: every field name is allowlisted', () => {
    const allowed = new Set([
      'pf', 'flco', 'encrypted', 'stop', 'fid', 'manufacturer', 'emergency', 'broadcast',
      'ovcm', 'priority', 'kind', 'group', 'dst', 'src', 'countedLc', 'unknownFlco',
      'lb', 'csbko', 'op', 'so', 'answer', 'aif', 'sourceType', 'serviceType', 'reason',
      'dataCsbk', 'cbf', 'bsAddress', 'lpcn', 'slot', 'sysCode', 'msAddress', 'announcement',
      'pcn', 'countedOp', 'gi', 'a', 'type2', 'sap', 'type4', 'o8', 'o9', 'bf', 'dpf',
      'mfid', 'proprietary', 'slco', 'data24', 'model', 'net', 'site', 'counter',
      'tier3Control', 'ts1', 'ts2',
    ]);
    const r = g.rng(4242);
    const seen = new Set();
    const collect = v => {
      if (v && typeof v === 'object') {
        for (const k of Object.keys(v)) {
          seen.add(k);
          collect(v[k]);
        }
      }
    };
    const flip = bits => bits.map(b => (r() < 0.1 ? b ^ 1 : b));
    for (let i = 0; i < 40; i++) {
      const lc = g.fullLc({ flco: Math.floor(r() * 10), pf: r() < 0.3 ? 1 : 0, fid: r() < 0.3 ? 0x10 : 0, tailSeed: i });
      collect(parseFullLc(lc));
      const ops = Object.keys(g.CSBK_OPS);
      const op = ops[Math.floor(r() * ops.length)];
      collect(parseCsbk(g.csbk({ op, fields: { lpcn: 5, lcn: 1, target: 9, source: 2 }, pf: r() < 0.2 ? 1 : 0, tailSeed: i })));
      collect(parseDataHeader(g.dataHeader({ dpf: [0, 1, 2, 3, 13, 14, 15][Math.floor(r() * 7)], dst: 9, src: 8, bf: 3, o8: 1, o9: 2, sap: 4, mfid: 0x10 })));
      const tx = flip(g.bptcEncode(g.octetsToBits(g.lcWithRs(g.fullLc({}), { dt: 1 }))));
      const v = decodeVoiceLc(tx, 1);
      if (v.ok) collect(parseFullLc(v.octets9));
      const frags = g.embeddedLcFragments(g.fullLc({})).map(f => flip(f));
      const e = decodeEmbeddedLc(frags);
      if (e.ok) collect(parseFullLc(e.octets9));
      collect(parseShortLc({ slco: Math.floor(r() * 4), data24: Math.floor(r() * 16777216) }));
    }
    expect([...seen].filter(k => !allowed.has(k))).toEqual([]);
  });
});

describe('DMR seeded fuzz: 0 leaks, never throws, always serializable', () => {
  it('every decoder block on random inputs', () => {
    const r = g.rng(9001);
    const bits = n => Array.from({ length: n }, () => (r() < 0.5 ? 0 : 1));
    for (let i = 0; i < 200; i++) {
      const tx = bits(196);
      expect(() => decodeVoiceLc(tx, 1)).not.toThrow();
      expect(() => decodeVoiceLc(tx, 2)).not.toThrow();
      expect(() => decodeCsbk(tx)).not.toThrow();
      expect(() => decodeCsbk(tx, { mbc: true, syncSource: 'ms' })).not.toThrow();
      expect(() => decodeDataHeader(tx)).not.toThrow();
      expect(() => decodeEmbeddedLc([bits(32), bits(32), bits(32), bits(32)])).not.toThrow();
      expect(() => decodeShortLc([0, 1, 2, 3].map(() => Math.floor(r() * 131072)))).not.toThrow();
      expect(() => decodeShortLc([bits(17), bits(17), bits(17), bits(17)])).not.toThrow();
      expect(() => parseFullLc(Array.from({ length: 9 }, () => Math.floor(r() * 256)))).not.toThrow();
      expect(() => parseCsbk(Array.from({ length: 12 }, () => Math.floor(r() * 256))), { syncSource: 'ts' }).not.toThrow();
      expect(() => parseDataHeader(Array.from({ length: 12 }, () => Math.floor(r() * 256)))).not.toThrow();
      expect(() => parseShortLc({ slco: Math.floor(r() * 16), data24: Math.floor(r() * 16777216) })).not.toThrow();
    }
  });

  it('a burst that throws inside layer 2 is counted in burstErrors, never swallowed silently', () => {
    const layer = createLayer2({ emit: () => {} });
    expect(layer.stats().burstErrors).toBe(0);
    const ok = { atMs: 0, slot: 1, sync: null, kind: 'rc', cach: null, emb: null, bits: new Uint8Array(0), errors: {} };
    layer.onBurst(ok);
    expect(layer.stats().burstErrors).toBe(0);
    // A non-string sync makes the engine throw mid-burst.
    expect(() => layer.onBurst({ ...ok, atMs: 10, sync: 7 })).not.toThrow();
    expect(() => layer.onBurst({ ...ok, atMs: 20, slot: 2, get kind() { throw new Error('bad'); } })).not.toThrow();
    expect(layer.stats().burstErrors).toBe(2);
    layer.reset();
    expect(layer.stats().burstErrors).toBe(0);
  });

  it('the engine and the rows on garbage: every event is JSON, every stat is a finite number', () => {
    const r = g.rng(31337);
    const store = createRowStore();
    const layer = createLayer2({ emit: ev => store.onEvent(ev) });
    const syncs = ['bsVoice', 'bsData', 'msVoice', 'msData', 'msRc', 'ts1Voice', 'ts1Data', 'ts2Voice', 'ts2Data', null, 'bogus'];
    for (let i = 0; i < 500; i++) {
      const kind = ['voice', 'data', 'rc', 'bogus'][Math.floor(r() * 4)];
      const burst = {
        atMs: i * 37, slot: [1, 2, 0, 9][Math.floor(r() * 4)], sync: syncs[Math.floor(r() * syncs.length)],
        kind, superframe: ['A', 'B', 'C', 'D', 'E', 'F', 'Z', null][Math.floor(r() * 8)],
        cc: [0, 7, 15, 16, null][Math.floor(r() * 5)],
        dataType: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, null][Math.floor(r() * 15)],
        emb: r() < 0.5 ? { pi: r() < 0.5 ? 0 : 1, lcss: Math.floor(r() * 6) } : r() < 0.2 ? {} : null,
        cach: r() < 0.5 ? { at: 1, tc: r() < 0.5 ? 0 : 1, lcss: Math.floor(r() * 6), payload17: Math.floor(r() * 200000) } : null,
        bits: new Uint8Array(Array.from({ length: [264, 196, 32, 17, 10, 0][Math.floor(r() * 6)] }, () => Math.floor(r() * 256))),
        direct: r() < 0.5, syncLost: r() < 0.1,
        errors: { sync: 0, slotType: 0, emb: 0, tact: 0 },
      };
      expect(() => layer.onBurst(burst)).not.toThrow();
      expect(() => layer.tick(i * 37)).not.toThrow();
      expect(() => store.snapshot()).not.toThrow();
    }
    const snap = store.snapshot();
    expect(() => JSON.stringify(snap)).not.toThrow();
    for (const row of snap.list.rows) {
      for (const v of Object.values(row)) expect(typeof v === 'number' ? Number.isFinite(v) : true).toBe(true);
      expect(Object.keys(row).sort()).toEqual(
        ['atMs', 'cc', 'direct', 'dst', 'durationMs', 'encrypted', 'group', 'key', 'kind', 'labels', 'slot', 'src', 'text']);
    }
    expect(snap.table.columns.map(c => c.key)).toEqual(
      ['slot', 'cc', 'kind', 'src', 'dst', 'group', 'encrypted', 'lastAtMs', 'count']);
  });

  it('0 network calls, no logging, no ID words in the DMR modules', () => {
    const root = path.join(process.cwd(), 'src/sdr/decoders/dmr');
    const names = ['burst.js', 'cach.js', 'codes.js', 'slotType.js', 'fsk4.js', 'decoder.js',
      'worker.js', 'load.js', 'csbk.js', 'lc.js', 'dataHeader.js', 'calls.js', 'rows.js'];
    for (const name of names) {
      const text = readFileSync(path.join(root, name), 'utf8');
      expect(text, name).not.toMatch(/fetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|navigator\.onLine|import\s*\(\s*['"]@/);
      expect(text, name).not.toMatch(/\bconsole\.\w+|\bdebugger\b/);
      expect(text, name).not.toMatch(/callbook|qrz|hamqth|person|addressbook/i);
      // Worker-safe: no Node or DOM globals.
      expect(text, name).not.toMatch(/\bprocess\.env|require\s*\(|localStorage|sessionStorage|indexedDB|document\.|window\./);
    }
  });
});
