// Pure helpers behind the /recently-heard page: what the feed URL is, how a
// row's age is described, how its signal becomes a bar count, and how the
// distance filter is applied.
//
// Pure and dependency-free beyond three leaf modules on purpose, so plain node
// can load it (scripts/test-logbook.mjs) — hence relative imports with explicit
// extensions, exactly like heardValidation.js and heardPublish.js.
//
// The third is ../content/feedGear.js, worth naming because it is the only
// one that is not under src/functions or src/const:
// this module is what pulls the feed's band-to-product table into the CLIENT
// bundle (RecentlyHeard.js imports buildFeedItems). That is fine — feedGear.js
// is itself import-free and carries three id strings and two numbers — but a
// reader auditing what must resolve in the three environments this file targets
// (client bundle, server bundle, plain node) needs to know src/content is in
// the graph. The gear CATALOGUE is not: page.js resolves labels and hrefs on
// the server and passes them in.
import { distanceKm, grid4 } from './gridSquare.js';
import { SEEK_THRESHOLDS } from '../const/signalThresholds.js';
import { FEED_GEAR_INTERVAL, pickFeedProduct } from '../content/feedGear.js';

// The ONLY URL this page requests. No query string, ever.
//
// GET /api/heard takes no query parameters — `nearbyEntries` below
// recomputes distance from the public `grid4` the feed already publishes,
// entirely client-side. The reasons, in decreasing order of weight:
//
//   1. PRIVACY. The design states the invariant twice: "no locator finer
//      than grid4 may travel in a URL" (which the route meets) and a stricter
//      form, "no locator in a URL at all", which it deliberately does not
//      adopt. `observability.enabled` is true in wrangler.jsonc, so a filtered
//      GET puts the VISITOR's own locator next to their address in Workers
//      Logs — the one place this feature writes anything that pairs a person
//      with a place. Filtering here meets the stricter form by construction:
//      there is no parameter to log — independent of whether the response
//      content itself would leak anything.
//   2. NOTHING IS LOST. Every value a server-side filter could return is a
//      function of grid4 alone — proved by recomputing every returned
//      distanceKm from the app's own gridSquare.js with zero mismatches, and
//      pinned by an assertion in scripts/test-logbook.mjs that reimplements
//      the route's loop and compares it to this module's.
//   3. CACHING. The unfiltered feed answers `public, max-age=60` and is
//      edge-cacheable; a filtered path would answer `private, max-age=60`
//      and buy nothing, because both paths would share ONE D1 read anyway.
//      Requesting only the unfiltered URL means every visitor warms and
//      reuses the same colo cache entry.
//   4. NO ROUND TRIP. Changing the radius is a local recompute over at most
//      FEED_LIMIT (200) rows: instant, no loading state, and no way to send a
//      parameter the route would answer 400 to.
export const FEED_URL = '/api/heard';

// Radii offered by the page — a client-side menu, not a request-parameter
// allowlist (the route itself accepts no query parameters at all). Drift
// here would be harmless: it changes no behaviour on either side — unlike
// RETENTION_MS and SEEK_THRESHOLDS, whose drift was silent AND harmful,
// which is why those two ARE imported and shared.
//
// The floor of 100 km is the part that matters and it is a design constraint,
// not an API one: distance is measured between grid4 CELL CENTRES, and a grid4
// cell is 147 x 111 km at 48 N (measured, and pinned by an assertion in
// scripts/test-logbook.mjs), so a radius much finer than that would be theatre
// inside a single cell. 100 km is the round number AT the cell's scale rather
// than a bound above it — it sits just inside the 111 km latitude span, not
// outside it.
export const RADIUS_OPTIONS = [100, 250, 500, 1000];

// Five bars. The FLOORS are derived rather than typed: the lowest value the
// feed will accept from any mode must still render as one bar, because a row
// that is in the feed at all passed meetsSignalThreshold, and a meter that drew
// it as empty would contradict the row's own existence. Everything above the
// floor is a display scale chosen to spread realistic ATS Mini readings across
// the remaining four steps — it is NOT an S-meter reading, which would need a
// calibrated front end the firmware does not claim to have.
const FLOOR_RSSI = Math.min(SEEK_THRESHOLDS.FM.rssi, SEEK_THRESHOLDS.AM.rssi);
const FLOOR_SNR = Math.min(SEEK_THRESHOLDS.FM.snr, SEEK_THRESHOLDS.AM.snr);
const RSSI_BAR_STEPS = [FLOOR_RSSI, 15, 25, 35, 45];
const SNR_BAR_STEPS = [FLOOR_SNR, 6, 10, 15, 20];

export const SIGNAL_BAR_COUNT = RSSI_BAR_STEPS.length;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Describe a reception's age as a unit plus a count, for an ICU plural message.
 *
 * Returns `null` for anything non-finite so the caller renders the absolute
 * UTC time alone rather than "NaN minutes ago".
 *
 * FUTURE TIMESTAMPS CLAMP TO 'now' rather than going negative. This is not
 * defensive padding: heardValidation.js accepts an entry up to 60 s ahead of
 * the SERVER's clock, and the viewer's own clock is a third, unrelated one, so
 * a freshly posted row legitimately arrives with `utc` in the viewer's future.
 *
 * @param {number} utcMs reception time (epoch ms)
 * @param {number} nowMs the reader's current time (epoch ms)
 * @returns {{ unit: 'now'|'minutes'|'hours'|'days', value: number }|null}
 */
