// The consent log's server half: what POST /api/consent accepts, how a row is
// written, and which rows the daily cron deletes. Plain module with relative
// imports only, because worker.ts loads it directly (wrangler's bundler does
// not know the `@/` alias). The table is migrations/consent/0001_consent_log.sql.

import { CONSENT_VERSION } from '../consent/vendors.js';

export const ACTIONS = Object.freeze(['grant', 'update', 'withdraw', 'allow_new']);
export const SOURCES = Object.freeze(['banner', 'update_banner', 'dialog']);

const WIRE_KEYS = ['consent_id', 'version', 'locale', 'action', 'source', 'analytics', 'build', 'text_sha256'];
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const BUILD = /^[A-Za-z0-9._-]{1,40}$/;

// Three years after the change that made a row obsolete.
export const CONSENT_RETENTION_MS = 3 * 365 * 24 * 60 * 60 * 1000;

// A UTC day holds at most this many rows; the next POST is refused (503) and
// the browser keeps its queue. The Free plan's 100,000 rows written a day are
// counted per ACCOUNT: spam stopped only by the quota would stop every query
// of the heard feed, the reports and the sponsors page as well. An accepted
// POST writes 4 rows (the row, 2 index entries, the counter), so this is at
// most 20,000 of them.
export const CONSENT_DAILY_CAP = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Strict check of a POST body. Unknown keys are refused (an extra field is
 * how an address or a tracking value would sneak into a log that promises to
 * hold neither). `text_sha256` is checked for its FORMAT only and is not part
 * of the returned value: the log does not store it.
 * Returns { ok: true, value } or { ok: false }.
 */
export function validateConsentPayload(body, { locales }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false };
  const keys = Object.keys(body);
  if (keys.length !== WIRE_KEYS.length || !WIRE_KEYS.every(key => keys.includes(key))) return { ok: false };

  const { consent_id: consentId, version, locale, action, source, analytics, build, text_sha256: hash } = body;
  if (typeof consentId !== 'string' || !UUID_V4.test(consentId)) return { ok: false };
  if (!Number.isInteger(version) || version < 1 || version > CONSENT_VERSION) return { ok: false };
  if (!locales.includes(locale)) return { ok: false };
  if (!ACTIONS.includes(action) || !SOURCES.includes(source)) return { ok: false };
  // A withdrawal is the one action that leaves analytics off; every other
  // action records a choice with it on. A body that says otherwise is not
  // something this client sends.
  if (typeof analytics !== 'boolean' || analytics !== (action !== 'withdraw')) return { ok: false };
  if (typeof build !== 'string' || !BUILD.test(build)) return { ok: false };
  if (typeof hash !== 'string' || !SHA256_HEX.test(hash)) return { ok: false };

  return { ok: true, value: { consentId, version, locale, action, source, analytics, build } };
}

/**
 * Writes one row unless today's cap (UTC day) is reached. One counter row
 * decides, and that statement is atomic, so requests that arrive together
 * cannot pass it together and a refusal reads one row and writes none. A row
 * that then fails to insert has used up a slot, which only errs on the safe
 * side. Resolves true when the row was written, false at the cap.
 */
export async function insertConsentLog({ db, value, now = Date.now() }) {
  const counted = await db
    .prepare(
      `INSERT INTO consent_daily (day, n) VALUES (?1, 1)
       ON CONFLICT (day) DO UPDATE SET n = n + 1 WHERE n < ?2`
    )
    .bind(Math.floor(now / DAY_MS), CONSENT_DAILY_CAP)
    .run();
  if ((counted?.meta?.changes ?? 0) === 0) return false;
  await db
    .prepare(
      `INSERT INTO consent_log (consent_id, created_at, version, locale, action, source, analytics, marketing, build)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8)`
    )
    .bind(value.consentId, now, value.version, value.locale, value.action, value.source, value.analytics ? 1 : 0, value.build)
    .run();
  return true;
}

// A row `n` is newer than row `r` of the same consent when it was written
// later, or in the same millisecond with a higher id.
const NEWER = (n, r) => `(${n}.consent_id = ${r}.consent_id AND (${n}.created_at > ${r}.created_at OR (${n}.created_at = ${r}.created_at AND ${n}.id > ${r}.id)))`;

/**
 * Deletes what the retention rule lets go, in ONE statement (the cron's
 * subrequest budget is shared with EiBi and the other purges):
 *  - a row that a later row has replaced, once that later row is more than
 *    three years old, that is, three years after the change;
 *  - every row of a consent whose newest row is a withdrawal (analytics = 0)
 *    more than three years old.
 * The newest row of a current consent is neither, so it never goes. Either
 * way a row to delete is itself past the cutoff, so the outer test only keeps
 * the work to those rows, through the created_at index: reads are limited
 * too, and this table can hold many rows that never expire.
 * A second statement drops the counter rows of earlier days.
 * Resolves with the number of log rows deleted.
 */
export async function purgeConsentLog({ db, now = Date.now() }) {
  const cutoff = now - CONSENT_RETENTION_MS;
  const res = await db
    .prepare(
      `DELETE FROM consent_log
       WHERE created_at < ?1 AND (
          EXISTS (SELECT 1 FROM consent_log n WHERE ${NEWER('n', 'consent_log')} AND n.created_at < ?1)
          OR consent_id IN (
            SELECT l.consent_id FROM consent_log l
            WHERE l.analytics = 0 AND l.created_at < ?1
              AND NOT EXISTS (SELECT 1 FROM consent_log n WHERE ${NEWER('n', 'l')})
          )
       )`
    )
    .bind(cutoff)
    .run();
  await db.prepare('DELETE FROM consent_daily WHERE day < ?1').bind(Math.floor(now / DAY_MS)).run();
  return res?.meta?.changes ?? 0;
}
