// App code (not a port). TETRA layer-2 signalling field-exact against
// the generator (tests/unit/helpers/tetraGen.js): AACH decode rate, MAC-RESOURCE/LLC/MLE parse
// incl. the reassembly cap, the neighbour table with P-bits and inherit
// rules, CMCE call set-up/connect/release with live SSIs, and the engine +
// rows over synthetic bursts. The generator is the second reading of the clean-room
// specifications; this file imports it but no test vector comes from the web.
import { describe, expect, it } from 'vitest';
import { decodeAachBlock, describeAach, parseAach, usageMarker } from '@/sdr/decoders/tetra/aach.js';
import {
  MAC_REASSEMBLY_CAP,
  createReassembler,
  decodeSchFSoft,
  decodeSchHdSoft,
  parseMacBlock,
  parseMacPdu,
  stripFill,
} from '@/sdr/decoders/tetra/mac.js';
import { parseLlc } from '@/sdr/decoders/tetra/llc.js';
import { neighbourCarrier, parseMle, parseMm, parseNeighbour, parseNwrkBroadcast } from '@/sdr/decoders/tetra/mle.js';
import { carrierHz } from '@/sdr/decoders/tetra/sysinfo.js';
import {
  CALL_TIMEOUT_MS,
  createCallTracker,
  parseCmce,
  parseConnect,
  parseRelease,
  parseSetup,
} from '@/sdr/decoders/tetra/cmce.js';
import { createRowStore, createTetraLayer2 } from '@/sdr/decoders/tetra/rows.js';
import { MAX_ROWS as CELL_MAX_ROWS, createCellStore } from '@/sdr/decoders/tetra/cells.js';
import { extendedColourCode } from '@/sdr/decoders/tetra/bsch.js';
import * as g from './helpers/tetraGen.js';

const E0 = new Uint8Array(30);
const softOf = hard => Int8Array.from(hard, b => (b === 1 ? 100 : -100));
const zeros216 = () => new Int8Array(216);
const bitsOf = (v, n) => Array.from({ length: n }, (_, i) => (v >> (n - 1 - i)) & 1);

// --- PDU builders: the generator's standard layouts ---------------
// MAC-RESOURCE with its power/slot-grant/channel-allocation flags, length
// indication and fill bits (table 21.55); LLC table 21.1; MLE table 18.87;
// D-NWRK-BROADCAST and the neighbour element under annex E.2.1 (table
// E.18); D-LOCATION UPDATE ACCEPT table 16.11.
const macResource = ({ addrType = 1, address = 0x123456, encMode = 0, tmsdu = [], ...rest } = {}) =>
  g.macResourceBits({ addrType, address, encMode, tmsdu, ...rest });
const llcData = (tlsdu, ns = 0) => g.llcBits(tlsdu, { kind: 'data', ns });
const mleCmce = cmce => g.mleBits('cmce', cmce);
const mleProto = pdu => g.mleBits('mle', pdu);
const mleMm = pdu => g.mleBits('mm', pdu);
const nwrk = options => g.nwrkBroadcastBits(options);
const neighbour = options => g.neighbourBits(options);
const mmAccept = (acceptType = 1) => g.mmAcceptBits({ acceptType });
const padTo = (bits, n) => [...bits, ...new Array(Math.max(0, n - bits.length)).fill(0)];

const NET = { mcc: 0b0010010000, mnc: 1, colour: 1 };
const SERVING = { mcc: 0b0010010000, mnc: 1, la: 0x1a2b, carrier: { main: 3660, band: 3, offset: 0, duplex: 0, reverse: 0 } };
// The scrambling code for NET (EN 300 392-2 figure 23.5).
const E_NET = Array.from(extendedColourCode(NET));

describe('AACH (EN 300 392-2)', () => {
  it('the worked bits: header 00, UM-r, UM-c', () => {
    const info = g.aachBits({ header: 0, field1: 0b000011, field2: 0b000010 });
    expect(parseAach(Uint8Array.from(info))).toEqual({ header: 0, field1: 0b000011, field2: 0b000010 });
    // Header 00 (table 21.82): both fields are access fields, no usage markers.
    const d = describeAach(Uint8Array.from(info));
    expect(d).toMatchObject({ um1: null, um2: null });
    // Header 01/10: field 1 the downlink usage marker, field 2 an access field.
    for (const header of [0b01, 0b10]) {
      expect(describeAach(Uint8Array.from(g.aachBits({ header })))).toMatchObject({ um1: 'UMr', um2: null });
    }
    // Header 11: field 1 downlink, field 2 uplink usage marker.
    expect(describeAach(Uint8Array.from(g.aachBits({ header: 0b11, field1: 0b010101, field2: 0 })))).toMatchObject({ um1: 'UMt', um2: 'UMx' });
    // Frame 18 (table 21.83): only header 11 carries a marker, the traffic one in field 1.
    for (const header of [0b00, 0b01, 0b10]) {
      expect(describeAach(Uint8Array.from(g.aachBits({ header })), { frame18: true })).toMatchObject({ um1: null, um2: null });
    }
    expect(describeAach(Uint8Array.from(g.aachBits({ header: 0b11, field1: 0b010101 })), { frame18: true }))
      .toMatchObject({ um1: 'UMt', um2: null });
    expect(usageMarker(0b000000)).toBe('UMx');
    expect(usageMarker(0b000001)).toBe('UMa');
    expect(usageMarker(0b010101)).toBe('UMt');
  });

  it('decode rate: 200 random AACH blocks decode; 2-bit errors correct, 3-bit errors never miscorrect', () => {
    const r = g.rng(5150);
    let ok2 = 0;
    for (let i = 0; i < 200; i++) {
      const data = Math.floor(r() * 16384);
      const chain = g.aachChain(g.bitsOf(data, 14), E_NET);
      const back = decodeAachBlock(Uint8Array.from(chain), NET);
      expect(back.ok).toBe(true);
      expect(parseAach(back.info)).toEqual(parseAach(Uint8Array.from(g.bitsOf(data, 14))));
      // Two flipped bits still decode to the same word (radius 2).
      const flip2 = Uint8Array.from(chain);
      flip2[Math.floor(r() * 30)] ^= 1;
      let j = Math.floor(r() * 30);
      while (flip2[j] !== chain[j]) j = (j + 1) % 30;
      flip2[j] ^= 1;
      const back2 = decodeAachBlock(flip2, NET);
      expect(back2.ok).toBe(true);
      expect(g.bitsToHex([...back2.info])).toBe(g.bitsToHex(g.bitsOf(data, 14)));
      ok2++;
      // Three flipped bits are detected, never miscorrected (dmin 8).
      const flip3 = Uint8Array.from(chain);
      const at = new Set();
      while (at.size < 3) at.add(Math.floor(r() * 30));
      for (const k of at) flip3[k] ^= 1;
      const back3 = decodeAachBlock(flip3, NET);
      if (back3.ok) expect(g.bitsToHex([...back3.info])).toBe(g.bitsToHex(g.bitsOf(data, 14)));
    }
    expect(ok2).toBe(200);
  });
});

