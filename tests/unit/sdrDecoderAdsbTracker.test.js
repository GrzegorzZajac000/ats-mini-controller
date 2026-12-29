// App code (not a port). The ADS-B per-aircraft state: the CPR track rules of
// the clean-room specification, its
// alerts, the country, the near airport (the real
// aviation tiles read from public/), the map with 1 s tracks, the expiry,
// and the csv / kml / gpx / json exports. Frames come from the builders.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTracker, gridCentre } from '@/sdr/decoders/adsb/aircraft.js';
import { resetBlocks } from '@/sdr/decoders/adsb/blocks.js';
import { createDecoder } from '@/sdr/decoders/adsb/decoder.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { haversineKm } from '@/sdr/aviation/geo.js';
import { adsbAirbornePosition, adsbEmergency, adsbVelocity, cprEncode, df11, df5, modeS } from './helpers/decoderFrames.js';
import { adsbMagnitude, feed, hexBytes } from './helpers/adsbTestSignal.js';

const ICAO = 0x489a3c;
const fromDisk = async url => JSON.parse(readFileSync(join(process.cwd(), 'public', url), 'utf8'));
const offline = () => Promise.reject(new Error('offline'));
const settle = () => new Promise(r => setTimeout(r, 0));
afterEach(() => resetBlocks());

function tracker(settings = {}, fetchJson = offline) {
  const c = { messages: 0, frames: 0, crcOk: 0, corrected: 0, dropped: 0, apUnknown: 0, commbAmbiguous: 0 };
  const t = createTracker({ settings, counters: c, fetchJson });
  return { t, c, feed: (hex, at) => t.accept(hexBytes(hex), hex.length * 4, 0, at) };
}
const pos = (lat, lon, odd, extra = {}) => adsbAirbornePosition({ icao: ICAO, lat, lon, altFt: 38_000, odd, ...extra });
const placed = t => t.build().map.points[0];
const ub = (v, w) => v.toString(2).padStart(w, '0');
function surface(lat, lon, odd) {
  const { yz, xz } = cprEncode(lat, lon, odd ? 1 : 0, 19);
  const bitsStr = ub(6, 5) + ub(30, 7) + '1' + ub(16, 7) + '0' + (odd ? '1' : '0') + ub(yz, 17) + ub(xz, 17);
  let hex = '';
  for (let i = 0; i < 56; i += 4) hex += parseInt(bitsStr.slice(i, i + 4), 2).toString(16);
  return modeS({ df: 17, icao: ICAO, me: hex });
}

