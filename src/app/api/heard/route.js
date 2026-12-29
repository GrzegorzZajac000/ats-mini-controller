import { getCloudflareContext } from '@opennextjs/cloudflare';

import { RETENTION_MS } from '@/const/heardRetention';
import { isForeignOrigin, isJsonContentType, readBoundedBodyText } from '@/functions/apiGuards';
import { insertHeard } from '@/functions/heardStore';
import { validateHeardPayload } from '@/functions/heardValidation';

// The community "recently heard" feed. There are no accounts, no identity, no
// moderation and no reporting flow by design, so this route plus
// heardValidation.js is the entire defence OF THE DATA — shape, ranges,
// thresholds, station names, and the privacy invariant below.
//
// VOLUME is bounded in two places. In this repository: the INSERT refuses once
// the feed has taken its hourly or daily share of rows (heardStore.js), so the
// write path has a ceiling wherever this code is deployed. At the edge: a
// per-address rate-limiting rule on this path, a Cloudflare setting that lives
// outside the repository and that a deployment has to add itself. Neither tells
// honest senders from a flood; see heardStore.js for what the cap trades away.
//
// PRIVACY INVARIANT: no GET may select grid6,
// and no grid6-derived quantity may influence a response — not a returned
// value, not a filter predicate. grid6 is written by POST and read by
// nothing in this file. Distance is computed between grid4 CENTRES.
//
// The first model — server-side distance from grid6, published as a 5 km
// bucket — was proved to leak the exact grid6 it existed to protect. A
// published grid4 narrows a poster to 576 candidate subsquares; 5 km rounding
// is FINER than the 6.18 x 4.63 km subsquare lattice at 48 N, so it labels
// candidates instead of blurring them, and three GETs from attacker-chosen
// origins resolve to one cell. Dropping the distance value does not help:
// radius membership alone is the same oracle, one bit per query. Computing
// from grid4 removes the oracle by construction rather than by tuning a
// parameter — everything this route returns is already derivable by any client
// from the public feed plus gridSquare.js, so there is nothing left to extract.
//
// LOGGING: this file logs nothing. No console call, no caught error inspected,
// no payload echoed in any response body. Invocation logs are off in
// wrangler.jsonc (`observability.logs.invocation_logs: false`), so Workers
// Logs holds no request line for this route either. The platform still
// handles the request itself, IP address included, as privacy policy section
// 3.1 says; and no URL this route answers has a query string, so the locator
// was never in a request line to begin with.
//
// The coarseness figures below are still worth keeping, because grid4 is what
// this feed PUBLISHES about every poster. A grid4 pins someone to one cell, so
// the worst case is the distance from the cell centre to its farthest corner:
// 92.6 km at 48 N, 89.1 km at 51 N, 78.3 km at 60 N, and 124.3 km at the
// equator, which is the global maximum. The typical error is well below those.
//
// Method, stated because the obvious reading is wrong: these are NOT from
// gridSquare.js's distanceKm, which takes two locators and can only measure
// centre-to-centre — there is no locator for a corner, so it cannot express
// this distance at all. They are great-circle distances from the cell centre
// to each of its four corners (centre lat/lon from gridCenter, corners at
// +-0.5 deg latitude and +-1 deg longitude), computed with the same haversine
// and the same R = 6371 km sphere distanceKm itself uses, taking the maximum.
// An earlier revision quoted a planar Pythagoras over distanceKm-derived side
// lengths, which read about 0.3 km LOW at every latitude — small, but in the
// unsafe direction, which is the very thing the next sentence criticises.
//
// (An earlier revision also said "about +-120 km". That is only true near the
// equator and overstated the blur everywhere this app is actually used —
// again in the unsafe direction, since the whole point of this paragraph is
// that the logged value is too coarse to matter.) It is the same coarseness
// this feed publishes about every poster, and is believed to be no finer than
// the GeoIP the client address already yields — that last comparison is an
// assumption, not something measured here.
//
// The spec's third invariant reads: "No locator finer than grid4 may travel in
// a URL." This route meets it in the STRICTER form the spec also names — no
// locator in a URL at all — and meets it by construction rather than by
// validation: GET takes no query parameters, so there is nothing to validate
// and nothing for the platform's request log to record. Distance filtering
// happens client-side, computed from the grid4 this feed already publishes.
// See GET below.

