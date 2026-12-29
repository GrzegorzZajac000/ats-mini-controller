// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeD1 } from '../../../../tests/utils/fakeD1';
import { DAILY_BYTES, DAILY_CAP, purgeReports, REPORT_RETENTION_MS } from '@/functions/reportsStore';

// The reports' server half: the route against a real SQLite behind a D1
// look-alike (the migration file itself builds the table), and the purge's SQL.

const env = vi.hoisted(() => ({ current: {} }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: () => ({ env: env.current }) }));

const { POST } = await import('./route');

const MIGRATION = 'migrations/reports/0001_reports.sql';
const DAY = 24 * 60 * 60 * 1000;

const valid = (over = {}) => ({
  source: 'connect_failed', build: 'a1b2c3d', locale: 'pl', route: '/pl', browser: 'chrome 131', os: 'macos',
  transport: 'usb', vid_pid: 'usb:6790:29987', firmware: 'official 2.38', error_code: 'NetworkError',
  error_stack: 'NetworkError: Failed to open serial port\n    at open (a.js:1:2)', description: 'Nie łączy się',
  log_text: '[12:00:00] Received: 0x2.38 FM 10250 kHz', ...over,
});
const request = (body, { headers = {}, raw } = {}) => new Request('https://site.test/api/report', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: raw ?? JSON.stringify(body),
});
const rows = db => db.sqlite.prepare('SELECT * FROM reports ORDER BY id').all();

let db;
beforeEach(() => {
  db = createFakeD1(MIGRATION);
  env.current = { REPORTS_DB: db };
});
afterEach(() => vi.useRealTimers());

