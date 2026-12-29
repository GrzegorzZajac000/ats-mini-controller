-- Community "recently heard" feed.
--
-- grid6 (~5 x 2.5 km) is WRITTEN by POST and read by nothing. No GET selects
-- it and no response is derived from it; the public value is grid4, whose
-- worst-case error is the centre-to-corner distance of one cell -- 92.6 km at
-- 48 N, 124.3 km at the equator, which is the global maximum.
--
-- BOTH HALVES OF THAT SENTENCE USED TO BE WRONG here, and the SQL below is
-- unchanged by the correction. This comment said grid6 "exists only to compute
-- distances server-side": that was the original design, and it was replaced
-- because it was measured to leak the exact grid6 it existed to protect (see
-- src/app/api/heard/route.js's header). Server-side distance is gone; the
-- column stayed. It also said grid4 was "+-120 km", the figure route.js
-- corrected as true only near the equator and overstating the blur everywhere
-- this app is used -- i.e. wrong in the direction that flatters the privacy
-- argument.
--
-- COLUMNS ARE NOT ALTERED BY THIS EDIT. This migration has already been
-- applied to both the remote and the local database, so the DDL below is
-- frozen: change `eibi_channel` or `heard` in an 0002_*.sql, never here. The
-- IF NOT EXISTS clauses mean a re-run of an EDITED 0001 would silently no-op
-- rather than fail, which is exactly why that rule needs writing down.
-- (See also src/functions/eibiChannelSync.js, which holds a SECOND copy of the
-- eibi_channel schema and is the last writer of that table every night.)
CREATE TABLE IF NOT EXISTS heard (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  utc     INTEGER NOT NULL,
  freq_hz INTEGER NOT NULL,
  mode    TEXT    NOT NULL,
  rssi    INTEGER NOT NULL,
  snr     INTEGER NOT NULL,
  station TEXT,
  grid4   TEXT    NOT NULL,
  grid6   TEXT    NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS heard_utc ON heard(utc DESC);

-- The server's own copy of the EiBi channel list. A submitted station name is
-- accepted only when EiBi lists it on that frequency; this is what keeps the
-- one text field in the system from becoming a free-text field.
CREATE TABLE IF NOT EXISTS eibi_channel (
  freq_khz INTEGER NOT NULL,
  station  TEXT    NOT NULL,
  PRIMARY KEY (freq_khz, station)
);
