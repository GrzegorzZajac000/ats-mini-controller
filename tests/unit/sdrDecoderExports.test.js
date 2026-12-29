// App code (not a port). The decoder exports.
import { describe, expect, it } from 'vitest';
import { scanHitsCsv } from '@/sdr/SdrService';
import { exportFileName, exportOutput, toDecoderAdif, toDecoderCsv, toGpx, toJson, toKml } from '@/sdr/decoders/exports.js';

const AT = Date.UTC(2026, 9, 24, 10, 12, 30);

const output = (overrides = {}) => Object.freeze({
  id: 'probe',
  legalClass: 'L0',
  status: 'decoding',
  atMs: AT,
  view: {
    list: { rows: [{ key: 'p1', atMs: AT, freqHz: 145_500_000, text: '=HYPERLINK("x")' }], dropped: 0 },
    table: {
      columns: [{ key: 'name', labelKey: 'n', kind: 'text' }, { key: 'alt', labelKey: 'a', kind: 'int' }, { key: 'at', labelKey: 't', kind: 'time' }],
      rows: [{ key: 'r1', cells: { name: '+cmd|calc', alt: -120, at: AT } }, { key: 'r2', cells: { name: 'a,"b"', alt: 3 } }],
    },
    map: { points: [], tracks: [{ key: 'T<1>&', coords: [[52.1, 21.2, AT], [52.2, 21.3, AT + 1000]] }] },
    spots: [{ call: 'SP5ABC', freqHz: 14_074_000, mode: 'ft8', atMs: AT, grid: 'KO02' }],
    image: { width: 1, height: 1, lines: 1, rgba: new Uint8ClampedArray([1, 2, 3, 255]), meta: { mode: 'x', startedAt: AT, freqHz: 1 } },
  },
  ...overrides,
});

describe('toDecoderCsv', () => {
  it('guards text cells against formulas, leaves numbers alone, CRLF lines', () => {
    const { columns, rows } = output().view.table;
    expect(toDecoderCsv(columns, rows)).toBe([
      'name,alt,at',
      "'+cmd|calc,-120,2026-10-24T10:12:30Z",
      '"a,""b""",3,',
    ].join('\r\n'));
  });
});

describe('scanHitsCsv', () => {
  it('is byte-identical to its recorded output', () => {
    const hits = [
      { at: '2026-10-24T10:00:00Z', freqHz: 145_500_000, dbfs: -61.5, label: 'Repeater, "SR5"' },
      { at: '2026-10-24T10:00:01Z', freqHz: 145_612_500.4, dbfs: -80, label: '=SUM(A1)' },
      { at: '2026-10-24T10:00:02Z', freqHz: 146_000_000, dbfs: -70 },
    ];
    expect(scanHitsCsv(hits)).toBe('time_utc,frequency_hz,frequency_mhz,level_dbfs,name\r\n'
      + '2026-10-24T10:00:00Z,145500000,145.500000,-61.5,"Repeater, ""SR5"""\r\n'
      + "2026-10-24T10:00:01Z,145612500,145.612500,-80,'=SUM(A1)\r\n"
      + '2026-10-24T10:00:02Z,146000000,146.000000,-70,');
    expect(scanHitsCsv(null)).toBe('time_utc,frequency_hz,frequency_mhz,level_dbfs,name');
  });
});

describe('KML and GPX', () => {
  it('are well-formed with escaped names', () => {
    const tracks = output().view.map.tracks;
    const kml = new DOMParser().parseFromString(toKml(tracks, { name: 'a & b' }), 'application/xml');
    expect(kml.querySelector('parsererror')).toBeNull();
    expect(kml.querySelector('Document > name').textContent).toBe('a & b');
    expect(kml.querySelector('Placemark > name').textContent).toBe('T<1>&');
    expect(kml.querySelector('coordinates').textContent).toBe('21.2,52.1 21.3,52.2');
    const gpx = new DOMParser().parseFromString(toGpx(tracks, { name: '<x>' }), 'application/xml');
    expect(gpx.querySelector('parsererror')).toBeNull();
    const pts = [...gpx.querySelectorAll('trkpt')];
    expect(pts.map(p => [p.getAttribute('lat'), p.getAttribute('lon')])).toEqual([['52.1', '21.2'], ['52.2', '21.3']]);
    expect(pts[1].querySelector('time').textContent).toBe('2026-10-24T10:12:31Z');
  });
});

