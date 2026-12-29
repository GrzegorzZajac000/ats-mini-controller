// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The dPMR layer 2 against the
// generator (tests/unit/helpers/dpmrGen.js):
// every Message_Type row, the call open/end flow, the V = 3 stop point,
// MI1 diversity, CCH slow-data counting, the TCH/appended-data blanking
// (flipped payload bits change nothing observable), the beacon pair
// and IDs on live rows only, never in stats(). IDs in examples
// are made up.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/dpmr/decoder.js';
import { isManufacturerStop, parseCch, parseEnd, parseMi } from '@/sdr/decoders/dpmr/headers.js';
import * as g from './helpers/dpmrGen.js';

const CALLED = 2100123;
const CALLING = 2100456;

const runBits = (bits, atMs = 1000) => {
  const bursts = [];
  const dec = createDecoder({ onBurst: b => bursts.push(b) });
  dec.writeBits(bits, atMs);
  return { dec, bursts, snap: dec.snapshot(), stats: dec.stats() };
};
const kinds = snap => snap.list.rows.map(r => r.kind);
const texts = snap => snap.list.rows.map(r => r.text);

describe('dPMR headers', () => {
  it('parses the MI prefix field-exact', () => {
    const mi = g.buildMi({ mt: 0, called: CALLED, calling: CALLING, m: 1, v: 0, f: 1, ep: 1, pm: 0, miType: 2, miDet: 7 });
    const p = parseMi(mi);
    expect(p).toMatchObject({ mt: 0, called: CALLED, calling: CALLING, mode: 1, version: 0, format: 1, ep: 1, pm: 0 });
    expect(p.mi).toHaveLength(11);
    expect(isManufacturerStop(0)).toBe(false);
    expect(isManufacturerStop(3)).toBe(true);
  });

  it('a Communications_Start opens a call row with live IDs', () => {
    const { snap, stats } = runBits(g.messageFrame(g.buildMi({ mt: 0, called: CALLED, calling: CALLING, f: 1 })));
    expect(kinds(snap)).toEqual(['call']);
    const row = snap.list.rows[0];
    expect(row).toMatchObject({ kind: 'call', src: CALLING, dst: CALLED, group: false });
    expect(row.text).toContain(String(CALLED));
    expect(row.text).toContain(String(CALLING));
    expect(Object.keys(row).sort()).toEqual(['atMs', 'dst', 'group', 'key', 'kind', 'labels', 'src', 'text']);
    expect(stats.calls).toBe(1);
  });

  it('Mode 1 all-call reads as a group call', () => {
    const { snap } = runBits(g.messageFrame(g.buildMi({ mt: 0, called: 999, calling: CALLING, f: 0 })));
    expect(snap.list.rows[0]).toMatchObject({ kind: 'call', group: true });
    expect(snap.list.rows[0].text).toContain('Group call');
  });

  it.each([
    [1, 'Connection_Request'], [2, 'Disconnect_Request'], [4, 'Maintenance_System_Request'],
    [5, 'System_Request_ACK'], [6, 'System_Delivery'], [9, 'BS_Command'],
    [10, 'BS_Access'], [11, 'Broadcast'], [12, 'Random_Access'],
  ])('MT %i becomes a control row naming %s', (mt, name) => {
    const { snap, stats } = runBits(g.messageFrame(g.buildMi({ mt, called: CALLED, calling: CALLING })));
    expect(kinds(snap)).toEqual(['control']);
    expect(snap.list.rows[0].text).toContain(name);
    expect(stats.controls).toBe(1);
  });

  it('ACK/NACK reports type and reason numbers, not procedure text', () => {
    const { snap, stats } = runBits(g.messageFrame(g.buildMi({ mt: 3, called: CALLED, calling: CALLING, miType: 1, miDet: 0 })));
    expect(snap.list.rows[0].text).toContain('type 1');
    expect(snap.list.rows[0].text).toContain('reason 0');
    expect(stats.ackOk).toBe(1);
    const nack = runBits(g.messageFrame(g.buildMi({ mt: 3, called: CALLED, calling: CALLING, miType: 2, miDet: 5 })));
    expect(nack.stats.nack).toBe(1);
  });

  it('status-polling headers become status rows', () => {
    for (const mt of [7, 8]) {
      const { snap, stats } = runBits(g.messageFrame(g.buildMi({ mt, called: CALLED, calling: CALLING })));
      expect(kinds(snap)).toEqual(['status']);
      expect(stats.statuses).toBe(1);
    }
  });

  it('a UDT header becomes a data row and its appended frames add no rows', () => {
    const di = g.encodeMiField(g.buildMi({ mt: 15 }));
    const bits = [...g.messageFrame(g.buildMi({ mt: 14, called: CALLED, calling: CALLING })), ...di, ...g.hexToBits('575F77'), ...di];
    const { snap, stats, bursts } = runBits(bits);
    expect(kinds(snap)).toEqual(['data']);
    expect(snap.list.rows[0].text).toContain('appended data follows');
    expect(stats.appended).toBe(1);
    expect(bursts.filter(b => b.frame === 'appended')).toHaveLength(1);
    // Content blanked: the burst carries no user octet.
    expect(bursts.find(b => b.frame === 'appended').content).toBeNull();
  });

  it('V = 3 stops after the header: flagged, never parsed past it', () => {
    const { snap, stats, bursts } = runBits(g.messageFrame(g.buildMi({ mt: 0, called: CALLED, calling: CALLING, v: 3 })));
    expect(kinds(snap)).toEqual(['control']);
    expect(snap.list.rows[0].text).toContain('Manufacturer');
    // The voice header (where the C bit lives) is blanked, so no
    // row can say encrypted: the field does not exist at all.
    expect('encrypted' in snap.list.rows[0]).toBe(false);
    expect(stats.stopped).toBe(1);
    expect(stats.calls).toBe(0);
    expect(bursts[0].stopped).toBe(true);
  });

  it('MI1 is the diversity copy: a smashed MI0 still decodes', () => {
    const mi = g.buildMi({ mt: 0, called: CALLED, calling: CALLING });
    const good = g.encodeMiField(mi);
    const bad = [...good];
    [10, 40, 90].forEach(p => { bad[p] ^= 1; bad[p + 1] ^= 1; });
    const frame = [...g.PREAMBLE, ...g.FS1, ...bad, ...g.hexToBits('575F77'), ...good];
    const { snap, bursts } = runBits(frame);
    expect(kinds(snap)).toEqual(['call']);
    expect(bursts[0].diversity).toBe(true);
  });
});