describe('POST /api/report', () => {
  it('answers 204 and stores one row with every field and the server time', async () => {
    const before = Date.now();
    const res = await POST(request(valid()));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    const [row, ...rest] = rows(db);
    expect(rest).toEqual([]);
    expect(row).toMatchObject(valid());
    expect(row.created_at).toBeGreaterThanOrEqual(before);
    expect(row.created_at).toBeLessThanOrEqual(Date.now());
  });

  it('keeps no IP, no user agent and no identifier: not as a column, not as a value', async () => {
    await POST(request(valid(), { headers: { 'user-agent': 'UA-MARKER', 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9', cookie: 'id=COOKIE-MARKER' } }));
    const columns = db.sqlite.prepare('PRAGMA table_info(reports)').all().map(c => c.name);
    expect(columns.sort()).toEqual(['browser', 'build', 'chip', 'created_at', 'description', 'error_code', 'error_stack', 'family', 'firmware', 'id', 'locale', 'log_text', 'os', 'route', 'source', 'transport', 'tuner', 'vid_pid']);
    const stored = JSON.stringify(rows(db));
    for (const secret of ['UA-MARKER', '203.0.113.9', 'COOKIE-MARKER']) expect(stored).not.toContain(secret);
  });

  it('stores an RTL-SDR report: family, tuner, chip, the connect code with a hyphen', async () => {
    const sdr = valid({ family: 'rtlsdr', tuner: 'R820T', chip: 'RTL2832U', firmware: undefined, error_code: 'linux-busy', vid_pid: 'usb:3034:10296' });
    expect((await POST(request(sdr))).status).toBe(204);
    expect(rows(db)[0]).toMatchObject({ family: 'rtlsdr', tuner: 'R820T', chip: 'RTL2832U', error_code: 'linux-busy', firmware: null });
  });

  it('an unlisted tuner or chip is stored as "other", never as the text it came with, and never refused', async () => {
    const odd = valid({ family: 'rtlsdr', tuner: 'R820T serial 12345', chip: '/dev/bus/usb/001/004', firmware: undefined });
    expect((await POST(request(odd))).status).toBe(204);
    expect((await POST(request(valid({ family: 'rtlsdr', tuner: 'R828S', chip: 'RTL2832U', firmware: undefined })))).status).toBe(204);
    const [first, second] = rows(db);
    expect(first).toMatchObject({ tuner: 'other', chip: 'other' });
    expect(JSON.stringify(first)).not.toMatch(/serial 12345|\/dev\/bus/);
    expect(second).toMatchObject({ tuner: 'R828S', chip: 'RTL2832U' });
  });

  it('accepts a report with only the required fields, and every source the client sends', async () => {
    const minimal = { source: 'footer', build: 'dev', locale: 'en', route: '/en', browser: 'other', os: 'other' };
    expect((await POST(request(minimal))).status).toBe(204);
    for (const source of ['error_view', 'connect_failed', 'footer', 'radio_tools']) {
      expect((await POST(request(valid({ source })))).status, source).toBe(204);
    }
    expect(rows(db)[0]).toMatchObject({ transport: null, vid_pid: null, description: null, log_text: null });
  });

  it.each([
    ['an unknown source', { source: 'popup' }],
    ['a missing source', { source: undefined }],
    ['an unknown locale', { locale: 'fr' }],
    ['an empty build', { build: '' }],
    ['a build with spaces', { build: 'a b' }],
    ['a route that is not a path', { route: 'https://evil.test/' }],
    ['a route over 200 characters', { route: `/${'a'.repeat(250)}` }],
    ['a full user agent as the browser', { browser: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' }],
    ['a browser with a minor version', { browser: 'chrome 131.0.6778' }],
    ['an OS that is a sentence', { os: 'Mac OS X 10.15.7 Catalina' }],
    ['a transport that does not exist', { transport: 'serial' }],
    ['a Bluetooth device id as the VID/PID', { vid_pid: 'ble:AA:BB:CC' }],
    ['a serial number as the VID/PID', { vid_pid: 'usb:6790:29987:SN12345' }],
    ['a firmware with a free sentence', { firmware: 'official 2.38 serial 12345' }],
    ['an error code with spaces', { error_code: 'Network Error' }],
    ['an error stack over 4000 characters', { error_stack: 'x'.repeat(4001) }],
    ['a description over 2000 characters', { description: 'x'.repeat(2001) }],
    ['a log over its limit', { log_text: 'x'.repeat(30 * 1024 + 1) }],
    ['a description that is a number', { description: 5 }],
    ['a null optional field', { description: null }],
    ['an extra key', { email: 'a@b.test' }],
    ['an extra key that smuggles an IP', { ip: '203.0.113.9' }],
    ['a serial number key', { serial: 'SN12345' }],
    ['a family that does not exist', { family: 'other' }],
    ['a non-string tuner', { tuner: 5 }],
  ])('answers 400 and stores nothing for %s', async (_name, over) => {
    const res = await POST(request(valid(over)));
    expect(res.status).toBe(400);
    expect(rows(db)).toEqual([]);
  });

  it('answers 400 for a body that is not JSON, or not an object', async () => {
    for (const raw of ['{nope', '[]', 'null', '"x"', '']) {
      expect((await POST(request(null, { raw }))).status, raw).toBe(400);
    }
    expect(rows(db)).toEqual([]);
  });

  it('answers 403 for a foreign Origin and stores nothing', async () => {
    const res = await POST(request(valid(), { headers: { origin: 'https://evil.test' } }));
    expect(res.status).toBe(403);
    expect(rows(db)).toEqual([]);
    expect((await POST(request(valid(), { headers: { origin: 'https://site.test' } }))).status).toBe(204);
  });

  it('answers 415 for a content type that would skip the CORS preflight', async () => {
    const res = await POST(request(valid(), { headers: { 'content-type': 'text/plain' } }));
    expect(res.status).toBe(415);
    expect(rows(db)).toEqual([]);
  });

  it('answers 413 for a body over 32 KiB, declared or not, and stores nothing', async () => {
    const big = JSON.stringify(valid({ description: 'x'.repeat(40 * 1024) }));
    expect((await POST(request(null, { raw: big }))).status).toBe(413);
    expect((await POST(request(null, { raw: big, headers: { 'content-length': String(big.length) } }))).status).toBe(413);
    expect(rows(db)).toEqual([]);
  });

  it('accepts a body just under 32 KiB', async () => {
    const body = valid({ log_text: 'l'.repeat(30 * 1024) });
    expect(JSON.stringify(body).length).toBeLessThan(32 * 1024);
    expect((await POST(request(body))).status).toBe(204);
  });

  it('answers 503 without a database binding, and never throws', async () => {
    env.current = {};
    expect((await POST(request(valid()))).status).toBe(503);
  });

  it('answers 503 when the database fails, with no body', async () => {
    env.current = { REPORTS_DB: { prepare: () => { throw new Error('D1 down: SECRET-DETAIL'); } } };
    const res = await POST(request(valid()));
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('');
  });

  it('answers with a body of nothing for every outcome', async () => {
    for (const res of [await POST(request(valid())), await POST(request(valid({ source: 'x' })))]) expect(await res.text()).toBe('');
  });

  describe('the daily write cap', () => {
    it(`allows ${DAILY_CAP} writes in a UTC day and answers 503 for the next one, which is not stored`, async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 4, 10, 0, 0));
      for (let i = 0; i < DAILY_CAP; i += 1) {
        const res = await POST(request(valid()));
        if (res.status !== 204) throw new Error(`write ${i} answered ${res.status}`);
      }
      expect(rows(db)).toHaveLength(DAILY_CAP);
      const refused = await POST(request(valid({ description: 'one too many' })));
      expect(refused.status).toBe(503);
      expect(rows(db)).toHaveLength(DAILY_CAP);
      expect(JSON.stringify(rows(db))).not.toContain('one too many');
    });

    it('starts again at 00:00 UTC', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 4, 23, 59, 0));
      for (let i = 0; i < DAILY_CAP; i += 1) await POST(request(valid()));
      expect((await POST(request(valid()))).status).toBe(503);
      vi.setSystemTime(Date.UTC(2026, 10, 5, 0, 0, 1));
      expect((await POST(request(valid()))).status).toBe(204);
    });

    it('requests that arrive together cannot pass it together', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 4, 10, 0, 0));
      for (let i = 0; i < DAILY_CAP - 1; i += 1) await POST(request(valid()));
      const results = await Promise.all(Array.from({ length: 5 }, () => POST(request(valid()))));
      expect(results.filter(r => r.status === 204)).toHaveLength(1);
      expect(rows(db)).toHaveLength(DAILY_CAP);
    });

    it('never reads the reports table, however full today is: one counter row decides', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 4, 10, 0, 0));
      const calls = [];
      env.current = { REPORTS_DB: { prepare: sql => { calls.push(sql); return db.prepare(sql); } } };
      expect((await POST(request(valid()))).status).toBe(204);
      const reading = calls.filter(sql => /SELECT|COUNT/i.test(sql));
      expect(reading).toEqual([]);
      for (let i = 1; i < DAILY_CAP; i += 1) await POST(request(valid()));
      calls.length = 0;
      expect((await POST(request(valid()))).status).toBe(503);
      expect(calls).toHaveLength(1);
      expect(calls[0]).not.toMatch(/\breports\b/);
    });
  });

  describe('the daily byte budget', () => {
    const storedBytes = () => db.sqlite.prepare(
      `SELECT SUM(COALESCE(LENGTH(CAST(log_text AS BLOB)), 0) + COALESCE(LENGTH(CAST(description AS BLOB)), 0)
        + COALESCE(LENGTH(CAST(error_stack AS BLOB)), 0)) AS n FROM reports`
    ).get().n;
    const big = () => valid({ log_text: 'x'.repeat(30 * 1024) });

    // Measured on the file SQLite really builds, so page and index overhead count.
    it.each([
      ['large reports', 30 * 1024],
      ['middling reports, up to the row cap', 5 * 1024],
    ])('makes 12 months of full days of %s fit the 500 MB a free D1 database holds', async (_name, size) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 4, 10, 0, 0));
      expect(DAILY_BYTES).toBeLessThanOrEqual(1024 * 1024);
      const empty = db.sqlite.prepare('PRAGMA page_count').get().page_count;
      for (let i = 0; i < DAILY_CAP; i += 1) {
        if ((await POST(request(valid({ log_text: 'x'.repeat(size) })))).status === 503) break;
      }
      const pages = db.sqlite.prepare('PRAGMA page_count').get().page_count - empty;
      const pageSize = db.sqlite.prepare('PRAGMA page_size').get().page_size;
      const FREE_DB = 500 * 1000 * 1000;
      expect(pages * pageSize * (REPORT_RETENTION_MS / DAY)).toBeLessThan(FREE_DB);
    });

    it('refuses the report that would pass it, and stores nothing for it, well before the row cap', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 4, 10, 0, 0));
      let accepted = 0;
      for (let i = 0; i < DAILY_CAP; i += 1) {
        const res = await POST(request(big()));
        if (res.status === 503) break;
        accepted += 1;
      }
      expect(accepted).toBeLessThan(DAILY_CAP);
      expect(accepted).toBeGreaterThan(0);
      expect(rows(db)).toHaveLength(accepted);
      expect(storedBytes()).toBeLessThanOrEqual(DAILY_BYTES);
      vi.setSystemTime(Date.UTC(2026, 10, 5, 0, 0, 1));
      expect((await POST(request(big()))).status).toBe(204);
    });

    it('counts bytes, not characters', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 10, 4, 10, 0, 0));
      const heavy = () => valid({ log_text: 'ł'.repeat(15 * 1024) });
      for (let i = 0; i < DAILY_CAP; i += 1) if ((await POST(request(heavy()))).status === 503) break;
      expect(storedBytes()).toBeLessThanOrEqual(DAILY_BYTES);
      expect(storedBytes()).toBeGreaterThan(DAILY_BYTES / 2);
    });
  });
});

