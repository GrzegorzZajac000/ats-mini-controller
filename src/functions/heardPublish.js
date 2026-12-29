// The client half of POST /api/heard: decide whether a logbook entry may be
// published, build exactly the payload the route accepts, and turn the
// response into a share state the row can display.
//
// Pure and dependency-free apart from the shared threshold module and the
// validator's clock-window constant, for the same reason heardValidation.js
// is: scripts/test-logbook.mjs loads it under plain node, so imports here are
// relative with explicit extensions and no `@/` alias appears. The fetch
// itself is injectable for the same reason.
import { meetsSignalThreshold } from '../const/signalThresholds.js';
import { MAX_PAST_AGE_MS, MAX_FUTURE_SKEW_MS } from './heardValidation.js';

// Exactly the fields that leave the browser. Enumerated as data, not only as
// object literal keys, so scripts/test-logbook.mjs can assert the built
// payload has these and nothing else.
//
// Read src/app/api/heard/route.js's header before changing this list. `grid6`
// is the one field here that is finer than what the feed shows: it is stored,
// and no GET selects it or derives anything from it. Everything else is
// published verbatim.
export const HEARD_PAYLOAD_FIELDS = ['utc', 'freqHz', 'mode', 'rssi', 'snr', 'station', 'grid6'];

// Ten seconds, matching every other outbound request in this repo
// (src/app/api/{eibi,solar,pota,dxc}/route.js, aliexpress.js). Publishing is
// best-effort and runs detached from the local save, so this bound is not
// about blocking the UI — it is about not leaving a request, and the entry's
// "publishing…" state, open forever on a network that never answers.
export const PUBLISH_TIMEOUT_MS = 10_000;

/**
 * Build the POST body. Field by field ON PURPOSE — spreading the entry would
 * hand `bandName`, `bandwidth`, `id`, `shared`, `skipReason` and every field a
 * future task adds to the server, silently, with no diff to notice it in.
 * `entry.grid` is the six-character locator; the route's field is `grid6`.
 */
export function buildHeardPayload(entry) {
  return {
    utc: entry.utc,
    freqHz: entry.freqHz,
    mode: entry.mode,
    rssi: entry.rssi,
    snr: entry.snr,
    station: entry.station,
    grid6: entry.grid,
  };
}

/**
 * Why this entry will not be published, or '' if it will be.
 *
 * Only the two reasons the client can decide locally and BEFORE the write:
 * no location, and too weak. Both are stored on the entry, so the row can
 * explain itself without waiting for a network round trip that will never
 * happen.
 *
 * This deliberately does NOT re-implement the rest of validateHeardPayload
 * (mode enum, frequency ranges, integer/bounds checks, clock window). Copying
 * those here would recreate the exact duplication signalThresholds.js exists
 * to end, and there is nothing to gain: a payload that fails one of them gets
 * a 400, which publishHeard reports as 'rejected'. The threshold is the one
 * check worth doing twice, because it is the one that legitimately fires on
 * ordinary use — a user logging a weak signal is normal, and spending a
 * request on a guaranteed 400 is not.
 */
export function publishSkipReason({ sharingEnabled, entry }) {
  if (!sharingEnabled) return '';
  if (!entry.grid) return 'no-location';
  if (!meetsSignalThreshold(entry.mode, entry.rssi, entry.snr)) return 'threshold';
  return '';
}

/**
 * Why a stored entry cannot be published by hand right now, or '' if it can.
 *
 * Mirrors the checks the server is CERTAIN to apply — no locator, below
 * threshold, or a timestamp outside the accepted window (MAX_PAST_AGE_MS, the
 * 30-day retention window, and MAX_FUTURE_SKEW_MS) — so the per-row "Publish"
 * button never offers a request whose 400 is already knowable locally. That
 * age bound is what makes this a backfill control rather than a "publish it in
 * the next quarter hour or never" one: an entry logged with sharing off, or
 * with the network down, keeps its Publish button for as long as the feed
 * would still show it.
 *
 * A REASON rather than a boolean, because the absence of the button is
 * otherwise unexplainable to the person looking at the row. publishSkipReason
 * only stamps a reason onto entries logged while sharing was ON; an entry
 * logged with the toggle off carries skipReason '' forever, so a row that is
 * too weak or has no locator used to render no button, no badge, and no clue —
 * indistinguishable from a row that simply had not been published yet. The
 * strings match publishSkipReason's and the row's existing badge keys
 * (LogbookPanel.json's row.skip.*) so both paths explain themselves in the
 * same words.
 *
 * Deliberately not a re-implementation of the rest of validateHeardPayload,
 * for publishSkipReason's reason above: a payload failing one of the remaining
 * checks gets a 400, which the row reports as 'rejected'. Entries that were
 * already shared are excluded by the caller (the button only exists on
 * unshared rows).
 */
