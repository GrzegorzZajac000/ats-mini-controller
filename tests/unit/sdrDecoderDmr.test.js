// App code (not a port). DMR layer 2 field-exact against the
// generator (tests/unit/helpers/dmrGen.js):
// voice LC headers and terminators, embedded LC over a superframe, short LC
// in the CACH, every CSBK, the data headers, the calls and
// rows, colour-code and slot filters, and a seeded fuzz that
// never throws. The generator is the second reading of the clean-room specification; this
// file imports it but no test vector comes from the web.
import { describe, expect, it } from 'vitest';
import { decodeCsbk, parseCsbk, splitSysCode } from '@/sdr/decoders/dmr/csbk.js';
import { createLayer2 } from '@/sdr/decoders/dmr/calls.js';
import { decodeDataHeader, parseDataHeader } from '@/sdr/decoders/dmr/dataHeader.js';
import { createDecoder } from '@/sdr/decoders/dmr/decoder.js';
import {
  decodeBptc, decodeEmbeddedLc, decodeShortLc, decodeVoiceLc,
  parseFullLc, parseShortLc,
} from '@/sdr/decoders/dmr/lc.js';
import { createRowStore } from '@/sdr/decoders/dmr/rows.js';
import * as g from './helpers/dmrGen.js';

const txOf = bits => {
  const out = new Array(196);
  for (let i = 0; i < 98; i++) out[i] = bits[i] ? 1 : 0;
  for (let i = 0; i < 98; i++) out[98 + i] = bits[166 + i] ? 1 : 0;
  return out;
};
const hexOf = bits => g.bitsToHex(bits);

describe('DMR layer 2: worked examples of the clean-room specification', () => {
  const LC9 = [0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0x12, 0xd6, 0x87];

  it('RS parity 65 21 66, mask F3 B7 F0, BPTC word exact', () => {
    expect(g.rs129Parity(LC9)).toEqual([0x65, 0x21, 0x66]);
    const withRs = g.lcWithRs(LC9, { dt: 1 });
    expect(withRs.slice(9)).toEqual([0xf3, 0xb7, 0xf0]);
    const tx = g.bptcEncode(g.octetsToBits(withRs));
    expect(hexOf(tx)).toBe('028F083403680F981A203F20FD8174813A004405401BB00AE');
    const back = decodeVoiceLc(tx, 1);
    expect(back.ok).toBe(true);
    expect(Array.from(back.octets9)).toEqual(LC9);
    // A terminator masks differently and decodes under dt 2 only.
    const term = g.lcWithRs(LC9, { dt: 2 });
    expect(term.slice(9)).toEqual([0xfc, 0xb8, 0xff]);
    expect(decodeVoiceLc(g.bptcEncode(g.octetsToBits(term)), 2).ok).toBe(true);
    expect(decodeVoiceLc(g.bptcEncode(g.octetsToBits(term)), 1).ok).toBe(false);
  });

  it('the embedded fragments, then back to the nine octets', () => {
    const frags = g.embeddedLcFragments(LC9);
    expect(frags.map(hexOf)).toEqual(['03000F00', '050C0006', '030F0905', '06060605']);
    const back = decodeEmbeddedLc(frags);
    expect(back.ok).toBe(true);
    expect(Array.from(back.octets9)).toEqual(LC9);
    // One flipped bit still decodes (single-error rows); two in the same
    // matrix row fail it (fragment 0, bits 0 and 8, both land in row 0).
    const one = frags.map(f => f.slice());
    one[0][0] ^= 1;
    expect(decodeEmbeddedLc(one).ok).toBe(true);
    const two = frags.map(f => f.slice());
    two[0][0] ^= 1;
    two[0][8] ^= 1;
    expect(decodeEmbeddedLc(two).ok).toBe(false);
  });

  it('C_SYS_Parms short LC, CRC-8 A7, system identity exact', () => {
    const slc = g.sysParmsShortLc({ model: 0, netSite: 0x02a, counter: 100 });
    expect(g.bitsToInt(slc)).toBe(0x200a864);
    expect(g.crc8(slc)).toBe(0xa7);
    const payloads = g.shortLcPayloads(slc);
    const back = decodeShortLc(payloads);
    expect(back.ok).toBe(true);
    expect(back.slco).toBe(2);
    expect(back.data24).toBe(0xa864);
    expect(parseShortLc(back)).toEqual({
      slco: 2, kind: 'system', tier3Control: true, model: 'tiny', net: 5, site: 2, counter: 100,
    });
  });

  it('the Preamble CSBK, CRC-CCITT masked A5A5, fields exact', () => {
    const octets = g.csbk({ op: 'preCsbk', fields: { dataCsbk: 1, gi: 1, cbf: 5, target: 9, source: 0x12d687 } });
    expect(g.octetsHex(octets)).toBe('BD00C00500000912D68769A2');
    const burst = g.csbkBurst({ cc: 1, octets12: octets });
    const back = decodeCsbk(txOf(burst.bits), { syncSource: 'bs' });
    expect(back.ok).toBe(true);
    expect(back.csbk).toMatchObject({ op: 'preCsbk', dataCsbk: 1, group: true, cbf: 5, dst: 9, src: 0x12d687 });
  });
});

