import { defineCloudflareConfig } from '@opennextjs/cloudflare';
import staticAssetsIncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache';

// Why this exists: without an incremental cache, OpenNext serves every page
// (HTML *and* the `?_rsc=` React-Server-Component prefetch payload) by RE-RENDERING
// on the Worker — there is no static-asset shortcut for prerendered App Router
// pages here. On the Workers free plan (10 ms CPU/invocation) the RSC flight
// serialization of the long /guides bodies, multiplied by <Link> prefetch bursts,
// intermittently blew past 10 ms → recurring `exceededCpu`.
//
// `staticAssetsIncrementalCache` + `enableCacheInterception` makes the Worker
// serve those prerendered pages/RSC from build-time values stored as static
// assets (a cheap ASSETS.fetch = I/O, not counted toward CPU) instead of
// re-rendering. It needs no extra binding (reuses ASSETS), no R2/DO, and the
// cache values ship with the normal asset upload — so it stays free-plan-safe.
//
// Trade-off: this cache is READ-ONLY (no revalidation) — fine because the only
// dynamic surfaces are `/gear/[slug]` (force-dynamic, live KV prices, not cached)
// and `/api/solar` (now force-dynamic so it is not frozen at build time).
//
// DEPLOY DEPENDENCY: `cdn-cgi/_next_cache` is filled only by the OpenNext
// `deploy`/`preview`/`upload`/`populateCache` commands — NOT by `build`. If the
// Workers Builds pipeline ever runs only `build`, this cache stays empty and the
// `exceededCpu` regression returns silently. After any deploy/build config change
// verify `x-opennext-cache: HIT` on /guides (docs/architecture/deployment.md).
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
