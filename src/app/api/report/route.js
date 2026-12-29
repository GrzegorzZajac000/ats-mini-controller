import { getCloudflareContext } from '@opennextjs/cloudflare';

import { isForeignOrigin, isJsonContentType, readBoundedBodyText } from '@/functions/apiGuards';
import { insertReport, validateReportPayload } from '@/functions/reportsStore';
import { routing } from '@/i18n/routing';

// Manual problem reports: one INSERT per "Send" press, from the dialog that
// showed the person exactly this body (src/reporting/ui/ReportDialog.js). Open
// to everyone, with or without analytics consent.
//
// THIS ROUTE LOGS NOTHING and answers with no body: not a console line, not an
// error message, because Workers Logs would put it next to the report. No IP
// and no User-Agent is read; see migrations/reports/0001_reports.sql.
//
// Guards are those of /api/heard and /api/consent (src/functions/apiGuards.js),
// plus a hard cap of DAILY_CAP writes and DAILY_BYTES of text per UTC day, held
// in one counter row (reportsStore.js): at the cap the answer is 503 and nothing
// is written. There
// is NO per-IP limiter: the Workers `ratelimits` binding is unconfirmed on the
// Free plan (decided in the consent log task), so protection is validation, the
// Origin check, this cap and the WAF rule the dashboard adds by hand.

const MAX_BODY_BYTES = 32 * 1024;

// Returns null when there is no binding (`next dev`, a build with no local
// database), so the route answers 503 instead of throwing.
function getDb() {
  try {
    return getCloudflareContext().env?.REPORTS_DB ?? null;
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

  const result = validateReportPayload(body, { locales: routing.locales });
  if (!result.ok) return new Response(null, { status: 400 });

  try {
    const written = await insertReport({ db, value: result.value });
    if (!written) return new Response(null, { status: 503 });
  } catch {
    // Bodyless on purpose: an error message is where a payload would leak.
    return new Response(null, { status: 503 });
  }

  return new Response(null, { status: 204 });
}
