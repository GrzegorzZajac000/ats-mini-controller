import {
  getCategories,
  queryProducts,
  getProductDetail,
  generateAffiliateLink,
} from '@/functions/aliexpress';
import { syncGearSnapshot, readAllGearSnapshots } from '@/functions/aliexpressSync';
import { getGearKv } from '@/functions/gearKv';
import { getCloudflareContext } from '@opennextjs/cloudflare';
// The English module only: product ids are the same in both locales, and
// @/content/gear would bring the Polish texts into this route's chunks too.
import { GEAR_PRODUCTS } from '@/content/en/gear';

// Signing needs `app_secret`, so this MUST stay server-side. Dynamic because the
// response depends on query params (and on per-request credentials from env).
export const dynamic = 'force-dynamic';

// Credentials come from the Cloudflare env binding first, `process.env` second.
//
// Why not a root `.env`: the OpenNext adapter compiles EVERY key of `.env` into
// `.open-next/cloudflare/next-env.mjs` (`compileEnvFiles`, build.js:74), and
// wrangler's esbuild then inlines those literals into the uploaded Worker — so a
// local `yarn deploy`/`yarn preview` would ship the plaintext inside the bundle.
// `.dev.vars` is NOT in that build step's file list, which is why local secrets
// live there instead. It reaches `getCloudflareContext().env` under both
// `next dev` (via `initOpenNextCloudflareForDev` in next.config.mjs) and
// `yarn preview`, but never `process.env` — hence the binding-first order.
//
// In production set them as secrets: `wrangler secret put ALIEXPRESS_APP_SECRET`
// / `ALIEXPRESS_APP_KEY`. `tracking_id` is not secret and may be a plain var.
function readEnv(key) {
  try {
    const fromBinding = getCloudflareContext().env?.[key];
    if (fromBinding) return fromBinding;
  } catch {
    // No Cloudflare context (plain node, build-time) — fall through.
  }
  return process.env[key];
}

function readCreds() {
  return {
    appKey: readEnv('ALIEXPRESS_APP_KEY'),
    appSecret: readEnv('ALIEXPRESS_APP_SECRET'),
    trackingId: readEnv('ALIEXPRESS_TRACKING_ID'),
  };
}

// Constant-time secret comparison. Both inputs are hashed to fixed-length
// SHA-256 digests first, so the byte-by-byte compare below never short-circuits
// on length or content (crypto.subtle exists in Workers and Node 18+).
async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

/**
 * Gate a privileged action behind the shared sync token. Returns null when
 * authorised, or a Response to short-circuit with. The token is read ONLY from
 * the `x-sync-token` header — never the query string, which leaks into Workers
 * Logs, browser history and copied URLs.
 */
async function requireToken(request) {
  const expected = readEnv('ALIEXPRESS_SYNC_TOKEN');
  if (!expected) {
    return Response.json(
      { error: 'This action is disabled (ALIEXPRESS_SYNC_TOKEN not configured)' },
      { status: 403 }
    );
  }
  const provided = request.headers.get('x-sync-token') || '';
  if (!(await safeEqual(provided, expected))) {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }
  return null;
}

