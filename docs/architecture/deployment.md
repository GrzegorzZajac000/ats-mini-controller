# Deployment

The original site runs on Cloudflare Workers through `@opennextjs/cloudflare`. Pushing to `main` deploys it (Cloudflare Workers Builds, configured in the dashboard). Nothing here is needed to develop locally.

```bash
yarn preview    # build the Worker and run it locally in workerd
yarn deploy     # build and deploy (needs `wrangler login`)
```

`yarn deploy` runs `scripts/check-deploy-config.mjs` first. After a deploy, `bash scripts/verify-deploy.sh` checks caches, the bridge route and more against the live site.

## Bumping the stack

`@opennextjs/cloudflare` has peer ranges on both `next` and `wrangler`. Bump the three in the same change. Before a Next minor bump, run `yarn preview` and request an uncached API route: a version mismatch can make every uncached request fail while cached pages still answer, and no test catches that.

## What the Worker does besides rendering

`worker.ts` wraps OpenNext's handler:

- **Probe guard** (`src/functions/probeGuard.js`): scanner paths (`.php`, `.env`, `wp-*`…) get a bare 404 before the app starts.
- **Bridge route**: `/api/bridge/*` goes to the Durable Object.
- **Firmware file route**: `/api/firmware-file/<tag>/<name>`.
- **Edge caches**: page HTML (`src/functions/edgePageCache.js`, keyed by deploy version) and a few API routes (`src/functions/edgeApiCache.js`) are answered from the Cache API before OpenNext starts. This is what keeps the Worker inside the free plan's CPU time.
- **Cron**: every six hours the gear price sync and the feed's retention purge; nightly the station-name table rebuild and the purges of the consent log, reports and payment rows.

The incremental cache is populated by the adapter's `deploy` / `preview` / `upload`, not by `build`. After changing build or deploy configuration, check that a guide page answers with `x-opennext-cache: HIT`.

`initOpenNextCloudflareForDev()` runs only under `next dev`. Plain `yarn start` has no Cloudflare bindings: routes that need one answer 503.

## State outside the repository

A deployment needs these, and most fail silently when missing.

| Thing | Where | Without it |
| --- | --- | --- |
| D1 database for the feed (`HEARD_DB`) | create it, put its id in `wrangler.jsonc`, apply `migrations/0001_heard.sql` and `0002_support_payments.sql` by hand (`wrangler d1 execute … --remote` and `--local`) | `/api/heard` and `/api/sponsors` answer 503 |
| D1 databases for the consent log and reports (`CONSENT_DB`, `REPORTS_DB`) | same, with `migrations/consent/` and `migrations/reports/` | `/api/consent`, `/api/report` answer 503; the nightly cron is marked failed |
| KV namespace for gear prices (`GEAR_SNAPSHOT`) | `wrangler.jsonc` | gear pages fall back to plain links |
| Cron triggers | `wrangler.jsonc` | prices freeze, old rows are never purged, station names stay empty |
| Durable Object `BridgeRoom` | created by the first `wrangler deploy` that carries the migration | "Share radio" cannot start |
| Secrets (`wrangler secret put`) | AliExpress API credentials, the payment webhook's signing secret, TURN key id and token | the matching route answers 503; without TURN, guests behind strict NATs cannot connect |
| `NEXT_PUBLIC_GA_ID` | a **build-time** variable | no consent banner and no analytics; everything else works |
| A rate-limiting rule on the POST routes | Cloudflare dashboard | see below |

The ids in the repository's `wrangler.jsonc` belong to the original deployment. Replace them with your own.

## Limits on the write routes

The app stores no client address and has no accounts, so it cannot count requests per sender. Each write route therefore has a ceiling in code that holds wherever the code runs:

- `/api/heard`: hourly and daily caps inside the INSERT (`src/functions/heardStore.js`).
- `/api/consent`, `/api/report`: daily counters.
- `/api/client-error`: bounded per page by the client and by body size.
- `/api/weather`: each Worker instance starts at most 30 upstream requests a minute (`UPSTREAM_PER_MINUTE` in `src/functions/metNorway.js`); every new pair of coordinates is a request to MET Norway in the site's name.

A per-address limit belongs at the edge. If you run a public copy, add a Cloudflare rate-limiting rule covering `/api/heard`, `/api/consent`, `/api/report`, `/api/client-error` and `/api/weather`.

## Answers and request headers

`worker.ts` does two things to every request, whichever branch answers it:

- It drops `X-Forwarded-Host` and `Forwarded` first (`src/functions/forwardedHost.js`). The Worker is the first hop, so a client wrote them, and page answers are kept in a shared cache: anything built from them would be served to every later visitor. For the same reason the locale middleware writes no hreflang `Link` header (`alternateLinks: false` in `src/i18n/routing.js`). Before caching an answer that depends on a request header, check with `curl -H` against `wrangler dev` that the header does not reach the stored answer.
- It adds the security headers of `src/const/securityHeaders.js` last (HSTS, `nosniff`, referrer policy, no framing by other sites). `next.config.mjs` serves the same list under `next dev` and `next start`; static files get `nosniff` from `public/_headers`.

Relay (TURN) credentials are short-lived on purpose: one hour for the sharing browser, renewed while it shares, two hours for a guest (`src/bridge/protocol.js`). A room hands the host's credentials to whoever opens it, before any password is checked. Watch the relay's usage on your own account.

## Local secrets

`.dev.vars`, never a root `.env`. The adapter compiles every key of a root `.env` into the Worker bundle as a literal. After an adapter upgrade, `yarn opennextjs-cloudflare build && cat .open-next/cloudflare/next-env.mjs` must print three empty objects.
