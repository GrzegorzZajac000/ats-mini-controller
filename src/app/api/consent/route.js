import { getCloudflareContext } from '@opennextjs/cloudflare';

import { isForeignOrigin, isJsonContentType, readBoundedBodyText } from '@/functions/apiGuards';
import { insertConsentLog, validateConsentPayload } from '@/functions/consentLogStore';
import { routing } from '@/i18n/routing';

// The consent log (proof of consent, GDPR art. 7(1)). One INSERT per change a
// person makes; see migrations/consent/0001_consent_log.sql for what is and
// is not stored, and src/consent/consentLog.js for the client.
//
// THIS ROUTE LOGS NOTHING. Not a console line, not an error message: the
// observability setting in wrangler.jsonc would put it in Workers Logs next
// to the consent ID. The request carries the ID in the body, never in a URL,
// and the answers below have no body, so no payload is ever echoed.
//
// Guards are the same as /api/heard's (src/functions/apiGuards.js): a JSON
// content type forces any cross-origin browser POST into a preflight that
// fails, a foreign Origin is refused, the body is bounded before it is parsed.
// What is NOT here is a per-client rate limit: the Free plan has one dashboard
// rule, and it is widened to this path by hand. The daily cap (503 past it, in
// insertConsentLog) keeps spam from using up the account's D1 quota.

// A real body is about 250 bytes.
const MAX_BODY_BYTES = 1024;

// Returns null when there is no binding (`next dev`, a build with no local
// database), so the route answers 503 instead of throwing.
function getDb() {
  try {
    return getCloudflareContext().env?.CONSENT_DB ?? null;
  } catch {
    return null;
  }
}

export async function POST(request) {
  const db = getDb();
  if (!db) return new Response(null, { status: 503 });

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

  const result = validateConsentPayload(body, { locales: routing.locales });
  if (!result.ok) return new Response(null, { status: 400 });

  try {
    const written = await insertConsentLog({ db, value: result.value });
    if (!written) return new Response(null, { status: 503 });
  } catch {
    // Bodyless on purpose: an error message is where a payload would leak.
    return new Response(null, { status: 503 });
  }

  return new Response(null, { status: 204 });
}