// force-dynamic, not ISR: the incremental cache configured in
// open-next.config.ts is read-only, so a revalidating route would freeze at its
// build-time snapshot (same reasoning as /api/solar).
export const dynamic = 'force-dynamic';

// One shared Cache API entry for the public feed. Without it, force-dynamic
// means one D1 query per visitor; a single GET path means this entry serves
// every reader.
//
// What this actually bounds — do not overstate it, and do not read it as
// "solved":
//   - `caches.default` is per-colo, NOT global. The bound is one SELECT per
//     colo per CACHE_TTL_S, not one for the planet. Cloudflare runs on the
//     order of a hundred-plus colos, and a request can be steered to a chosen
//     one, so an attacker who spreads requests across colos multiplies the
//     cold misses by roughly that factor.
//   - There is no request coalescing. Concurrent cold misses inside a single
//     colo each run their own SELECT; the entry is only written once the
//     first of them finishes.
// So the honest ceiling is (colos x concurrent cold misses) SELECTs per TTL,
// not one. That is still far better than one per request. It is also why
// caching a filtered *response* per (radius, locator) was rejected back when
// there was a filter: the locator was attacker-chosen, so every new value
// would have been a fresh miss and a fresh query with no reuse at all. If this
// path ever needs a harder bound, the next step is upstream of this cache (the
// rate-limiting rule, or a Durable Object / single coalescing origin), not a
// longer TTL.
const CACHE_KEY = 'https://atsminiradio.com/__cache/heard';
const CACHE_TTL_S = 60;

// RETENTION_MS is used here as a READ FILTER only: it hides older rows from the
// feed, it does not delete them. Deletion — which is what the spec's "30-day
// retention" actually means — is the cron's job (purgeOldHeard in
// src/functions/eibiChannelSync.js, on the six-hourly trigger).
//
// Both act on the same imported constant, and it lives in src/const/
// heardRetention.js rather than here precisely because it is shared. That module
// documents why the drift it prevents was silent. Do not re-declare it locally.

const FEED_LIMIT = 200;

// HOW COARSE grid4 IS, kept here because it is the size of the blur this
// endpoint promises and the POST path below is what applies it. A grid4 cell is
// 2 deg of longitude by 1 deg of latitude — measured with gridSquare.js's own
// distanceKm between adjacent grid4 centres, 147.4 x 111.2 km at 48 N
// (JN58->JN68 and JN58->JN59). The latitude figure is ~111.2 km at every
// latitude; the longitude figure shrinks toward the poles (222.4 km at the
// equator, 109.5 km at 60 N).
//
// Cross-check against the subsquare lattice quoted above, BOTH legs, because
// quoting only the one that agrees is not a cross-check: 24 subsquares span the
// cell each way, so 24 x 4.63 = 111.1 km of latitude against 111.2 measured
// (agrees), and 24 x 6.18 = 148.3 km of longitude against 147.4 measured — off
// by 0.9 km, or 0.6%, because 6.18 is itself a rounded quotation of the
// subsquare width. Neither leg contradicts the figures; the longitude one is
// simply not as tight as the latitude one, and an earlier revision reported
// only the tight one.
//
// An earlier revision of this comment said 143 x 107 km; both figures were
// wrong and the second could not have been right under any reading, since a
// degree of latitude is ~111.2 km everywhere on the SPHERE this file models.
// Sphere, not ellipsoid: gridSquare.js's distanceKm is a haversine on a single
// radius (R = 6371 km), so no flattening term enters anywhere in this feature.
// An earlier revision of this sentence said "ellipsoid", which would have been
// a different model with a latitude-dependent answer.
//
// The radius menu the /recently-heard page offers (100/250/500/1000 km) is
// reasoned from this figure — anything finer would be theatre inside a single
// cell — but it lives in src/functions/heardFeed.js, not here: it is a menu in
// a client, not a request-parameter allowlist, because this endpoint no longer
// takes one.

