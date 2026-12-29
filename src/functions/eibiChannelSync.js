// Rebuilds the server's copy of the EiBi channel list, and purges expired rows
// from the community feed. Both are cron work, driven from worker.ts.
//
// The channel list is what `src/app/api/heard/route.js` consults before it keeps
// a submitted station name, so an empty or half-written table silently strips
// every name on the feed. Correctness of the *contents* comes for free by using
// the same parser the browser uses (parseEibiLine) — one source of truth for
// what EiBi actually says. Correctness of the *swap* is this file's job, and is
// why the rebuild goes through a staging table rather than into the live one.
//
// Relative imports with explicit extensions: worker.ts is bundled by
// wrangler/esbuild, which does not know the jsconfig `@/` alias.
import parseEibiLine from './parseEibiLine.js';
import { RETENTION_MS } from '../const/heardRetention.js';

// Batched writes keep the invocation inside the free plan's 50-subrequest cap.
// The unit that cap counts is a binding round-trip, not a SQL statement: D1's
// limits page lists "Queries per Worker invocation … 50 (Free)" with an explicit
// cross-reference to the Workers SUBREQUEST limit, subrequests are defined as
// requests the Worker MAKES ("to Cloudflare services like R2, KV, or D1"), and
// `batch()` is documented as sending its statements "inside a single call to the
// database".
//
// One counter-signal, recorded rather than argued away: the same limits page's
// "Batch limits" note says limits listed in that table "apply to each individual
// statement contained within a batch statement", and queries-per-invocation is
// in that table — though the only example it gives is the 100 KB statement
// length. If the pessimistic reading is ever shown to be the real one, the
// fallback is not a smaller BATCH_SIZE (no batch size makes thousands of rows
// fewer than 50 statements) but a different statement shape: one multi-row
// `INSERT … VALUES (…),(…)` with literal, escaped values, which fits the whole
// table in a handful of statements under the 100 KB cap. Note the 100-bound-
// parameter cap rules out doing that with placeholders.
//
// Measured against the live A26 EiBi file: 7977 parsed schedule rows
// collapse to 2986 unique (freq_khz, station) pairs, so a full rebuild is
// two insert batches plus two DDL calls — four D1 calls, well inside the
// cap.
const BATCH_SIZE = 2000;

/**
 * Rebuilds `eibi_channel` from the EiBi schedule file.
 *
 * FAILURE MODE, chosen deliberately: the live table is only ever replaced by a
 * table that is already complete. The rows are written into `eibi_channel_stage`
 * and swapped in by a single `db.batch()` — one D1 transaction — that drops the
 * old table and renames the staging table over it. Every way this function can
 * fail (unreachable proxy, non-200, a file that parses to nothing, a failed
 * insert batch, a rolled-back swap) therefore leaves the PREVIOUS table intact
 * and serving.
 *
 * The transactional half of that is induced, not merely reasoned: running
 * `batch([DROP TABLE IF EXISTS live, ALTER TABLE stage RENAME TO live])` against
 * a real D1 with no `stage` table returns `D1_ERROR: no such table: stage` AND
 * leaves `live` present with its rows intact — the DROP is rolled back, so there
 * is no window in which a concurrent POST sees neither table. The renamed table
 * also keeps its composite primary key and its `sqlite_autoindex_*`. Both probed
 * in local workerd; production D1 is the same SQLite, and D1's own docs call
 * batched statements "SQL transactions" that roll back the entire sequence.
 *
 * That matters because the two outcomes are not equally bad. A stale table
 * still validates almost every name a listener submits — EiBi changes at the
 * margins, not wholesale. An empty or partial table validates nothing, or
 * worse, validates an arbitrary subset, and every miss is a legitimate station
 * name dropped from a reception with no error shown to anyone. A
 * delete-then-insert rebuild has a window in which exactly that is true, and a
 * run that dies inside the window leaves it true until the next daily run.
 *
 * The rebuild is unconditional: no `If-Modified-Since`/`If-None-Match` state is
 * kept, unlike the client's EibiService, which caches in IndexedDB. Storing an
 * upstream validator server-side would need a second table and would let a
 * 304 pin whatever the table currently holds — including a stale or
 * wrongly-swapped one — whereas an unconditional daily rebuild is
 * self-healing. It costs one 600 KB fetch and, on the documented free-plan
 * allowance of 100,000 rows written per day, roughly 6% of it: 2986 inserts, but
 * ~5972 rows written, because the composite primary key is an index and D1
 * bills "one to the table itself, and one to the index" (measured — a single
 * insert into this shape returns `rows_written: 2`). The DROP of the old table
 * adds more, uncounted here. Still cheap enough not to be worth buying back with
 * durable state and an extra migration.
 */