describe('ADIF and JSON', () => {
  it('ADIF goes through the logbook writer', () => {
    const adif = toDecoderAdif(output().view.spots, AT);
    expect(adif).toContain('<ADIF_VER:5>3.1.6');
    expect(adif).toContain('<CALL:6>SP5ABC');
    expect(adif).toContain('<FREQ:9>14.074000');
    expect(adif).toContain('<MODE:3>FT8');
    expect(adif).toContain('<SWL:1>Y');
    expect(adif).toContain('<EOR>');
  });

  it('ADIF has one entry per call, mode and MHz: a station calling CQ all evening is one line', () => {
    const cq = (call, freqHz, atMs, mode = 'FT8') => ({ call, freqHz, atMs, mode, grid: 'KO02' });
    const adif = toDecoderAdif([cq('SP5ABC', 14_075_500, 1), cq('SP5ABC', 14_075_600, 2), cq('DL1XYZ', 14_075_500, 3), cq('SP5ABC', 7_075_500, 4), cq('SP5ABC', 14_081_000, 5, 'FT4')], AT);
    expect(adif.match(/<EOR>/g)).toHaveLength(4);
  });

  it('JSON round-trips (pixels as a plain array)', () => {
    const back = JSON.parse(toJson(output()));
    expect(back.id).toBe('probe');
    expect(back.view.image.rgba).toEqual([1, 2, 3, 255]);
    expect(back.view.table.rows[0].cells.name).toBe('+cmd|calc');
  });
});

describe('exportOutput', () => {
  it('builds each format with its file name', async () => {
    for (const [format, ext] of [['csv', 'csv'], ['kml', 'kml'], ['gpx', 'gpx'], ['adif', 'adi'], ['json', 'json']]) {
      const r = exportOutput(output(), format, { nowMs: AT });
      expect(r.ok).toBe(true);
      expect(r.fileName).toBe(`ats-sdr-probe-20261024T101230Z.${ext}`);
      expect((await r.blob.text()).length).toBeGreaterThan(10);
    }
    expect(exportFileName('x', 'csv', AT)).toBe('ats-sdr-x-20261024T101230Z.csv');
  });

  it('refuses a class that is not registered (the former L1, L2) for every format, an unknown format, and nothing to write (empty)', () => {
    for (const legalClass of ['L1', 'L2', undefined]) {
      for (const format of ['csv', 'kml', 'gpx', 'adif', 'json', 'png']) {
        expect(exportOutput(output({ legalClass }), format)).toEqual({ ok: false, reason: 'legal' });
      }
    }
    expect(exportOutput(output(), 'png')).toEqual({ ok: false, reason: 'format' });
    expect(exportOutput(output(), 'xls')).toEqual({ ok: false, reason: 'format' });
    const empty = output({ view: { list: { rows: [], dropped: 0 } } });
    for (const format of ['csv', 'kml', 'gpx', 'adif']) expect(exportOutput(empty, format)).toEqual({ ok: false, reason: 'empty' });
    expect(exportOutput(null, 'csv')).toEqual({ ok: false, reason: 'legal' });
  });

  it('falls back to the list for CSV when there is no table', async () => {
    const r = exportOutput(output({ view: { list: output().view.list } }), 'csv', { nowMs: AT });
    expect(await r.blob.text()).toBe('time_utc,frequency_hz,text\r\n2026-10-24T10:12:30Z,145500000,"\'=HYPERLINK(""x"")"');
  });
});

describe('every row and map point leaves; only the live view keys stay on screen', () => {
  it('exportableView keeps every map point (a stale liveOnly flag changes nothing) and drops nowPlaying, planes and lrpt', async () => {
    const { exportableView, LIVE_VIEW_KEYS } = await import('@/sdr/decoders/exports.js');
    expect([...LIVE_VIEW_KEYS].sort()).toEqual(['lrpt', 'nowPlaying', 'planes']);
    const view = {
      map: { points: [{ key: 'a', lat: 1, lon: 2 }, { key: 'b', lat: 3.5, lon: 4.5, liveOnly: true }], tracks: [] },
      list: { rows: [{ key: 'r', text: 'kept', bits: '0101' }], dropped: 0 },
      nowPlaying: { label: 'SECRET-NOW' }, planes: [1], lrpt: { status: 'x' },
    };
    const kept = exportableView(view);
    expect(kept.map.points.map(p => p.key)).toEqual(['a', 'b']);
    expect(kept.list.rows).toEqual(view.list.rows);
    for (const key of LIVE_VIEW_KEYS) expect(kept).not.toHaveProperty(key);
    const res = exportOutput({ id: 'x', legalClass: 'L0', status: 'decoding', atMs: AT, view }, 'json');
    expect(res.ok).toBe(true);
    const text = await res.blob.text();
    expect(text).toContain('3.5');
    expect(text).toContain('0101');
    expect(text).not.toContain('SECRET-NOW');
  });
});
