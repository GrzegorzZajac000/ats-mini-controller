// App code (not a port). SGP4
// near-earth, TLE parsing, look angles and the pass search in src/sdr/sat/,
// and the meteor pass table (meteor/passes.js), against an oracle built
// with satellite.js 7.1.0 (npm, integrity checked; the numbers only, in
// tests/unit/fixtures/sdrSgp4Oracle.json, with their provenance line).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTle } from '@/sdr/sat/tle.js';
import { propagate } from '@/sdr/sat/sgp4.js';
import { gmstAt, lookAngles } from '@/sdr/sat/frames.js';
import { findPasses } from '@/sdr/sat/passes.js';
import { PASS_COLUMNS, PASS_MIN_EL_DEG, TLE_STALE_DAYS, createPassTable, restatePasses } from '@/sdr/decoders/meteor/passes.js';

const ORACLE = JSON.parse(readFileSync(join(process.cwd(), 'tests/unit/fixtures/sdrSgp4Oracle.json'), 'utf8'));
const KINDS = ['meteorLike', 'issLike', 'eccentric'];
const OBS = { latDeg: ORACLE.observer.latDeg, lonDeg: ORACLE.observer.lonDeg, hKm: ORACLE.observer.hKm };
const one = kind => {
  const { sats, errors } = parseTle(ORACLE.tles[kind]);
  expect(errors).toEqual([]);
  expect(sats).toHaveLength(1);
  return sats[0];
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/** Change one character of a TLE line and re-make its checksum (a valid but different set). */
function withChecksum(line) {
  let s = 0;
  for (const c of line.slice(0, 68)) {
    if (c >= '0' && c <= '9') s += Number(c);
    else if (c === '-') s += 1;
  }
  return line.slice(0, 68) + (s % 10);
}

describe('parseTle', () => {
  it('reads the name, the catalogue number and the epoch of each set', () => {
    for (const kind of KINDS) {
      const sat = one(kind);
      const [name, l1] = ORACLE.tles[kind].split('\n');
      expect(sat.name).toBe(name);
      expect(sat.noradId).toBe(Number(l1.slice(2, 7)));
      expect(Math.abs(sat.epochMs - ORACLE.states[kind].epochMs)).toBeLessThan(1);
      expect(sat.satrec).toBeTruthy();
    }
  });

  it('reads several sets, with or without names and blank lines, and CRLF', () => {
    const [, a1, a2] = ORACLE.tles.issLike.split('\n');
    const text = `${ORACLE.tles.meteorLike}\r\n\r\n${a1}\r\n${a2}\r\n\r\n0 ${ORACLE.tles.eccentric}`;
    const { sats, errors } = parseTle(text);
    expect(errors).toEqual([]);
    expect(sats.map(s => s.noradId)).toEqual([57166, 25544, 99001]);
    expect(sats[1].name).toBeNull();
    expect(sats[2].name).toBe('ECCENTRIC');
  });

  it('refuses a deep-space set (period ≥ 225 min) with deepSpace, a bad checksum with checksum, a broken set with shape', () => {
    expect(ORACLE.periodMin.deepSpace).toBeGreaterThanOrEqual(225);
    const deep = parseTle(ORACLE.tles.deepSpace);
    expect(deep.sats).toEqual([]);
    expect(deep.errors).toEqual([{ line: 2, reason: 'deepSpace' }]);

    const [name, l1, l2] = ORACLE.tles.issLike.split('\n');
    const badSum = `${l1.slice(0, 68)}${(Number(l1[68]) + 1) % 10}`;
    const bad = parseTle(`${name}\n${badSum}\n${l2}`);
    expect(bad.sats).toEqual([]);
    expect(bad.errors).toEqual([{ line: 2, reason: 'checksum' }]);

    const short = parseTle(`${name}\n${l1.slice(0, 60)}\n${l2}`);
    expect(short.sats).toEqual([]);
    expect(short.errors.map(e => e.reason)).toEqual(['shape']);

    const mixed = parseTle(`${ORACLE.tles.deepSpace}\n${ORACLE.tles.issLike}`);
    expect(mixed.sats.map(s => s.noradId)).toEqual([25544]);
    expect(mixed.errors).toEqual([{ line: 2, reason: 'deepSpace' }]);
  });

  it('never throws on any text', () => {
    for (const t of [null, undefined, 42, '', '1 2', '\n\n', 'x'.repeat(10_000), ORACLE.tles.issLike.replace(/\d/g, 'z')]) {
      expect(() => parseTle(t)).not.toThrow();
      expect(parseTle(t).sats).toEqual([]);
    }
  });
});

describe('propagate and lookAngles against satellite.js 7.1.0', () => {
  it('position ≤ 1 m and velocity ≤ 1 mm/s every 60 min from −1440 to +1440 min, for three orbits', () => {
    let worstR = 0;
    let worstV = 0;
    for (const kind of KINDS) {
      const sat = one(kind);
      expect(ORACLE.states[kind].rows).toHaveLength(49);
      for (const row of ORACLE.states[kind].rows) {
        const out = propagate(sat.satrec, row.m * 60_000);
        expect(out.error, `${kind} ${row.m}`).toBeUndefined();
        worstR = Math.max(worstR, dist(out.r, row.r));
        worstV = Math.max(worstV, dist(out.v, row.v));
      }
    }
    expect(worstR).toBeLessThanOrEqual(1e-3); // km
    expect(worstV).toBeLessThanOrEqual(1e-6); // km/s
  });

  it('GMST and look angles from the stored observer within 0.01°', () => {
    for (const kind of KINDS) {
      const sat = one(kind);
      for (const row of ORACLE.states[kind].rows) {
        const atMs = ORACLE.states[kind].epochMs + row.m * 60_000;
        expect(Math.abs(gmstAt(atMs) - row.gmst)).toBeLessThan(1e-9);
        const la = lookAngles(row.r, row.gmst, OBS);
        expect(angleDiff(la.azDeg, row.az), `${kind} ${row.m} az`).toBeLessThanOrEqual(0.01);
        expect(Math.abs(la.elDeg - row.el), `${kind} ${row.m} el`).toBeLessThanOrEqual(0.01);
        expect(Math.abs(la.rangeKm - row.rangeKm)).toBeLessThan(1e-3);
        expect(la.azDeg).toBeGreaterThanOrEqual(0);
        expect(la.azDeg).toBeLessThan(360);
      }
      void sat;
    }
  });

  // A bound of ±10 km is below SGP4's own short-period
  // J2 radial term for the sun-synchronous orbit: the oracle itself reaches
  // apogee + 10.06 km (0.1 min sampling, satellite.js 7.1.0). The bound here
  // is 15 km.
  const RADIUS_SLACK_KM = 15;
  it(`|r| stays between the perigee and apogee radii ± ${RADIUS_SLACK_KM} km over ±1 day`, () => {
    for (const kind of KINDS) {
      const sat = one(kind);
      const { perigeeKm, apogeeKm } = ORACLE.states[kind];
      for (let m = -1440; m <= 1440; m += 1) {
        const { r } = propagate(sat.satrec, m * 60_000);
        const rad = Math.hypot(...r);
        expect(rad).toBeGreaterThan(perigeeKm - RADIUS_SLACK_KM);
        expect(rad).toBeLessThan(apogeeKm + RADIUS_SLACK_KM);
      }
    }
  });

  it('a decayed or broken orbit answers { error } and never throws', () => {
    const [name, l1, l2] = ORACLE.tles.issLike.split('\n');
    // B* = 0.9 (a set that decays within days): far ahead it is under the ground.
    const heavy = withChecksum(`${l1.slice(0, 53)} 90000-0${l1.slice(61)}`);
    const sat = parseTle(`${name}\n${heavy}\n${l2}`).sats[0];
    expect(sat).toBeTruthy();
    const late = propagate(sat.satrec, 30 * 86_400_000);
    expect(late.error).toEqual(expect.any(String));
    expect(late.r).toBeUndefined();
    expect(() => propagate(sat.satrec, Number.NaN)).not.toThrow();
  });
});

describe('findPasses', () => {
  it('AOS/LOS within ±2 s and the maximum elevation within ±0.05° of the oracle, over 24 h for three orbits', () => {
    for (const kind of KINDS) {
      const sat = one(kind);
      const { fromMs, toMs, all } = ORACLE.passes[kind];
      const want = all.filter(p => p.maxElDeg >= PASS_MIN_EL_DEG);
      expect(want.length).toBeGreaterThan(1);
      const got = findPasses(sat.satrec, OBS, fromMs, toMs, { minElDeg: PASS_MIN_EL_DEG }).filter(p => p.aosMs >= fromMs && p.losMs <= toMs);
      expect(got.length, kind).toBe(want.length);
      got.forEach((p, i) => {
        const w = want[i];
        expect(Math.abs(p.aosMs - w.aosMs), `${kind} #${i} aos`).toBeLessThanOrEqual(2000);
        expect(Math.abs(p.losMs - w.losMs), `${kind} #${i} los`).toBeLessThanOrEqual(2000);
        expect(Math.abs(p.maxElDeg - w.maxElDeg), `${kind} #${i} el`).toBeLessThanOrEqual(0.05);
        expect(Math.abs(p.tcaMs - w.tcaMs), `${kind} #${i} tca`).toBeLessThanOrEqual(5000);
        expect(angleDiff(p.aosAzDeg, w.aosAzDeg)).toBeLessThanOrEqual(0.5);
        expect(angleDiff(p.losAzDeg, w.losAzDeg)).toBeLessThanOrEqual(0.5);
        expect(p.aosMs).toBeLessThan(p.tcaMs);
        expect(p.tcaMs).toBeLessThan(p.losMs);
      });
    }
  });

  it('minElDeg filters (default 10°); the low passes are found at 0°', () => {
    const sat = one('meteorLike');
    const { fromMs, toMs, all } = ORACLE.passes.meteorLike;
    const inside = findPasses(sat.satrec, OBS, fromMs, toMs, { minElDeg: 0 }).filter(p => p.aosMs >= fromMs && p.losMs <= toMs);
    expect(inside.length).toBe(all.length);
    const dflt = findPasses(sat.satrec, OBS, fromMs, toMs);
    expect(dflt.every(p => p.maxElDeg >= 10)).toBe(true);
    expect(dflt.length).toBe(all.filter(p => p.maxElDeg >= 10).length);
  });

  it('a pass already up at fromMs keeps its real AOS; one still up at toMs its real LOS', () => {
    const sat = one('issLike');
    const w = ORACLE.passes.issLike.all.filter(p => p.maxElDeg >= 10)[1];
    const mid = (w.aosMs + w.losMs) / 2;
    const [early] = findPasses(sat.satrec, OBS, mid, mid + 60_000);
    expect(Math.abs(early.aosMs - w.aosMs)).toBeLessThanOrEqual(2000);
    expect(Math.abs(early.losMs - w.losMs)).toBeLessThanOrEqual(2000);
    const late = findPasses(sat.satrec, OBS, mid - 3_600_000, mid);
    expect(Math.abs(late.at(-1).losMs - w.losMs)).toBeLessThanOrEqual(2000);
  });

  it('24 h for two satellites ≤ 50 ms in Node (median of 5)', () => {
    const a = one('meteorLike');
    const b = one('issLike');
    const from = ORACLE.passes.meteorLike.fromMs;
    findPasses(a.satrec, OBS, from, from + 86_400_000);
    const times = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      findPasses(a.satrec, OBS, from, from + 86_400_000);
      findPasses(b.satrec, OBS, from, from + 86_400_000);
      times.push(performance.now() - t0);
    }
    times.sort((x, y) => x - y);
    console.log(`[sat] 24 h search, 2 satellites: median ${times[2].toFixed(1)} ms (min ${times[0].toFixed(1)})`);
    expect(times[2]).toBeLessThanOrEqual(50);
  });
});