export function publishBlockReason(entry, nowMs) {
  // An entry added from a decoder spot (an FT8 CQ) is never
  // published, by hand either: the row says why ('decoder', LogbookPanel's
  // row.skip.decoder) instead of offering a Publish button.
  if (entry.skipReason === 'decoder') return 'decoder';
  if (!entry.grid) return 'no-location';
  if (!meetsSignalThreshold(entry.mode, entry.rssi, entry.snr)) return 'threshold';
  // Both window edges, matching validateHeardPayload. One reason covers them:
  // the past edge is the ordinary case (an entry aged past retention), while
  // the future edge is reachable client-side only after a backwards clock
  // adjustment — too rare to be worth its own sentence, and a button for a
  // guaranteed 400 is wrong in either case.
  if (nowMs - entry.utc > MAX_PAST_AGE_MS) return 'out-of-window';
  if (entry.utc - nowMs > MAX_FUTURE_SKEW_MS) return 'out-of-window';
  return '';
}

/**
 * Boolean form of publishBlockReason, kept because that is what most callers
 * (and the tests) actually ask.
 */
export function canPublishNow(entry, nowMs) {
  return publishBlockReason(entry, nowMs) === '';
}

/**
 * POST one entry. Never throws, never rejects: publishing is best-effort and a
 * failure must not cost the local entry.
 *
 * Returns the share state to store on that entry:
 *   { shared: true,  skipReason: '' }          — the route answered 201.
 *   { shared: false, skipReason: 'rejected' }  — a permanent refusal. The
 *     payload itself is not acceptable (bad shape, out of range, outside the
 *     clock window, oversized, or the wrong origin/content type). Retrying
 *     this entry would fail the same way, which is what the row says.
 *   { shared: false, skipReason: 'network' }   — the request threw, timed out,
 *     or the route could not answer right now. Transient; nothing about this
 *     entry is wrong.
 *   { shared: false, skipReason: 'rate-limited' } — 429. Also transient, and a
 *     narrower case of the same thing: the request DID arrive and the edge
 *     declined to accept it in this window. Separate from 'network' only so the
 *     row stops telling the user the feed was unreachable when it was not.
 *
 * Reading the status at all is the whole point. `fetch` resolves normally for
 * every one of 400, 413, 415, 429 and 503 — only a transport failure rejects —
 * so a version that reports success unless the promise throws marks an entry
 * as published precisely when the server refused it. The route's error
 * responses carry NO body (deliberately: a body is the one place a rejected
 * payload could be echoed back), so the status is the only signal there is.
 *
 * Two distinctions inside that:
 *   - Success is 201 exactly, not `response.ok`. 201 is the only status the
 *     route returns after an INSERT; any other 2xx would have to come from
 *     something that is not this route (a proxy, an interception, a future
 *     regression), and "some intermediary answered 200" is not evidence that a
 *     row exists. An unexpected 2xx is therefore treated as transient rather
 *     than as proof of publication.
 *   - 408 and 429 are transient despite being 4xx. 429 matters concretely: the
 *     go-live gate for this feature is a Cloudflare dashboard Rate Limiting
 *     rule on POST /api/heard, and a rate-limited request is exactly the case
 *     where "sending it again would fail the same way" is false.
 */
const TRANSIENT_CLIENT_STATUSES = new Set([408, 429]);

export async function publishHeard(entry, { fetchImpl, timeoutMs = PUBLISH_TIMEOUT_MS } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return { shared: false, skipReason: 'network' };

  let response;
  try {
    response = await doFetch('/api/heard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildHeardPayload(entry)),
      // A timeout abort rejects with a DOMException, which the catch below
      // treats like any other transport failure. Building the signal inside
      // the try matters too: on a browser old enough to lack
      // AbortSignal.timeout, calling it throws a TypeError, and 'network' is
      // the right answer there as well — a publish that cannot be bounded is
      // one this code declines to start.
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { shared: false, skipReason: 'network' };
  }

  if (response.status === 201) return { shared: true, skipReason: '' };
  // Permanent = a refusal of THIS payload: 3xx/4xx except the transient ones.
  // Everything else — 5xx, and any unexpected 2xx — is transient, so the row
  // never claims a retry is pointless when it is not.
  const permanent =
    response.status >= 300 &&
    response.status < 500 &&
    !TRANSIENT_CLIENT_STATUSES.has(response.status);
  if (permanent) return { shared: false, skipReason: 'rejected' };
  // 429 splits off from 'network' for the COPY, not for the classification: it
  // is still one of TRANSIENT_CLIENT_STATUSES and still offers a retry, and the
  // line above is what decides that. What changes is only what the row tells
  // the user — 'network' claims the feed could not be reached, which is the one
  // thing that did not happen. The request arrived; the edge declined to accept
  // it this window. Measured against production: the rate-limiting rule's
  // Block action answers 429, so this branch is reachable.
  return { shared: false, skipReason: response.status === 429 ? 'rate-limited' : 'network' };
}
