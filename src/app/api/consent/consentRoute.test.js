// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeD1 } from '../../../../tests/utils/fakeD1';
import { CONSENT_DAILY_CAP, CONSENT_RETENTION_MS, insertConsentLog, purgeConsentLog } from '@/functions/consentLogStore';

// The consent log's server half: the route against a real SQLite behind a D1
// look-alike (the migration file itself builds the table), and the purge's SQL.

const env = vi.hoisted(() => ({ current: {} }));
vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: () => ({ env: env.current }) }));

const { POST } = await import('./route');

const MIGRATION = 'migrations/consent/0001_consent_log.sql';
const ID = '7c3e9a41-5b2d-4f8e-9a1c-0d6e2b7fa91f';
const HASH = 'a'.repeat(64);
const DAY = 24 * 60 * 60 * 1000;
const YEAR = 365 * DAY;

const valid = (over = {}) => ({
  consent_id: ID, version: 1, locale: 'pl', action: 'grant', source: 'banner',
  analytics: true, build: 'a1b2c3d', text_sha256: HASH, ...over,
});
const request = (body, { headers = {}, raw } = {}) => new Request('https://site.test/api/consent', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: raw ?? JSON.stringify(body),
});
const rows = db => db.sqlite.prepare('SELECT * FROM consent_log ORDER BY id').all();

let db;
beforeEach(() => {
  db = createFakeD1(MIGRATION);
  env.current = { CONSENT_DB: db };
});
afterEach(() => vi.useRealTimers());

