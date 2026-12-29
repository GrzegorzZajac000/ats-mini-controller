// Cron → KV cache layer for the /gear pages.
//
// `syncGearSnapshot` fetches live price/image/affiliate-link for each curated
// product and writes a normalized snapshot to KV. The read helpers serve those
// snapshots to pages/route without hitting the AliExpress API per request
// (keeping well within rate limits).
//
// Calls are BATCHED (`BATCH_SIZE` products per API call) for a correctness
// reason, not just speed: a Worker on the Cloudflare free plan may make only 50
// subrequests per invocation, and one-call-per-product blew that ceiling at 20
// products, silently starving the tail of the catalogue (it never synced at
// all). Batched, the whole catalogue costs a handful of subrequests.
//
// Storage is ONE aggregated key (`gear:snapshot` = { updatedAt, products: [] }),
// not an index + per-product keys. That makes writes atomic (no window where a
// fresh index points at a missing record), reads a single KV lookup (the
// /gear/[slug] page needs one GET, not 1+N), and concurrent syncs safe
// (cron vs. a manual ?action=sync: last-writer-wins with a COMPLETE snapshot,
// instead of interleaved partial writes to shared keys).
//
// `kv` is injected (Cloudflare KV in the Worker, an in-memory mock in tests), so
// this whole module is runtime-agnostic and unit-testable.

// Relative (not the `@/` alias) on purpose: this module is bundled into the
// custom Cloudflare worker (worker.ts) by wrangler/esbuild, which does not know
// the jsconfig `@/` path alias. Keep sibling imports relative so the cron
// worker bundles cleanly.
import { getProductDetail, generateAffiliateLink } from './aliexpress.js';

/** KV key holding the aggregated snapshot. Exported so the local sync script can
 *  dump/seed exactly the value the Worker reads. */
export const SNAPSHOT_KEY = 'gear:snapshot';

// Products per API call. Both methods take a comma-separated batch, which is
// what keeps the whole sync inside the Cloudflare free-plan ceiling of 50
// subrequests per invocation (docs 03/04 flag the API-side maximum as
// undocumented). Verified live at 40/40 for both methods; 20 leaves headroom
// for a growing catalogue and for the possibility that the real cap truncates
// silently rather than erroring.
const BATCH_SIZE = 20;

/** Split into fixed-size batches, preserving order. */
function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// --- Response-shape extractors (defensive: the exact nesting is community-SDK
// derived; confirmed against live responses in scripts/test-aliexpress.mjs). ---
//
// NEITHER method returns results in request order — a live 3-id probe came back
// [1,3,2]. Everything below maps by key, never by index.

/** Index a productdetail.get result by product id. The API returns `product_id`
 *  as a NUMBER while the curated catalogue holds strings, so keys are coerced.
 *  A requested id absent from the map is "not in the affiliate catalogue"
 *  (current_record_count 0 / short list), which callers report as ineligible. */
export function indexProductsById(result) {
  const container = result?.products ?? result?.product ?? null;
  const list = container?.product ?? container ?? [];
  const arr = Array.isArray(list) ? list : list ? [list] : [];
  const byId = new Map();
  for (const p of arr) {
    if (p?.product_id != null) byId.set(String(p.product_id), p);
  }
  return byId;
}

/** Index a link.generate result by the `source_value` we sent — the gateway
 *  echoes each request URL back verbatim alongside its s.click link. */
export function indexLinksBySource(result) {
  const links = result?.promotion_links?.promotion_link ?? result?.promotion_links ?? [];
  const arr = Array.isArray(links) ? links : links ? [links] : [];
  const bySource = new Map();
  for (const l of arr) {
    if (l?.source_value && l?.promotion_link) bySource.set(l.source_value, l.promotion_link);
  }
  return bySource;
}