describe('meteor pass table', () => {
  const tleText = `${ORACLE.tles.meteorLike}\n${ORACLE.tles.issLike}`;
  const nowMs = ORACLE.passes.meteorLike.fromMs;

  it('the columns, in order', () => {
    expect(PASS_COLUMNS.map(c => [c.key, c.kind])).toEqual([
      ['aos_utc', 'time'], ['satellite', 'text'], ['max_el_deg', 'deg'], ['aos_az_deg', 'deg'],
      ['los_az_deg', 'deg'], ['duration_s', 'int'], ['los_utc', 'time'], ['state', 'text'],
    ]);
    expect(PASS_COLUMNS.find(c => c.key === 'state').valuesKey).toEqual(expect.any(String));
    expect(Object.isFrozen(PASS_COLUMNS)).toBe(true);
  });

  it('lists the next 24 h of passes ≥ 10° for every satellite from the locator, sorted by AOS, with now / next / later', () => {
    const table = createPassTable({ tleText, receiverGrid: 'JO91', nowMs });
    expect(table.error).toBeUndefined();
    expect(table.tle).toEqual({ count: 2, oldestEpochMs: expect.any(Number) });
    const meteor = findPasses(one('meteorLike').satrec, OBS, nowMs, nowMs + 86_400_000);
    const iss = findPasses(one('issLike').satrec, OBS, nowMs, nowMs + 86_400_000);
    expect(table.rows).toHaveLength(meteor.length + iss.length);
    const aos = table.rows.map(r => r.cells.aos_utc);
    expect(aos).toEqual([...aos].sort((x, y) => x - y));
    for (const row of table.rows) {
      expect(row.cells.max_el_deg).toBeGreaterThanOrEqual(10);
      expect(row.cells.duration_s).toBe(Math.round((row.cells.los_utc - row.cells.aos_utc) / 1000));
      expect(['METEOR-LIKE', 'ISS-LIKE']).toContain(row.cells.satellite);
      expect([57166, 25544]).toContain(row.noradId);
      expect(row.tleAgeDays).toEqual(expect.any(Number));
      expect(typeof row.key).toBe('string');
    }
    const states = table.rows.map(r => r.cells.state);
    expect(states.filter(s => s === 'next')).toHaveLength(1);
    table.rows.forEach(r => expect(r.cells.state === 'now').toBe(r.cells.aos_utc <= nowMs && nowMs < r.cells.los_utc));
    expect(states.every(s => ['now', 'next', 'later'].includes(s))).toBe(true);
    expect(table.untilMs).toBe(table.rows.at(-1).cells.los_utc);
  });

  it('a pass under way is "now"; restatePasses moves the states without SGP4', () => {
    const table = createPassTable({ tleText, receiverGrid: 'JO91', nowMs });
    const first = table.rows[0];
    const mid = (first.cells.aos_utc + first.cells.los_utc) / 2;
    const during = createPassTable({ tleText, receiverGrid: 'JO91', nowMs: mid });
    expect(during.rows[0].cells.state).toBe('now');
    expect(during.rows[1].cells.state).toBe('next');
    const moved = restatePasses(table.rows, mid);
    expect(moved[0].cells.state).toBe('now');
    expect(moved.filter(r => r.cells.state === 'next')).toHaveLength(1);
    const after = restatePasses(table.rows, first.cells.los_utc + 1);
    expect(after.some(r => r.key === first.key)).toBe(false);
  });

  it('without a locator: no rows, noGrid; without a TLE: no rows, noTle, tle null; bad text: tle error', () => {
    expect(createPassTable({ tleText, receiverGrid: null, nowMs })).toMatchObject({ rows: [], error: 'noGrid' });
    expect(createPassTable({ tleText, receiverGrid: 'nonsense', nowMs })).toMatchObject({ rows: [], error: 'noGrid' });
    expect(createPassTable({ tleText: null, receiverGrid: 'JO91', nowMs })).toEqual({ rows: [], tle: null, error: 'noTle', untilMs: null });
    expect(createPassTable({ tleText: ORACLE.tles.deepSpace, receiverGrid: 'JO91', nowMs })).toMatchObject({ rows: [], error: 'tle' });
  });

  it('a 6-character locator is used at the centre of its square; TLE age counts from the epoch', () => {
    const coarse = createPassTable({ tleText, receiverGrid: 'JO91', nowMs });
    const fine = createPassTable({ tleText, receiverGrid: 'JO91mm', nowMs });
    expect(fine.rows.length).toBeGreaterThan(0);
    expect(Math.abs(fine.rows[0].cells.aos_utc - coarse.rows[0].cells.aos_utc)).toBeLessThan(60_000);
    const later = createPassTable({ tleText: ORACLE.tles.meteorLike, receiverGrid: 'JO91', nowMs: ORACLE.states.meteorLike.epochMs + (TLE_STALE_DAYS + 1) * 86_400_000 });
    expect(later.rows[0].tleAgeDays).toBeGreaterThan(TLE_STALE_DAYS);
  });
});