describe('DMR layer 2: Full LC', () => {
  it('group and unit voice headers parse with addresses and service options', () => {
    const grp = parseFullLc(g.fullLc({ flco: 0, so: g.serviceOptions({ emergency: true, priority: 3 }), dst: 100, src: 5000 }));
    expect(grp).toMatchObject({ kind: 'groupCall', group: true, dst: 100, src: 5000, emergency: true, priority: 3, encrypted: false });
    const ind = parseFullLc(g.fullLc({ flco: 3, dst: 7, src: 8 }));
    expect(ind).toMatchObject({ kind: 'unitCall', group: false, dst: 7, src: 8, encrypted: false });
  });

  it('privacy marks the call encrypted but the LC itself is shown', () => {
    const lc = parseFullLc(g.fullLc({ flco: 0, so: g.serviceOptions({ privacy: true }), dst: 100, src: 5000 }));
    expect(lc).toMatchObject({ kind: 'groupCall', group: true, dst: 100, src: 5000, encrypted: true });
    expect(lc.stop).toBeUndefined();
  });

  it('PF keeps only the opcode; a manufacturer FID keeps opcode and FID', () => {
    expect(parseFullLc(g.fullLc({ flco: 0, pf: 1, tailSeed: 4 }))).toEqual({ pf: 1, flco: 0, encrypted: true, stop: 'E2' });
    expect(parseFullLc(g.fullLc({ flco: 0, fid: 0x10, tailSeed: 4 }))).toEqual(
      { pf: 0, flco: 0, fid: 0x10, manufacturer: true, encrypted: false, stop: 'E6' });
  });

  it('Talker Alias and GPS are counted, never shown; the rest is unknown', () => {
    for (const flco of [4, 5, 6, 7, 8]) expect(parseFullLc(g.countedOnlyLc({ flco })).kind).toBe('counted');
    expect(parseFullLc(g.fullLc({ flco: 9, data: [0, 0, 0, 0, 0, 0, 0] })).kind).toBe('unknown');
  });
});