/** Reduce a raw AliExpress product (+ affiliate link) to the fields a card needs. */
export function normalizeProduct(detail, affiliateLink, product, now) {
  const smallImages = detail?.product_small_image_urls?.string ?? detail?.product_small_image_urls ?? null;
  return {
    productId: product.productId,
    slug: product.slug,
    label: product.label,
    title: detail?.product_title ?? product.label ?? null,
    price: detail?.target_sale_price ?? detail?.sale_price ?? null,
    currency: detail?.target_sale_price_currency ?? detail?.sale_price_currency ?? null,
    originalPrice: detail?.target_original_price ?? detail?.original_price ?? null,
    discount: detail?.discount ?? null,
    image: detail?.product_main_image_url ?? null,
    images: Array.isArray(smallImages) ? smallImages : null,
    rating: detail?.evaluate_rate ?? null,
    orders: detail?.lastest_volume ?? null,
    commissionRate: detail?.commission_rate ?? null,
    affiliateLink: affiliateLink ?? null,
    sourceUrl: product.sourceUrl,
    fetchedAt: now,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** AliExpress enforces a short-window QPS cap ("ApiCallLimit", ~1 s ban). */
function isRateLimited(res) {
  return res?.error?.code === 'ApiCallLimit' || /ApiCallLimit/.test(res?.raw || '');
}

/** Run a call, retrying once after a pause if we tripped the rate limit. */
async function callOnce(fn) {
  const res = await fn();
  if (!isRateLimited(res)) return res;
  await sleep(1200);
  return fn();
}

/** productdetail.get for one batch. Eligible products occasionally come back
 *  missing (200 with a short list) under API load, so the ids that did not come
 *  back are re-requested once — a genuinely ineligible item stays missing on the
 *  retry too, which is how the two cases stay distinguishable.
 *  @returns {Promise<{ok:boolean, error?:string, byId:Map<string,object>}>} */
async function getDetailsBatch(batch, creds, pauseMs) {
  const fetchIds = (products) =>
    callOnce(() =>
      getProductDetail(products.map((p) => p.productId), creds, { trackingId: creds.trackingId })
    );

  const res = await fetchIds(batch);
  if (!res.ok) {
    return {
      ok: false,
      error: `productdetail.get failed: ${res.error?.code || res.respCode || 'unknown'} ${res.error?.msg || res.respMsg || ''}`.trim(),
      byId: new Map(),
    };
  }

  const byId = indexProductsById(res.result);
  const missing = batch.filter((p) => !byId.has(p.productId));
  if (missing.length) {
    await sleep(pauseMs);
    const retry = await fetchIds(missing);
    if (retry.ok) {
      for (const [id, detail] of indexProductsById(retry.result)) byId.set(id, detail);
    }
  }
  return { ok: true, byId };
}

/** link.generate for one batch. Best-effort: a snapshot is still useful without
 *  links (cards fall back to the plain sourceUrl), and it needs a tracking_id. */
async function getLinksBatch(batch, creds) {
  if (!creds.trackingId) return new Map();
  const res = await callOnce(() =>
    generateAffiliateLink(batch.map((p) => p.sourceUrl), creds, { trackingId: creds.trackingId })
  );
  return res.ok ? indexLinksBySource(res.result) : new Map();
}

/**
 * Fetch + normalize + store a snapshot for every curated product.
 *
 * On a PARTIAL failure the previously-stored record for the failed product is
 * carried forward (so a single transient `ApiCallLimit`/timeout does not drop
 * its price + affiliate link from the catalogue — the card would otherwise fall
 * back to the plain sourceUrl and lose the commission until the next good cron).
 * The carried-forward record keeps its old `fetchedAt`, so the page's freshness
 * check still ages a persistently-failing price out to "check price" over time.
 *
 * On a TOTAL failure (report.ok === 0) the snapshot is NOT overwritten at all,
 * so a full API outage cannot blank the whole catalogue.
 *
 * Batching widens the blast radius of one bad call from a single product to a
 * whole batch — every product in a failed batch carries forward together. That
 * is a deliberate trade: `callOnce` still retries the QPS ban, carry-forward
 * still preserves the data, and the alternative (a call per product) cannot
 * finish the catalogue inside the Worker subrequest limit at all.
 *
 * @param {object} args
 * @param {Array<{productId:string,sourceUrl:string,label?:string,slug?:string}>} args.products
 * @param {{appKey:string,appSecret:string,trackingId?:string}} args.creds
 * @param {{ get:Function, put:Function }} args.kv  Cloudflare KV (or a mock)
 * @param {number} [args.now]
 * @returns {Promise<{updatedAt:number, ok:number, failed:number, items:Array}>}
 */
export async function syncGearSnapshot({ products, creds, kv, now = Date.now(), throttleMs = 500, retryPauseMs = 2000 }) {
  const report = { updatedAt: now, ok: 0, failed: 0, items: [] };

  // Previous records, for carrying forward on a per-product failure.
  const prev = await readSnapshot(kv);
  const prevById = new Map((prev?.products || []).map((p) => [p.productId, p]));

  const records = [];
  let first = true;

  /** Record a product we could not refresh, carrying its last good data forward
   *  so a transient failure doesn't drop it (and its commission link) from the
   *  catalogue. */
  const recordFailure = (product, error) => {
    report.failed++;
    const carried = prevById.get(product.productId);
    if (carried) records.push(carried);
    report.items.push({
      productId: product.productId,
      ok: false,
      carriedForward: Boolean(carried),
      error,
    });
  };

  for (const batch of chunk(products, BATCH_SIZE)) {
    if (!first) await sleep(throttleMs); // stay under the QPS cap
    first = false;

    let details;
    let links;
    try {
      // One more try for the whole batch: a single failed call used to leave
      // 20 products on their old price until the next run, six hours later.
      details = await getDetailsBatch(batch, creds, throttleMs).catch(() => null);
      if (!details?.ok) {
        await sleep(retryPauseMs);
        details = await getDetailsBatch(batch, creds, throttleMs);
      }
      await sleep(throttleMs);
      links = await getLinksBatch(batch, creds);
    } catch (err) {
      // Network/timeout: the whole batch is unusable, so every product in it
      // falls back to its carried-forward record.
      for (const product of batch) recordFailure(product, String(err?.message || err));
      continue;
    }

    if (!details.ok) {
      for (const product of batch) recordFailure(product, details.error);
      continue;
    }

    for (const product of batch) {
      // `detail` is null when the product isn't in the affiliate catalogue
      // (missing from the response even after the retry) — still stored, just
      // without a price.
      const detail = details.byId.get(product.productId) ?? null;
      const affiliateLink = links.get(product.sourceUrl) ?? null;

      const record = normalizeProduct(detail, affiliateLink, product, now);
      records.push(record);
      report.ok++;
      report.items.push({
        productId: product.productId,
        ok: true,
        eligible: Boolean(detail), // false → not in the affiliate program (no price/commission)
        hasLink: Boolean(affiliateLink),
        price: record.price,
      });
    }
  }

  // Never blank the catalogue: on a total failure keep whatever was there.
  if (report.ok === 0 && prev) return report;

  await kv.put(SNAPSHOT_KEY, JSON.stringify({ updatedAt: now, products: records }));
  return report;
}

// --- Read path (used by the /api/aliexpress?action=gear route and /gear pages) ---

async function readJson(kv, key) {
  const raw = await kv.get(key);
  if (!raw) return null;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    // A corrupted value must degrade gracefully (page falls back to sourceUrl),
    // never throw and take the whole catalogue down.
    return null;
  }
}

function readSnapshot(kv) {
  return readJson(kv, SNAPSHOT_KEY);
}

/** Read the aggregated snapshot: { updatedAt, products }. */
export async function readAllGearSnapshots(kv) {
  const snapshot = await readSnapshot(kv);
  return {
    updatedAt: snapshot?.updatedAt ?? null,
    products: Array.isArray(snapshot?.products) ? snapshot.products : [],
  };
}