describe('MAC-RESOURCE (EN 300 392-2)', () => {
  it('parses the header, the SSI address and the TM-SDU; null reads as 16 bits', () => {
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 7 })));
    const mac = parseMacPdu(Uint8Array.from(padTo(macResource({ address: 0xabcdef, tmsdu }), 124)));
    expect(mac.pdu).toBe('resource');
    expect(mac).toMatchObject({ encMode: 0, addrType: 1, address: 0xabcdef, encrypted: false });
    expect([...mac.tmsdu].slice(0, tmsdu.length)).toEqual(tmsdu);
    expect(parseMacPdu(Uint8Array.from(macResource({ addrType: 0 })))).toMatchObject({ pdu: 'null' });
  });

  it('E1 stops the parser: address null, no TM-SDU, for every mode ≠ 00', () => {
    for (const encMode of [1, 2, 3]) {
      const mac = parseMacPdu(Uint8Array.from(padTo(macResource({ encMode, address: 0xabcdef, tmsdu: [1, 1, 1] }), 124)));
      expect(mac).toMatchObject({ pdu: 'resource', encrypted: true, stop: 'E1', address: null });
      expect(mac.tmsdu).toBeNull();
      expect(Object.keys(mac).sort()).toEqual(
        ['addrType', 'address', 'encMode', 'encrypted', 'fillFlag', 'fragStart', 'grantPos', 'length', 'lengthInd', 'pdu', 'raFlag', 'stop', 'tmsdu']);
    }
  });

  it('MAC-D-BLCK (type 11 off STCH) and broadcast are counted, never parsed; broadcast names its type', () => {
    expect(parseMacPdu(Uint8Array.from([1, 1, 0, ...new Array(121).fill(1)]))).toMatchObject({ pdu: 'dBlck', counted: true });
    expect(parseMacPdu(Uint8Array.from([1, 0, ...new Array(122).fill(0)]))).toMatchObject({ pdu: 'broadcast', subtype: 'sysinfo', counted: true });
    expect(parseMacPdu(Uint8Array.from([1, 0, 0, 1, ...new Array(120).fill(0)]))).toMatchObject({ pdu: 'broadcast', subtype: 'accessDefine' });
  });

  it('the header flags (table 21.55): power control, slot granting and channel allocation are skipped to the TM-SDU', () => {
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 7, callingSsi: 0x456789 })));
    const plain = macResource({ address: 0xabcdef, tmsdu });
    const full = macResource({ address: 0xabcdef, tmsdu, power: 0b1001, slotGrant: 0x5a, chanAlloc: g.chanAllocBits({ ext: { band: 4, offset: 1, duplex: 3, reverse: 0 } }) });
    for (const bits of [plain, full]) {
      const mac = parseMacPdu(Uint8Array.from(padTo(bits, 268)));
      expect(mac).toMatchObject({ pdu: 'resource', address: 0xabcdef, encrypted: false });
      expect([...mac.tmsdu]).toEqual(tmsdu); // fill bits removed (23.4.3.2)
      expect(mac.length).toBe(bits.length);
      expect(parseCmce(parseMle(parseLlc(mac.tmsdu).tlsdu).cmceBits)).toMatchObject({ pdu: 'setup', callId: 7, calling: 0x456789 });
    }
    expect(parseMacPdu(Uint8Array.from(padTo(full, 268)))).toMatchObject({ power: 1, slotGrant: 1, chanAlloc: 1, allocated: { main: 3661, band: 4 } });
  });

  it('the length indication bounds the PDU; associated PDUs follow, the null PDU ends the block (23.4.3.3)', () => {
    const a = macResource({ address: 0x111111, tmsdu: llcData(mleMm(mmAccept(2))) });
    const b = macResource({ address: 0x222222, tmsdu: llcData(mleCmce(g.dSetupBits({ callId: 9 }))) });
    expect(a.length % 8).toBe(0);
    const block = padTo([...a, ...b, ...g.macNullBits()], 268);
    const pdus = parseMacBlock(Uint8Array.from(block));
    expect(pdus.map(p => p.pdu)).toEqual(['resource', 'resource', 'null']);
    expect(pdus.map(p => p.address ?? null)).toEqual([0x111111, 0x222222, null]);
    // A length past the block is clamped to it, never read beyond.
    const long = macResource({ address: 0x333333, tmsdu: [1, 0, 1], lengthInd: 58 });
    const one = parseMacBlock(Uint8Array.from(long.slice(0, 124)));
    expect(one).toHaveLength(1);
    expect(one[0].length).toBe(124);
    // Reserved length indications are counted, never parsed.
    for (const li of [0, 0b111011, 0b111100, 0b111101]) {
      const bits = padTo([0, 0, 0, 0, 0, 0, 0, ...g.bitsOf(li, 6), 0, 0, 1, ...g.bitsOf(1, 24)], 124);
      expect(parseMacPdu(Uint8Array.from(bits))).toMatchObject({ pdu: 'unknown', counted: true });
    }
  });

  it('fill-bit deletion removes the last 1 and the zeros after it', () => {
    expect([...stripFill([1, 0, 1, 1, 0, 0, 0])]).toEqual([1, 0, 1]);
    expect([...stripFill([1, 1])]).toEqual([1]);
    expect(stripFill([0, 0, 0])).toBe(null);
  });

  it('MAC-FRAG has a 4-bit header, MAC-END its length and flags (tables 21.57, 21.59)', () => {
    const data = [1, 0, 1, 1, 0, 1];
    expect([...parseMacPdu(Uint8Array.from(g.macFragBits(data))).data]).toEqual(data);
    expect([...parseMacPdu(Uint8Array.from(g.macFragBits(data, 124))).data]).toEqual(data);
    const end = g.macEndBits(data, { slotGrant: 0x11 });
    const pdu = parseMacPdu(Uint8Array.from(padTo(end, 124)));
    expect(pdu).toMatchObject({ pdu: 'frag', end: true, length: end.length });
    expect([...pdu.data]).toEqual(data);
  });

  it('SCH/HD round-trips a resource through the chain; SCH/F takes both halves', () => {
    // A D-SETUP with a calling SSI needs 128 bits with its MAC header: an
    // SCH/F (or fragmentation), so the SCH/HD carries the minimal one.
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 9, callingSsi: 0x789abc })));
    const small = llcData(mleCmce(g.dSetupBits({ callId: 9 })));
    const info124 = padTo(macResource({ address: 0x111111, tmsdu: small }), 124);
    const back = decodeSchHdSoft(softOf(g.schHdChain(info124, E_NET)), Uint8Array.from(E_NET));
    expect(back.ok).toBe(true);
    expect(parseMacPdu(back.info)).toMatchObject({ pdu: 'resource', address: 0x111111 });
    const info268 = padTo(macResource({ address: 0x222222, tmsdu }), 268);
    const backF = decodeSchFSoft(softOf(g.schFChain(info268, E_NET)), Uint8Array.from(E_NET));
    expect(backF.ok).toBe(true);
    expect(parseMacPdu(backF.info)).toMatchObject({ pdu: 'resource', address: 0x222222 });
  });

  it('reassembles start … FRAG … END, drops past the 2848-bit cap, and never parses an orphan', () => {
    const full = llcData(mleCmce(g.dSetupBits({ callId: 3 })));
    const mid = Math.floor(full.length / 2);
    const re = createReassembler();
    expect(re.start(full.slice(0, 10), { called: 5 })).toMatchObject({ done: false, bits: null });
    expect(re.push(full.slice(10, mid), false)).toMatchObject({ done: false, bits: null });
    const done = re.push(full.slice(mid), true);
    expect(done.done).toBe(true);
    expect(done.ctx).toEqual({ called: 5 });
    expect([...done.bits]).toEqual(full);
    const big = createReassembler();
    big.start(new Array(MAC_REASSEMBLY_CAP).fill(1));
    expect(big.push([1], false)).toMatchObject({ done: false, bits: null });
    expect(big.stats().dropped).toBe(1);
    expect(MAC_REASSEMBLY_CAP).toBe(2848);
    // A MAC-END with nothing started (missed or E1 start) is an orphan.
    const orphan = createReassembler();
    expect(orphan.push(full, true)).toMatchObject({ done: false, bits: null });
    expect(orphan.stats().orphans).toBe(1);
  });
});

