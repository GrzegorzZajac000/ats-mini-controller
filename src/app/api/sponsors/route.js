import { getCloudflareContext } from '@opennextjs/cloudflare';
import { SUPPORT_WINDOW_MS, summarizeSupport } from '@/functions/supportPayments';

// Anonymous support summary for the /sponsors page: totals, count, and the
// day and amount of each payment in the last 30 days. Nothing here identifies
// a supporter because the table holds nothing that could
// (migrations/0002_support_payments.sql).
//
// Covered by the /sponsors WAF geo rule in the Cloudflare dashboard.
export const dynamic = 'force-dynamic';

// Short enough that a new coffee shows up within a couple of minutes, long
// enough that reloading the page does not re-query D1.
const CACHE_CONTROL = 'public, max-age=120';

function getDb() {
  try {
    return getCloudflareContext().env?.HEARD_DB ?? null;
  } catch {
    return null;
  }
}

export async function GET() {
  const db = getDb();
  const unavailable = () =>
    Response.json(
      { error: 'Support summary unavailable' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } }
    );
  if (!db) return unavailable();

  try {
    const { results } = await db
      .prepare(
        'SELECT amount_cents, currency, created_at FROM support_payments WHERE refunded = 0 AND created_at >= ?1 ORDER BY created_at DESC'
      )
      .bind(Date.now() - SUPPORT_WINDOW_MS)
      .all();
    return Response.json(summarizeSupport(results ?? []), {
      headers: { 'Cache-Control': CACHE_CONTROL },
    });
  } catch (err) {
    // Most likely the migration has not been applied yet.
    console.error('[sponsors] query failed', err?.message);
    return unavailable();
  }
}
