// App code (not a port).
// Follows: ITU-R M.1371-5 (Annex 2 PHY / link layer, Annex 8 messages),
// ITU-R M.585 (MMSI forms, MIDs), IEC 61162-1 (!AIVDM framing).
// The `ais` decoder: the
// message tables from the `aisPayload` builder and the standard's own
// field layout, the "not available" values, MID → country, the special
// MMSIs, the front end under noise (≥ 95 % at 15 dB per channel, both
// channels at once, bursts across block boundaries, ±100 ppm), FCS-bad
// frames counted and never shown, seeded fuzz.
import { describe, expect, it } from 'vitest';
import { aisPayload } from './helpers/decoderFrames.js';
import { aisIq, iqBlocks, AIS_RATE } from './helpers/aisTestSignal.js';
import { mmsiKind, parseAisMessage, shipTypeKey, toAivdm, messageBits } from '@/sdr/decoders/ais/messages.js';
import { countryOfMmsi, midTable } from '@/sdr/decoders/ais/mid.js';
import { createDecoder } from '@/sdr/decoders/ais/decoder.js';

const T0 = 1_800_000_000_000;
const bytesOf = hex => Uint8Array.from(hex.match(/../g).map(h => parseInt(h, 16)));
/** The octets without the two FCS octets (what HDLC hands over). */
const msg = (type, fields) => bytesOf(aisPayload(type, fields)).slice(0, -2);

/** A writer for the types the builder does not make (4, 19, 21), from the Annex 8 tables. */
function frameBits(fields) {
  const bits = [];
  for (const [value, width] of fields) {
    let v = BigInt(Math.trunc(value));
    if (v < 0n) v += 1n << BigInt(width);
    for (let i = width - 1; i >= 0; i--) bits.push(Number((v >> BigInt(i)) & 1n));
  }
  while (bits.length % 8) bits.push(0);
  const out = new Uint8Array(bits.length / 8);
  bits.forEach((b, i) => { if (b) out[i >> 3] |= 1 << (i & 7); });
  return out;
}
const sixBit = (text, chars) => [...text.toUpperCase().padEnd(chars, '@')].map(ch => {
  const c = ch.charCodeAt(0);
  return [c >= 64 ? c - 64 : c, 6];
});

function run(blocks, settings = {}) {
  const d = createDecoder({ rateHz: AIS_RATE, settings, now: () => 0 });
  let at = T0;
  for (const b of blocks) {
    d.process(b, AIS_RATE, at);
    at += (b.I.length / AIS_RATE) * 1000;
  }
  return d;
}

