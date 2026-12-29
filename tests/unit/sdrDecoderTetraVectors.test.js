// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// One hand-assembled
// literal vector per PDU, written field by field from the EN 300 392-2
// V3.8.1 tables named on each vector — NOT through tests/unit/helpers/
// tetraGen.js, so the generator and the parsers cannot share a misreading.
// Every vector is a list of [field, bits] pairs; the bits are typed out
// here (values in the comments), the field names are the tables' own.
import { describe, expect, it } from 'vitest';
import { describeAach, parseAach } from '@/sdr/decoders/tetra/aach.js';
import { channelAllocation, parseMacBlock, parseMacPdu } from '@/sdr/decoders/tetra/mac.js';
import { parseLlc } from '@/sdr/decoders/tetra/llc.js';
import { parseMle } from '@/sdr/decoders/tetra/mle.js';
import { parseCmce } from '@/sdr/decoders/tetra/cmce.js';
import { carrierHz, parseSysinfo } from '@/sdr/decoders/tetra/sysinfo.js';

/** [field, bits] pairs → Uint8Array; spaces inside a field are for reading only. */
const vec = fields => Uint8Array.from(fields.flatMap(([, bitsStr]) => [...bitsStr.replace(/ /g, '')].map(c => {
  if (c !== '0' && c !== '1') throw new Error(`bad bit ${c}`);
  return +c;
})));
const len = fields => vec(fields).length;
const SERVING = { mcc: 1012, mnc: 1, la: 6699 };

