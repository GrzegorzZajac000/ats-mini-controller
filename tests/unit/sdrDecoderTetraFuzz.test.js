// App code (not a port). 0 leaks: the TETRA layer-2 parse surface
// is exactly the shown fields.
// Nothing past a privacy stop point ever leaves a parser (no algorithm,
// key or content), a seeded bit-flip and truncation fuzz over every PDU
// and the engine never throws, garbage never yields NaN or unserializable
// state, and the modules make 0 network calls and log nothing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeAachBlock, describeAach, parseAach } from '@/sdr/decoders/tetra/aach.js';
import { channelAllocation, createReassembler, decodeSchFSoft, decodeSchHdSoft, parseMacBlock, parseMacPdu } from '@/sdr/decoders/tetra/mac.js';
import { parseLlc } from '@/sdr/decoders/tetra/llc.js';
import { parseMle, parseMm, parseMleProto, parseNeighbour, parseNwrkBroadcast } from '@/sdr/decoders/tetra/mle.js';
import { createCallTracker, parseCmce, parseConnect, parseRelease, parseSetup } from '@/sdr/decoders/tetra/cmce.js';
import { createRowStore, createTetraLayer2 } from '@/sdr/decoders/tetra/rows.js';
import * as g from './helpers/tetraGen.js';

describe('the parse surface is exactly the shown fields', () => {
  it('AACH carries only header and fields', () => {
    expect(Object.keys(parseAach(Uint8Array.from(g.aachBits({}))))).toEqual(['header', 'field1', 'field2']);
    expect(Object.keys(describeAach(Uint8Array.from(g.aachBits({})))).sort()).toEqual(
      ['field1', 'field2', 'header', 'headerMean', 'um1', 'um2']);
  });

  it('MAC-RESOURCE carries only its documented keys, E1 included', () => {
    // Table 21.55's power control / slot granting / channel
    // allocation flags, the allocated carrier, the fragmentation start and
    // the PDU length join the surface; the old 'second' split is gone.
    const bits = Uint8Array.from(g.macResourceBits({ address: 0xabcdef, tmsdu: [0, 0, 0, 1, 0, 1, 0, 1] }));
    expect(Object.keys(parseMacPdu(bits)).sort()).toEqual(
      ['addrType', 'address', 'allocated', 'chanAlloc', 'encMode', 'encrypted', 'eventLabel', 'fillFlag', 'fragStart', 'grantPos',
        'length', 'lengthInd', 'pdu', 'power', 'raFlag', 'slotGrant', 'smi', 'ssi', 'tmsdu', 'usageMarker']);
    const e1 = Uint8Array.from(g.macResourceBits({ address: 0xabcdef, encMode: 1, tmsdu: [1, 1, 1] }));
    expect(Object.keys(parseMacPdu(e1)).sort()).toEqual(
      ['addrType', 'address', 'encMode', 'encrypted', 'fillFlag', 'fragStart', 'grantPos', 'length', 'lengthInd', 'pdu', 'raFlag', 'stop', 'tmsdu']);
  });

  it('CMCE PDUs carry only their documented keys', () => {
    expect(Object.keys(parseSetup(Uint8Array.from(g.dSetupBits({ callId: 1, callingSsi: 9 })))).sort()).toEqual(
      ['basicService', 'callId', 'calling', 'callingExt', 'cpti', 'grant', 'hook', 'ok', 'pdu', 'priority', 'simplex', 'timeout', 'txPermission']);
    expect(Object.keys(parseCmce(Uint8Array.from([0, 1, 1, 1, 1, 1, 0, 1, 1])))).toEqual(['pdu', 'sdti', 'counted']);
    expect(Object.keys(parseCmce(Uint8Array.from([0, 1, 0, 0, 0, 1, 1])))).toEqual(['pdu', 'counted']);
  });

  it('no key anywhere but the documented surface: every field name is allowlisted', () => {
    const allowed = new Set([
      'header', 'field1', 'field2', 'headerMean', 'um1', 'um2',
      'pdu', 'fillFlag', 'grantPos', 'encMode', 'raFlag', 'lengthInd', 'addrType',
      'address', 'encrypted', 'stop', 'tmsdu', 'end', 'data', 'counted', 'length',
      'power', 'slotGrant', 'chanAlloc', 'allocated', 'fragStart', 'band', 'offset', 'duplex', 'reverse',
      'ssi', 'smi', 'eventLabel', 'usageMarker',
      'subtype', 'ns', 'nr', 'fcs', 'tlsdu',
      'disc', 'layer', 'mm', 'cmceBits', 'mle', 'ok', 'reselect', 'cellLoad',
      'time', 'neighbours', 'next', 'neighbour', 'cellId', 'reselectTypes',
      'synchronised', 'cellLoad', 'main', 'mcc', 'mnc', 'la', 'ext', 'maxPower',
      'minRx', 'subClass', 'bsServices', 'timeshare', 'frameOffset', 'inherited',
      'acceptType', 'elements', 'callId', 'timeout', 'hook', 'simplex',
      'basicService', 'grant', 'txPermission', 'priority', 'calling', 'callingExt',
      'cpti', 'ownership', 'cause', 'causeText', 'sdti', 'txType', 'ext',
      'type', 'action', 'calling', 'called', 'atMs', 'endAtMs',
    ]);
    const r = g.rng(4242);
    const seen = new Set();
    const collect = v => {
      // Bit arrays (tmsdu, tlsdu, cmceBits, data) hold numbers only:
      // the surface is the named fields, not their indices.
      if (!v || typeof v !== 'object' || Array.isArray(v) || v instanceof Uint8Array) return;
      for (const k of Object.keys(v)) {
        seen.add(k);
        collect(v[k]);
      }
    };
    const flip = bits => bits.map(b => (r() < 0.1 ? b ^ 1 : b));
    for (let i = 0; i < 40; i++) {
      collect(parseAach(Uint8Array.from(flip(g.aachBits({})))));
      collect(parseMacPdu(Uint8Array.from(flip([
        0, 0, 0, 0, 0, 0, 0, ...g.bitsOf(i % 64, 6), ...g.bitsOf(i % 8, 3), ...g.bitsOf(0xabcdef, 24),
        ...g.bitsOf(i, 8),
      ]))));
      collect(parseSetup(Uint8Array.from(flip(g.dSetupBits({ callId: i, callingSsi: r() < 0.5 ? 9 : null })))));
      collect(parseCmce(Uint8Array.from(flip(g.dSetupBits({ callId: i })))));
      collect(parseLlc(Uint8Array.from(flip([0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1]))));
      collect(parseMle(Uint8Array.from(flip([1, 0, 1, 0, 1, 0, 0, 0, 1, 1, 0, 0]))), { mcc: 1, mnc: 2, la: 3 });
    }
    expect([...seen].filter(k => !allowed.has(k))).toEqual([]);
  });
});