describe('dPMR CCH and END', () => {
  it('parses FN, ID halves and slow-data framing', () => {
    const cch = g.buildCch({ fn: 2, idHalf: 0x123, m: 1, f: 3, sld: g.voiceSld(1) });
    expect(parseCch(cch)).toMatchObject({ fn: 2, idHalf: 0x123, mode: 1, format: 3, ep: 0 });
    const data = g.buildCch({ fn: 0, m: 3, sld: g.dataSld({ dp: 3, format: 2, length: 10 }) });
    const { bursts, stats } = runBits([...g.messageFrame(), ...g.payloadFrame(data)]);
    expect(bursts.filter(b => b.frame === 'payload')).toHaveLength(1);
    expect(bursts.find(b => b.frame === 'payload')).toMatchObject({ fn: 0, mode: 3 });
    expect(bursts.find(b => b.frame === 'payload').sld).toMatchObject({ kind: 'data', dp: 3, format: 2, length: 10 });
    expect(stats.slowData).toBe(1);
  });

  it('an end frame closes the call and reports the status code', () => {
    const item = g.transmissionItem({
      mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }),
      end: g.buildEnd({ et: 1, stat: 17 }),
    });
    const { snap, stats, bursts } = runBits(item);
    expect(kinds(snap)).toEqual(['call', 'end']);
    expect(snap.list.rows[0].text).toContain('ended');
    expect(snap.list.rows[1].text).toContain('status 17');
    expect(parseEnd(g.buildEnd({ et: 1, arq: 1, txWait: 3, stat: 17 }))).toMatchObject({ et: 1, arq: 1, txWait: 3, stat: 17 });
    expect(stats.ends).toBe(1);
    expect(bursts.filter(b => b.frame === 'payload')).toHaveLength(4);
  });

  it('a packet-data header becomes a data row (Type 3 reassembly listed)', () => {
    const { snap, stats } = runBits(g.packetHeaderFrame(g.buildMi({ mt: 0, m: 4, called: CALLED, calling: 555 })));
    expect(kinds(snap)).toEqual(['data']);
    expect(snap.list.rows[0].text).toContain('Packet-data header');
    expect(stats.dataHeaders).toBe(1);
  });

  it('a beacon pair becomes one beacon row; the SYScast is counted, never read', () => {
    const bits = [...g.beaconFrame(g.buildMi({ mt: 0, called: CALLED, calling: CALLING })), ...g.syscastFrame()];
    const { snap, bursts } = runBits(bits);
    expect(kinds(snap)).toEqual(['beacon']);
    expect(bursts.filter(b => b.frame === 'syscast')).toHaveLength(1);
    expect(bursts.find(b => b.frame === 'syscast').parsed).toBe(false);
  });
});

