// How long a community-feed entry lives. ONE definition, on purpose.
//
// Two places act on this number and they act on it differently: the /api/heard
// route uses it as a READ FILTER (`WHERE utc >= now - RETENTION_MS`), and the
// cron's purgeOldHeard uses it as a DELETE cutoff. They were separate constants
// until this module existed, and the drift that matters is silent by
// construction.
//
// The two drift directions are not symmetric:
//   - purge window SHORTER than the read filter: the feed queries rows the cron
//     has already deleted. Harmless — the query simply returns fewer rows.
//   - purge window LONGER than the read filter: rows linger past the advertised
//     30 days while the read filter goes on correctly hiding them. Nothing looks
//     wrong to anyone testing the feature, because the feature still behaves
//     exactly as specified. It is an unbounded, invisible data-retention breach.
//
// The realistic vector is not somebody editing one copy maliciously; it is a
// future "change retention to N days" landing in route.js — the visible surface,
// the file with `heard` in its path — while the second copy sits in
// src/functions/eibiChannelSync.js, whose name gives no hint that it owns a
// heard-table constant at all.
//
// Imported BOTH ways by design: `@/const/heardRetention` from the app, and
// `../const/heardRetention.js` (relative, explicit extension) from
// eibiChannelSync.js, which is bundled into worker.ts by wrangler/esbuild and
// therefore cannot resolve the jsconfig `@/` alias. Keep this module a leaf with
// no imports of its own, exactly like src/const/site.js, so both resolutions
// stay trivial.
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