describe('seeded fuzz: 0 leaks, never throws, always serializable', () => {
  it('every TETRA block on random inputs', () => {
    const r = g.rng(9001);
    const bits = n => Array.from({ length: n }, () => (r() < 0.5 ? 0 : 1));
    const ubits = n => Uint8Array.from(bits(n));
    for (let i = 0; i < 200; i++) {
      expect(() => parseAach(ubits(14))).not.toThrow();
      expect(() => describeAach(ubits(14))).not.toThrow();
      expect(() => decodeAachBlock(ubits(30), { mcc: 1, mnc: 2, colour: 3 })).not.toThrow();
      expect(() => parseMacPdu(ubits(Math.floor(r() * 300)))).not.toThrow();
      expect(() => parseMacBlock(ubits(Math.floor(r() * 300)))).not.toThrow();
      expect(() => channelAllocation(ubits(Math.floor(r() * 120)), Math.floor(r() * 40))).not.toThrow();
      expect(() => decodeSchHdSoft(Int8Array.from(bits(216), b => (b === 1 ? 90 : -90)), new Uint8Array(30))).not.toThrow();
      expect(() => decodeSchFSoft(Int8Array.from(bits(432), b => (b === 1 ? 90 : -90)), new Uint8Array(30))).not.toThrow();
      expect(() => createReassembler().push(bits(50), r() < 0.5)).not.toThrow();
      expect(() => parseLlc(ubits(Math.floor(r() * 100)))).not.toThrow();
      expect(() => parseMle(ubits(Math.floor(r() * 120)), { mcc: 1, mnc: 2, la: 3 })).not.toThrow();
      expect(() => parseMm(ubits(Math.floor(r() * 80)), { la: 3 })).not.toThrow();
      expect(() => parseMleProto(ubits(Math.floor(r() * 120)), { mcc: 1, mnc: 2, la: 3 })).not.toThrow();
      expect(() => parseNeighbour(ubits(120), Math.floor(r() * 40), { mcc: 1, mnc: 2, la: 3 })).not.toThrow();
      expect(() => parseNwrkBroadcast(ubits(Math.floor(r() * 200)), { mcc: 1, mnc: 2, la: 3 })).not.toThrow();
      expect(() => parseSetup(ubits(Math.floor(r() * 120)))).not.toThrow();
      expect(() => parseConnect(ubits(Math.floor(r() * 60)))).not.toThrow();
      expect(() => parseRelease(ubits(Math.floor(r() * 60)))).not.toThrow();
      expect(() => parseCmce(ubits(Math.floor(r() * 120)))).not.toThrow();
    }
    const tracker = createCallTracker({ emit: () => {} });
    expect(() => tracker.onCmce({ pdu: 'setup', ok: true, callId: 1 }, {}, 0)).not.toThrow();
    expect(() => tracker.tick(999999)).not.toThrow();
  });

  it('truncations of every valid PDU never throw', () => {
    const full = {
      aach: g.aachBits({}),
      mac: g.macResourceBits({ address: 0xabcdef, power: 3, slotGrant: 7, chanAlloc: g.chanAllocBits({ upDown: 0b00 }), tmsdu: [0, 0, 0, 1, 0, 1, 0, 1] }),
      setup: g.dSetupBits({ callId: 1, callingSsi: 9 }),
    };
    for (let n = 0; n <= full.aach.length; n++) {
      // parseAach pins its 14-bit contract: exact length parses,
      // anything else throws a typed error, never a TypeError.
      if (n === 14) expect(() => parseAach(Uint8Array.from(full.aach.slice(0, n)))).not.toThrow();
      else expect(() => parseAach(Uint8Array.from(full.aach.slice(0, n)))).toThrow('tetra aach: AACH needs 14 bits');
    }
    for (let n = 0; n <= full.mac.length; n++) {
      expect(() => parseMacPdu(Uint8Array.from(full.mac.slice(0, n)))).not.toThrow();
    }
    for (let n = 0; n <= full.setup.length; n++) {
      expect(() => parseSetup(Uint8Array.from(full.setup.slice(0, n)))).not.toThrow();
      expect(() => parseCmce(Uint8Array.from(full.setup.slice(0, n)))).not.toThrow();
    }
  });

  it('the engine and the rows on garbage: every event is JSON, every stat is a finite number', () => {
    const r = g.rng(31337);
    const store = createRowStore();
    const layer = createTetraLayer2({ emit: ev => store.onEvent(ev) });
    const net = () => ({ mcc: Math.floor(r() * 1024), mnc: Math.floor(r() * 16384), colour: Math.floor(r() * 64) });
    for (let i = 0; i < 500; i++) {
      const softLen = [0, 30, 120, 216, 432][Math.floor(r() * 5)];
      const burst = {
        atMs: i * 37,
        burst: ['NDB', 'SB', null, 'bogus'][Math.floor(r() * 4)],
        tn: [1, 2, 3, 4, 0, 9, null][Math.floor(r() * 7)],
        fn: [1, 5, 18, 19, 0, null][Math.floor(r() * 6)],
        mn: 1,
        training: [1, 2, 0, null][Math.floor(r() * 4)],
        bb: new Uint8Array(30),
        bkn1: new Uint8Array(216),
        bkn2: new Uint8Array(216),
        sb: r() < 0.2 ? new Uint8Array(120) : null,
        soft: r() < 0.1 ? null : {
          bkn1: Int8Array.from({ length: softLen }, () => (r() < 0.5 ? 90 : -90)),
          bkn2: Int8Array.from({ length: softLen }, () => (r() < 0.5 ? 90 : -90)),
          sb: r() < 0.2 ? Int8Array.from({ length: 120 }, () => 90) : null,
        },
        errors: null, missed: r() < 0.1, slot: 0, sync: null, sysinfo: null,
      };
      const ctx = r() < 0.2 ? {} : { net: net(), serving: { mcc: 1, mnc: 2, la: 3 } };
      expect(() => layer.onBurst(burst, ctx)).not.toThrow();
      expect(() => layer.onBurst(null, ctx)).not.toThrow();
      expect(() => layer.tick(i * 37)).not.toThrow();
      expect(() => store.snapshot()).not.toThrow();
    }
    const snap = store.snapshot();
    expect(() => JSON.stringify(snap)).not.toThrow();
    for (const row of snap.rows) {
      for (const v of Object.values(row)) expect(typeof v === 'number' ? Number.isFinite(v) : true).toBe(true);
      expect(Object.keys(row).sort()).toEqual(['atMs', 'encrypted', 'gssi', 'key', 'kind', 'ssi', 'text']);
    }
    for (const v of Object.values(layer.stats())) expect(Number.isFinite(v)).toBe(true);
  });

  it('0 network calls, no logging, no ID lookup in the TETRA modules', () => {
    const root = path.join(process.cwd(), 'src/sdr/decoders/tetra');
    const names = ['aach.js', 'mac.js', 'llc.js', 'mle.js', 'cmce.js', 'rows.js', 'decoder.js'];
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