describe('dPMR blanking and invariance', () => {
  it('TCH voice blocks never leave the PHY: zeros, ones and noise give identical rows', () => {
    const mi = g.buildMi({ mt: 0, called: CALLED, calling: CALLING });
    const cch = g.buildCch({ fn: 0 });
    const variants = [
      new Array(288).fill(0),
      new Array(288).fill(1),
      Array.from({ length: 288 }, (_, i) => (i * 13 + 7) % 2),
    ].map(tch => runBits([...g.messageFrame(mi), ...g.payloadFrame(cch, { tch }), ...g.endFrame()]));
    const first = JSON.stringify([variants[0].snap.list.rows, variants[0].stats]);
    for (const v of variants.slice(1)) {
      expect(JSON.stringify([v.snap.list.rows, v.stats])).toBe(first);
    }
    for (const v of variants) {
      expect(v.bursts.find(b => b.frame === 'payload').tch).toBeNull();
    }
  });

  it('flipping every blanked bit changes nothing observable', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    const base = runBits(item);
    // TCH spans: header 80 + 312, then 4×(24 + 72 + 288); flip all 4×288 TCH bits.
    const flipped = [...item];
    for (let f = 0; f < 4; f++) {
      const start = 392 + f * 384 + 96;
      for (let i = 0; i < 288; i++) flipped[start + i] ^= 1;
    }
    const other = runBits(flipped);
    expect(JSON.stringify([other.snap.list.rows, other.stats])).toBe(JSON.stringify([base.snap.list.rows, base.stats]));
  });

  it('stats carry no IDs', () => {
    const { stats } = runBits(g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) }));
    const dumped = JSON.stringify(stats);
    expect(dumped).not.toContain(String(CALLED));
    expect(dumped).not.toContain(String(CALLING));
    expect(stats.messages).toBeGreaterThan(0);
  });
});

describe('dPMR table and lifecycle', () => {
  it('builds the table view and resets clean', () => {
    const dec = createDecoder({});
    dec.writeBits(g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) }), 1000);
    dec.writeBits(g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: 999 }) }), 2000);
    const snap = dec.snapshot();
    expect(snap.table.columns.map(c => c.key)).toEqual(['kind', 'src', 'dst', 'group', 'lastAtMs', 'count']);
    for (const c of snap.table.columns) {
      expect(c.labelKey).toBe(`SdrDecoderDpmr.columns.${c.key}`);
    }
    expect(snap.table.rows.length).toBeGreaterThan(0);
    for (const row of snap.table.rows) {
      expect(Object.keys(row).sort()).toEqual(['cells', 'key']);
      expect(Object.keys(row.cells).sort()).toEqual(['count', 'dst', 'group', 'kind', 'lastAtMs', 'src']);
    }
    dec.reset();
    const after = dec.snapshot();
    expect(after.list.rows).toEqual([]);
    expect(dec.stats().calls).toBe(0);
  });

  it('ignores empty blocks and survives leading noise', () => {
    const dec = createDecoder({});
    expect(() => dec.process(null, 24_000, 0)).not.toThrow();
    expect(() => dec.process({ I: new Float32Array(10), Q: new Float32Array(10) }, 24_000, 0)).not.toThrow();
    const noise = Array.from({ length: 2000 }, (_, i) => (i * 5 + 1) % 2);
    const { snap } = runBits([...noise, ...g.messageFrame(g.buildMi({ mt: 0, called: CALLED, calling: CALLING }))]);
    expect(kinds(snap)).toEqual(['call']);
  });
});

describe('dPMR call timeout, memory, rates', () => {
  it('a call with no END times out after silence and closes its open pair', () => {
    const item = g.transmissionItem({ mi: g.buildMi({ mt: 0, called: CALLED, calling: CALLING }) });
    // Header + superframe, no END.
    const noEnd = item.slice(0, item.length - 200);
    const dec = createDecoder({});
    dec.writeBits(noEnd, 1000);
    expect(dec.stats().ends).toBe(0);
    const open = dec.snapshot().list.rows.find(r => r.kind === 'call');
    expect(open.text).not.toMatch(/ended|timed out/i);
    // Silence: blocks of zero samples for 3 s.
    for (let i = 0; i < 12; i++) dec.process({ I: new Float32Array(6000), Q: new Float32Array(6000) }, 24_000, 1500 + i * 250);
    const row = dec.snapshot().list.rows.find(r => r.kind === 'call');
    expect(row.text).toMatch(/timed out/i);
    expect(dec.stats().timeouts).toBe(1);
  });

  it('keeps a bounded bit buffer over a long stream', async () => {
    const { createDpmrPhy } = await import('@/sdr/decoders/dpmr/phy.js');
    const phy = createDpmrPhy({});
    const rand = g.rng(5);
    let peak = 0;
    for (let s = 0; s < 400; s++) {
      phy.writeBits(Array.from({ length: 480 }, () => (rand() < 0.5 ? 1 : 0)), s * 100);
      peak = Math.max(peak, phy.buffered());
    }
    expect(peak).toBeLessThan(20_000);
  });

  it('ignores rates too low for the 4FSK slicer without throwing', () => {
    const dec = createDecoder({});
    for (const rate of [1, 3, 2399, 0, -5, NaN]) {
      expect(() => dec.process({ I: new Float32Array(100), Q: new Float32Array(100) }, rate, 1000)).not.toThrow();
    }
    expect(dec.snapshot().list.rows).toEqual([]);
  });
});