export function relativeTime(utcMs, nowMs) {
  if (!Number.isFinite(utcMs) || !Number.isFinite(nowMs)) return null;
  const diff = nowMs - utcMs;
  if (diff < MINUTE_MS) return { unit: 'now', value: 0 };
  if (diff < HOUR_MS) return { unit: 'minutes', value: Math.floor(diff / MINUTE_MS) };
  if (diff < DAY_MS) return { unit: 'hours', value: Math.floor(diff / HOUR_MS) };
  return { unit: 'days', value: Math.floor(diff / DAY_MS) };
}

/**
 * Bar count (0..SIGNAL_BAR_COUNT) for one reception.
 *
 * The two scales are combined with `min`, not averaged: a loud carrier buried
 * in noise is not a good reception, and averaging would let a high RSSI hide a
 * low SNR behind a comfortable-looking meter. Zero is reachable only by a value
 * below the acceptance floor or a non-finite one — i.e. never for a row that
 * actually came from the feed.
 */
export function signalBars(rssi, snr) {
  if (!Number.isFinite(rssi) || !Number.isFinite(snr)) return 0;
  const rssiBars = RSSI_BAR_STEPS.filter(step => rssi >= step).length;
  const snrBars = SNR_BAR_STEPS.filter(step => snr >= step).length;
  return Math.min(rssiBars, snrBars);
}

/**
 * Apply the distance filter locally.
 *
 * This is the route's filtered branch, moved into the browser: same
 * `distanceKm` between grid4 centres, same `<=` comparison, same
 * `Math.round`, same order (the feed's own `ORDER BY utc DESC`). The
 * equivalence is asserted in scripts/test-logbook.mjs against a
 * reimplementation of the route's loop, so it cannot drift silently.
 *
 * With no origin or no radius it returns the input array UNCHANGED — the same
 * array, not a copy with a `distanceKm: undefined` on every row — so "no
 * filter" and "filter that matched everything" stay distinguishable by shape.
 *
 * @param {Array<{grid4: string}>} rows public feed rows
 * @param {string} originGrid4 the reader's own four-character locator
 * @param {number|null} radiusKm one of RADIUS_OPTIONS, or null for no filter
 */
export function nearbyEntries(rows, originGrid4, radiusKm) {
  if (!Array.isArray(rows)) return [];
  if (!originGrid4 || !Number.isFinite(radiusKm)) return rows;
  const origin = grid4(originGrid4);
  const near = [];
  for (const row of rows) {
    const d = distanceKm(origin, row.grid4);
    // `d === null` means one of the two locators is unreadable, which is not
    // the same question as "is it within the radius" — and the null MUST be
    // tested before the comparison, because `null <= radiusKm` coerces to
    // `0 <= radiusKm` and would place an unplaceable row at the reader's own
    // doorstep. A row the client cannot place is excluded, deliberately: the
    // radius filter is a promise about distance, and there is no distance.
    if (d !== null && d <= radiusKm) near.push({ ...row, distanceKm: Math.round(d) });
  }
  return near;
}

/**
 * Interleave the visible receptions with the feed's affiliate cards.
 *
 * A card is INSERTED AFTER every FEED_GEAR_INTERVAL-th row and never replaces
 * one: every row is pushed unconditionally before the card test runs, so no
 * arrangement of gear data can cost the reader a reception. That is the
 * property worth pinning, and an assertion does.
 *
 * A card is skipped silently when `pickFeedProduct` finds no bucket (a band
 * with no product in the catalogue) or when the chosen product is missing from
 * `gearById`. The map is resolved on the server from src/content, so a missing
 * entry is a catalogue fact rather than an error.
 *
 * NOTE THE TWO OUTCOMES ARE DIFFERENT, and only one of them is "no cards":
 * an EMPTY map renders the feed with no cards at all; a PARTIAL map renders
 * the products it does have and skips only the positions whose product is
 * missing. The second is the intended behaviour, not a degraded one — it is
 * what the assertion "a map holding only ONE of the HF bucket's products still
 * renders that one" pins.
 *
 * Lives here rather than inside the component so it is a pure function plain
 * node can load and assert against — the same reason the rest of this module
 * exists. The card's own contents are resolved on the server (page.js) and
 * passed through untouched.
 *
 * @param {Array<object>} rows the rows actually being rendered (post-filter)
 * @param {Record<string, object>} gearById productId -> resolved card data
 * @returns {Array<{kind:'row',row:object}|{kind:'card',productId:string,gear:object}>}
 */
export function buildFeedItems(rows, gearById) {
  if (!Array.isArray(rows)) return [];
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    items.push({ kind: 'row', row: rows[i] });
    if ((i + 1) % FEED_GEAR_INTERVAL !== 0) continue;
    const productId = pickFeedProduct(rows, i + 1);
    const gear = productId ? gearById?.[productId] : null;
    if (gear) items.push({ kind: 'card', productId, gear });
  }
  return items;
}