describe('LLC (EN 300 392-2)', () => {
  it('DATA/ACK/ADATA parse with N(S)/N(R) and pass the TL-SDU up; FCS strips 32 bits', () => {
    const tlsdu = [1, 0, 1, 1, 0, 0, 1];
    expect(parseLlc(Uint8Array.from([0, 0, 0, 1, 1, ...tlsdu]))).toMatchObject({ pdu: 'data', ns: 1, fcs: false });
    expect([...parseLlc(Uint8Array.from([0, 0, 0, 1, 1, ...tlsdu])).tlsdu]).toEqual(tlsdu);
    expect(parseLlc(Uint8Array.from([0, 0, 1, 1, 0, ...tlsdu]))).toMatchObject({ pdu: 'ack', nr: 0 });
    expect(parseLlc(Uint8Array.from([0, 0, 0, 0, 1, 0, ...tlsdu]))).toMatchObject({ pdu: 'adata', nr: 1, ns: 0 });
    const fcsBlock = [0, 1, 0, 1, 0, ...tlsdu, ...new Array(32).fill(1)];
    const fcs = parseLlc(Uint8Array.from(fcsBlock));
    expect(fcs).toMatchObject({ pdu: 'data', fcs: true });
    expect(fcs.tlsdu.length).toBe(tlsdu.length);
  });

  it('BL-UDATA (with or without FCS) passes its TL-SDU up: network broadcasts ride it (18.3.5, TL-UNITDATA)', () => {
    const u = parseLlc(Uint8Array.from([0, 0, 1, 0, 1, 1, 1, 0, 0, 1]));
    expect(u).toMatchObject({ pdu: 'udata', fcs: false });
    expect([...u.tlsdu]).toEqual([1, 1, 1, 0, 0, 1]);
    const uf = parseLlc(Uint8Array.from([0, 1, 1, 0, 1, 1, ...new Array(32).fill(0)]));
    expect(uf).toMatchObject({ pdu: 'udata', fcs: true });
    expect([...uf.tlsdu]).toEqual([1, 1]);
  });

  it('BL-ADATA with FCS is 0100 (table 21.1): N(R), N(S), TL-SDU, 32 FCS bits', () => {
    const a = parseLlc(Uint8Array.from([0, 1, 0, 0, 0, 1, 1, 0, 1, ...new Array(32).fill(1)]));
    expect(a).toMatchObject({ pdu: 'adata', nr: 0, ns: 1, fcs: true });
    expect([...a.tlsdu]).toEqual([1, 0, 1]);
    for (const t of [0b1000, 0b1001, 0b1101, 0b1110, 0b1111]) {
      expect(parseLlc(Uint8Array.from([...g.bitsOf(t, 4), 1, 0, 1]))).toEqual({ pdu: 'unknown', counted: true });
    }
  });
});