describe('ais message tables (Annex 8)', () => {
  it('reads a class A position report (types 1, 2, 3)', () => {
    for (const type of [1, 2, 3]) {
      const m = parseAisMessage(msg(type, { mmsi: 261_123_456, navStatus: 0, sog: 12.3, lat: 54.37, lon: 18.65, cog: 271.5, heading: 270 }));
      expect(m).toMatchObject({ type, mmsi: 261_123_456, navStatus: 0, sog: 12.3, cog: 271.5, heading: 270 });
      expect(m.lat).toBeCloseTo(54.37, 5);
      expect(m.lon).toBeCloseTo(18.65, 5);
    }
  });

  it('maps every "not available" value to null (91°, 181°, 102.3 kn, 360°, 511°)', () => {
    const m = parseAisMessage(msg(1, { mmsi: 211_000_001 }));
    expect(m).toMatchObject({ lat: null, lon: null, sog: null, cog: null, heading: null });
    const b = parseAisMessage(msg(18, { mmsi: 211_000_002 }));
    expect(b).toMatchObject({ lat: null, lon: null, sog: null, cog: null, heading: null });
  });

  it('keeps negative coordinates (two\'s complement) and 102.2 kn', () => {
    const m = parseAisMessage(msg(1, { mmsi: 316_000_001, lat: -33.86, lon: -151.2, sog: 102.2 }));
    expect(m.lat).toBeCloseTo(-33.86, 5);
    expect(m.lon).toBeCloseTo(-151.2, 5);
    expect(m.sog).toBe(102.2);
  });

  it('reads static and voyage data (type 5)', () => {
    const m = parseAisMessage(msg(5, { mmsi: 261_123_456, callsign: 'SPAB', name: 'DAR MLODZIEZY', shipType: 36, draughtM: 6.5, destination: 'GDYNIA' }));
    expect(m).toMatchObject({ type: 5, callsign: 'SPAB', name: 'DAR MLODZIEZY', shipType: 36, draughtM: 6.5, destination: 'GDYNIA' });
    expect(messageBits(5, 53)).toBe(424);
  });

  it('reads class B position (18) and static data (24 A and B)', () => {
    const p = parseAisMessage(msg(18, { mmsi: 244_000_123, sog: 5.5, lat: 52.1, lon: 4.2, cog: 90, heading: 91 }));
    expect(p).toMatchObject({ type: 18, sog: 5.5, cog: 90, heading: 91 });
    expect(parseAisMessage(msg(24, { mmsi: 244_000_123, part: 'A', name: 'SEA BREEZE' }))).toMatchObject({ type: 24, part: 'A', name: 'SEA BREEZE' });
    expect(parseAisMessage(msg(24, { mmsi: 244_000_123, part: 'B', shipType: 37, callsign: 'PD1234' }))).toMatchObject({ type: 24, part: 'B', shipType: 37, callsign: 'PD1234' });
  });

  it('reads safety text (type 14)', () => {
    expect(parseAisMessage(msg(14, { mmsi: 970_123_456, text: 'SART ACTIVE' }))).toMatchObject({ type: 14, mmsi: 970_123_456, text: 'SART ACTIVE' });
  });

  it('reads a base station (4), an extended class B (19) and an aid to navigation (21)', () => {
    const head = (type, mmsi) => [[type, 6], [0, 2], [mmsi, 30]];
    const pos = (lat, lon) => [[Math.round(lon * 600000), 28], [Math.round(lat * 600000), 27]];
    const t4 = frameBits([...head(4, 2_612_345), [2026, 14], [10, 4], [28, 5], [12, 5], [0, 6], [0, 6], [1, 1], ...pos(54.5, 18.55), [1, 4], [0, 10], [0, 1], [0, 19]]);
    expect(parseAisMessage(t4)).toMatchObject({ type: 4, mmsi: 2_612_345 });
    expect(parseAisMessage(t4).lat).toBeCloseTo(54.5, 5);
    const t19 = frameBits([...head(19, 261_000_019), [0, 8], [65, 10], [0, 1], ...pos(54, 19), [1800, 12], [180, 9], [10, 6], [0, 4], ...sixBit('WIND', 20), [36, 8], [0, 30], [1, 4], [0, 1], [0, 1], [0, 1], [0, 4]]);
    expect(parseAisMessage(t19)).toMatchObject({ type: 19, sog: 6.5, cog: 180, heading: 180, name: 'WIND', shipType: 36 });
    const t21 = frameBits([...head(21, 992_611_001), [14, 5], ...sixBit('GDANSK HEAD', 20), [1, 1], ...pos(54.4, 18.7), [0, 30], [1, 4], [0, 6], [0, 1], [0, 8], [0, 1], [0, 1], [0, 1], [0, 1]]);
    expect(parseAisMessage(t21)).toMatchObject({ type: 21, aidType: 14, name: 'GDANSK HEAD' });
  });

  it('refuses a message shorter than its type and counts other types as other', () => {
    expect(parseAisMessage(msg(1, { mmsi: 1 }).slice(0, 12))).toBeNull();
    const t8 = frameBits([[8, 6], [0, 2], [261_000_008, 30], [0, 2], [0, 16], [0, 8]]);
    expect(parseAisMessage(t8)).toEqual({ type: 8, mmsi: 261_000_008, other: true });
  });

  it('puts Table 53 ship types in their categories', () => {
    expect([0, 5, 25, 30, 31, 32, 35, 36, 37, 45, 50, 51, 52, 53, 54, 55, 56, 58, 59, 65, 70, 84, 99, 100].map(shipTypeKey)).toEqual([
      'unknown', 'reserved', 'wig', 'fishing', 'towing', 'towing', 'military', 'sailing', 'pleasure', 'hsc', 'pilot', 'sar',
      'tug', 'tender', 'antiPollution', 'law', 'other', 'medical', 'noncombatant', 'passenger', 'cargo', 'tanker', 'other', 'reserved',
    ]);
  });
});