const ALIEXPRESS_URL_RE = /^https?:\/\/([a-z0-9-]+\.)*aliexpress\.com\//i;
const PRODUCT_IDS_RE = /^\d{6,}(,\d{6,})*$/;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * Thin server-side proxy over the AliExpress Affiliate API.
 *
 * PUBLIC (no auth):
 *   GET /api/aliexpress?action=gear        → cron-built KV snapshot, no live call
 *
 * PRIVILEGED (require `x-sync-token` header) — each of these makes a signed live
 * call on the owner's affiliate account, so they are NOT anonymously reachable
 * (an open `link` would let strangers mint affiliate links on our account, and
 * an open `search` would burn the daily rate limit):
 *   GET /api/aliexpress?action=health
 *   GET /api/aliexpress?action=search&q=ATS%20Mini&pageSize=5
 *   GET /api/aliexpress?action=product&ids=1005006...,1005007...
 *   GET /api/aliexpress?action=link&url=https://www.aliexpress.com/item/1005006....html
 *   GET /api/aliexpress?action=sync
 *
 * Only a fixed set of actions is exposed — this is not a generic passthrough,
 * so the credentials can never be used to call arbitrary methods.
 */
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const action = searchParams.get('action') || 'gear';

  // Public, cache-only: serve the cron-built KV snapshot (no live API call).
  if (action === 'gear') {
    const kv = getGearKv();
    if (!kv) {
      return Response.json({ error: 'KV binding GEAR_SNAPSHOT not available' }, { status: 503 });
    }
    const snapshot = await readAllGearSnapshots(kv);
    return Response.json(snapshot, {
      headers: { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600' },
    });
  }

  // Everything below hits the live API on the owner's account — gate it.
  const denied = await requireToken(request);
  if (denied) return denied;

  const creds = readCreds();
  if (!creds.appKey || !creds.appSecret) {
    return Response.json(
      { error: 'AliExpress credentials not configured (ALIEXPRESS_APP_KEY / ALIEXPRESS_APP_SECRET)' },
      { status: 500 }
    );
  }

  try {
    let res;
    switch (action) {
      case 'health':
        res = await getCategories(creds);
        break;

      case 'search': {
        const q = searchParams.get('q');
        if (!q) return Response.json({ error: 'Missing ?q=' }, { status: 400 });
        const pageSize = Math.min(Math.max(Number(searchParams.get('pageSize')) || 10, 1), 50);
        res = await queryProducts(q, creds, {
          trackingId: creds.trackingId,
          pageSize,
          currency: 'USD', // fixed (PLN unsupported; USD only)
          language: 'EN',
        });
        break;
      }

      case 'product': {
        const ids = searchParams.get('ids');
        if (!ids || !PRODUCT_IDS_RE.test(ids)) {
          return Response.json(
            { error: 'Missing or malformed ?ids= (comma-separated numeric product ids)' },
            { status: 400 }
          );
        }
        res = await getProductDetail(ids, creds, {
          trackingId: creds.trackingId,
          currency: 'USD',
          language: 'EN',
        });
        break;
      }

      case 'link': {
        const url = searchParams.get('url');
        if (!url || !ALIEXPRESS_URL_RE.test(url)) {
          return Response.json(
            { error: 'Missing or non-aliexpress.com ?url=' },
            { status: 400 }
          );
        }
        if (!creds.trackingId) {
          return Response.json(
            { error: 'ALIEXPRESS_TRACKING_ID not configured (required for link generation)' },
            { status: 500 }
          );
        }
        res = await generateAffiliateLink(url, creds, { trackingId: creds.trackingId });
        break;
      }

      case 'sync': {
        // Manual equivalent of the cron — useful for the first fill and testing.
        const kv = getGearKv();
        if (!kv) {
          return Response.json({ error: 'KV binding GEAR_SNAPSHOT not available' }, { status: 503 });
        }
        const report = await syncGearSnapshot({ products: GEAR_PRODUCTS, creds, kv });
        return Response.json(report, { headers: NO_STORE });
      }

      default:
        return Response.json({ error: `Unknown action '${action}'` }, { status: 400 });
    }

    if (!res.ok) {
      // Surface the AliExpress-side error without leaking the raw signed request.
      return Response.json(
        { error: 'AliExpress API error', respCode: res.respCode, respMsg: res.respMsg, detail: res.error },
        { status: 502 }
      );
    }

    return Response.json({ result: res.result }, { headers: NO_STORE });
  } catch (err) {
    // Observability is enabled (wrangler.jsonc), so log the failure — otherwise
    // a 500 here is invisible in the dashboard.
    console.error('[api/aliexpress] error', err);
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      return Response.json({ error: 'AliExpress upstream timeout' }, { status: 504 });
    }
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
