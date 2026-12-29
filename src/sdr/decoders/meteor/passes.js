// App code (not a port).
// The meteor pass table: the TLE
// text and the receiver's Maidenhead locator (IARU locator arithmetic) in,
// the next 24 h of passes out, from stream time. Pure; it runs in the
// meteor Worker only, so the locator never leaves the device.
import { parseTle } from '../../sat/tle.js';
import { findPasses } from '../../sat/passes.js';

/** Rows are passes at least this high (an engineering constant: lower passes rarely decode). */
export const PASS_MIN_EL_DEG = 10;
/** A TLE older than this is flagged (an engineering constant: SGP4 errors grow by km a day). */
export const TLE_STALE_DAYS = 14;
/** The table looks this far ahead of stream time. */
export const PASS_WINDOW_MS = 86_400_000;

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderMeteor.columns.${key}`, kind, ...extra });
export const PASS_COLUMNS = Object.freeze([
  col('aos_utc', 'time'),
  col('satellite', 'text'),
  col('max_el_deg', 'deg', { decimals: 1 }),
  col('aos_az_deg', 'deg', { decimals: 1 }),
  col('los_az_deg', 'deg', { decimals: 1 }),
  col('duration_s', 'int'),
  col('los_utc', 'time'),
  col('state', 'text', { valuesKey: 'SdrDecoderMeteor.passState' }),
]);

/** The centre of a 4- or 6-character locator at height 0, else null (the decoder's own copy, so no page module joins this chunk). */
function observerOf(grid) {
  if (typeof grid !== 'string' || !/^[A-R]{2}[0-9]{2}([A-X]{2})?$/i.test(grid)) return null;
  const g = grid.toUpperCase();
  let lonDeg = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2 + 1;
  let latDeg = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]) + 0.5;
  if (g.length === 6) {
    lonDeg += (g.charCodeAt(4) - 65) * (2 / 24) + 1 / 24 - 1;
    latDeg += (g.charCodeAt(5) - 65) * (1 / 24) + 1 / 48 - 0.5;
  }
  return { latDeg, lonDeg, hKm: 0 };
}

const r1 = v => Math.round(v * 10) / 10;

/**
 * The states for `nowMs`: a pass under way is `now`, the first one after
 * it `next`, the rest `later`; passes already over are dropped. No SGP4.
 */
export function restatePasses(rows, nowMs) {
  let nextSeen = false;
  return rows.filter(r => r.cells.los_utc > nowMs).map(r => {
    const state = r.cells.aos_utc <= nowMs ? 'now' : nextSeen ? 'later' : 'next';
    if (state === 'next') nextSeen = true;
    return state === r.cells.state ? r : { ...r, cells: { ...r.cells, state } };
  });
}

/**
 * @param {{ tleText: string|null, receiverGrid: string|null, nowMs: number }} input
 * @returns {{ rows: object[], tle: { count: number, oldestEpochMs: number } | null, untilMs: number|null, error?: 'noTle'|'tle'|'noGrid' }}
 * `untilMs`: recompute once stream time passes it (the last row's LOS, or
 * the end of the window when nothing is up in it).
 */
export function createPassTable({ tleText, receiverGrid, nowMs }) {
  if (typeof tleText !== 'string' || tleText.trim() === '') return { rows: [], tle: null, error: 'noTle', untilMs: null };
  const { sats } = parseTle(tleText);
  if (sats.length === 0) return { rows: [], tle: null, error: 'tle', untilMs: null };
  const tle = { count: sats.length, oldestEpochMs: Math.min(...sats.map(s => s.epochMs)) };
  const observer = observerOf(receiverGrid);
  if (!observer) return { rows: [], tle, error: 'noGrid', untilMs: null };
  const toMs = nowMs + PASS_WINDOW_MS;
  const rows = [];
  for (const sat of sats) {
    const tleAgeDays = r1((nowMs - sat.epochMs) / 86_400_000);
    for (const p of findPasses(sat.satrec, observer, nowMs, toMs, { minElDeg: PASS_MIN_EL_DEG })) {
      const aos = Math.round(p.aosMs);
      const los = Math.round(p.losMs);
      rows.push({
        key: `${sat.noradId}:${Math.round(aos / 1000)}`,
        noradId: sat.noradId,
        tleAgeDays,
        cells: {
          aos_utc: aos,
          satellite: sat.name ?? String(sat.noradId),
          max_el_deg: r1(p.maxElDeg),
          aos_az_deg: r1(p.aosAzDeg),
          los_az_deg: r1(p.losAzDeg),
          duration_s: Math.round((los - aos) / 1000),
          los_utc: los,
          state: 'later',
        },
      });
    }
  }
  rows.sort((a, b) => a.cells.aos_utc - b.cells.aos_utc || a.noradId - b.noradId);
  const out = restatePasses(rows, nowMs);
  return { rows: out, tle, untilMs: out.length ? Math.max(...out.map(r => r.cells.los_utc)) : toMs };
}
