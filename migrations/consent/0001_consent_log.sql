-- Consent log: proof that a person agreed (GDPR art. 7(1)), written by
-- POST /api/consent (src/app/api/consent/route.js).
--
-- Its own database, in the EU jurisdiction, so its data and its 500 MB stay
-- apart from the heard feed. That does NOT separate the quota: the Free plan's
-- 100,000 rows written and 5 million read a day are per account, and past them
-- every D1 query of the account fails until 00:00 UTC. Hence the daily cap in
-- consent_daily. Create it with:
--   npx wrangler d1 create ats-mini-consent --jurisdiction=eu
-- then paste the returned id into wrangler.jsonc (binding CONSENT_DB) and apply
-- this file once, by hand:
--   npx wrangler d1 execute ats-mini-consent --remote --file migrations/consent/0001_consent_log.sql
--   npx wrangler d1 execute ats-mini-consent --local  --file migrations/consent/0001_consent_log.sql
-- Once applied, this DDL is frozen: change the table in a 0002_*.sql.
--
-- What is NOT here, on purpose: no IP address, no user agent, no referrer, no
-- cookie, and not the hash of the text the person saw (the route checks its
-- format and drops it). consent_id is a random UUID v4 made in the browser at
-- the first grant; it links one browser's choices and says nothing about who.
-- `marketing` is always 0: the column stays so that adding a purpose later
-- needs no migration. created_at is the server's clock (ms), never the
-- browser's, so it is the time of arrival. A row is added for every change
-- after the first grant and the client delivers them strictly in order
-- (src/consent/consentLog.js), so the newest row of a consent_id is that
-- browser's current choice; analytics = 0 is a withdrawal. Retention: purgeConsentLog (src/functions/consentLogStore.js),
-- run by the daily 17 3 * * * cron.
CREATE TABLE IF NOT EXISTS consent_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  consent_id TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  version    INTEGER NOT NULL,
  locale     TEXT    NOT NULL,
  action     TEXT    NOT NULL,
  source     TEXT    NOT NULL,
  analytics  INTEGER NOT NULL,
  marketing  INTEGER NOT NULL DEFAULT 0,
  build      TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS consent_log_consent_id ON consent_log(consent_id, created_at DESC);
-- Lets the daily purge look only at rows past the retention cutoff.
CREATE INDEX IF NOT EXISTS consent_log_created_at ON consent_log(created_at);

-- One row per UTC day (day = ms since the epoch / 86400000), holding how many
-- consent_log rows that day has taken, so POST /api/consent can refuse past
-- CONSENT_DAILY_CAP by reading one row. Holds no consent data. The purge drops
-- earlier days.
CREATE TABLE IF NOT EXISTS consent_daily (
  day INTEGER PRIMARY KEY,
  n   INTEGER NOT NULL
);