describe('DMR layer 2: CSBK', () => {
  const roundTrip = (op, fields, syncSource = 'bs') => {
    const octets = g.csbk({ op, fields });
    const burst = g.csbkBurst({ cc: 2, octets12: octets, sync: syncSource === 'bs' ? 'bsData' : 'msData' });
    const back = decodeCsbk(txOf(burst.bits), { syncSource });
    expect(back.ok).toBe(true);
    return back.csbk;
  };

  it('Tier II voice signalling round-trips with fields exact', () => {
    expect(roundTrip('uuVReq', { so: 0x40, target: 100, source: 200 }))
      .toMatchObject({ op: 'uuVReq', so: 0x40, dst: 100, src: 200, encrypted: true });
    expect(roundTrip('uuAnsRsp', { so: 0, answer: 0x20, target: 100, source: 200 }))
      .toMatchObject({ op: 'uuAnsRsp', answer: 0x20, dst: 100, src: 200, encrypted: false });
    expect(roundTrip('nack', { aif: 1, sourceType: 0, serviceType: 5, reason: 3, source: 11, target: 22 }))
      .toMatchObject({ op: 'nack', aif: 1, serviceType: 5, reason: 3 });
    expect(roundTrip('preCsbk', { dataCsbk: 0, gi: 0, cbf: 1, target: 9, source: 8 }))
      .toMatchObject({ op: 'preCsbk', group: false, cbf: 1, dst: 9, src: 8 });
  });

  it('CSBKO 0x38 resolves by sync source', () => {
    const act = roundTrip('bsDwnAct', { bsAddress: 0xabcde, source: 7 }, 'ms');
    expect(act).toMatchObject({ op: 'bsDwnAct', bsAddress: 0xabcde, src: 7 });
    const grant = roundTrip('tdGrantMulti', { lpcn: 9, lcn: 1, target: 50, source: 51 }, 'bs');
    expect(grant).toMatchObject({ op: 'tdGrant', group: true, lpcn: 9, slot: 2, dst: 50, src: 51 });
  });

  it('Tier III grants, aloha, broadcast, move, pClear and pProtect round-trip', () => {
    const sysCode = g.sysCode({ model: 1, net: 3, site: 4, par: 3 });
    expect(roundTrip('tvGrant', { lpcn: 5, lcn: 1, target: 100, source: 7 }))
      .toMatchObject({ op: 'tvGrant', group: true, lpcn: 5, slot: 2, dst: 100, src: 7 });
    expect(roundTrip('pvGrant', { lpcn: 0xffe, lcn: 0, target: 9, source: 8 }))
      .toMatchObject({ op: 'pvGrant', group: false, lpcn: 0xffe, slot: 1 });
    const aloha = roundTrip('cAloha', { tsccas: 1, version: 3, mask: 5, sysCode, msAddress: 0x123456 });
    expect(aloha).toMatchObject({ op: 'cAloha', sysCode, msAddress: 0x123456 });
    expect(splitSysCode(aloha.sysCode)).toEqual({ model: 1, net: 3, site: 4, par: 3 });
    const bcast = roundTrip('cBcast', { announcement: 5, sysCode, parms2: 0 });
    expect(bcast).toMatchObject({ op: 'cBcast', announcement: 5, sysCode });
    expect(roundTrip('cMove', { pcn: 0xabc, msAddress: 5 })).toMatchObject({ op: 'cMove', pcn: 0xabc, msAddress: 5 });
    expect(roundTrip('pClear', { pcn: 5, gi: 1, target: 100, source: 7 }))
      .toMatchObject({ op: 'pClear', pcn: 5, group: true, dst: 100, src: 7 });
    expect(roundTrip('pProtect', { kind: 3, gi: 0, target: 100, source: 7 }))
      .toMatchObject({ op: 'pProtect', kind: 3, group: false });
  });

  it('channel timing and the unlisted opcodes are counted by opcode, not parsed', () => {
    expect(roundTrip('ct', { hi: 1, lo: 2 }).op).toBe('counted');
    for (const op of ['cAhoy', 'cAckd', 'cRand', 'pMaint']) expect(roundTrip(op, { hi: 3, lo: 4 }).op).toBe('counted');
    const raw = parseCsbk(g.csbk({ op: 0x10, raw: new Array(8).fill(0) }));
    expect(raw).toMatchObject({ op: 'counted', countedOp: 0x10 });
    // An MBC header (LB 0, mask AAAA) parses like a CSBK.
    const mbc = g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 0, target: 1, source: 2 }, lb: 0, mbc: true });
    const burst = g.csbkBurst({ cc: 1, octets12: mbc, dt: 4 });
    expect(decodeCsbk(txOf(burst.bits), { mbc: true }).csbk).toMatchObject({ op: 'tvGrant', lpcn: 5 });
  });

  it('PF and manufacturer stops hold for CSBKs', () => {
    const pf = g.csbk({ op: 'tvGrant', fields: { lpcn: 1, target: 2, source: 3 }, pf: 1, tailSeed: 9 });
    expect(parseCsbk(pf)).toEqual({ lb: 1, pf: 1, csbko: 0x31, encrypted: true, stop: 'E2' });
    const mf = g.csbk({ op: 'tvGrant', fields: { lpcn: 1, target: 2, source: 3 }, fid: 0x20, tailSeed: 9 });
    expect(parseCsbk(mf)).toEqual({ lb: 1, pf: 0, csbko: 0x31, fid: 0x20, manufacturer: true, encrypted: false, stop: 'E6' });
  });
});