describe('MLE and neighbours (EN 300 392-2)', () => {
  it('the discriminator dispatches; SNDCP and management are counted', () => {
    expect(parseMle(Uint8Array.from(mleCmce([0, 0, 1, 1, 1]))).layer).toBe('cmce');
    expect(parseMle(Uint8Array.from([1, 0, 0, 1, 1]))).toMatchObject({ layer: 'sndcp', counted: true });
    expect(parseMle(Uint8Array.from([1, 1, 0, 1, 1]))).toMatchObject({ layer: 'management', counted: true });
    expect(parseMle(Uint8Array.from([0, 0]))).toMatchObject({ layer: 'unknown', counted: true });
  });

  it('neighbour elements: P-bits select optionals, absent values inherit the serving cell', () => {
    const full = neighbour({ cellId: 5, main: 200, opts: { mcc: 0x90, mnc: 2, la: 0x1234, maxPower: 5, frameOffset: 9 } });
    const r = parseNeighbour(full, 0, SERVING);
    expect(r.next).toBe(full.length);
    expect(r.neighbour).toMatchObject({ cellId: 5, main: 200, mcc: 0x90, mnc: 2, la: 0x1234, maxPower: 5, frameOffset: 9 });
    expect(r.neighbour.inherited).toEqual({ mcc: false, mnc: false, la: false });
    const bare = neighbour({ cellId: 7, main: 300 });
    const r2 = parseNeighbour(bare, 0, SERVING);
    expect(r2.neighbour).toMatchObject({ cellId: 7, main: 300, mcc: SERVING.mcc, mnc: SERVING.mnc, la: SERVING.la });
    expect(r2.neighbour.inherited).toEqual({ mcc: true, mnc: true, la: true });
    expect(parseNeighbour([1, 0, 1], 0, SERVING)).toEqual({ next: -1, neighbour: null });
  });

  it('D-NWRK-BROADCAST yields the neighbour table', () => {
    const bits = nwrk({
      neighbours: [
        neighbour({ cellId: 5, main: 200, opts: { mcc: 0x90, mnc: 2, la: 0x1234 } }),
        neighbour({ cellId: 7, main: 300 }),
      ],
    });
    const r = parseNwrkBroadcast(Uint8Array.from(bits), SERVING);
    expect(r.ok).toBe(true);
    expect(r.neighbours).toHaveLength(2);
    expect(r.neighbours[0]).toMatchObject({ cellId: 5, main: 200, la: 0x1234 });
    expect(r.neighbours[1]).toMatchObject({ cellId: 7, main: 300, la: SERVING.la });
  });

  it('D-NWRK-BROADCAST follows table E.18: O-bit, then P-bit + time, P-bit + count', () => {
    // Table E.16: no optional elements, the PDU ends after the O-bit.
    const bare = nwrk({});
    expect(bare).toHaveLength(22);
    expect(parseNwrkBroadcast(Uint8Array.from(bare), SERVING)).toMatchObject({ ok: true, time: null, neighbours: [] });
    // Network time present, then one neighbour (with an LA: table E.18's second element).
    const bits = nwrk({ time: 0x123456789a, neighbours: [neighbour({ cellId: 2, main: 3670, opts: { la: 0x0abc } })] });
    const r = parseNwrkBroadcast(Uint8Array.from(bits), SERVING);
    expect(r).toMatchObject({ ok: true, time: 0x123456789a });
    expect(r.neighbours[0]).toMatchObject({ cellId: 2, main: 3670, la: 0x0abc, mcc: SERVING.mcc });
    // Table E.18's first neighbour: head + O-bit 0 = 23 bits; the second
    // (LA only) = 23 + 10 P-bits + 14 = 47 bits.
    expect(neighbour({})).toHaveLength(23);
    expect(neighbour({ opts: { la: 1 } })).toHaveLength(47);
  });

  it('a neighbour frequency: its own extension, else the serving cell band elements (table 18.64 note 1, 18.54)', () => {
    const own = parseNeighbour(neighbour({ main: 1000, opts: { ext: (4 << 6) | (3 << 4) | (0 << 1) | 0 } }), 0, SERVING).neighbour;
    expect(carrierHz(neighbourCarrier(own, SERVING.carrier))).toEqual({ downlinkHz: 400_000_000 + 1000 * 25_000 + 12_500, uplinkHz: 400_000_000 + 1000 * 25_000 + 12_500 - 10_000_000 });
    const inherit = parseNeighbour(neighbour({ main: 3661 }), 0, SERVING).neighbour;
    expect(carrierHz(neighbourCarrier(inherit, SERVING.carrier)).downlinkHz).toBe(391_525_000);
    expect(neighbourCarrier(inherit, null)).toBe(null);
  });

  it('MM location accept records the serving LA; security stops at E3', () => {
    expect(parseMm(Uint8Array.from(mmAccept(2)), SERVING)).toMatchObject({ pdu: 'locationAccept', acceptType: 2, la: SERVING.la });
    // Table 16.11 under annex E.1.1: the type-2 P-bits come before the M-bit,
    // so a subscriber class and a type-3 element after it are both skipped.
    const withT3 = [...g.mmAcceptBits({ acceptType: 3, subClass: 0xffff }).slice(0, -1), 1, ...g.bitsOf(5, 4), ...g.bitsOf(17, 11), ...new Array(17).fill(1), 0];
    expect(parseMm(Uint8Array.from(withT3), SERVING)).toMatchObject({ pdu: 'locationAccept', acceptType: 3, elements: 1, la: SERVING.la });
    expect(parseMm(Uint8Array.from([0, 1, 1, 1]))).toMatchObject({ pdu: 'reject', counted: true });
    expect(parseMm(Uint8Array.from([0, 0, 1, 0, 1, 1]))).toEqual({ pdu: 'security', stop: 'E3', counted: true });
  });
});