describe('literal vectors (EN 300 392-2 V3.8.1)', () => {
  it('ACCESS-ASSIGN header and fields (tables 21.82, 21.83)', () => {
    // Frames 1–17, header 01: field 1 = downlink usage marker, field 2 = access field.
    const a = vec([['Header', '01'], ['Field 1 (UMt 21)', '010101'], ['Field 2 (access)', '000011']]);
    expect(parseAach(a)).toEqual({ header: 1, field1: 21, field2: 3 });
    expect(describeAach(a)).toMatchObject({ um1: 'UMt', um2: null });
    // Header 11: field 1 downlink, field 2 uplink usage marker.
    const b = vec([['Header', '11'], ['Field 1 (UMc)', '000010'], ['Field 2 (UMt 22)', '010110']]);
    expect(describeAach(b)).toMatchObject({ header: 3, um1: 'UMc', um2: 'UMt' });
    // Header 00: both access fields, no usage marker.
    const c = vec([['Header', '00'], ['Access field 1', '000011'], ['Access field 2', '000010']]);
    expect(describeAach(c)).toMatchObject({ header: 0, um1: null, um2: null });
    // Frame 18 (table 21.83), header 11: field 1 = traffic usage marker, field 2 access.
    const d = vec([['Header', '11'], ['Field 1 (UMt 42)', '101010'], ['Field 2 (access)', '000001']]);
    expect(describeAach(d, { frame18: true })).toMatchObject({ field1: 42, um1: 'UMt', um2: null });
    // Frames 1–17, header 11: field 2 = uplink usage marker, 000000 = UMx.
    const e = vec([['Header', '11'], ['Field 1 (UMt 42)', '101010'], ['Field 2 (UMx)', '000000']]);
    expect(describeAach(e)).toMatchObject({ um1: 'UMt', um2: 'UMx' });
  });

  it('SYSINFO (table 21.65, π/4: no reserved 28) with D-MLE-SYSINFO (table 18.19)', () => {
    const fields = [
      ['MAC PDU type (broadcast)', '10'],
      ['Broadcast type (SYSINFO)', '00'],
      ['Main carrier (3660)', '111001001100'],
      ['Frequency band (3)', '0011'],
      ['Offset (0 kHz)', '00'],
      ['Duplex spacing (0)', '000'],
      ['Reverse operation (normal)', '0'],
      ['Number of common SCCH (TS2)', '01'],
      ['MS_TXPWR_MAX_CELL (3)', '011'],
      ['RXLEV_ACCESS_MIN (5)', '0101'],
      ['ACCESS_PARAMETER (9)', '1001'],
      ['RADIO_DOWNLINK_TIMEOUT (2)', '0010'],
      ['Hyperframe / cipher key flag (hyperframe)', '0'],
      ['Hyperframe number (0x1234)', '0001001000110100'],
      ['Optional field flag (default access code A)', '10'],
      ['Default definition for access code A', '0000 0000 0000 0000 1111'],
      ['LA (6699)', '01101000101011'],
      ['Subscriber class', '1111111111111111'],
      ['BS service details (11th = encryption)', '000000000010'],
    ];
    expect(len(fields)).toBe(124);
    const s = parseSysinfo(vec(fields));
    expect(s).toMatchObject({
      carrier: { main: 3660, band: 3, offset: 0, duplex: 0, reverse: 0 },
      scchCount: 1, txPowerMax: 3, rxLevMin: 5, accessParam: 9, radioTimeout: 2,
      cipherFlag: 0, hyperOrCck: 0x1234, optionalFlag: 2, optional: 0xf,
      mleSysinfo: { la: 6699, subscriberClass: 0xffff, bsServices: 0b10, encAvailable: true },
    });
    // TS 100 392-15: band 3 = 300 MHz + 3660 × 25 kHz; duplex 0 in band 3 = −10 MHz.
    expect(carrierHz(s.carrier)).toEqual({ downlinkHz: 391_500_000, uplinkHz: 381_500_000 });
    // A broadcast type other than 00 is not a SYSINFO.
    const other = vec([['MAC PDU type', '10'], ['Broadcast type (ACCESS-DEFINE)', '01'], ['rest', '0'.repeat(120)]]);
    expect(parseSysinfo(other)).toBe(null);
  });

  it('MAC-RESOURCE (table 21.55): length indication in octets (Y2 = 1, table 21.98), SSI, flags, then a null PDU', () => {
    const resource = [
      ['MAC PDU type', '00'],
      ['Fill bit indication (present)', '1'],
      ['Position of grant', '0'],
      ['Encryption mode (clear)', '00'],
      ['Random access flag (acknowledged)', '1'],
      ['Length indication (8 octets)', '001000'],
      ['Address type (SSI)', '001'],
      ['Address (SSI 3000)', '000000000000101110111000'],
      ['Power control flag', '1'],
      ['Power control element', '0110'],
      ['Slot granting flag', '0'],
      ['Channel allocation flag', '0'],
      ['TM-SDU (12 bits)', '0001 0010 1101'],
      ['Fill bits', '10000'],
    ];
    expect(len(resource)).toBe(64);
    const nullPdu = [['MAC PDU type', '00'], ['Fill', '0'], ['Grant', '0'], ['Enc', '00'], ['RA', '0'], ['Length indication (2)', '000010'], ['Address type (null)', '000']];
    expect(len(nullPdu)).toBe(16);
    const block = vec([...resource, ...nullPdu, ['rest of SCH/HD', '0'.repeat(124 - 80)]]);
    const pdus = parseMacBlock(block);
    expect(pdus.map(p => p.pdu)).toEqual(['resource', 'null']);
    expect(pdus[0]).toMatchObject({
      fillFlag: 1, grantPos: 0, encMode: 0, raFlag: 1, lengthInd: 8, length: 64,
      addrType: 1, address: 3000, ssi: 3000, power: 1, slotGrant: 0, chanAlloc: 0, fragStart: false, encrypted: false,
    });
    expect([...pdus[0].tmsdu].join('')).toBe('000100101101');
    // Length indications 000000 and 111011 are reserved: counted, never parsed.
    for (const li of ['000000', '111011']) {
      const bad = vec([['type', '00'], ['fill', '0'], ['grant', '0'], ['enc', '00'], ['RA', '0'], ['LI (reserved)', li], ['addr type', '001'], ['rest', '0'.repeat(100)]]);
      expect(parseMacPdu(bad)).toMatchObject({ pdu: 'unknown', counted: true });
    }
    // 111111: start of fragmentation, the PDU runs to the block end.
    const frag = vec([['type', '00'], ['fill', '0'], ['grant', '0'], ['enc', '00'], ['RA', '0'], ['LI (start of fragmentation)', '111111'],
      ['addr type (SSI)', '001'], ['SSI (3000)', '000000000000101110111000'], ['power', '0'], ['slot grant', '0'], ['chan alloc', '0'], ['TM-SDU', '1'.repeat(81)]]);
    expect(frag).toHaveLength(124);
    expect(parseMacPdu(frag)).toMatchObject({ pdu: 'resource', fragStart: true, length: 124, ssi: 3000 });
    expect(parseMacPdu(frag).tmsdu).toHaveLength(81);
  });

  it('MAC-FRAG (table 21.57): 4-bit header, TM-SDU to the block end, fill removed', () => {
    const withFill = vec([['MAC PDU type', '01'], ['Subtype (MAC-FRAG)', '0'], ['Fill bit indication', '1'], ['TM-SDU', '1011001'], ['Fill bits', '1000']]);
    expect(parseMacPdu(withFill)).toMatchObject({ pdu: 'frag', end: false, fillFlag: 1 });
    expect([...parseMacPdu(withFill).data].join('')).toBe('1011001');
    const noFill = vec([['MAC PDU type', '01'], ['Subtype', '0'], ['Fill bit indication', '0'], ['TM-SDU', '10110010']]);
    expect([...parseMacPdu(noFill).data].join('')).toBe('10110010');
  });

  it('MAC-END (table 21.59): length indication, slot grant (8), channel allocation flag, TM-SDU', () => {
    const fields = [
      ['MAC PDU type', '01'], ['Subtype (MAC-END)', '1'], ['Fill bit indication', '1'], ['Position of grant', '0'],
      ['Length indication (3 octets)', '000011'],
      ['Slot granting flag', '1'], ['Basic slot granting element', '10100101'],
      ['Channel allocation flag', '0'],
      ['TM-SDU', '1'], ['Fill bits', '10'],
    ];
    expect(len(fields)).toBe(24);
    const p = parseMacPdu(vec([...fields, ['next', '0'.repeat(20)]]));
    expect(p).toMatchObject({ pdu: 'frag', end: true, lengthInd: 3, length: 24, grantPos: 0 });
    expect([...p.data]).toEqual([1]);
  });

  it('channel allocation element (table 21.87): plain, augmented, and the discard notes', () => {
    const plain = [
      ['Allocation type (quit and go)', '10'], ['Timeslot assigned (TN4)', '0001'], ['Up/downlink (both)', '11'],
      ['CLCH permission', '0'], ['Cell change flag', '0'], ['Carrier number (3661)', '111001001101'],
      ['Extended carrier numbering flag', '1'], ['Frequency band (3)', '0011'], ['Offset (+6.25 kHz)', '01'],
      ['Duplex spacing (2)', '010'], ['Reverse operation', '0'],
      ['Monitoring pattern (none)', '00'], ['Frame 18 monitoring pattern (one)', '01'],
    ];
    expect(len(plain)).toBe(37);
    expect(channelAllocation(vec([...plain, ['after', '111']]), 0)).toEqual({
      length: 37, discard: false, carrier: { main: 3661, band: 3, offset: 1, duplex: 2, reverse: 0 },
    });
    const augmented = up => [
      ['Allocation type', '00'], ['Timeslot assigned (all four)', '1111'], ['Up/downlink (augmented)', '00'],
      ['CLCH', '0'], ['Cell change', '0'], ['Carrier number (1)', '000000000001'], ['Extended numbering flag', '0'],
      ['Monitoring pattern (one: no frame-18 pattern)', '01'],
      ['Up/downlink for augmented allocation', up], ['Bandwidth (25 kHz)', '000'], ['Modulation (π/4-DQPSK)', '000'],
      // Notes 7/9: max uplink QAM level (QAM) OR reserved (not QAM), one 3-bit element.
      ['Reserved (not a QAM channel, note 9)', '000'], ['Conforming channel status', '000'],
      ['BS link imbalance', '0000'], ['BS transmit power', '00000'],
      ['Napping status (information included)', '01'], ['Napping information', '00000000000'],
      ['Reserved', '0000'], ['Conditional element A flag', '1'], ['Conditional element A', '1010101010101010'],
      ['Conditional element B flag', '0'], ['Further augmentation flag', '0'],
    ];
    expect(len(augmented('11'))).toBe(84);
    expect(channelAllocation(vec(augmented('11')), 0)).toMatchObject({ length: 84, discard: false, carrier: { main: 1, band: null } });
    // Note 5: augmented up/downlink 00 is reserved → the MS discards the allocation.
    expect(channelAllocation(vec(augmented('00')), 0)).toMatchObject({ length: 84, discard: true });
    // Cut short inside the element: null.
    expect(channelAllocation(vec(plain).slice(0, 30), 0)).toBe(null);
  });

  it('LLC basic link PDU types (tables 21.1, 21.4–21.10)', () => {
    const tl = '101001';
    expect(parseLlc(vec([['BL-ADATA', '0000'], ['N(R)', '1'], ['N(S)', '0'], ['TL-SDU', tl]]))).toMatchObject({ pdu: 'adata', nr: 1, ns: 0, fcs: false });
    expect(parseLlc(vec([['BL-DATA', '0001'], ['N(S)', '1'], ['TL-SDU', tl]]))).toMatchObject({ pdu: 'data', ns: 1, fcs: false });
    expect(parseLlc(vec([['BL-UDATA', '0010'], ['TL-SDU', tl]]))).toMatchObject({ pdu: 'udata', fcs: false });
    expect(parseLlc(vec([['BL-ACK', '0011'], ['N(R)', '0'], ['TL-SDU', tl]]))).toMatchObject({ pdu: 'ack', nr: 0 });
    const dataFcs = parseLlc(vec([['BL-DATA with FCS', '0101'], ['N(S)', '0'], ['TL-SDU', tl], ['FCS (32)', '1'.repeat(32)]]));
    expect(dataFcs).toMatchObject({ pdu: 'data', fcs: true });
    expect([...dataFcs.tlsdu].join('')).toBe(tl);
    expect([...parseLlc(vec([['BL-UDATA', '0010'], ['TL-SDU', tl]])).tlsdu].join('')).toBe(tl);
    for (const t of ['1000', '1001', '1101', '1110', '1111']) expect(parseLlc(vec([['AL-* / L2', t], ['x', '0000000']]))).toMatchObject({ pdu: 'unknown' });
  });

  it('D-SETUP (table 14.15, annex E.1.1): the worked bits, and all three type-2 elements', () => {
    // 0x38002400120 (41 bits + 3 pad zeros).
    const worked = vec([['PDU type', '00111'], ['Call identifier (1)', '00000000000001'], ['Call time-out', '0010'], ['Hook', '0'], ['Simplex', '0'],
      ['Basic service', '00000000'], ['Transmission grant', '00'], ['TX request permission', '1'], ['Call priority', '0010'], ['O-bit', '0']]);
    expect([...worked].join('')).toBe('00111000000000000010010000000000000100100');
    expect(parseCmce(worked)).toMatchObject({ pdu: 'setup', ok: true, callId: 1, timeout: 2, txPermission: 1, priority: 2, calling: null });
    const full = vec([
      ['PDU type (D-SETUP)', '00111'], ['Call identifier (100)', '00000001100100'], ['Call time-out (3)', '0011'],
      ['Hook method', '1'], ['Simplex/duplex', '0'], ['Basic service information', '00000000'],
      ['Transmission grant', '00'], ['Transmission request permission', '1'], ['Call priority', '0000'],
      ['O-bit', '1'],
      ['P-bit notification indicator', '1'], ['Notification indicator', '000101'],
      ['P-bit temporary address', '1'], ['Temporary address', '000000001111111111111111'],
      ['P-bit calling party type identifier', '1'], ['CPTI (SSI)', '01'], ['Calling party SSI (2000001)', '000111101000010010000001'],
      ['M-bit', '0'],
    ]);
    expect(parseCmce(full)).toMatchObject({ pdu: 'setup', ok: true, callId: 100, timeout: 3, hook: 1, simplex: 0, grant: 0, txPermission: 1, cpti: 1, calling: 2000001 });
  });

  it('D-CONNECT (table 14.7), D-RELEASE (14.12), D-DISCONNECT (14.9)', () => {
    const connect = vec([['PDU type', '00010'], ['Call identifier (100)', '00000001100100'], ['Call time-out (5)', '0101'], ['Hook', '0'],
      ['Simplex/duplex', '1'], ['Transmission grant (1)', '01'], ['TX request permission', '0'], ['Call ownership', '1'], ['O-bit', '0']]);
    expect(connect).toHaveLength(30);
    expect(parseCmce(connect)).toMatchObject({ pdu: 'connect', ok: true, callId: 100, timeout: 5, hook: 0, simplex: 1, grant: 1, txPermission: 0, ownership: 1 });
    const release = vec([['PDU type', '00110'], ['Call identifier (100)', '00000001100100'], ['Disconnect cause (called party requires encryption)', '10100'], ['O-bit', '0']]);
    expect(parseCmce(release)).toMatchObject({ pdu: 'release', ok: true, callId: 100, cause: 20, causeText: 'called party requires encryption' });
    const disconnect = vec([['PDU type', '00100'], ['Call identifier (100)', '00000001100100'], ['Disconnect cause (user requested)', '00001'], ['O-bit', '0']]);
    expect(parseCmce(disconnect)).toMatchObject({ pdu: 'disconnect', callId: 100, cause: 1, causeText: 'user requested' });
  });

  it('D-TX WAIT (table 14.20) and D-CALL RESTORE (table 14.6) by their table 14.66 codes', () => {
    const wait = vec([['PDU type (D-TX WAIT)', '01100'], ['Call identifier (100)', '00000001100100'], ['TX request permission', '1'], ['O-bit', '0']]);
    expect(parseCmce(wait)).toMatchObject({ pdu: 'txControl', txType: 0b01100, callId: 100, counted: true });
    const restore = vec([['PDU type (D-CALL RESTORE)', '01110'], ['Call identifier (100)', '00000001100100'], ['Transmission grant', '10'], ['TX request permission', '1'], ['Reset call time-out timer', '0'], ['O-bit', '0']]);
    expect(parseCmce(restore)).toMatchObject({ pdu: 'restore', callId: 100, counted: true });
  });

  it('D-NWRK-BROADCAST (table 18.2) with two neighbour elements exactly as table E.18', () => {
    const tlsdu = vec([
      ['Protocol discriminator (MLE)', '101'], ['PDU type (D-NWRK-BROADCAST)', '010'],
      ['Cell re-select parameters (0xABCD)', '1010101111001101'], ['Cell load CA', '01'],
      ['O-bit', '1'], ['P-bit TETRA network time', '0'], ['P-bit number of neighbour cells', '1'], ['Number of neighbour cells (2)', '010'],
      // First neighbour: 23 bits, O-bit 0.
      ['Cell identifier (1)', '00001'], ['Cell reselection types', '01'], ['Synchronised', '1'], ['Cell load CA', '00'],
      ['Main carrier number (3661)', '111001001101'], ['O-bit', '0'],
      // Second neighbour: 47 bits, O-bit 1, only the LA present.
      ['Cell identifier (2)', '00010'], ['Cell reselection types', '10'], ['Synchronised', '0'], ['Cell load CA', '11'],
      ['Main carrier number (3662)', '111001001110'], ['O-bit', '1'],
      ['P main carrier extension', '0'], ['P MCC', '0'], ['P MNC', '0'], ['P LA', '1'], ['LA (6700)', '01101000101100'],
      ['P max MS power', '0'], ['P min RX', '0'], ['P subscriber class', '0'], ['P BS service details', '0'],
      ['P timeshare/security', '0'], ['P TDMA frame offset', '0'],
    ]);
    const mle = parseMle(tlsdu, SERVING);
    expect(mle).toMatchObject({ layer: 'mle', mle: { pdu: 'nwrkBroadcast', ok: true, reselect: 0xabcd, cellLoad: 1, time: null } });
    const [n1, n2] = mle.mle.neighbours;
    expect(mle.mle.neighbours).toHaveLength(2);
    expect(n1).toMatchObject({ cellId: 1, reselectTypes: 1, synchronised: 1, cellLoad: 0, main: 3661, la: 6699, mcc: 1012, inherited: { la: true } });
    expect(n2).toMatchObject({ cellId: 2, reselectTypes: 2, synchronised: 0, cellLoad: 3, main: 3662, la: 6700, mcc: 1012, inherited: { la: false, mcc: true } });
  });

  it('D-LOCATION UPDATE ACCEPT (table 16.11, annex E.1.1): five type-2 P-bits, then one type-3 element', () => {
    const tlsdu = vec([
      ['Protocol discriminator (MM)', '001'], ['PDU type (D-LOCATION UPDATE ACCEPT)', '0101'], ['Location update accept type (2)', '010'],
      ['O-bit', '1'],
      ['P SSI', '0'], ['P address extension', '0'], ['P subscriber class', '1'], ['Subscriber class (0x00F0)', '0000000011110000'],
      ['P energy saving', '0'], ['P SCCH information', '0'],
      ['M-bit', '1'], ['Type 3 element identifier', '0011'], ['Length indicator (17)', '00000010001'], ['Element (17 bits)', '10101010101010101'],
      ['M-bit (last)', '0'],
    ]);
    const mle = parseMle(tlsdu, SERVING);
    expect(mle).toMatchObject({ layer: 'mm', mm: { pdu: 'locationAccept', ok: true, acceptType: 2, elements: 1, la: 6699 } });
  });
});
