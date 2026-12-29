// The manual reports' server half: what POST /api/report accepts, how a row is
// written under the daily cap, and which rows the daily cron deletes. Plain
// module with relative imports only, because worker.ts loads it directly
// (wrangler's bundler does not know the `@/` alias). The table is
// migrations/reports/0001_reports.sql.

import { knownChip, knownTuner } from '../const/sdrModels.js';

export const SOURCES = Object.freeze(['error_view', 'connect_failed', 'footer', 'radio_tools']);

// A UTC day holds at most this many writes; the next one is refused (503).
export const DAILY_CAP = 200;
// And at most this much text. 12 months of full days stay well under the 500 MB
// a free D1 database may hold, overhead included; DAILY_CAP alone would allow
// 200 x 32 KiB a day, which reaches it in 78 days.
export const DAILY_BYTES = 1024 * 1024;
export const DAY_MS = 24 * 60 * 60 * 1000;
// 12 months.
export const REPORT_RETENTION_MS = 365 * DAY_MS;

export const MAX_ROUTE = 200;
export const MAX_STACK = 4000;
export const MAX_DESCRIPTION = 2000;
export const MAX_LOG = 30 * 1024;

const REQUIRED = ['source', 'build', 'locale', 'route', 'browser', 'os'];
const OPTIONAL = ['transport', 'vid_pid', 'firmware', 'family', 'tuner', 'chip', 'error_code', 'error_stack', 'description', 'log_text'];

const BUILD = /^[A-Za-z0-9._-]{1,40}$/;
// "chrome 131", "android 14", "windows": a family and at most a major version.
const FAMILY = /^[a-z]{2,12}(?: \d{1,3})?$/;
const VID_PID = /^usb:\d{1,6}:\d{1,6}$/;
// "official 2.38", "monster", "unknown 2.34".
const FIRMWARE = /^[A-Za-z0-9_-]{1,20}(?: \d{1,3}\.\d{2})?$/;
// A hyphen: the RTL-SDR connect codes ('no-usb', 'linux-busy').
const CODE = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
const FAMILIES = ['ats', 'rtlsdr'];

const text = (value, max) => typeof value === 'string' && value.length <= max;

/**
 * Strict check of a POST body. Unknown keys are refused (an extra field is how
 * an address or a serial number would sneak into a table that promises to hold
 * neither); an optional field is absent or valid, never null.
 * Returns { ok: true, value } with every column (absent ones null), or { ok: false }.
 */
export function validateReportPayload(body, { locales }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false };
  const keys = Object.keys(body);
  if (!keys.every(key => REQUIRED.includes(key) || OPTIONAL.includes(key))) return { ok: false };
  if (!REQUIRED.every(key => keys.includes(key))) return { ok: false };

  const b = body;
  if (!SOURCES.includes(b.source)) return { ok: false };
  if (typeof b.build !== 'string' || !BUILD.test(b.build)) return { ok: false };
  if (!locales.includes(b.locale)) return { ok: false };
  if (!text(b.route, MAX_ROUTE) || !b.route.startsWith('/')) return { ok: false };
  if (typeof b.browser !== 'string' || !FAMILY.test(b.browser)) return { ok: false };
  if (typeof b.os !== 'string' || !FAMILY.test(b.os)) return { ok: false };

  if ('transport' in b && b.transport !== 'usb' && b.transport !== 'ble') return { ok: false };
  if ('vid_pid' in b && (typeof b.vid_pid !== 'string' || !VID_PID.test(b.vid_pid))) return { ok: false };
  if ('firmware' in b && (typeof b.firmware !== 'string' || !FIRMWARE.test(b.firmware))) return { ok: false };
  if ('family' in b && !FAMILIES.includes(b.family)) return { ok: false };
  // A string that is not a listed model is stored as 'other' (never refused,
  // never free text); a non-string is a wrong shape.
  if ('tuner' in b && typeof b.tuner !== 'string') return { ok: false };
  if ('chip' in b && typeof b.chip !== 'string') return { ok: false };
  if ('error_code' in b && (typeof b.error_code !== 'string' || !CODE.test(b.error_code))) return { ok: false };
  if ('error_stack' in b && !text(b.error_stack, MAX_STACK)) return { ok: false };
  if ('description' in b && !text(b.description, MAX_DESCRIPTION)) return { ok: false };
  if ('log_text' in b && !text(b.log_text, MAX_LOG)) return { ok: false };

  const value = {};
  for (const key of [...REQUIRED, ...OPTIONAL]) value[key] = key in b ? b[key] : null;
  if ('tuner' in b) value.tuner = knownTuner(b.tuner);
  if ('chip' in b) value.chip = knownChip(b.chip);
  return { ok: true, value };
}

const encoder = new TextEncoder();
const storedBytes = value => Object.values(value).reduce(
  (sum, field) => sum + (typeof field === 'string' ? encoder.encode(field).length : 0),
  0,
);

/**
 * Writes one report unless today's budget (UTC day) is used up. One counter
 * row decides, and that statement is atomic, so requests that arrive together
 * cannot pass it together and a refusal reads one row and writes none. A report
 * that then fails to insert has used up its share, which only errs on the safe
 * side. Resolves true when the row was written, false at the cap.
 */
export async function insertReport({ db, value, now = Date.now() }) {
  const counted = await db
    .prepare(
      `INSERT INTO report_daily (day, n, bytes) VALUES (?1, 1, ?2)
       ON CONFLICT (day) DO UPDATE SET n = n + 1, bytes = bytes + ?2
       WHERE n < ?3 AND bytes + ?2 <= ?4`
    )
    .bind(Math.floor(now / DAY_MS), storedBytes(value), DAILY_CAP, DAILY_BYTES)
    .run();
  if ((counted?.meta?.changes ?? 0) === 0) return false;
  await db
    .prepare(
      `INSERT INTO reports (created_at, source, build, locale, route, browser, os, transport, vid_pid, firmware, family, tuner, chip, error_code, error_stack, description, log_text)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`
    )
    .bind(
      now, value.source, value.build, value.locale, value.route, value.browser, value.os,
      value.transport, value.vid_pid, value.firmware, value.family, value.tuner, value.chip, value.error_code, value.error_stack, value.description, value.log_text,
    )
    .run();
  return true;
}

/**
 * Deletes reports older than 12 months, and the counter rows of earlier days:
 * one statement per table (the cron's subrequest budget is shared). Resolves
 * with the number of reports deleted.
 */
export async function purgeReports({ db, now = Date.now() }) {
  const res = await db.prepare('DELETE FROM reports WHERE created_at < ?1').bind(now - REPORT_RETENTION_MS).run();
  await db.prepare('DELETE FROM report_daily WHERE day < ?1').bind(Math.floor(now / DAY_MS)).run();
  return res?.meta?.changes ?? 0;
}