describe('CMCE calls (EN 300 392-2)', () => {
  it('the worked D-SETUP: 41 bits, 0x38002400120', () => {
    const bits = g.dSetupBits({ callId: 1 });
    expect(bits).toHaveLength(41);
    expect(g.bitsToHex(bits)).toBe('38002400120');
    const pdu = parseSetup(Uint8Array.from(bits));
    expect(pdu).toMatchObject({ pdu: 'setup', ok: true, callId: 1, timeout: 0b0010, priority: 0b0010, calling: null });
  });

  it('D-SETUP with calling SSI, D-CONNECT and D-RELEASE parse field-exact', () => {
    const setup = parseSetup(Uint8Array.from(g.dSetupBits({ callId: 44, callingSsi: 0x654321 })));
    expect(setup).toMatchObject({ ok: true, callId: 44, cpti: 0b01, calling: 0x654321 });
    // Table 14.15: notification indicator and temporary address sit before
    // the CPTI, each behind its own P-bit; neither is mistaken for the SSI.
    const busy = parseSetup(Uint8Array.from(g.dSetupBits({ callId: 45, callingSsi: 0x10203, notification: 0b111111, tempAddress: 0xfedcba })));
    expect(busy).toMatchObject({ ok: true, callId: 45, cpti: 0b01, calling: 0x10203 });
    const tsi = parseSetup(Uint8Array.from(g.dSetupBits({ callId: 46, callingSsi: 0x10203, cpti: 0b10, callingExt: 0x55aa55 })));
    expect(tsi).toMatchObject({ cpti: 0b10, calling: 0x10203, callingExt: 0x55aa55 });
    const connectBits = [0, 0, 0, 1, 0, ...g.bitsOf(44, 14), ...g.bitsOf(3, 4), 1, 0, ...g.bitsOf(2, 2), 1, 0, 0];
    expect(parseConnect(Uint8Array.from(connectBits))).toMatchObject({ pdu: 'connect', ok: true, callId: 44 });
    const relBits = [0, 0, 1, 1, 0, ...g.bitsOf(44, 14), ...g.bitsOf(0b10100, 5), 0];
    expect(parseRelease(Uint8Array.from(relBits))).toMatchObject({
      pdu: 'release', ok: true, callId: 44, cause: 0b10100, causeText: 'called party requires encryption',
    });
  });

  it('SDS and STATUS are counted with no content: SDTI only', () => {
    const sds = parseCmce(Uint8Array.from([0, 1, 1, 1, 1, 1, 0, ...new Array(64).fill(1)]));
    expect(sds).toEqual({ pdu: 'sds', sdti: 2, counted: true });
    expect(JSON.stringify(sds)).not.toContain('1,1,1');
    expect(parseCmce(Uint8Array.from([0, 1, 0, 0, 0, ...new Array(16).fill(1)]))).toEqual({ pdu: 'status', counted: true });
  });

  it('the tracker: setup starts, connect updates, release ends with cause, silence times out', () => {
    const events = [];
    const tracker = createCallTracker({ emit: ev => events.push(ev) });
    tracker.onCmce(parseSetup(Uint8Array.from(g.dSetupBits({ callId: 4, callingSsi: 101 }))), { called: 202 }, 1000);
    tracker.onCmce(parseConnect(Uint8Array.from([0, 0, 0, 1, 0, ...g.bitsOf(4, 14), ...g.bitsOf(3, 4), 1, 0, ...g.bitsOf(2, 2), 1, 0, 0])), { calling: null, called: null }, 2000);
    tracker.onCmce(parseRelease(Uint8Array.from([0, 0, 1, 1, 0, ...g.bitsOf(4, 14), ...g.bitsOf(1, 5), 0])), {}, 3000);
    expect(events.map(e => e.action)).toEqual(['start', 'update', 'end']);
    expect(events[0]).toMatchObject({ callId: 4, calling: 101, called: 202 });
    expect(events[2]).toMatchObject({ cause: 1 });
    tracker.onCmce(parseSetup(Uint8Array.from(g.dSetupBits({ callId: 5 }))), {}, 0);
    tracker.tick(CALL_TIMEOUT_MS);
    expect(events.at(-1)).toMatchObject({ action: 'end', callId: 5 });
    expect(tracker.stats().open).toBe(0);
  });
});

