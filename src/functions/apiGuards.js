// Request guards shared by the POST routes that take JSON from a browser:
// /api/heard, /api/consent, /api/report, /api/client-error. They were written for /api/heard and moved here
// unchanged, so the comments below still speak of that route. The sibling
// source-text assertions in scripts/test-logbook.mjs pin that the heard route
// calls them; src/functions/apiGuards.test.js pins what they do.
//
// Plain ES module with no `@/` imports, like the other src/functions modules
// that worker.ts or the node test scripts load directly.

// The size cap bounds volume, not time: a client dribbling three bytes a
// minute stays under MAX_BODY_BYTES forever and holds the request open. This
// is meant to bound the wall clock too — but measure before trusting it.
//
// As of this task it is UNREACHABLE, and deliberately kept anyway. Probed
// against `yarn preview` (workerd, the same OpenNext bundle that deploys): a
// chunked POST that never sends its terminating chunk got no response at all
// for 12 s, not even the Origin rejection at the very top of POST(), which
// runs before any body read. The adapter therefore buffers the whole request
// body before it invokes this route, so by the time readBoundedBodyText runs
// the body is already complete and every read resolves at once. A slow-body
// client is held — and bounded — by the platform, not by this file.
//
// Kept because it is correct the moment that changes (a plain Workers fetch
// handler does stream request.body), it costs one timer per chunk on a body
// that is at most MAX_BODY_BYTES, and deleting it would leave nothing to
// reinstate if the adapter starts streaming. Do not cite it as a live defence.
const BODY_READ_TIMEOUT_MS = 5000;

const TIMED_OUT = Symbol('body-read-timeout');

function raceDeadline(promise, ms) {
  let timer;
  const expiry = new Promise(resolve => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

// JSON.parse() of a multi-megabyte body costs real CPU on its own, before
// validateHeardPayload is ever called: about 11 ms for a 23.8 MB (22.7 MiB)
// body. Seven runs on Node 24 / arm64 gave 10.9/11.2/11.3/11.3/11.4/11.8 ms
// plus one 14.8 ms outlier — that IS the seven, not six plus an eighth, which
// is how an earlier revision of this sentence read — median 11.3. Two later
// re-measures on the same machine: 10.4/10.6/11.2, and 10.0/10.4/10.5/10.7/
// 11.2/11.8/12.3 (median 10.7). "About 11 ms" holds across all three.
//
// That is enough for one unauthenticated POST to eat a meaningful slice of the
// free plan's CPU budget, and this project has already had one exceededCpu
// incident.
//
// THIS COMMENT OWNS THAT FIGURE. src/functions/heardValidation.js used to
// restate it and the two copies drifted; it now points here instead of
// quoting a number, exactly as its own comment about duplicated measurements
// demands. Keep it that way — one copy cannot drift.
//
// So the body is bounded
// BEFORE it is parsed, three ways: Content-Length first (cheapest — rejects an
// honest oversized client without reading a byte), then a streaming byte cap
// for a header that is absent, chunked, or lying, then a wall-clock deadline
// for a client that stays small and slow instead (see BODY_READ_TIMEOUT_MS —
// currently unreachable, and why). heardValidation.js's own comment names this
// route as the place this requirement has to live.
//
// What this buys, precisely: nothing oversized reaches JSON.parse, and this
// function holds at most MAX_BODY_BYTES plus one chunk. It does NOT stop the
// adapter from buffering a large body before the route is entered — that cost
// is upstream of here and is I/O rather than the parse CPU that was measured.
//
// Returns { text } on success, or { status } carrying the code to answer with.
export async function readBoundedBodyText(request, maxBytes) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return { status: 413 };

  const stream = request.body;
  if (!stream) return { text: '' };

  const reader = stream.getReader();
  const chunks = [];
  const deadline = Date.now() + BODY_READ_TIMEOUT_MS;
  let total = 0;

  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      await reader.cancel();
      return { status: 408 };
    }

    const chunk = await raceDeadline(reader.read(), remaining);
    if (chunk === TIMED_OUT) {
      await reader.cancel();
      return { status: 408 };
    }
    if (chunk.done) break;

    total += chunk.value.byteLength;
    if (total > maxBytes) {
      // Cancel rather than drain. Be precise about what this saves: the bytes
      // are ALREADY in the isolate — the adapter buffered the whole body
      // before this route was entered (measured; see BODY_READ_TIMEOUT_MS).
      // What cancelling avoids is copying the remainder into `chunks` and
      // concatenating it below, i.e. a second resident copy of an oversized
      // body plus the work of building it. Worth doing; just not the
      // "never reaches this isolate" it would be if the body were streamed.
      await reader.cancel();
      return { status: 413 };
    }
    chunks.push(chunk.value);
  }

  if (chunks.length === 1) return { text: new TextDecoder().decode(chunks[0]) };
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes) };
}

// A cross-origin page must not be able to write to the feed through a
// visitor's browser. `application/json` is not a CORS-safelisted request
// content type, so requiring it forces any cross-origin browser POST into a
// preflight — and the preflight fails.
//
// It fails because the answer carries no CORS grant, NOT because it goes
// unanswered. Next's App Router auto-implements OPTIONS for a route handler
// that exports none, so this route does reply. Measured against `yarn preview`
// with Origin, Access-Control-Request-Method and Access-Control-Request-Headers
// set: `204 No Content`, `Allow: GET, HEAD, OPTIONS, POST`, and zero
// `Access-Control-Allow-*` headers of any kind. With no
// Access-Control-Allow-Origin in the reply the browser rejects the preflight
// and never sends the POST. (An earlier revision of this comment claimed the
// route "never answers" the preflight. It does; the defence is the missing
// grant. Exporting an OPTIONS handler that added those headers would remove
// this defence.)
//
// The Origin check below then catches anything that reaches the handler
// anyway. Non-browser clients (curl, scripts) send no Origin and are allowed:
// they are not the CSRF threat, which needs a browser to ride.
//
// WHAT THAT LEAVES OPEN: a script POSTing directly. It sends no Origin, sets
// `application/json` freely, faces no preflight, and needs no account because
// there are none, so nothing in this file stops it. Each route that uses these
// guards therefore bounds volume itself: /api/heard by the hourly and daily
// caps inside its INSERT (heardStore.js), /api/consent and /api/report by
// their daily counters. A per-address limit is the edge's job (a Cloudflare
// rate-limiting rule on these paths): the app stores no client address by
// design, so it has nothing to count senders with.
export function isForeignOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin !== new URL(request.url).origin;
  } catch {
    return true;
  }
}

export function isJsonContentType(request) {
  const type = request.headers.get('content-type') || '';
  return type.split(';')[0].trim().toLowerCase() === 'application/json';
}
