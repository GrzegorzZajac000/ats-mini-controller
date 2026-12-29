// The write half of the "recently heard" feed: one INSERT that refuses to run
// once the feed has taken its share of rows for the last hour or the last day.
//
// Why a cap in code. The feed has no accounts and stores no client address, so
// nothing here can count per sender; a per-address limit has to live at the
// edge (a Cloudflare rate-limiting rule), outside this repository, and anyone
// who deploys this code without that rule would have no limit at all. These
// two numbers are the bound that travels with the code: however many senders
// there are, the feed takes at most HEARD_HOURLY_CAP rows an hour and
// HEARD_DAILY_CAP rows a day. The public list shows the 200 newest rows, so
// filling it takes hours instead of seconds, and the table cannot grow past
// HEARD_DAILY_CAP x the retention window.
//
// What it does not do: tell senders apart. A flood that fills the hour's share
// also keeps honest receptions out until the window moves on (they get 429,
// which the app shows as "try again later" and can send again). That trade is
// deliberate: a feed that is briefly closed is better than one that is replaced.
//
// How it counts without a counter table. `id` is AUTOINCREMENT and `created` is
// this server's clock, so the Nth newest row is `ORDER BY id DESC LIMIT 1
// OFFSET N-1`. If that row was created inside the window, the window already
// holds N rows. Each check walks at most N rows of the primary key, and it sits
// inside the INSERT itself, so check and write are one statement: two requests
// racing each other cannot both take the last place.
export const HEARD_HOURLY_CAP = 60;
export const HEARD_DAILY_CAP = 500;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const NTH_NEWEST = offset => `COALESCE((SELECT created FROM heard ORDER BY id DESC LIMIT 1 OFFSET ${offset}), 0)`;

export const INSERT_HEARD_SQL = `INSERT INTO heard (utc, freq_hz, mode, rssi, snr, station, grid4, grid6, created)
  SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
  WHERE ${NTH_NEWEST('?10')} <= ?11 AND ${NTH_NEWEST('?12')} <= ?13`;

/**
 * Stores one validated reception unless a cap is reached.
 * Resolves true when the row was written and false when a cap refused it;
 * rejects when the database does.
 *
 * @param {object} db D1 database binding
 * @param {object} v the value validateHeardPayload returned
 * @param {string} station the station name to keep ('' for none)
 * @param {number} now server time, ms
 */
export async function insertHeard(db, v, station, now) {
  const result = await db
    .prepare(INSERT_HEARD_SQL)
    .bind(
      v.utc, v.freqHz, v.mode, v.rssi, v.snr, station, v.grid4, v.grid6, now,
      HEARD_HOURLY_CAP - 1, now - HOUR_MS,
      HEARD_DAILY_CAP - 1, now - DAY_MS
    )
    .run();
  return (result?.meta?.changes ?? 0) > 0;
}