describe('purgeReports', () => {
  const insert = (created_at, description) => db.sqlite
    .prepare('INSERT INTO reports (created_at, source, build, locale, route, browser, os, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(created_at, 'footer', 'dev', 'en', '/en', 'other', 'other', description);

  it('is 12 months', () => {
    expect(REPORT_RETENTION_MS).toBeGreaterThanOrEqual(365 * DAY);
    expect(REPORT_RETENTION_MS).toBeLessThanOrEqual(366 * DAY);
  });

  it('deletes counter rows of earlier days and keeps today', async () => {
    const now = Date.UTC(2026, 10, 4, 10);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now - 3 * DAY);
    await POST(request(valid()));
    vi.setSystemTime(now);
    await POST(request(valid()));
    await purgeReports({ db, now });
    expect(db.sqlite.prepare('SELECT day FROM report_daily').all().map(row => row.day)).toEqual([Math.floor(now / DAY)]);
  });

  it('deletes reports older than 12 months and keeps younger ones, one statement per table', async () => {
    const now = Date.UTC(2026, 10, 4);
    insert(now - REPORT_RETENTION_MS - DAY, 'old');
    insert(now - REPORT_RETENTION_MS - 1, 'just old');
    insert(now - REPORT_RETENTION_MS + DAY, 'just young');
    insert(now - 30 * DAY, 'recent');
    insert(now, 'today');
    const calls = [];
    const counting = { prepare: sql => { calls.push(sql); return db.prepare(sql); } };
    const deleted = await purgeReports({ db: counting, now });
    expect(deleted).toBe(2);
    expect(calls).toHaveLength(2);
    expect(rows(db).map(r => r.description)).toEqual(['just young', 'recent', 'today']);
  });

  it('on an empty table deletes nothing and does not throw', async () => {
    expect(await purgeReports({ db, now: Date.now() })).toBe(0);
  });
});