describe('MMSI forms and countries (M.585, the MID table)', () => {
  it('knows the special forms', () => {
    expect([970_123_456, 972_123_456, 974_123_456, 111_261_001, 2_612_345, 992_611_001, 261_123_456].map(mmsiKind))
      .toEqual(['sart', 'mob', 'epirb', 'sarAircraft', 'base', 'aton', null]);
  });

  it('finds the country in every form', () => {
    expect(countryOfMmsi(261_123_456)).toBe('PL');
    expect(countryOfMmsi(2_612_345)).toBe('PL'); // 00MIDxxxx
    expect(countryOfMmsi(992_611_001)).toBe('PL'); // 99MID
    expect(countryOfMmsi(111_232_001)).toBe('GB'); // 111MID
    expect(countryOfMmsi(366_999_999)).toBe('US');
    expect(countryOfMmsi(970_123_456)).toBe('');
    expect(countryOfMmsi(199_000_000)).toBe('');
  });

  it('holds a table of whole codes in the ITU range (size check)', () => {
    const t = midTable();
    expect(t.size).toBeGreaterThanOrEqual(280);
    expect(t.size).toBeLessThanOrEqual(300);
    for (const [mid, cc] of t) {
      expect(mid).toBeGreaterThanOrEqual(201);
      expect(mid).toBeLessThanOrEqual(775);
      expect(cc).toMatch(/^[A-Z]{2}$/);
    }
    expect(['DE', 'PL', 'IT', 'GB', 'PA', 'LR', 'MT'].every(cc => [...t.values()].includes(cc))).toBe(true);
  });
});