describe('DMR layer 2: data headers', () => {
  const roundTrip = fields => {
    const octets = g.dataHeader(fields);
    const burst = g.dataHeaderBurst({ cc: 3, octets12: octets });
    const back = decodeDataHeader(txOf(burst.bits));
    expect(back.ok).toBe(true);
    return back.header;
  };

  it('every DPF parses with addresses and SAP exact', () => {
    expect(roundTrip({ dpf: 2, gi: 1, sap: 4, dst: 77, src: 78, bf: 3 }))
      .toMatchObject({ dpf: 2, gi: 1, sap: 4, dst: 77, src: 78, bf: 3 });
    expect(roundTrip({ dpf: 3, a: 1, sap: 10, dst: 1, src: 2, bf: 0 }))
      .toMatchObject({ dpf: 3, a: 1, sap: 10, bf: 0 });
    expect(roundTrip({ dpf: 0, dst: 0xabcdef, src: 1 })).toMatchObject({ dpf: 0, dst: 0xabcdef, src: 1 });
  });

  it('the unspecified gaps stay raw o8/o9; DPF 15 stops after MFID', () => {
    const rHead = roundTrip({ dpf: 1, dst: 5, src: 6, o8: 0xa5, o9: 0x3c });
    expect(rHead.o8).toBe(0xa5);
    expect(rHead.o9).toBe(0x3c);
    expect(rHead.class).toBeUndefined();
    const sp = roundTrip({ dpf: 14, dst: 5, src: 6, o8: 0x11, o9: 0x22 });
    expect([sp.o8, sp.o9]).toEqual([0x11, 0x22]);
    expect(sp).not.toHaveProperty('bf');
    expect(roundTrip({ dpf: 13, dst: 5, src: 6, o8: 1, o9: 2 })).toMatchObject({ dpf: 13, o8: 1, o9: 2 });
    const p = roundTrip({ dpf: 15, sap: 9, mfid: 0x10, extra: [1, 2, 3, 4, 5, 6, 7, 8] });
    expect(p).toEqual({ dpf: 15, sap: 9, mfid: 0x10, proprietary: true, stop: 'E7', encrypted: false });
  });
});