describe('the engine and rows over synthetic bursts', () => {
  const schBurst = (soft216, { tn = 1, fn = 5, training = 2, atMs = 1000 } = {}) => ({
    atMs, burst: 'NDB', tn, fn, mn: 1, training,
    bb: new Uint8Array(30), bkn1: new Uint8Array(216), bkn2: new Uint8Array(216), sb: null,
    soft: { bkn1: soft216, bkn2: zeros216(), sb: null },
    errors: { sync: null, centre: 0 }, missed: false, slot: 0,
    sync: null, sysinfo: null,
  });
  // SCH/F on an MCCH NDB with training 1: both halves (EN 300 392-2).
  const schFBurst = (info268, atMs) => {
    const soft = softOf(g.schFChain(padTo(info268, 268), E_NET));
    const b = schBurst(soft.slice(0, 216), { training: 1, atMs });
    b.soft.bkn2 = soft.slice(216);
    return b;
  };
  const runEngine = bursts => {
    const store = createRowStore();
    const layer = createTetraLayer2({ emit: ev => store.onEvent(ev) });
    for (const b of bursts) {
      layer.onBurst(b, { net: NET, serving: SERVING });
      layer.tick(b.atMs);
    }
    return { store, layer };
  };

  it('a neighbour broadcast becomes neighbour rows with live inherit', () => {
    const tmsdu = llcData(mleProto(nwrk({ neighbours: [neighbour({ cellId: 5, main: 200 })] })));
    const info = padTo(macResource({ address: 0x111111, tmsdu }), 124);
    const { store, layer } = runEngine([schBurst(softOf(g.schHdChain(info, E_NET)))]);
    expect(layer.stats().neighbours).toBe(1);
    const rows = store.snapshot().rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'neighbour', ssi: null, gssi: null, encrypted: false });
    expect(rows[0].text).toContain('200');
    expect(Object.keys(rows[0]).sort()).toEqual(['atMs', 'encrypted', 'freqHz', 'gssi', 'key', 'kind', 'labels', 'ssi', 'text']);
    // Main carrier 200 on the serving cell's band 3, offset 0.
    expect(rows[0].freqHz).toBe(300_000_000 + 200 * 25_000);
  });

  it('a D-NWRK-BROADCAST in BL-UDATA (TL-UNITDATA) becomes neighbour rows too', () => {
    const tmsdu = g.llcBits(mleProto(nwrk({ neighbours: [neighbour({ cellId: 4, main: 3662 })] })), { kind: 'udata' });
    const info = padTo(macResource({ address: 0xfffffe, tmsdu }), 124);
    const { store, layer } = runEngine([schBurst(softOf(g.schHdChain(info, E_NET)))]);
    expect(layer.stats()).toMatchObject({ neighbours: 1, udata: 1 });
    expect(store.snapshot().rows[0]).toMatchObject({ kind: 'neighbour', freqHz: 391_550_000 });
  });

  it('a D-SETUP fragmented over two SCH/HD (MAC-RESOURCE 111111, MAC-END) becomes one call', () => {
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 21, callingSsi: 0x0a0b0c })));
    const first = g.macResourceBits({ address: 0x0d0e0f, tmsdu: tmsdu.slice(0, 50), lengthInd: 0b111111, blockBits: 124 });
    const last = padTo(g.macEndBits(tmsdu.slice(50)), 124);
    expect(first).toHaveLength(124);
    const b1 = schBurst(softOf(g.schHdChain(first, E_NET)), { atMs: 1000 });
    const b2 = schBurst(softOf(g.schHdChain(last, E_NET)), { atMs: 1014 });
    const { store, layer } = runEngine([b1, b2]);
    expect(layer.stats()).toMatchObject({ reassemblyStarted: 1, reassemblyDone: 1, setup: 1 });
    expect(store.snapshot().rows[0]).toMatchObject({ kind: 'call', ssi: 0x0a0b0c, gssi: 0x0d0e0f });
    // The MAC-END alone (start missed) is an orphan: no call.
    const lone = runEngine([schBurst(softOf(g.schHdChain(last, E_NET)), { atMs: 1014 })]);
    expect(lone.layer.stats()).toMatchObject({ reassemblyOrphans: 1, setup: 0 });
    expect(lone.store.snapshot().rows).toEqual([]);
  });

  it('setup → connect → release becomes one call row with live SSIs', () => {
    const mkCall = (cmce, addr) => schFBurst(macResource({ address: addr, tmsdu: llcData(mleCmce(cmce)) }), 0);
    const setup = mkCall(g.dSetupBits({ callId: 12, callingSsi: 0x111111 }), 0x222222);
    setup.atMs = 1000;
    const connect = mkCall([0, 0, 0, 1, 0, ...g.bitsOf(12, 14), ...g.bitsOf(3, 4), 1, 0, ...g.bitsOf(2, 2), 1, 0, 0], 0x222222);
    connect.atMs = 2000;
    const release = mkCall([0, 0, 1, 1, 0, ...g.bitsOf(12, 14), ...g.bitsOf(1, 5), 0], 0x222222);
    release.atMs = 3000;
    const { store } = runEngine([setup, connect, release]);
    const rows = store.snapshot().rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'call', ssi: 0x111111, gssi: 0x222222, encrypted: false });
    expect(rows[0].text).toContain('ended');
  });

  it('an E1 block becomes one encrypted row with null identities', () => {
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 12, callingSsi: 0x111111 })));
    const { store, layer } = runEngine([schFBurst(macResource({ encMode: 2, address: 0x222222, tmsdu }), 1000)]);
    expect(layer.stats().encrypted).toBe(1);
    const rows = store.snapshot().rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'call', ssi: null, gssi: null, encrypted: true });
  });

  it('an MM location accept becomes a control row with the serving LA', () => {
    const tmsdu = llcData(mleMm(mmAccept(2)));
    const info = padTo(macResource({ address: 0x111111, tmsdu }), 124);
    const { store } = runEngine([schBurst(softOf(g.schHdChain(info, E_NET)))]);
    const rows = store.snapshot().rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'control', encrypted: false });
    expect(rows[0].text).toContain(String(SERVING.la));
  });

  it('a corrupt SCH block is counted, never a row', () => {
    const r = g.rng(77);
    const bad = Int8Array.from({ length: 216 }, () => (r() < 0.5 ? 90 : -90));
    const { store, layer } = runEngine([schBurst(bad)]);
    expect(layer.stats().schHdBad).toBe(1);
    expect(store.snapshot().rows).toEqual([]);
  });
});