describe('!AIVDM sentences (IEC 61162-1)', () => {
  const unarmour = s => [...s].map(ch => { const v = ch.charCodeAt(0) - 48; return v > 40 ? v - 8 : v; });
  const checksum = body => [...body].reduce((x, c) => x ^ c.charCodeAt(0), 0).toString(16).toUpperCase().padStart(2, '0');

  it('armours one type 1 message into one sentence with fill 0 and a valid checksum', () => {
    const bytes = msg(1, { mmsi: 261_123_456, lat: 54.37, lon: 18.65 });
    const [s] = toAivdm(bytes, 'A');
    const m = s.match(/^!(AIVDM,1,1,,A,([0-9:;<=>?@A-W`a-w]+),0)\*([0-9A-F]{2})$/);
    expect(m).toBeTruthy();
    expect(m[3]).toBe(checksum(m[1]));
    expect(m[2]).toHaveLength(28);
    // The armour gives the message bits back.
    const bits = unarmour(m[2]).flatMap(v => [5, 4, 3, 2, 1, 0].map(i => (v >> i) & 1));
    const back = frameBits(bits.map(b => [b, 1]));
    expect([...back]).toEqual([...bytes]);
  });

  it('splits a type 5 message into two sentences with a sequential id and 2 fill bits', () => {
    const parts = toAivdm(msg(5, { mmsi: 261_123_456, name: 'X' }), 'B', 3);
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/^!AIVDM,2,1,3,B,.{60},0\*[0-9A-F]{2}$/);
    expect(parts[1]).toMatch(/^!AIVDM,2,2,3,B,.{11},2\*[0-9A-F]{2}$/);
  });
});

describe('the front end and the views', () => {
  const A_FRAMES = Array.from({ length: 20 }, (_, i) => aisPayload(1, { mmsi: 261_000_100 + i, sog: 10, lat: 54 + i / 100, lon: 18.5, cog: 45, heading: 44 }));
  const B_FRAMES = Array.from({ length: 20 }, (_, i) => aisPayload(18, { mmsi: 244_000_100 + i, sog: 3, lat: 52, lon: 4 + i / 100, cog: 10, heading: 11 }));

  function decodedMmsis(d) {
    return new Set(d.snapshot().table.rows.map(r => r.key));
  }

  it('both channels at once at 15 dB C/N each decode ≥ 95 % of the frames, seeds 1–3', () => {
    for (const seed of [1, 2, 3]) {
      const sig = aisIq({ channels: { A: { frames: A_FRAMES }, B: { frames: B_FRAMES } }, seconds: 2.05, cnDb: 15, seed });
      const d = run(iqBlocks(sig, [655, 656, 4800, 97]));
      const got = decodedMmsis(d);
      const a = A_FRAMES.filter((_, i) => got.has(String(261_000_100 + i))).length;
      const b = B_FRAMES.filter((_, i) => got.has(String(244_000_100 + i))).length;
      expect(a, `seed ${seed} A`).toBeGreaterThanOrEqual(19);
      expect(b, `seed ${seed} B`).toBeGreaterThanOrEqual(19);
      const rows = d.snapshot().table.rows;
      expect(rows.find(r => r.key === '261000100')?.cells.channel ?? 'A').toBe('A');
      expect(rows.find(r => r.key === '244000100')?.cells.channel ?? 'B').toBe('B');
    }
  });

  it('decodes a burst cut by block boundaries everywhere (blocks of 1 to 37 samples)', () => {
    const sig = aisIq({ channels: { A: { frames: A_FRAMES.slice(0, 3), offsetMs: 13 } }, seconds: 0.32 });
    const sizes = Array.from({ length: 37 }, (_, i) => i + 1);
    expect(decodedMmsis(run(iqBlocks(sig, sizes))).size).toBe(3);
  });

  it('holds lock with the bit clock ±100 ppm off', () => {
    for (const ppm of [-100, 100]) {
      const sig = aisIq({ channels: { B: { frames: B_FRAMES, baud: 9600 * (1 + ppm * 1e-6) } }, seconds: 2.05, cnDb: 20, seed: 4 });
      expect(decodedMmsis(run(iqBlocks(sig))).size, `${ppm} ppm`).toBeGreaterThanOrEqual(19);
    }
  });

  it('tolerates a stick 6 ppm off (±1 kHz at 162 MHz) at 15 dB', () => {
    for (const off of [-1000, 1000]) {
      const sig = aisIq({ channels: { A: { frames: A_FRAMES, carrierOffsetHz: off }, B: { frames: B_FRAMES, carrierOffsetHz: off } }, seconds: 2.05, cnDb: 15, seed: 8 });
      expect(decodedMmsis(run(iqBlocks(sig))).size, `${off} Hz`).toBeGreaterThanOrEqual(38);
    }
  });

  it('counts FCS-bad frames and never shows them', () => {
    const good = aisPayload(1, { mmsi: 261_000_777, lat: 54, lon: 18 });
    const bad = good.slice(0, 20) + ((parseInt(good.slice(20, 22), 16) ^ 0x10).toString(16).padStart(2, '0')) + good.slice(22);
    const d = run(iqBlocks(aisIq({ channels: { A: { frames: [bad] } }, seconds: 0.1 })));
    expect(d.stats().fcsBad).toBeGreaterThanOrEqual(1);
    expect(d.stats().messages).toBe(0);
    expect(d.snapshot().table.rows).toEqual([]);
  });

  it('builds the vessel table, the map and the alert list', () => {
    const frames = [
      aisPayload(5, { mmsi: 261_123_456, callsign: 'SPAB', name: 'DAR MLODZIEZY', shipType: 36 }),
      aisPayload(1, { mmsi: 261_123_456, sog: 12.3, lat: 54.5, lon: 18.6, cog: 90, heading: 92 }),
      aisPayload(1, { mmsi: 970_123_456, navStatus: 14, lat: 54.4, lon: 18.7 }),
      aisPayload(14, { mmsi: 970_123_456, text: 'SART ACTIVE' }),
      aisPayload(14, { mmsi: 261_123_456, text: 'MAN OVERBOARD' }),
      aisPayload(1, { mmsi: 261_123_456, sog: 12.3, lat: 54.51, lon: 18.61 }),
    ];
    const d = run(iqBlocks(aisIq({ channels: { A: { frames } }, seconds: 0.6 })), { receiverGrid: 'JO94' });
    const view = d.snapshot();
    expect(d.snapshot()).toBe(view);
    expect(Object.keys(view).sort()).toEqual(['list', 'map', 'table']);
    expect(view.table.columns.map(c => c.key)).toEqual(['mmsi', 'name', 'call', 'type', 'country', 'sog', 'cog', 'heading', 'km', 'last', 'channel']);
    const ship = view.table.rows.find(r => r.key === '261123456');
    expect(ship.cells).toMatchObject({ mmsi: '261123456', name: 'DAR MLODZIEZY', call: 'SPAB', type: 'sailing', country: 'PL', sog: 12.3, cog: null, heading: null, channel: 'A' });
    expect(ship.cells.km).toBeGreaterThan(0);
    expect(ship.cells.last).toBeGreaterThanOrEqual(T0);
    expect(ship.aivdm[0]).toMatch(/^!AIVDM,1,1,,A,/);
    const sart = view.table.rows.find(r => r.key === '970123456');
    expect(sart.cells).toMatchObject({ type: 'sart', country: '' });
    expect(view.map.tracks.find(t => t.key === '261123456').coords).toHaveLength(2);
    expect(view.map.points.find(p => p.key === '261123456')).toMatchObject({ label: 'DAR MLODZIEZY' });
    expect(view.list.rows.map(r => [r.kind, r.text])).toEqual([
      ['sart', 'SART 970123456 54.40000 18.70000'],
      ['sart', 'SART 970123456: SART ACTIVE'],
      ['safety', '261123456: MAN OVERBOARD'],
    ]);
    expect(view.list.rows.every(r => r.freqHz === 161_975_000 && r.atMs >= T0)).toBe(true);
    expect(d.stats()).toMatchObject({ messages: 6, byType: { 1: 3, 5: 1, 14: 2 } });
  });

  it('survives seeded fuzz: random octets, truncations, bit flips and noise never throw', () => {
    let s = 7;
    const rnd = () => ((s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0) / 4294967296);
    for (let i = 0; i < 2000; i++) {
      const len = Math.floor(rnd() * 140);
      const bytes = Uint8Array.from({ length: len }, () => Math.floor(rnd() * 256));
      expect(() => parseAisMessage(bytes)).not.toThrow();
      const base = msg([1, 5, 14, 18, 24][i % 5], { mmsi: 261_000_000 + i, text: 'HI', part: 'B' });
      const cut = base.slice(0, Math.floor(rnd() * base.length));
      if (cut.length) cut[Math.floor(rnd() * cut.length)] ^= 1 << Math.floor(rnd() * 8);
      expect(() => parseAisMessage(cut)).not.toThrow();
      if (cut.length >= 5) expect(() => toAivdm(cut, 'A')).not.toThrow();
    }
    const noise = aisIq({ channels: {}, seconds: 1, cnDb: 0, seed: 11 });
    const d = run(iqBlocks(noise));
    expect(d.snapshot().table.rows).toEqual([]);
  });

  it('an alert\'s once-a-minute memory goes with its vessel: a SART evicted from the 500-vessel table alerts again when heard', () => {
    // The per-MMSI alert times once grew without bound (one entry per
    // SART / MOB / EPIRB ever heard, never dropped while the run lasted).
    const sart = aisPayload(1, { mmsi: 970_000_001, navStatus: 14, lat: 54.4, lon: 18.7 });
    const ships = n => Array.from({ length: n }, (_, i) => aisPayload(1, { mmsi: 261_000_000 + i, lat: 54, lon: 18 }));
    const d = run(iqBlocks(aisIq({ channels: { A: { frames: [sart, ...ships(250), ...ships(2), sart], periodMs: 30 }, B: { frames: ships(500).slice(250), periodMs: 30 } }, seconds: 7.9 })));
    const view = d.snapshot();
    expect(view.table.rows.length).toBe(500);
    expect(view.list.rows.filter(r => r.kind === 'sart')).toHaveLength(2);
  }, 30_000);

  it('reset clears; a rate change rebuilds without throwing', () => {
    const d = run(iqBlocks(aisIq({ channels: { A: { frames: A_FRAMES.slice(0, 2) } }, seconds: 0.25 })));
    expect(d.snapshot().table.rows.length).toBe(2);
    d.reset();
    expect(d.snapshot().table.rows).toEqual([]);
    const sig = aisIq({ channels: { A: { frames: A_FRAMES.slice(0, 2) } }, seconds: 0.25, rate: 97_523.8 });
    for (const b of iqBlocks(sig)) d.process(b, 97_523.8, T0);
    expect(d.snapshot().table.rows.length).toBe(2);
  });
});