// A valid submission is a handful of integers, a mode, a 6-character locator
// and an optional station name that heardValidation.js pre-slices at 512
// characters. 4 KiB is generous for that and still small enough that a body
// this size costs nothing to parse.
const MAX_BODY_BYTES = 4096;

// Explicit, not `SELECT *`. grid6 is never named here, so it never enters the
// Worker on a GET at all — the strongest form of the privacy invariant above,
// since a column that was not read cannot be leaked by any later mistake.
const PUBLIC_COLUMNS = 'utc, freq_hz, mode, rssi, snr, station, grid4';

// The D1 binding lives on the Cloudflare context, not process.env. Returns null
// when unavailable (e.g. `next dev` or a build with no local database) so
// callers answer 503 instead of throwing — same shape as getGearKv().
function getDb() {
  try {
    return getCloudflareContext().env?.HEARD_DB ?? null;
  } catch {
    return null;
  }
}

// The single place a database row becomes a response. It enumerates the public
// fields by hand and never spreads `row`, so the shape holds by construction
// rather than by discipline.
function publicRow(row) {
  return {
    utc: row.utc,
    freqHz: row.freq_hz,
    mode: row.mode,
    rssi: row.rssi,
    snr: row.snr,
    station: row.station || '',
    grid4: row.grid4,
  };
}


function feedUnavailable() {
  return Response.json(
    { error: 'Feed unavailable' },
    { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
  );
}

// How far back the feed actually reached, so a caller can tell a quiet region
// from a saturated feed. X-Feed-Scanned is the number of rows this response was
// computed over; X-Feed-Limit is the cap. When they are equal the global feed
// filled the window and older entries — including every older entry near the
// caller — were cut by `ORDER BY utc DESC` BEFORE any radius test ran, so a
// short result after the CLIENT's radius filter may be truncation rather than a
// quiet region. When scanned is below the limit, the whole retained feed was
// examined and a short result is real. Emitting only the constant cap (an
// earlier revision emitted `X-Feed-Window: 200`) could not distinguish those
// two cases at all, which is the entire question the header exists to answer.
//
// The filtering these describe happens in the browser, so these headers are
// what let /recently-heard tell the reader "there may be older receptions
// near you outside this window" instead of "there are none".
function feedWindowHeaders(scanned) {
  return { 'X-Feed-Scanned': String(scanned), 'X-Feed-Limit': String(FEED_LIMIT) };
}

// The only D1 read on any GET path. See CACHE_KEY for why both paths share it.
async function loadFeedResponse(db) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = cache ? new Request(CACHE_KEY) : null;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  const { results } = await db
    .prepare(
      `SELECT ${PUBLIC_COLUMNS} FROM heard WHERE utc >= ?1 ORDER BY utc DESC LIMIT ?2`
    )
    .bind(Date.now() - RETENTION_MS, FEED_LIMIT)
    .all();

  const rows = (results || []).map(row => publicRow(row));
  const response = Response.json(rows, {
    headers: {
      'Cache-Control': `public, max-age=${CACHE_TTL_S}`,
      ...feedWindowHeaders(rows.length),
    },
  });

  if (cache) {
    try {
      await cache.put(cacheKey, response.clone());
    } catch {
      // A cache write is an optimisation; failing it is not worth failing the
      // request over.
    }
  }
  return response;
}