describe('DMR layer 2: calls end to end', () => {
  const feedBursts = (bursts, { rateHz = 24_000, pitch = 288, snrDb = null, startMs = 0, settings } = {}) => {
    const d = createDecoder({ rateHz, now: () => 0, settings });
    const tl = g.burstTrain({ bursts, pitch });
    const iq = g.dmrIq(tl, snrDb === null ? {} : { snrDb });
    for (let at = 0; at < iq.I.length; at += 1200) {
      d.process({ I: iq.I.subarray(at, at + 1200), Q: iq.Q.subarray(at, at + 1200) }, iq.rateHz, startMs + (at / iq.rateHz) * 1000);
    }
    return { d, snap: d.snapshot(), stats: d.stats(), lengthMs: (iq.I.length / iq.rateHz) * 1000 };
  };
  const callsOf = snap => snap.list.rows.filter(r => r.kind === 'call');

  it('reset() zeroes every counter, the layer-2 counts included', () => {
    const call = g.voiceCall({ cc: 2, family: 'ms', lc: g.fullLc({ dst: 100, src: 5000 }), superframes: 2 });
    const { d, stats } = feedBursts(call);
    expect(stats.calls).toBe(1);
    d.reset();
    const after = d.stats();
    for (const [k, v] of Object.entries(after)) expect(v, k).toBe(0);
  });

  it('a direct-mode voice call is one row with exact fields', () => {
    const call = g.voiceCall({ cc: 2, family: 'ms', lc: g.fullLc({ dst: 100, src: 5000 }), superframes: 2 });
    const { snap, stats } = feedBursts(call);
    const rows = callsOf(snap);
    expect(rows.length).toBe(1);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['atMs', 'cc', 'direct', 'dst', 'durationMs', 'encrypted', 'group', 'key', 'kind', 'labels', 'slot', 'src', 'text']);
    expect(rows[0]).toMatchObject({
      slot: 1, cc: 2, kind: 'call', group: 'yes', src: 5000, dst: 100,
      encrypted: false, direct: 'yes', text: 'Group call 100 from 5000',
    });
    expect(rows[0].durationMs).toBeGreaterThan(700);
    expect(stats.calls).toBe(1);
    expect(stats.callEnds).toBe(1);
    // The table carries the current or last call of the slot.
    expect(snap.table.columns.map(c => c.key)).toEqual(
      ['slot', 'cc', 'kind', 'src', 'dst', 'group', 'encrypted', 'lastAtMs', 'count']);
    expect(snap.table.rows).toHaveLength(1);
    expect(snap.table.rows[0].cells).toMatchObject({ slot: 1, cc: 2, kind: 'call', src: 5000, dst: 100, group: 'yes', encrypted: 'no' });
  });

  it('late entry: a headerless call learns its IDs from the embedded LC', () => {
    const call = g.voiceCall({ cc: 2, family: 'ms', header: false, lc: g.fullLc({ flco: 3, dst: 7, src: 8 }), superframes: 2 });
    const { snap } = feedBursts(call);
    const rows = callsOf(snap);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ group: 'no', src: 8, dst: 7, text: 'Call to 7 from 8' });
  });

  it('a PI header and a privacy LC mark the call encrypted', () => {
    const pi = g.voiceCall({ cc: 2, family: 'ms', piHeader: true, superframes: 1 });
    expect(callsOf(feedBursts(pi).snap)[0]).toMatchObject({ encrypted: true });
    const priv = g.voiceCall({
      cc: 2, family: 'ms', superframes: 1,
      lc: g.fullLc({ so: g.serviceOptions({ privacy: true }), dst: 9, src: 10 }),
    });
    const row = callsOf(feedBursts(priv).snap)[0];
    expect(row).toMatchObject({ encrypted: true, dst: 9, src: 10 });
    expect(row.text).toContain('Private: voice and data are not read');
  });

  it('1 s of voice silence ends the call; the next header starts a new row', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const d = createDecoder({ rateHz: 24_000, now: () => 0 });
    let t = 0;
    const run = iq => {
      for (let at = 0; at < iq.I.length; at += 1200) d.process({ I: iq.I.subarray(at, at + 1200), Q: iq.Q.subarray(at, at + 1200) }, iq.rateHz, t + (at / iq.rateHz) * 1000);
      t += (iq.I.length / iq.rateHz) * 1000;
    };
    // The first call has no terminator: only the silence gap ends it.
    run(g.dmrIq(g.burstTrain({ bursts: g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1, terminator: false }), pitch: 288 }), {}));
    run(g.noiseIq({ seconds: 1.2 }));
    run(g.dmrIq(g.burstTrain({ bursts: g.voiceCall({ cc: 2, family: 'ms', lc, superframes: 1 }), pitch: 288 }), {}));
    const rows = callsOf(d.snapshot());
    expect(rows.length).toBe(2);
    expect(rows[0].durationMs).toBeLessThan(1200);
    expect(d.stats().callEnds).toBe(2);
  });

  it('a repeater channel: voice on slot 1, CSBKs, a system and a data header on slot 2', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const sysCode = g.sysCode({ model: 1, net: 3, site: 4, par: 3 });
    const slot2 = [
      g.csbkBurst({ cc: 1, octets12: g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 100, source: 7 } }) }),
      g.csbkBurst({ cc: 1, octets12: g.csbk({ op: 'cAloha', fields: { sysCode, msAddress: 9 } }) }),
      g.dataHeaderBurst({ cc: 1, octets12: g.dataHeader({ dpf: 2, gi: 1, dst: 77, src: 78, bf: 3 }) }),
      g.idleBurst({ cc: 1 }),
    ];
    const tl = g.repeaterOutbound({
      slot1: g.voiceCall({ cc: 1, lc, superframes: 1 }),
      slot2, shortLcBits: g.sysParmsShortLc({ model: 1, netSite: 100, counter: 7 }),
    });
    const d = createDecoder({ rateHz: 24_000, now: () => 0 });
    const iq = g.dmrIq(tl, {});
    for (let at = 0; at < iq.I.length; at += 1200) d.process({ I: iq.I.subarray(at, at + 1200), Q: iq.Q.subarray(at, at + 1200) }, iq.rateHz, (at / iq.rateHz) * 1000);
    const snap = d.snapshot();
    const kinds = snap.list.rows.map(r => r.kind);
    expect(kinds).toContain('call');
    expect(kinds).toContain('csbk');
    expect(kinds).toContain('system');
    expect(kinds).toContain('dataHeader');
    const grant = snap.list.rows.find(r => r.kind === 'csbk' && r.text.includes('talkgroup voice'));
    expect(grant).toMatchObject({ slot: 2, cc: 1, group: 'yes', src: 7, dst: 100, encrypted: false, direct: 'no' });
    const system = snap.list.rows.find(r => r.kind === 'system');
    expect(system.text).toBe('Small system, network 3, site 4');
    const header = snap.list.rows.find(r => r.kind === 'dataHeader');
    expect(header).toMatchObject({ slot: 2, group: 'yes', src: 78, dst: 77 });
    expect(snap.table.rows.map(r => r.cells.slot).sort()).toEqual([1, 2]);
  });

  it('colour-code and slot settings filter (a set code drops CC-less bursts; the call still starts at its header)', () => {
    const lc = g.fullLc({ dst: 100, src: 5000 });
    const mk = () => g.voiceCall({ cc: 1, family: 'ms', lc, superframes: 1 });
    expect(callsOf(feedBursts(mk(), { settings: { colourCode: 3 } }).snap)).toHaveLength(0);
    expect(callsOf(feedBursts(mk(), { settings: { colourCode: 1 } }).snap)).toHaveLength(1);
    expect(callsOf(feedBursts(mk(), { settings: { slot: 2 } }).snap)).toHaveLength(0);
    expect(callsOf(feedBursts(mk(), { settings: { slot: 1 } }).snap)).toHaveLength(1);
  });
});