export async function syncEibiChannels({ db, fetchImpl = fetch, origin }) {
  // Through our own proxy, not eibispace.de directly: /api/eibi owns the
  // ISO-8859-1 decode (accented station names arrive mangled without it), the
  // upstream timeout, and it is already fronted by Cloudflare's cache.
  const res = await fetchImpl(`${origin}/api/eibi`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`[eibi-sync] proxy returned ${res.status}`);
  const text = await res.text();

  // Deduplicated in memory before a single row is written, so the row count is
  // known — and can be rejected — while the live table is still untouched.
  const pairs = new Map();
  for (const line of text.split(/\r?\n/)) {
    const rec = parseEibiLine(line);
    if (!rec || !rec.station) continue;
    const freqKHz = Math.round(rec.freqKHz);
    pairs.set(`${freqKHz}|${rec.station}`, [freqKHz, rec.station]);
  }

  // A reachable upstream whose body parses to nothing is a FAILURE, not an
  // empty rebuild. Throwing here is what keeps a served-but-broken file (an
  // HTML error page, a truncated transfer, a format change that defeats
  // parseEibiLine) from wiping the allowlist for a day.
  if (pairs.size === 0) throw new Error('[eibi-sync] parsed zero channels');

  const values = [...pairs.values()];

  // Staging table, created from scratch each run: `DROP` first so a previous
  // run that died mid-insert cannot contribute leftover rows. Schema kept
  // identical to migrations/0001_heard.sql — the composite primary key is what
  // makes the pair unique, and it survives the rename with the table.
  //
  // THIS DEFINITION IS A SECOND COPY OF THAT SCHEMA and the rebuild is the last
  // writer, so it silently wins any disagreement: an index, trigger or column
  // added to `eibi_channel` by a later migration is dropped by the next nightly
  // swap unless it is also added here. Unlike the retention constant, this one
  // cannot be shared — a migration is SQL applied once, this is DDL executed
  // daily — so it has to be a rule someone follows. Change `eibi_channel`,
  // change this.
  await db.batch([
    db.prepare('DROP TABLE IF EXISTS eibi_channel_stage'),
    db.prepare(
      `CREATE TABLE eibi_channel_stage (
         freq_khz INTEGER NOT NULL,
         station  TEXT    NOT NULL,
         PRIMARY KEY (freq_khz, station)
       )`
    ),
  ]);

  // OR IGNORE is belt and braces: `pairs` is already keyed on the same tuple as
  // the primary key, so there is nothing left to collide.
  const insert = db.prepare(
    'INSERT OR IGNORE INTO eibi_channel_stage (freq_khz, station) VALUES (?1, ?2)'
  );

  let batches = 0;
  for (let i = 0; i < values.length; i += BATCH_SIZE) {
    const slice = values.slice(i, i + BATCH_SIZE);
    await db.batch(slice.map(([freqKHz, station]) => insert.bind(freqKHz, station)));
    batches++;
  }

  // The swap. Both statements in one batch so D1 runs them in one transaction:
  // either the new table is live under the old name, or nothing changed. This is
  // also a replace rather than a merge — a station that left the schedule has to
  // stop validating.
  await db.batch([
    db.prepare('DROP TABLE IF EXISTS eibi_channel'),
    db.prepare('ALTER TABLE eibi_channel_stage RENAME TO eibi_channel'),
  ]);

  return { rows: values.length, batches };
}

/**
 * Deletes feed rows past the 30-day retention window.
 *
 * `RETENTION_MS` in the /api/heard route is only a read filter, so without this
 * the expired rows stay in the table forever — hidden from every response and
 * still counted against the database. Deletion is what the spec's "30-day
 * retention" actually means.
 */
export async function purgeOldHeard({ db, now = Date.now() }) {
  const res = await db.prepare('DELETE FROM heard WHERE utc < ?1').bind(now - RETENTION_MS).run();
  return res?.meta?.changes ?? 0;
}
