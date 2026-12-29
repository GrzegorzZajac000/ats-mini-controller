-- Anonymous support counter for /sponsors, fed by Buy Me a Coffee webhooks
-- (src/app/api/bmc-webhook/route.js).
--
-- This table holds NO supporter data, by design. BMC's payload carries the
-- supporter's name, email and note; the webhook route reduces the event to the
-- four fields below before anything is written (parseDonationEvent in
-- src/functions/supportPayments.js). The page publishes only the day and the
-- amount. payment_id is BMC's own payment id: it makes redelivered events
-- idempotent and lets a refund find its payment.
--
-- Rows older than the 30-day display window are deleted by the daily cron
-- (worker.ts, the 17 3 * * * branch).
--
-- Lives in the same D1 database as the heard feed (binding HEARD_DB) so no new
-- database or binding is needed. Apply once, by hand, like 0001:
--   npx wrangler d1 execute ats-mini-heard --remote --file migrations/0002_support_payments.sql
--   npx wrangler d1 execute ats-mini-heard --local  --file migrations/0002_support_payments.sql
-- Once applied, this DDL is frozen: change the table in a 0003_*.sql.
CREATE TABLE IF NOT EXISTS support_payments (
  payment_id   INTEGER PRIMARY KEY,
  amount_cents INTEGER NOT NULL,
  currency     TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  refunded     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS support_payments_created ON support_payments(created_at DESC);
