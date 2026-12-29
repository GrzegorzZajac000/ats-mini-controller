// App code (not a port).
// Fixed decoder outputs in the frozen DecoderView shapes (the
// frozen contracts: list rows newest
// LAST, table cells keyed by column key, image rgba width × height × 4 with
// rows [0, lines) valid). Read by the UI gallery's "Decoder views" section
// and, through tests/unit/helpers/decoderOutputFixtures.js, by the tests.
// Deterministic: no clock, no random numbers. Pure data, no imports.

export const FIXTURE_START_MS = Date.UTC(2026, 9, 24, 10, 0, 0);
export const FIXTURE_CENTRE = Object.freeze({ lat: 52.2, lon: 21.0 });
export const FIXTURE_GRID = 'KO02me';

/** `count` list rows, one a second from FIXTURE_START_MS, newest last. */
export function listRows(count = 600, { encryptedEvery = 0 } = {}) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    const encrypted = encryptedEvery > 0 && i % encryptedEvery === encryptedEvery - 1;
    rows.push(Object.freeze({
      key: `m${i}`,
      atMs: FIXTURE_START_MS + i * 1000,
      freqHz: 145_250_000 + (i % 4) * 12_500,
      text: encrypted ? 'SECRET-PAYLOAD-0x5f3a' : `Message ${i + 1}: CQ CQ DE SP${i % 10}ABC`,
      ...(encrypted ? { encrypted: true } : {}),
    }));
  }
  return Object.freeze(rows);
}

/** One row with `encrypted: true` and a payload that must never be shown. */
export const ENCRYPTED_ROW = Object.freeze({
  key: 'enc1', atMs: FIXTURE_START_MS, freqHz: 446_006_250, text: 'SECRET-PAYLOAD-0x5f3a', encrypted: true,
});

/** A table with one column of every kind (text, hz, int, num, time, km, deg: seven columns). */
export const TABLE_COLUMNS = Object.freeze([
  Object.freeze({ key: 'call', labelKey: 'call', kind: 'text' }),
  Object.freeze({ key: 'freq', labelKey: 'frequency', kind: 'hz' }),
  Object.freeze({ key: 'count', labelKey: 'count', kind: 'int' }),
  Object.freeze({ key: 'level', labelKey: 'level', kind: 'num' }),
  Object.freeze({ key: 'last', labelKey: 'time', kind: 'time' }),
  Object.freeze({ key: 'dist', labelKey: 'distance', kind: 'km' }),
  Object.freeze({ key: 'heading', labelKey: 'heading', kind: 'deg' }),
]);

export function tableRows(count = 12) {
  const rows = [];
  for (let i = 0; i < count; i++) {
    rows.push(Object.freeze({
      key: `r${i}`,
      cells: Object.freeze({
        call: ['SP5XYZ', 'DL1ABC', 'OK2QRP', 'HA3XX', 'SP9KR', 'LY2BIS'][i % 6] + (i >= 6 ? `/${i}` : ''),
        freq: 144_800_000 + i * 25_000,
        count: (i * 7) % 23 + 1,
        level: -60 + i * 1.75,
        last: FIXTURE_START_MS + i * 60_000,
        dist: 12.5 + i * 31.25,
        heading: (i * 47) % 360,
      }),
    }));
  }
  return Object.freeze(rows);
}

/** A width × height image with `lines` scanlines drawn (a gradient). */
export function imageInProgress({ width = 320, height = 256, lines = 120, freqHz = 137_100_000 } = {}) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < lines; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      rgba[at] = (x * 255) / width;
      rgba[at + 1] = (y * 255) / height;
      rgba[at + 2] = 128;
      rgba[at + 3] = 255;
    }
  }
  return Object.freeze({ width, height, lines, rgba, meta: Object.freeze({ mode: 'Robot36', startedAt: FIXTURE_START_MS, freqHz }) });
}

const KM_LAT = 1 / 110.574;
const kmLon = lat => 1 / (111.32 * Math.cos((lat * Math.PI) / 180));
const OFFSETS = Object.freeze([[18, 4, 90], [-40, 25, 200], [70, -60, 315], [5, 140, 45], [-120, -90, 10]]);

/** Points round 52.2 N 21.0 E (the nearest 18.4 km away) and one track per point. */
export function mapView(centre = FIXTURE_CENTRE) {
  const points = OFFSETS.map(([n, e, heading], i) => Object.freeze({
    key: `p${i + 1}`,
    lat: centre.lat + n * KM_LAT,
    lon: centre.lon + e * kmLon(centre.lat),
    label: `SP${i + 1}AIS`,
    headingDeg: heading,
    atMs: FIXTURE_START_MS + i * 5000,
  }));
  const tracks = points.map(p => Object.freeze({
    key: p.key,
    coords: Object.freeze([0, 1, 2].map(k => Object.freeze([p.lat - (2 - k) * 0.02, p.lon - (2 - k) * 0.03, p.atMs - (2 - k) * 60_000]))),
  }));
  return Object.freeze({ points: Object.freeze(points), tracks: Object.freeze(tracks) });
}

/** A whole DecoderOutput, L0 unless asked: every view filled. */
export function decoderOutput({ id = 'probe', legalClass = 'L0', status = 'decoding' } = {}) {
  return Object.freeze({
    id,
    legalClass,
    status,
    atMs: FIXTURE_START_MS + 600_000,
    view: Object.freeze({
      list: Object.freeze({ rows: listRows(600), dropped: 0 }),
      table: Object.freeze({ columns: TABLE_COLUMNS, rows: tableRows(12) }),
      image: imageInProgress(),
      map: mapView(),
      spots: Object.freeze([Object.freeze({ call: 'SP5XYZ', freqHz: 14_074_000, mode: 'FT8', atMs: FIXTURE_START_MS, grid: 'KO02' })]),
    }),
  });
}

/** A worker probe's output: list view only, with an encrypted (flagged-only) row. */
export function workerOutput() {
  return Object.freeze({
    id: 'probeWorker',
    legalClass: 'L0',
    status: 'decoding',
    atMs: FIXTURE_START_MS,
    view: Object.freeze({ list: Object.freeze({ rows: Object.freeze([...listRows(3), ENCRYPTED_ROW]), dropped: 0 }) }),
  });
}