describe('positions', () => {
  it('a global fix from an even/odd pair within 10 s, never from one 11 s apart', () => {
    const { t, feed } = tracker();
    feed(pos(52.2569, 20.91, false), 0);
    feed(pos(52.2569, 20.91, true), 11_000);
    expect(placed(t)).toBeUndefined();
    feed(pos(52.2569, 20.91, false), 12_000);
    const p = placed(t);
    expect(haversineKm(p, { lat: 52.2569, lon: 20.91 }) * 1000).toBeLessThan(5.1);
  });

  it('later fixes decode locally; a jump beyond 10 NM + 0.6 NM/s is dropped and the reference reset', () => {
    const { t, feed } = tracker();
    feed(pos(52.0, 21.0, false), 0);
    feed(pos(52.0, 21.0, true), 500);
    feed(pos(52.05, 21.05, false), 20_000);
    expect(haversineKm(placed(t), { lat: 52.05, lon: 21.05 }) * 1000).toBeLessThan(5.1);
    feed(pos(53.4, 21.05, true), 21_000); // 81 NM in 1 s: refused
    expect(haversineKm(placed(t), { lat: 52.05, lon: 21.05 }) * 1000).toBeLessThan(5.1);
    // The odd 53.4 and a new even 53.4 make a fresh global pair (rule 1 again).
    feed(pos(53.4, 21.05, false), 22_000);
    expect(haversineKm(placed(t), { lat: 53.4, lon: 21.05 }) * 1000).toBeLessThan(5.1);
  });

  it('a global fix more than 300 NM from the receiver is discarded; a straddling pair is never placed', () => {
    const far = tracker({ receiverGrid: 'KO02' });
    far.feed(pos(40, -3, false), 0);
    far.feed(pos(40, -3, true), 100);
    expect(placed(far.t)).toBeUndefined();
    const { t, feed } = tracker();
    feed(pos(53.0931615, 20, false), 0); // worked example C5
    feed(pos(53.0971615, 20, true), 100);
    expect(placed(t)).toBeUndefined();
  });

  it('surface positions only with a receiver locator, within 45 NM of it', () => {
    const none = tracker();
    none.feed(surface(52.165, 20.967, false), 0);
    expect(placed(none.t)).toBeUndefined();
    const { t, feed } = tracker({ receiverGrid: 'KO02' });
    expect(gridCentre('KO02')).toEqual({ lat: 52.5, lon: 21 });
    feed(surface(52.165, 20.967, false), 0);
    expect(haversineKm(placed(t), { lat: 52.165, lon: 20.967 }) * 1000).toBeLessThan(1.5);
    feed(surface(52.1652, 20.9672, true), 1000);
    expect(haversineKm(placed(t), { lat: 52.1652, lon: 20.9672 }) * 1000).toBeLessThan(1.5);
    expect(t.build().table.rows[0].cells.km).toBeCloseTo(haversineKm({ lat: 52.5, lon: 21 }, { lat: 52.1652, lon: 20.9672 }), 0);
  });

  it('the map: heading from the track, one track point a second at most', () => {
    const { t, feed } = tracker();
    feed(adsbVelocity({ icao: ICAO, gsKn: 420, trackDeg: 90 }), 0);
    for (let k = 0; k < 20; k++) feed(pos(52, 21 + k * 0.0005, k % 2 === 1), k * 250);
    const view = t.build();
    expect(view.map.points[0].headingDeg).toBeCloseTo(90, 0);
    const coords = view.map.tracks[0].coords;
    for (let i = 1; i < coords.length; i++) expect(coords[i][2] - coords[i - 1][2]).toBeGreaterThanOrEqual(1000);
    expect(coords.length).toBeGreaterThanOrEqual(4);
  });
});

describe('alerts', () => {
  it('squawk 7700, TC 28 emergency and SS 1: one row per aircraft and kind, again only after 60 s without', () => {
    const { t, feed } = tracker();
    feed(df11({ icao: ICAO }), 0);
    feed(df5({ icao: ICAO, squawk: '7700' }), 100);
    feed(df5({ icao: ICAO, squawk: '7700' }), 200);
    feed(adsbEmergency({ icao: ICAO, state: 1 }), 300);
    feed(pos(52, 21, false, { ss: 1 }), 400);
    feed(df5({ icao: ICAO, squawk: '1000' }), 500);
    let rows = t.build().list.rows;
    expect(rows.map(r => r.alert)).toEqual(['ss1', 'em1', 'sq7700']);
    expect(rows[2]).toMatchObject({ kind: 'alert', icao: '489A3C', freqHz: 1_090_000_000, labelKey: 'SdrDecoderAdsb.alerts.sq7700' });
    expect(rows[2].text).toBe('489A3C · 7700');
    // Still held within 60 s: no new row.
    feed(df11({ icao: ICAO }), 40_000);
    feed(df5({ icao: ICAO, squawk: '7700' }), 40_100);
    t.expire();
    expect(t.build().list.rows).toHaveLength(3);
    // 61 s with none held: closed; the next 7700 opens a new row.
    feed(df11({ icao: ICAO }), 101_200);
    t.expire();
    feed(df5({ icao: ICAO, squawk: '7700' }), 101_300);
    rows = t.build().list.rows;
    expect(rows).toHaveLength(4);
    expect(rows[0].alert).toBe('sq7700');
  });
});