// ONE BRANCH, NO QUERY PARAMETERS. Distance filtering happens client-side,
// computed from the `grid4` this feed already publishes (proved by
// recomputing every returned distance from the app's own gridSquare.js, and
// pinned by an assertion in scripts/test-logbook.mjs that reimplements the
// loop and compares it to src/functions/heardFeed.js's).
//
// IF YOU ARE ABOUT TO ADD A SERVER-SIDE FILTER BACK: a server-side filter
// buys nothing — everything it could return is already derivable from the
// public `grid4` — and it costs a real privacy hazard even if the response
// itself leaks nothing: any locator that reaches this route arrives in the
// request URL, and `observability.enabled` in wrangler.jsonc means Workers
// Logs records that URL next to the visitor's address. A locator must never
// travel in a URL, independent of what the response computed from it does or
// doesn't reveal.
//
// A QUERY STRING IS REJECTED, NOT IGNORED, and the difference is not
// pedantry — ignoring one is wrong in two ways:
//
//  1. A stale client that still sends `?within=100&grid=JO91` would receive
//     the WHOLE feed with 200 and render every entry as if it had passed a
//     distance filter. Silently answering a different question than the one
//     asked is the worst of the available failures; 400 makes it obvious.
//  2. The unfiltered response is `public, max-age=60`. Serving it on a URL
//     that carries a locator puts that locator in a SHARED cache key. Nothing
//     leaks through the content — it is identical for every query string —
//     but this file's rule is "no locator-bearing request may receive a
//     shared-cacheable response", and it is worth more as an invariant with no
//     exceptions than as a rule with one. Reachable query strings would also
//     let anyone mint unbounded distinct edge-cache entries for one body.
//
// The test is on the RAW url rather than on `new URL(...).search`, because a
// bare `/api/heard?` parses to an empty `search` and would slip through that
// check. `searchParams` is never touched anywhere in this file: there is no
// parameter this endpoint understands, so there is nothing to parse, and the
// presence of a `?` is the whole test. (A fragment cannot confuse it: fragments
// are not sent to servers.)
//
// MEASURED, because the obvious claim would be wrong: a bare `?` never reaches
// this code as a query string at all. Probed against `yarn preview` (workerd,
// the same OpenNext bundle that deploys) with the route echoing `request.url`:
// `/api/heard` and `/api/heard?` BOTH arrive as
// "http://localhost:8787/api/heard", while `/api/heard?x=1` keeps its "?x=1".
// The adapter normalises an empty query away before the route is entered, so
// the two URLs are indistinguishable here and both answer 200. That is the
// right answer — an empty query carries no parameter and no locator — but this
// guard is not what produces it, and saying otherwise would be a comment
// claiming a defence the code does not implement.
export async function GET(request) {
  if (request.url.includes('?')) {
    return Response.json(
      {
        error: 'This endpoint takes no query parameters',
        detail:
          'Distance filtering is done client-side from the grid4 each entry carries, so that no locator is ever placed in a URL.',
      },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const db = getDb();
  if (!db) return feedUnavailable();
  try {
    return await loadFeedResponse(db);
  } catch {
    return feedUnavailable();
  }
}


// WHAT HAPPENS IF YOU DELETE ONE OF THESE DEFENCES. Every comment above argues
// why a defence is here; none of them used to say whether removing it would be
// NOTICED, and on this route the honest answer was "no" for most of them. This
// file cannot be imported by scripts/test-logbook.mjs — it imports
// `@opennextjs/cloudflare` and uses the `@/` alias, neither of which resolves
// under plain node — so nothing here is exercised by running code, and a
// deletion is a green build plus a green suite.
//
// Two source-level assertions in scripts/test-logbook.mjs close that, by
// reading this file as text:
//   - 'GET /api/heard accepts no query parameters' fails if
//     searchParams/ALLOWED_RADII/isGrid4 come back, if the raw-URL guard is
//     swapped for URL.search, or if the rejection loses private/no-store.
//   - 'POST /api/heard keeps its origin, content-type, body-size and
//     grid6 defences' fails if the Origin check, the JSON content-type check,
//     the MAX_BODY_BYTES bound or the 503-on-lookup-failure disappears, if
//     PUBLIC_COLUMNS names grid6, or if publicRow starts spreading its row.
// They are greps over source text, so they pin PRESENCE, not behaviour — a
// defence rewritten into something broken but similarly-shaped still passes.
// That is the ceiling of what is testable without a workerd harness, and it is
// well above the "nothing at all" this route had.

export async function POST(request) {
  const db = getDb();
  if (!db) return new Response(null, { status: 503 });

  // Header checks first: they cost nothing and reject before THIS ROUTE reads
  // the body. Not before the body arrives — the adapter has already buffered
  // it by the time this function runs (measured; see BODY_READ_TIMEOUT_MS in apiGuards.js).
  // What they save is the read loop, the decode and the parse, not the
  // transfer.
  if (isForeignOrigin(request)) return new Response(null, { status: 403 });
  if (!isJsonContentType(request)) return new Response(null, { status: 415 });

  let body;
  try {
    const read = await readBoundedBodyText(request, MAX_BODY_BYTES);
    if (read.status) return new Response(null, { status: read.status });
    body = JSON.parse(read.text);
  } catch {
    return new Response(null, { status: 400 });
  }

  const result = validateHeardPayload(body, Date.now());
  if (!result.ok) return new Response(null, { status: 400 });
  const v = result.value;

  // A station name is kept only when EiBi lists it on that frequency (within
  // 2 kHz). A MISMATCH strips the name instead of rejecting the entry: a
  // listener whose EiBi copy is newer than the server's would otherwise lose a
  // real reception to a version skew. An empty `eibi_channel` — which is the
  // state until the nightly cron has run once — takes the same path, and that
  // is the ordinary case the /recently-heard copy describes.
  //
  // A FAILED LOOKUP IS NOT A MISMATCH, and this used to conflate the two: the
  // catch below set `station = ''` and fell through to the INSERT, so a
  // transient D1 error stored a legitimate reception with its name silently
  // removed. Silently, permanently and unrecallably — there is no account, no
  // edit and no delete, so nothing that row says can ever be corrected by the
  // person who posted it. `if (row)` is a verdict; a thrown query is the
  // absence of one, and acting on an absent verdict is exactly the class of
  // defect this file keeps eliminating.
  //
  // So a lookup failure answers 503 instead. That is the same answer the
  // INSERT below already gives for a D1 failure, which makes the rule simple:
  // any database error on POST is a 503, whichever statement hit it. The
  // client reads 503 as TRANSIENT (heardPublish.js: 5xx is never 'rejected'),
  // so the row says "can be sent again" rather than claiming a publication
  // that did not happen — and the local logbook entry keeps its name either
  // way, because the local write already completed before this request began.
  let station = '';
  if (v.station) {
    const freqKHz = Math.round(v.freqHz / 1000);
    let row;
    try {
      row = await db
        .prepare(
          'SELECT station FROM eibi_channel WHERE station = ?1 AND freq_khz BETWEEN ?2 AND ?3 LIMIT 1'
        )
        .bind(v.station, freqKHz - 2, freqKHz + 2)
        .first();
    } catch {
      return new Response(null, { status: 503 });
    }
    if (row) station = v.station;
  }

  // The INSERT carries the feed's hourly and daily caps (heardStore.js). A
  // refusal is 429: the client reads it as "try again later" and keeps the
  // entry sendable, which is true, since the window moves on by itself.
  let stored;
  try {
    stored = await insertHeard(db, v, station, Date.now());
  } catch {
    // Bodyless on purpose: an error message here is the one place a rejected
    // payload could be echoed back.
    return new Response(null, { status: 503 });
  }
  if (!stored) return new Response(null, { status: 429, headers: { 'Cache-Control': 'private, no-store' } });

  return new Response(null, { status: 201 });
}
