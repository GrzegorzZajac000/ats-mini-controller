// Custom Cloudflare Worker entrypoint.
//
// OpenNext generates `.open-next/worker.js` with only a `fetch` handler. To run
// the cron jobs (the /gear price sync, the EiBi channel rebuild, the feed
// retention purge) we wrap that handler and add `scheduled()`.
// `wrangler.jsonc` `main` points HERE (not at the generated file); the OpenNext
// build still emits `.open-next/worker.js` before wrangler bundles this entry,
// so the import below resolves at build time. Imports are relative because
// wrangler/esbuild does not know the jsconfig `@/` alias.

// @ts-nocheck — bundled (not typechecked) by wrangler/esbuild.
import openNextHandler from './.open-next/worker.js';
// English only (product ids are the same in both locales; ./src/content/gear.js
// would bundle the Polish texts too).
import { GEAR_PRODUCTS } from './src/content/en/gear.js';
import { SITE_URL } from './src/const/site.js';
import { withSecurityHeaders } from './src/const/securityHeaders.js';
import { syncGearSnapshot } from './src/functions/aliexpressSync.js';
import { syncEibiChannels, purgeOldHeard } from './src/functions/eibiChannelSync.js';
import { purgeConsentLog } from './src/functions/consentLogStore.js';
import { purgeReports } from './src/functions/reportsStore.js';
import { purgeOldSupportPayments } from './src/functions/supportPayments.js';
import { handleBridgeRequest } from './src/bridge/server/route.js';
import { cachedApi } from './src/functions/edgeApiCache.js';
import { cachedPage } from './src/functions/edgePageCache.js';
import { firmwareFileResponse } from './src/functions/firmwareFile.js';
import { withoutForwardedHost } from './src/functions/forwardedHost.js';
import { probeResponse } from './src/functions/probeGuard.js';
export { BridgeRoom } from './src/bridge/server/BridgeRoom.js';

// The two cron expressions from `wrangler.jsonc` `triggers.crons`, which is the
// only place they are configured — these are the strings Cloudflare hands back
// as `controller.cron`, so they must stay character-identical to that file. A
// drift is caught below rather than silently routing one job's schedule into the
// other's branch.
const GEAR_SYNC_CRON = '0 */6 * * *';
const EIBI_SYNC_CRON = '17 3 * * *';

// Re-export any named exports the generated worker has (e.g. Durable Object
// classes) so bindings keep resolving. A no-op when there are none.
export * from './.open-next/worker.js';