describe('expiry, country, near airport', () => {
  it('known for 60 s, in the table for 5 min', () => {
    const { t, c, feed } = tracker();
    feed(df11({ icao: ICAO }), 0);
    expect(feed(df5({ icao: ICAO, squawk: '1234' }), 60_000)).toBe(true);
    expect(feed(df5({ icao: ICAO, squawk: '1234' }), 60_001)).toBe(false);
    expect(c.apUnknown).toBe(1);
    feed(df11({ icao: 0x3c6544 }), 360_001);
    t.expire();
    expect(t.build().table.rows.map(r => r.key)).toEqual(['3C6544']);
  });

  it('a one-bit fix only when the weakest bit is ≤ 0.5 sure', () => {
    const flipped = () => {
      const f = hexBytes(df11({ icao: ICAO }));
      f[4] ^= 0x10;
      return f;
    };
    const { t, c } = tracker();
    expect(t.accept(flipped(), 56, 0.9, 0)).toBe(false);
    expect(c.corrected).toBe(0);
    expect(t.build().table.rows).toEqual([]);
    expect(t.accept(flipped(), 56, 0.5, 10)).toBe(true);
    expect(c.corrected).toBe(1);
  });

  it('a quiet sky empties the table: expiry runs on the stream clock, not only on the next frame', () => {
    const fs = 2_400_000;
    const d = createDecoder({ rateHz: fs, fetchJson: offline });
    feed(d, adsbMagnitude({ fs, seconds: 0.002, frames: [{ hex: df11({ icao: ICAO }), atUs: 100 }], snrDb: 25, seed: 4 }), fs, 65_536, 0);
    expect(d.snapshot().table.rows.map(r => r.key)).toEqual(['489A3C']);
    // Only noise-free silence afterwards, 4 and then 6 minutes on.
    d.process(new Float32Array(4096), fs, 4 * 60_000);
    expect(d.snapshot().table.rows.length).toBe(1);
    d.process(new Float32Array(4096), fs, 6 * 60_000);
    expect(d.snapshot().table.rows).toEqual([]);
  });

  it('the country from blocks.json and the nearest airport within 50 km, fetched lazily', async () => {
    const asked = [];
    const fetchJson = url => { asked.push(url); return fromDisk(url); };
    const { t, feed } = tracker({ receiverGrid: 'KO02' }, fetchJson);
    expect(asked).toEqual([]);
    feed(df11({ icao: ICAO }), 0);
    await settle();
    expect(asked).toContain('/data/icao/v1/blocks.json');
    for (let k = 0; k < 20; k++) await settle();
    expect(asked).toContain('/data/aviation/v1/index.json');
    expect(asked).toContain('/data/aviation/v1/t40_0.json');
    // Warsaw Chopin (EPWA), 52.1657° N, 20.9671° E.
    feed(pos(52.17, 20.97, false), 1000);
    feed(pos(52.17, 20.97, true), 1500);
    const cells = t.build().table.rows[0].cells;
    expect(cells.country).toBe('PL');
    expect(cells.airport).toBe('EPWA');
    // Switzerland's block (4B0000–4B7FFF).
    feed(df11({ icao: 0x4b1234 }), 2000);
    expect(t.build().table.rows.find(r => r.key === '4B1234').cells.country).toBe('CH');
  });
});

describe('the decoder: views and exports', () => {
  it('table, map and list fill; csv, kml, gpx and json export', async () => {
    const d = createDecoder({ settings: { receiverGrid: 'KO02' }, fetchJson: offline });
    expect(d.snapshot()).toBeNull();
    const tr = createTracker({ settings: {}, counters: { messages: 0, frames: 0, crcOk: 0, corrected: 0, dropped: 0, apUnknown: 0, commbAmbiguous: 0 }, fetchJson: offline });
    for (const [hex, at] of [[pos(52.2, 21, false), 0], [pos(52.2, 21, true), 300], [pos(52.21, 21, false), 1500], [df5({ icao: ICAO, squawk: '7600' }), 1600]]) tr.accept(hexBytes(hex), hex.length * 4, 0, at);
    const view = tr.build();
    const output = { id: 'adsb', legalClass: 'L0', view };
    for (const format of ['csv', 'kml', 'gpx', 'json']) {
      const out = exportOutput(output, format, { nowMs: 0 });
      expect(out.ok).toBe(true);
    }
    const json = JSON.parse(await exportOutput(output, 'json', { nowMs: 0 }).blob.text());
    expect(json.view.table.rows[0].frames.at(-1)).toMatch(/^[0-9A-F]{14}$/);
    expect(json.view.table.rows[0].frames[0]).toMatch(/^8D489A3C[0-9A-F]{20}$/);
    const kml = await exportOutput(output, 'kml', { nowMs: 0 }).blob.text();
    expect(kml).toContain('<LineString><coordinates>20.9999');
  });
});
