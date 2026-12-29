// Buy Me a Coffee webhook handling and the anonymous /sponsors summary.
//
// Pure apart from Web Crypto (global in both workerd and Node 20+), with no
// `@/` imports, because worker.ts and scripts/test-integrations.mjs load it
// directly.
//
// Webhook contract (BMC's OpenAPI spec,
// https://cdn.buymeacoffee.com/assets/integrations/bmc-webhooks-openapi.json):
// POST with a JSON envelope { event_id, type, live_mode, created, attempt,
// data }, signed with HMAC-SHA256 over the raw body, hex digest in the
// `x-signature-sha256` header. A 2xx must come back within 15 s; otherwise BMC
// retries 4 times and disables the webhook after 10 consecutive failures.

export const SUPPORT_WINDOW_DAYS = 30;
export const SUPPORT_WINDOW_MS = SUPPORT_WINDOW_DAYS * 24 * 60 * 60 * 1000;

// Anything larger is not a single tip. Guards the integer column against a
// malformed but correctly signed payload.
const MAX_AMOUNT = 100_000;

const encoder = new TextEncoder();

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Constant time for equal-length inputs; the length itself is not secret
// (a SHA-256 hex digest is always 64 characters).
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when `signature` is the hex HMAC-SHA256 of `rawBody` under `secret`. */
export async function verifyBmcSignature(rawBody, secret, signature) {
  if (!secret || typeof signature !== 'string' || typeof rawBody !== 'string') return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
  return timingSafeEqual(toHex(new Uint8Array(mac)), signature.trim().toLowerCase());
}

/**
 * Reduces a verified webhook event to what the counter stores.
 *
 * Returns { action: 'insert' | 'refund', payment } for a live one-time
 * donation, { action: 'ignore', reason } for test events and every other event
 * type, and { action: 'invalid' } when a donation event lacks usable fields.
 * The supporter's name, email and note are never read.
 */
export function parseDonationEvent(event) {
  if (!event || typeof event !== 'object') return { action: 'invalid' };
  if (event.type !== 'donation.created' && event.type !== 'donation.refunded') {
    return { action: 'ignore', reason: 'type' };
  }
  // "Send test event" in the BMC dashboard posts live_mode: false.
  if (event.live_mode !== true) return { action: 'ignore', reason: 'test' };

  const data = event.data ?? {};
  const id = Number(data.id);
  const amount = Number(data.amount);
  const currency = typeof data.currency === 'string' ? data.currency.trim().toUpperCase() : '';
  const createdSeconds = Number(data.created_at ?? event.created);

  if (!Number.isSafeInteger(id) || id <= 0) return { action: 'invalid' };
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) return { action: 'invalid' };
  if (!/^[A-Z]{3}$/.test(currency)) return { action: 'invalid' };
  if (!Number.isFinite(createdSeconds) || createdSeconds <= 0) return { action: 'invalid' };

  const refunded =
    event.type === 'donation.refunded' || data.refunded === 'true' || data.status === 'refunded';
  return {
    action: refunded ? 'refund' : 'insert',
    payment: {
      id,
      amountCents: Math.round(amount * 100),
      currency,
      createdAt: Math.round(createdSeconds * 1000),
    },
  };
}

/**
 * Builds the public /api/sponsors body from non-refunded rows inside the
 * window, newest first. Only the UTC day is published, never the time.
 */
export function summarizeSupport(rows) {
  const totals = new Map();
  for (const row of rows) {
    totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amount_cents);
  }
  return {
    windowDays: SUPPORT_WINDOW_DAYS,
    count: rows.length,
    totals: [...totals].map(([currency, amountCents]) => ({ currency, amountCents })),
    payments: rows.map((row) => ({
      date: new Date(row.created_at).toISOString().slice(0, 10),
      amountCents: row.amount_cents,
      currency: row.currency,
    })),
  };
}

/** Deletes rows the counter can no longer show. Run by the daily cron. */
export async function purgeOldSupportPayments({ db, now = Date.now() }) {
  const res = await db
    .prepare('DELETE FROM support_payments WHERE created_at < ?1')
    .bind(now - SUPPORT_WINDOW_MS)
    .run();
  return res?.meta?.changes ?? 0;
}