const handler = {
  // The remote bridge's signaling WebSockets go to the BridgeRoom Durable
  // Object; all other HTTP traffic goes to the OpenNext handler, page HTML
  // through an edge cache. handleBridgeRequest returns null outside /api/bridge/.
  // Every answer leaves with the site's security headers, whichever branch
  // below gave it (src/const/securityHeaders.js).
  async fetch(incoming, env, ctx) {
    return withSecurityHeaders(await handler.answer(incoming, env, ctx));
  },

  async answer(incoming, env, ctx) {
    // Before anything reads the request (src/functions/forwardedHost.js).
    const request = withoutForwardedHost(incoming);
    // Scanner probes (/…/phpinfo.php, /…/.env) get a bare 404 here
    // (src/functions/probeGuard.js).
    const probe = probeResponse(request);
    if (probe) return probe;
    const bridged = await handleBridgeRequest(request, env);
    if (bridged) return bridged;
    // The installer's one-click download (src/functions/firmwareFile.js).
    const firmware = await firmwareFileResponse(request, { cache: typeof caches !== 'undefined' ? caches.default : null, waitUntil: p => ctx.waitUntil(p) });
    if (firmware) return firmware;
    // Page HTML from the edge cache, keyed by this Worker version
    // (src/functions/edgePageCache.js).
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const version = env.CF_VERSION_METADATA?.id;
    const app = () => openNextHandler.fetch(request, env, ctx);
    // Cached /api answers too, before OpenNext starts (edgeApiCache.js).
    return cachedApi(request, () => cachedPage(request, ctx, app, { cache, version }), { cache });
  },

  // Cron Triggers. Two schedules, dispatched on `controller.cron`:
  //   0 */6 * * *  → /gear KV snapshot refresh + the feed retention purge
  //   17 3 * * *   → rebuild the EiBi channel allowlist
  //
  // Throws instead of swallowing: a rejected scheduled() promise is recorded as
  // a FAILED cron invocation in the dashboard. The old `.catch(console.error)` +
  // silent early-returns made every run report "success", so a rotated/lost
  // secret would let the snapshot rot for weeks unnoticed. We `await` (not
  // waitUntil) so the failure actually propagates.
  async scheduled(controller, env) {
    // Its own schedule on purpose. The free plan's 50-subrequest cap is per
    // INVOCATION and the gear sync already spends most of it — it died at
    // product 20 against that cap once — so folding a fetch plus a batch per
    // 2000 channel rows into the same run would truncate both jobs.
    if (controller.cron === EIBI_SYNC_CRON) {
      if (!env.HEARD_DB) throw new Error('[eibi-sync] missing HEARD_DB binding');
      // Three purges ride on this daily run, one or two statements each, because the
      // six-hourly branch has no subrequests to spare: the /sponsors
      // counter's 30-day window, the consent log's retention and the manual
      // reports' 12 months. Each runs first and its failure is held until the
      // sync has been attempted, so a missing table (support_payments:
      // migration 0002; consent_log: migrations/consent; reports:
      // migrations/reports) marks the run FAILED without costing the EiBi
      // rebuild or the other purges.
      //
      // SUBREQUEST COUNT of this invocation (free plan cap: 50, D1 calls
      // included): the EiBi fetch 1 + its D1 calls 4 (two insert batches and
      // two DDL calls for the A26 file, per eibiChannelSync.js) + the support
      // purge 1 + the consent purge 2 + the reports purge 2 = 10. Each DELETE
      // statement adds exactly one call (the last two purges also drop their
      // daily counter rows), so the budget of 50 is not at risk.
      // (eibiChannelSync.js records the pessimistic reading in which every
      // statement of a batch counts; that would break the sync with or
      // without this purge.)
      const purgeErrors: string[] = [];
      try {
        const purged = await purgeOldSupportPayments({ db: env.HEARD_DB, now: Date.now() });
        console.log(`[support-purge] deleted=${purged}`);
      } catch (err) {
        purgeErrors.push(String(err));
      }
      // Its own database (CONSENT_DB), so a missing binding is a failure to
      // report, not a reason to skip: the log must not outgrow its retention.
      try {
        if (!env.CONSENT_DB) throw new Error('[consent-purge] missing CONSENT_DB binding');
        const purged = await purgeConsentLog({ db: env.CONSENT_DB, now: Date.now() });
        console.log(`[consent-purge] deleted=${purged}`);
      } catch (err) {
        purgeErrors.push(String(err));
      }
      // Same for the reports (REPORTS_DB): rows older than 12 months.
      try {
        if (!env.REPORTS_DB) throw new Error('[reports-purge] missing REPORTS_DB binding');
        const purged = await purgeReports({ db: env.REPORTS_DB, now: Date.now() });
        console.log(`[reports-purge] deleted=${purged}`);
      } catch (err) {
        purgeErrors.push(String(err));
      }
      const r = await syncEibiChannels({ db: env.HEARD_DB, origin: SITE_URL });
      console.log(`[eibi-sync] rows=${r.rows} batches=${r.batches}`);
      if (purgeErrors.length) throw new Error(purgeErrors.join(' | '));
      return;
    }

    // An unknown expression means wrangler.jsonc and this file have drifted, and
    // the effect of that is invisible from the outside: the EiBi branch would
    // stop firing while its trigger quietly ran the gear sync a second time, so
    // the allowlist would go stale — then wrong — with every run still green.
    if (controller.cron !== GEAR_SYNC_CRON) {
      throw new Error(`[cron] unrecognised schedule ${controller.cron}`);
    }

    // Two jobs share this invocation and nothing else. Each runs in its own
    // guarded block so neither can stop the other from being ATTEMPTED, and
    // every failure is collected and rethrown at the end — throw-don't-swallow
    // applied per job rather than to whichever job happens to run first. A
    // rejected scheduled() promise still marks the whole invocation FAILED.
    //
    // Order still matters, for one reason only: the AliExpress credential checks
    // throw, so a purge sequenced after them would be skipped entirely whenever
    // a secret is rotated or lost — silently disabling 30-day retention along
    // with the price refresh, while `heard` grew without bound (the route's
    // RETENTION_MS is a read filter, not a delete). So the purge goes first. What
    // the guarded blocks add is the other direction: a purge that THROWS no
    // longer takes the gear sync down with it for that 6 h window.
    const failures: string[] = [];

    if (env.HEARD_DB) {
      try {
        const purged = await purgeOldHeard({ db: env.HEARD_DB, now: Date.now() });
        console.log(`[heard-purge] deleted=${purged}`);
      } catch (err) {
        console.error(`[heard-purge] ${err}`);
        failures.push(String(err));
      }
    }

    try {
      const creds = {
        appKey: env.ALIEXPRESS_APP_KEY,
        appSecret: env.ALIEXPRESS_APP_SECRET,
        trackingId: env.ALIEXPRESS_TRACKING_ID,
      };
      if (!creds.appKey || !creds.appSecret) {
        throw new Error('[gear-sync] missing ALIEXPRESS_APP_KEY / ALIEXPRESS_APP_SECRET');
      }
      if (!env.GEAR_SNAPSHOT) {
        throw new Error('[gear-sync] missing GEAR_SNAPSHOT KV binding');
      }

      const r = await syncGearSnapshot({ products: GEAR_PRODUCTS, creds, kv: env.GEAR_SNAPSHOT });
      const why = r.items.find((item) => !item.ok)?.error;
      console.log(`[gear-sync] cron=${controller.cron} ok=${r.ok} failed=${r.failed}${why ? ` error=${String(why).slice(0, 120)}` : ''}`);
      // A run that reached the API but saved nothing (total failure — the
      // snapshot was deliberately left untouched) should surface as a failed
      // invocation.
      if (r.ok === 0) {
        throw new Error(`[gear-sync] all ${r.failed} product(s) failed to sync`);
      }
    } catch (err) {
      console.error(`[gear-sync] ${err}`);
      failures.push(String(err));
    }

    if (failures.length) throw new Error(failures.join(' | '));
  },
};

export default handler;