describe('POST /api/consent', () => {
  it('answers 204 and stores one row with the choice, the server time and nothing identifying', async () => {
    const before = Date.now();
    const res = await POST(request(valid()));
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    const [row, ...rest] = rows(db);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ consent_id: ID, version: 1, locale: 'pl', action: 'grant', source: 'banner', analytics: 1, marketing: 0, build: 'a1b2c3d' });
    expect(row.created_at).toBeGreaterThanOrEqual(before);
    expect(row.created_at).toBeLessThanOrEqual(Date.now());
  });

  it('keeps no IP, no user agent and not the text hash: not as a column, not as a value', async () => {
    await POST(request(valid(), { headers: { 'user-agent': 'UA-MARKER', 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.9' } }));
    const columns = db.sqlite.prepare('PRAGMA table_info(consent_log)').all().map(c => c.name);
    expect(columns.sort()).toEqual(['action', 'analytics', 'build', 'consent_id', 'created_at', 'id', 'locale', 'marketing', 'source', 'version']);
    const stored = JSON.stringify(rows(db));
    for (const secret of [HASH, 'UA-MARKER', '203.0.113.9']) expect(stored).not.toContain(secret);
  });

  it('writes a withdrawal as analytics 0, and the marketing column stays 0', async () => {
    await POST(request(valid({ action: 'withdraw', analytics: false, source: 'dialog' })));
    expect(rows(db)[0]).toMatchObject({ action: 'withdraw', analytics: 0, marketing: 0 });
  });

  it('accepts every action and source the client can send', async () => {
    for (const [action, source] of [['grant', 'banner'], ['update', 'dialog'], ['allow_new', 'update_banner']]) {
      expect((await POST(request(valid({ action, source })))).status, action).toBe(204);
    }
    expect((await POST(request(valid({ action: 'withdraw', source: 'dialog', analytics: false })))).status).toBe(204);
  });

  it.each([
    ['an unknown action', { action: 'accept_all' }],
    ['a missing action', { action: undefined }],
    ['an unknown source', { source: 'popup' }],
    ['an unknown locale', { locale: 'fr' }],
    ['a consent ID that is not a UUID v4', { consent_id: '7c3e9a41-5b2d-1f8e-9a1c-0d6e2b7fa91f' }],
    ['a consent ID with a path in it', { consent_id: '../etc/passwd' }],
    ['a text hash that is not 64 hex characters', { text_sha256: 'abc' }],
    ['an upper-case text hash', { text_sha256: 'A'.repeat(64) }],
    ['a version that does not exist', { version: 99 }],
    ['version 0', { version: 0 }],
    ['a non-integer version', { version: 1.5 }],
    ['analytics as a string', { analytics: 'true' }],
    ['a withdrawal that says analytics is on', { action: 'withdraw', analytics: true }],
    ['a grant that says analytics is off', { action: 'grant', analytics: false }],
    ['an empty build', { build: '' }],
    ['a build with spaces', { build: 'a b' }],
    ['a very long build', { build: 'x'.repeat(200) }],
    ['an extra key', { marketing: true }],
    ['an extra key that smuggles an IP', { ip: '203.0.113.9' }],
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

  it('answers 413 for a body over 1 KiB, declared or not', async () => {
    const big = JSON.stringify(valid({ build: 'x'.repeat(2000) }));
    expect((await POST(request(null, { raw: big }))).status).toBe(413);
    expect((await POST(request(null, { raw: big, headers: { 'content-length': String(big.length) } }))).status).toBe(413);
    expect(rows(db)).toEqual([]);
  });

  it('answers 503 without a database binding, and when the database fails', async () => {
    env.current = {};
    expect((await POST(request(valid()))).status).toBe(503);
    env.current = { CONSENT_DB: { prepare: () => { throw new Error('D1 down'); } } };
    expect((await POST(request(valid()))).status).toBe(503);
  });

  it('writes nothing to the console, whatever happens', async () => {
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map(level => vi.spyOn(console, level).mockImplementation(() => {}));
    await POST(request(valid()));
    await POST(request(valid({ action: 'nope' })));
    await POST(request(valid(), { headers: { origin: 'https://evil.test' } }));
    env.current = { CONSENT_DB: { prepare: () => { throw new Error('D1 down'); } } };
    await POST(request(valid()));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

// Free plan: 100,000 rows written a day, for all D1 databases of the account.
describe('the daily write cap', () => {
  const value = { consentId: ID, version: 1, locale: 'en', action: 'update', source: 'dialog', analytics: true, build: 'b' };
  const fill = async count => {
    db.sqlite.exec('BEGIN');
    for (let i = 0; i < count; i += 1) await insertConsentLog({ db, value });
    db.sqlite.exec('COMMIT');
  };
  const writes = () => db.sqlite.prepare('SELECT total_changes() AS n').get().n;
  const NOW = Date.UTC(2026, 10, 4, 10);
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  it('is 5000 consent rows a UTC day', () => {
    expect(CONSENT_DAILY_CAP).toBe(5000);
  });

  it('allows the cap and answers 503 for the next one, which writes nothing', async () => {
    await fill(CONSENT_DAILY_CAP);
    expect(rows(db)).toHaveLength(CONSENT_DAILY_CAP);
    const before = writes();
    expect((await POST(request(valid()))).status).toBe(503);
    expect(writes()).toBe(before);
    expect(rows(db)).toHaveLength(CONSENT_DAILY_CAP);
  });

  it('a refused request costs one statement and never touches the log', async () => {
    await fill(CONSENT_DAILY_CAP);
    const calls = [];
    env.current = { CONSENT_DB: { prepare: sql => { calls.push(sql); return db.prepare(sql); } } };
    expect((await POST(request(valid()))).status).toBe(503);
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toMatch(/consent_log/);
  });

  it('starts again at 00:00 UTC', async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 4, 23, 59));
    await fill(CONSENT_DAILY_CAP);
    expect((await POST(request(valid()))).status).toBe(503);
    vi.setSystemTime(Date.UTC(2026, 10, 5, 0, 0, 1));
    expect((await POST(request(valid()))).status).toBe(204);
  });

  it('requests that arrive together cannot pass it together', async () => {
    await fill(CONSENT_DAILY_CAP - 1);
    const results = await Promise.all(Array.from({ length: 5 }, () => POST(request(valid()))));
    expect(results.filter(r => r.status === 204)).toHaveLength(1);
    expect(rows(db)).toHaveLength(CONSENT_DAILY_CAP);
  });

  it('a refused body uses up nothing', async () => {
    await fill(CONSENT_DAILY_CAP - 1);
    for (let i = 0; i < 5; i += 1) expect((await POST(request(valid({ action: 'nope' })))).status).toBe(400);
    expect((await POST(request(valid()))).status).toBe(204);
  });

  it('at the cap stays well inside the account-wide 100,000 rows written a day, index entries included', async () => {
    const indexes = db.sqlite.prepare("PRAGMA index_list('consent_log')").all().length;
    const perRequest = 1 + indexes + 1; // the row, its index entries, the counter
    expect(perRequest * CONSENT_DAILY_CAP).toBeLessThan(100_000 / 2);
  });
});

describe('purgeConsentLog', () => {
  let n = 0;
  const insert = (consentId, ageMs, analytics, now) => db.sqlite
    .prepare('INSERT INTO consent_log (consent_id, created_at, version, locale, action, source, analytics, build) VALUES (?, ?, 1, ?, ?, ?, ?, ?)')
    .run(consentId, now - ageMs, 'en', analytics ? (n++ ? 'update' : 'grant') : 'withdraw', 'dialog', analytics ? 1 : 0, 'b');
  const idsLeft = () => rows(db).map(r => r.consent_id);
  const NOW = Date.UTC(2036, 0, 1);
  const A = '00000000-0000-4000-8000-00000000000a';
  const B = '00000000-0000-4000-8000-00000000000b';
  const C = '00000000-0000-4000-8000-00000000000c';

  it('walks only the rows past the cutoff: no statement of the purge scans a whole table', async () => {
    const calls = [];
    const counting = { prepare: sql => { calls.push(sql); return db.prepare(sql); } };
    await purgeConsentLog({ db: counting, now: NOW });
    const log = calls.find(sql => /DELETE FROM consent_log/.test(sql));
    expect(log).toBeTruthy();
    const plan = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${log}`).all(NOW - CONSENT_RETENTION_MS).map(row => row.detail);
    expect(plan.filter(detail => /^SCAN /.test(detail))).toEqual([]);
    expect(plan.join('\n')).toMatch(/consent_log.*USING.*created_at/i);
  });

  it('deletes counter rows of earlier days and keeps today', async () => {
    const value = { consentId: A, version: 1, locale: 'en', action: 'grant', source: 'dialog', analytics: true, build: 'b' };
    await insertConsentLog({ db, value, now: NOW - 3 * DAY });
    await insertConsentLog({ db, value, now: NOW });
    await purgeConsentLog({ db, now: NOW });
    const days = db.sqlite.prepare('SELECT day FROM consent_daily').all().map(row => row.day);
    expect(days).toEqual([Math.floor(NOW / DAY)]);
  });

  it('never deletes the newest row of a current consent, however old it is', async () => {
    insert(A, 10 * YEAR, true, NOW);
    expect(await purgeConsentLog({ db, now: NOW })).toBe(0);
    expect(rows(db)).toHaveLength(1);
  });

  it('deletes a superseded row only once its successor is more than 3 years old', async () => {
    insert(A, 5 * YEAR, true, NOW); // superseded 4 years ago by the next row
    insert(A, 4 * YEAR, true, NOW);
    insert(B, 2 * YEAR, true, NOW); // superseded 1 year ago: stays
    insert(B, 1 * YEAR, true, NOW);
    expect(await purgeConsentLog({ db, now: NOW })).toBe(1);
    const left = rows(db);
    expect(left.filter(r => r.consent_id === A)).toHaveLength(1);
    expect(left.find(r => r.consent_id === A).created_at).toBe(NOW - 4 * YEAR);
    expect(left.filter(r => r.consent_id === B)).toHaveLength(2);
  });

  it('deletes the whole history of a consent withdrawn more than 3 years ago, and keeps a recent withdrawal', async () => {
    insert(A, 6 * YEAR, true, NOW);
    insert(A, 4 * YEAR, false, NOW); // withdrawn 4 years ago: all gone
    insert(B, 6 * YEAR, true, NOW);
    insert(B, 1 * YEAR, false, NOW); // withdrawn a year ago: the withdrawal stays, and so does what it replaced (changed 1 year ago)
    await purgeConsentLog({ db, now: NOW });
    expect(idsLeft()).not.toContain(A);
    const kept = rows(db).filter(r => r.consent_id === B);
    expect(kept).toHaveLength(2);
    expect(kept.at(-1).analytics).toBe(0);
  });

  it('keeps a consent that was withdrawn long ago and given again since', async () => {
    insert(A, 8 * YEAR, true, NOW);
    insert(A, 7 * YEAR, false, NOW);
    insert(A, 1 * YEAR, true, NOW); // current again: the newest row must survive
    await purgeConsentLog({ db, now: NOW });
    const left = rows(db).filter(r => r.consent_id === A);
    expect(left.map(r => r.created_at)).toContain(NOW - 1 * YEAR);
    expect(left.at(-1).analytics).toBe(1);
  });

  it('leaves every consent with its newest row unless that consent is withdrawn and 3 years old (property)', async () => {
    const ages = [9, 7, 5, 3.5, 2, 0.5];
    for (const [i, id] of [A, B, C].entries()) {
      for (const age of ages.slice(i)) insert(id, age * YEAR, age > 3 ? true : i % 2 === 0, NOW);
    }
    // One consent withdrawn long ago, so the property has both outcomes to tell apart.
    insert('00000000-0000-4000-8000-00000000000d', 9 * YEAR, true, NOW);
    insert('00000000-0000-4000-8000-00000000000d', 4 * YEAR, false, NOW);
    const newestBefore = new Map();
    for (const r of rows(db)) newestBefore.set(r.consent_id, r);
    await purgeConsentLog({ db, now: NOW });
    for (const [id, newest] of newestBefore) {
      const withdrawnLongAgo = newest.analytics === 0 && newest.created_at < NOW - 3 * YEAR;
      const still = rows(db).some(r => r.id === newest.id);
      expect(still, id).toBe(!withdrawnLongAgo);
    }
    expect([...newestBefore.values()].some(r => r.analytics === 0 && r.created_at < NOW - 3 * YEAR)).toBe(true);
  });

  it('answers 0 on an empty table, with one statement per table', async () => {
    const run = vi.spyOn(db, 'prepare');
    expect(await purgeConsentLog({ db, now: NOW })).toBe(0);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