describe('layer-2 fixes', () => {
  const b = str => Uint8Array.from(str.replace(/[^01]/g, ''), c => +c);
  const schBurstR7 = (soft216, atMs = 1000) => ({
    atMs, burst: 'NDB', tn: 1, fn: 5, mn: 1, training: 2,
    bb: new Uint8Array(30), bkn1: new Uint8Array(216), bkn2: new Uint8Array(216), sb: null,
    soft: { bkn1: soft216, bkn2: zeros216(), sb: null },
    errors: { sync: null, centre: 0 }, missed: false, slot: 0, sync: null, sysinfo: null,
  });
  const schF = (info268, atMs) => {
    const soft = softOf(g.schFChain(padTo(info268, 268), E_NET));
    const x = schBurstR7(soft.slice(0, 216), atMs);
    x.training = 1;
    x.soft.bkn2 = soft.slice(216);
    return x;
  };
  const engine = bursts => {
    const events = [];
    const store = createRowStore();
    const layer = createTetraLayer2({ emit: ev => { events.push(ev); store.onEvent(ev); } });
    for (const x of bursts) {
      layer.onBurst(x, { net: NET, serving: SERVING });
      layer.tick(x.atMs);
    }
    return { events, rows: store.snapshot().rows, stats: layer.stats() };
  };

  // Finding 5 (table 21.55 + 21.4.3.1 note 1): 101/110 address = SSI (24)
  // first, then event label (10) / usage marker (6); 100/111 carry an SMI,
  // which is never a called party.
  it('MAC address types split per table 21.55: SSI part, event label, usage marker, SMI', () => {
    // Type 00, fill bit indication 1 (every vector ends in fill bits), grant 0, enc 00, RA 0.
    const head = (li, at) => `00 1 0 00 0 ${li} ${at}`;
    // Type 101, LI 7 octets (56 bits = 16 + 34 + 3 flags + 3 fill): SSI 0xA1B2C3, EL 0x2AA.
    const t101 = b(`${head('000111', '101')} 101000011011001011000011 1010101010 0 0 0 100`);
    expect(t101).toHaveLength(56);
    expect(parseMacPdu(t101)).toMatchObject({ addrType: 5, ssi: 0xa1b2c3, eventLabel: 0x2aa, usageMarker: null, smi: null });
    // Type 110 (SSI + usage marker), LI 7 octets: 16 + 30 + 3 flags + 7 fill.
    const t110 = b(`${head('000111', '110')} 101000011011001011000011 010101 0 0 0 1000000`);
    expect(t110).toHaveLength(56);
    expect(parseMacPdu(t110)).toMatchObject({ addrType: 6, ssi: 0xa1b2c3, usageMarker: 0b010101, eventLabel: null, smi: null });
    // Type 100 (SMI) and 111 (SMI + event label): no SSI.
    const t100 = b(`${head('000110', '100')} 101000011011001011000011 0 0 0 10000`);
    expect(t100).toHaveLength(48);
    expect(parseMacPdu(t100)).toMatchObject({ addrType: 4, ssi: null, smi: 0xa1b2c3 });
    const t111 = b(`${head('000111', '111')} 101000011011001011000011 1010101010 0 0 0 100`);
    expect(parseMacPdu(t111)).toMatchObject({ addrType: 7, ssi: null, smi: 0xa1b2c3, eventLabel: 0x2aa });
    // Type 010 (event label alone): no SSI.
    const t010 = b(`${head('000100', '010')} 1010101010 0 0 0 100`);
    expect(t010).toHaveLength(32);
    expect(parseMacPdu(t010)).toMatchObject({ addrType: 2, ssi: null, eventLabel: 0x2aa });
  });

  it('the called party is the SSI part only, never an SMI or the event label', () => {
    const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: 3, callingSsi: 0x010203 })));
    const call = (addrType, address) => engine([schF(macResource({ addrType, address, tmsdu }), 1000)]).rows[0];
    // 101: 34 bits = SSI 0xA1B2C3 · EL 0x2AA → called 0xA1B2C3.
    expect(call(5, 0xa1b2c3 * 1024 + 0x2aa)).toMatchObject({ kind: 'call', ssi: 0x010203, gssi: 0xa1b2c3 });
    // 110: 30 bits = SSI 0xA1B2C3 · UM 0b010101.
    expect(call(6, 0xa1b2c3 * 64 + 0b010101)).toMatchObject({ gssi: 0xa1b2c3 });
    // 100 / 111: SMI, not a called party.
    expect(call(4, 0xa1b2c3)).toMatchObject({ gssi: null });
    expect(call(7, 0xa1b2c3 * 1024 + 0x2aa)).toMatchObject({ gssi: null });
    expect(call(2, 0x2aa)).toMatchObject({ gssi: null });
  });

  // Finding 6 (14.7.1.4): D-CONNECT is "the order to the calling MS", so its
  // MAC address is the calling party, never the called one.
  const connectBits = id => [0, 0, 0, 1, 0, ...g.bitsOf(id, 14), ...g.bitsOf(3, 4), 1, 0, ...g.bitsOf(2, 2), 1, 0, 0];
  it('D-CONNECT never overwrites the called party; it fills a missing calling party', () => {
    const setupTo = (callingSsi, atMs) => schF(macResource({ address: 0x222222, tmsdu: llcData(mleCmce(g.dSetupBits({ callId: 12, callingSsi }))) }), atMs);
    const connectTo = (addr, atMs) => schF(macResource({ address: addr, tmsdu: llcData(mleCmce(connectBits(12))) }), atMs);
    const known = engine([setupTo(0x111111, 1000), connectTo(0x111111, 2000)]);
    expect(known.rows[0]).toMatchObject({ ssi: 0x111111, gssi: 0x222222 });
    // A different MAC address on D-CONNECT does not replace a known calling party.
    const other = engine([setupTo(0x111111, 1000), connectTo(0x333333, 2000)]);
    expect(other.rows[0]).toMatchObject({ ssi: 0x111111, gssi: 0x222222 });
    // No calling SSI in the D-SETUP: D-CONNECT's address names the calling MS.
    const filled = engine([setupTo(null, 1000), connectTo(0x111111, 2000)]);
    expect(filled.rows[0]).toMatchObject({ ssi: 0x111111, gssi: 0x222222 });
  });

  // Finding 7 (table 14.66): 01100 D-TX WAIT, 01110 D-CALL-RESTORE.
  it('table 14.66: 01100 is D-TX WAIT (TX control), 01110 D-CALL-RESTORE; both carry the call id', () => {
    const pdu = (type, id) => Uint8Array.from([...g.bitsOf(type, 5), ...g.bitsOf(id, 14), 1, 0, 0]);
    expect(parseCmce(pdu(0b01100, 77))).toMatchObject({ pdu: 'txControl', txType: 0b01100, callId: 77 });
    expect(parseCmce(pdu(0b01110, 78))).toMatchObject({ pdu: 'restore', callId: 78 });
    for (const t of [0b01001, 0b01010, 0b01011, 0b01101]) expect(parseCmce(pdu(t, 5))).toMatchObject({ pdu: 'txControl', txType: t, callId: 5 });
  });

  it('a TX-control PDU keeps only its own call alive', () => {
    const events = [];
    const tracker = createCallTracker({ emit: ev => events.push(ev) });
    tracker.onCmce(parseSetup(Uint8Array.from(g.dSetupBits({ callId: 1 }))), {}, 0);
    tracker.onCmce(parseSetup(Uint8Array.from(g.dSetupBits({ callId: 2 }))), {}, 0);
    const granted = Uint8Array.from([...g.bitsOf(0b01011, 5), ...g.bitsOf(1, 14), 0, 0, 1]);
    tracker.onCmce(parseCmce(granted), {}, 50_000);
    tracker.tick(CALL_TIMEOUT_MS + 1000);
    const ended = events.filter(e => e.action === 'end').map(e => e.callId);
    expect(ended).toEqual([2]);
    tracker.tick(50_000 + CALL_TIMEOUT_MS);
    expect(events.filter(e => e.action === 'end').map(e => e.callId)).toEqual([2, 1]);
  });

  // Finding 13 (annex E.1.1): a truncated D-LOCATION UPDATE ACCEPT is rejected.
  it('parseMm rejects a D-LOCATION UPDATE ACCEPT cut inside a type-2 or type-3 element', () => {
    // 0101 accept, accept type 001, O = 1, P(SSI) = 1, then only 10 SSI bits.
    const cut = b('0101 001 1 1 0101010101');
    expect(parseMm(cut, SERVING)).toMatchObject({ pdu: 'locationAccept', ok: false });
    // Five P-bits 0, then an M-bit 1 announcing an 11-bit-length element of 40 bits with 8 present.
    const cut3 = b(`0101 001 1 0 0 0 0 0 1 0110 ${'00000101000'} 10101010`);
    expect(parseMm(cut3, SERVING)).toMatchObject({ pdu: 'locationAccept', ok: false });
    // Cut before the accept type ends.
    expect(parseMm(b('0101 00'), SERVING)).toMatchObject({ pdu: 'locationAccept', ok: false });
    // Complete: O = 0.
    expect(parseMm(b('0101 001 0'), SERVING)).toMatchObject({ pdu: 'locationAccept', ok: true, acceptType: 1 });
    // A truncated accept never becomes a row.
    const tmsdu = llcData(mleMm([...cut]));
    const out = engine([schBurstR7(softOf(g.schHdChain(padTo(macResource({ tmsdu }), 124), E_NET)))]);
    expect(out.rows).toEqual([]);
    expect(out.stats.mmAccept).toBe(0);
  });

  // Finding 12: the cell table evicts and orders by last heard, not first seen.
  it('cells: eviction drops the least recently heard; rows order by last heard', () => {
    const store = createCellStore();
    const cell = la => ({ mcc: 1, mnc: 2, la, carrier: { main: 100, band: 4, offset: 0, duplex: 0, reverse: 0 }, encClass: 'none' });
    for (let la = 1; la <= CELL_MAX_ROWS; la++) store.onCell(cell(la), la * 10);
    store.onCell(cell(1), 10_000); // LA 1, first seen, heard again last
    store.onCell(cell(999), 10_010); // one more: evicts the least recently heard (LA 2)
    const las = store.snapshot().table.rows.map(r => r.la);
    expect(las).toContain(1);
    expect(las).not.toContain(2);
    expect(las).toHaveLength(CELL_MAX_ROWS);
    const order = store.snapshot().list.rows.map(r => r.la);
    expect(order.slice(-2)).toEqual([1, 999]);
  });
});
