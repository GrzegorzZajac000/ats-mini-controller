import { getCloudflareContext } from '@opennextjs/cloudflare';
import { readBoundedBodyText } from '@/functions/apiGuards';
import { parseDonationEvent, verifyBmcSignature } from '@/functions/supportPayments';

// Receives Buy Me a Coffee webhooks for the anonymous /sponsors counter.
//
// NOT covered by the /sponsors WAF geo rule, and it must never be: BMC calls
// it from its own servers. Authentication is the HMAC signature alone.
//
// Setup (Cloudflare dashboard and BMC, not this repo):
//   1. apply migrations/0002_support_payments.sql;
//   2. in BMC: Integrations → Webhooks → New webhook, URL
//      https://atsminiradio.com/api/bmc-webhook, events donation.created and
//      donation.refunded;
//   3. npx wrangler secret put BMC_WEBHOOK_SECRET  (the signing secret BMC
//      shows on the webhook page); for local testing put it in .dev.vars.
export const dynamic = 'force-dynamic';

// A donation event is well under 2 KiB.
const MAX_BODY_BYTES = 64 * 1024;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

// Binding first, process.env second — the pattern from
// src/app/api/aliexpress/route.js; never read secrets from a root .env.
function readEnv(key) {
  try {
    const fromBinding = getCloudflareContext().env?.[key];
    if (fromBinding) return fromBinding;
  } catch {
    // No Cloudflare context (plain node, build-time) — fall through.
  }
  return process.env[key];
}

function getDb() {
  try {
    return getCloudflareContext().env?.HEARD_DB ?? null;
  } catch {
    return null;
  }
}

const reply = (body, status = 200) => Response.json(body, { status, headers: NO_STORE });

export async function POST(request) {
  const secret = readEnv('BMC_WEBHOOK_SECRET');
  const db = getDb();
  // 503, not 500: BMC retries, so a delivery that arrives before the secret
  // or the migration is in place is not lost.
  if (!secret || !db) return reply({ error: 'Not configured' }, 503);

  // Bounded in bytes while it is read, before the signature is computed over
  // it: anyone can post here, and only the signature tells BMC from the rest.
  const read = await readBoundedBodyText(request, MAX_BODY_BYTES);
  if (read.status) return reply({ error: read.status === 413 ? 'Payload too large' : 'Request timeout' }, read.status);
  const raw = read.text;

  const valid = await verifyBmcSignature(raw, secret, request.headers.get('x-signature-sha256'));
  if (!valid) return reply({ error: 'Invalid signature' }, 401);

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return reply({ error: 'Invalid JSON' }, 400);
  }

  const parsed = parseDonationEvent(event);
  // A signed event this code cannot use is acknowledged rather than failed:
  // retries would bring the same payload back, and ten failures in a row
  // disable the webhook for the events that do matter.
  if (parsed.action === 'ignore') return reply({ ok: true, ignored: parsed.reason });
  if (parsed.action === 'invalid') {
    console.error('[bmc-webhook] signed event with unusable data', event?.type);
    return reply({ ok: true, ignored: 'invalid' });
  }

  const { id, amountCents, currency, createdAt } = parsed.payment;
  try {
    const insert = db
      .prepare(
        'INSERT OR IGNORE INTO support_payments (payment_id, amount_cents, currency, created_at, refunded) VALUES (?1, ?2, ?3, ?4, ?5)'
      )
      .bind(id, amountCents, currency, createdAt, parsed.action === 'refund' ? 1 : 0);
    if (parsed.action === 'refund') {
      // The refund may arrive for a payment this table never saw (sent before
      // the webhook existed); the INSERT records it as refunded, the UPDATE
      // covers the usual case.
      await db.batch([
        insert,
        db.prepare('UPDATE support_payments SET refunded = 1 WHERE payment_id = ?1').bind(id),
      ]);
    } else {
      await insert.run();
    }
  } catch (err) {
    console.error('[bmc-webhook] write failed', err?.message);
    return reply({ error: 'Storage unavailable' }, 503);
  }

  return reply({ ok: true });
}
