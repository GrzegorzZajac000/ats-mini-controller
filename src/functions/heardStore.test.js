// @vitest-environment node
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { HEARD_DAILY_CAP, HEARD_HOURLY_CAP, insertHeard } from './heardStore';

// The statement runs against a real SQLite with the real schema, behind the
// three D1 calls the function uses (prepare, bind, run).
function d1(sqlite) {
  return {
    prepare: sql => ({
      bind: (...params) => ({
        run: async () => {
          const named = Object.fromEntries(params.map((value, i) => [`?${i + 1}`, value]));
          const done = sqlite.prepare(sql).run(named);
          return { meta: { changes: Number(done.changes) } };
        },
      }),
    }),
  };
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;
const entry = { utc: NOW, freqHz: 9_420_000, mode: 'AM', rssi: 40, snr: 20, grid4: 'KO02', grid6: 'KO02md' };

let sqlite;
let db;
const count = () => sqlite.prepare('SELECT COUNT(*) AS n FROM heard').get().n;
async function fill(rows, from, stepMs) {
  for (let i = 0; i < rows; i++) expect(await insertHeard(db, entry, '', from + i * stepMs)).toBe(true);
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync('migrations/0001_heard.sql', 'utf8'));
  db = d1(sqlite);
});

describe('insertHeard', () => {
  it('stores the row with every field and the server time', async () => {
    expect(await insertHeard(db, entry, 'Voice of Greece', NOW)).toBe(true);
    expect({ ...sqlite.prepare('SELECT * FROM heard').get() }).toEqual({
      id: 1, utc: NOW, freq_hz: 9_420_000, mode: 'AM', rssi: 40, snr: 20,
      station: 'Voice of Greece', grid4: 'KO02', grid6: 'KO02md', created: NOW,
    });
  });

  it('refuses the row that would pass the hourly cap, and takes rows again once the hour has moved on', async () => {
    await fill(HEARD_HOURLY_CAP, NOW, 1000);
    const last = NOW + (HEARD_HOURLY_CAP - 1) * 1000;
    expect(await insertHeard(db, entry, '', last + 1)).toBe(false);
    expect(count()).toBe(HEARD_HOURLY_CAP);
    // The oldest row of the full hour leaves the window one hour after it came.
    expect(await insertHeard(db, entry, '', NOW + HOUR - 1)).toBe(false);
    expect(await insertHeard(db, entry, '', NOW + HOUR)).toBe(true);
    expect(count()).toBe(HEARD_HOURLY_CAP + 1);
  });

  it('refuses the row that would pass the daily cap even when no hour is full', async () => {
    // Spread so that no hour holds more than half its cap.
    const step = Math.ceil(HOUR / (HEARD_HOURLY_CAP / 2));
    expect(step * HEARD_DAILY_CAP).toBeLessThan(DAY);
    await fill(HEARD_DAILY_CAP, NOW, step);
    const after = NOW + HEARD_DAILY_CAP * step;
    expect(await insertHeard(db, entry, '', after)).toBe(false);
    expect(count()).toBe(HEARD_DAILY_CAP);
    expect(await insertHeard(db, entry, '', NOW + DAY)).toBe(true);
  });

  it('keeps counting by arrival after the retention purge removed old rows', async () => {
    await fill(HEARD_HOURLY_CAP, NOW, 1000);
    sqlite.prepare('DELETE FROM heard WHERE id <= 10').run();
    // Ten places are free again in this hour, and no more.
    await fill(10, NOW + 100_000, 1);
    expect(await insertHeard(db, entry, '', NOW + 200_000)).toBe(false);
  });

  it('rejects when the database does', async () => {
    sqlite.exec('DROP TABLE heard');
    await expect(insertHeard(db, entry, '', NOW)).rejects.toThrow();
  });
});

describe('POST /api/heard', () => {
  const route = readFileSync('src/app/api/heard/route.js', 'utf8').replace(/\/\/.*$/gm, '');

  it('writes only through insertHeard and answers 429 when a cap refuses', () => {
    expect(route).not.toMatch(/INSERT INTO heard/);
    expect(route).toMatch(/await insertHeard\(db, v, station, Date\.now\(\)\)/);
    expect(route).toMatch(/if \(!stored\) return new Response\(null, \{ status: 429/);
  });
});