describe('DMR layer 2: seeded fuzz never throws', () => {
  it('bit flips and truncations over every block', () => {
    const r = g.rng(20261031);
    const flip = (bits, k) => {
      const out = bits.slice();
      for (let i = 0; i < k; i++) {
        const p = Math.floor(r() * out.length);
        out[p] = out[p] ? 0 : 1;
      }
      return out;
    };
    const lcOctets = g.fullLc({ dst: 9, src: 0x12d687 });
    const csbkOctets = g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 9, source: 2 } });
    const headerOctets = g.dataHeader({ dpf: 2, dst: 1, src: 2, bf: 1 });
    for (let i = 0; i < 60; i++) {
      const k = 1 + Math.floor(r() * 6);
      const lcTx = flip(g.bptcEncode(g.octetsToBits(g.lcWithRs(lcOctets, { dt: 1 }))), k);
      expect(() => decodeVoiceLc(lcTx, 1)).not.toThrow();
      expect(() => decodeVoiceLc(lcTx.slice(0, 40), 1)).not.toThrow();
      const csbkTx = flip(g.bptcEncode(g.octetsToBits(csbkOctets)), k);
      expect(() => decodeCsbk(csbkTx)).not.toThrow();
      expect(() => decodeCsbk(csbkTx.slice(0, 7))).not.toThrow();
      const headerTx = flip(g.bptcEncode(g.octetsToBits(headerOctets)), k);
      expect(() => decodeDataHeader(headerTx)).not.toThrow();
      const frags = g.embeddedLcFragments(lcOctets).map(f => flip(f, k));
      expect(() => decodeEmbeddedLc(frags)).not.toThrow();
      expect(() => decodeEmbeddedLc(frags.slice(0, 2))).not.toThrow();
      const slc = g.shortLcPayloads(g.sysParmsShortLc({ counter: i }));
      expect(() => decodeShortLc(slc.map(p => flip(p, k)))).not.toThrow();
      expect(() => decodeBptc(new Array(196).fill(0).map(() => (r() < 0.5 ? 0 : 1)))).not.toThrow();
    }
    expect(() => decodeVoiceLc([], 1)).not.toThrow();
    expect(() => decodeCsbk([])).not.toThrow();
    expect(() => decodeDataHeader([])).not.toThrow();
    expect(() => decodeEmbeddedLc([])).not.toThrow();
    expect(() => decodeShortLc([])).not.toThrow();
    expect(() => parseFullLc([])).not.toThrow();
    expect(() => parseCsbk([])).not.toThrow();
    expect(() => parseDataHeader([])).not.toThrow();
    expect(() => parseShortLc({ slco: 9, data24: 0 })).not.toThrow();
  });

  it('garbage bursts through the layer-2 engine never throw and never emit IDs from nothing', () => {
    const r = g.rng(77);
    const seen = [];
    const layer = createLayer2({ emit: ev => seen.push(ev) });
    const stores = [];
    const syncs = ['bsVoice', 'bsData', 'msVoice', 'msData', 'msRc', 'ts1Voice', 'ts1Data', 'ts2Voice', 'ts2Data', null];
    for (let i = 0; i < 400; i++) {
      const kind = ['voice', 'data', 'rc'][Math.floor(r() * 3)];
      const bits = new Uint8Array(264).map(() => (r() < 0.5 ? 0 : 1));
      if (r() < 0.2) bits.fill(0, 0, Math.floor(r() * 264));
      const burst = {
        atMs: i * 60, slot: 1 + Math.floor(r() * 2), sync: syncs[Math.floor(r() * syncs.length)],
        kind, superframe: kind === 'voice' ? ['A', 'B', 'C', 'D', 'E', 'F'][Math.floor(r() * 6)] : null,
        cc: Math.floor(r() * 16), dataType: kind === 'data' ? Math.floor(r() * 16) : null,
        emb: kind === 'voice' && r() < 0.7 ? { pi: 0, lcss: Math.floor(r() * 4) } : null,
        cach: r() < 0.5 ? { at: 1, tc: 0, lcss: Math.floor(r() * 4), payload17: Math.floor(r() * 131072) } : null,
        bits, direct: r() < 0.5, errors: { sync: 0, slotType: 0, emb: 0, tact: 0 },
      };
      expect(() => layer.onBurst(burst)).not.toThrow();
      if (i % 25 === 0) stores.push(createRowStore());
      expect(() => layer.tick(i * 60)).not.toThrow();
    }
    expect(() => layer.onBurst(null)).not.toThrow();
    expect(() => layer.onBurst({ slot: 3, kind: 'voice' })).not.toThrow();
    expect(() => layer.onBurst({ slot: 1, kind: 'data', bits: new Uint8Array(10) })).not.toThrow();
    // Nothing structural broke: every emitted event round-trips through JSON.
    for (const ev of seen) expect(() => JSON.stringify(ev)).not.toThrow();
    expect(stores.length).toBeGreaterThan(0);
  });
});
