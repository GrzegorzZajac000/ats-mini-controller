// AliExpress Open Platform — Affiliate API client (server-side only).
//
// Runtime-agnostic: signing uses Web Crypto (`crypto.subtle`), which exists in
// both Node 18+ and the Cloudflare Workers runtime, so the same module backs
// the `/api/aliexpress` route and the standalone test script. NEVER import this
// into a client component — it needs `app_secret`, which must stay on the server.
//
// Protocol choices: the gateway, sha256 signing, the base-string rules
// (the timestamp and `session` details are noted where they are used).

const GATEWAY = 'https://api-sg.aliexpress.com/sync';
const API_VERSION = '2.0';
const DEFAULT_TIMEOUT_MS = 10_000;

const encoder = new TextEncoder();

function toHexUpper(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out.toUpperCase();
}

/**
 * Signature base string: every param except `sign`, with null/undefined/empty
 * dropped, keys sorted by ASCII code unit, concatenated as `key+value` with no
 * separators. Dotted methods (aliexpress.affiliate.*) get NO method prepend.
 * JS's default Array.sort() is code-unit order (not locale-aware), which is the
 * ASCII ordering the gateway expects for these all-lowercase/underscore keys.
 */
export function buildBaseString(params) {
  return Object.keys(params)
    .filter((k) => k !== 'sign' && params[k] != null && params[k] !== '')
    .sort()
    .map((k) => `${k}${params[k]}`)
    .join('');
}

/** HMAC-SHA256(app_secret, baseString) → uppercase hex. app_secret is ONLY the
 *  HMAC key — it is never concatenated into the base string (that is the legacy
 *  md5 "sandwich", which we do not use). */
export async function signSha256(params, appSecret) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(appSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(buildBaseString(params)));
  return toHexUpper(signature);
}

/**
 * Call any AliExpress Open Platform method and unwrap the response envelope.
 *
 * @param {string} method e.g. 'aliexpress.affiliate.productdetail.get'
 * @param {Record<string, string|number|undefined>} businessParams method-specific params
 * @param {{ appKey: string, appSecret: string, timestamp?: string, timeoutMs?: number }} creds
 * @returns {Promise<{ ok: boolean, httpStatus: number, method: string, respCode: number|undefined, respMsg: string|undefined, result: any, error: any, raw: string }>}
 */
export async function aliexpressCall(method, businessParams, creds) {
  const { appKey, appSecret } = creds || {};
  if (!appKey || !appSecret) {
    throw new Error('AliExpress credentials missing: appKey and appSecret are required');
  }

  // Build, then strip empties BEFORE signing so the signed set == the sent set.
  const draft = {
    app_key: appKey,
    method,
    sign_method: 'sha256',
    timestamp: creds.timestamp || String(Date.now()), // epoch ms; see docs 02 for the GMT+8 fallback
    format: 'json',
    v: API_VERSION,
    ...businessParams,
  };
  const params = Object.fromEntries(
    Object.entries(draft).filter(([, v]) => v != null && v !== '')
  );
  params.sign = await signSha256(params, appSecret);

  const url = `${GATEWAY}?${new URLSearchParams(params).toString()}`;
  const res = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(creds.timeoutMs || DEFAULT_TIMEOUT_MS),
  });
  const raw = await res.text();

  let json = null;
  try { json = JSON.parse(raw); } catch { /* gateway returned non-JSON */ }

  // Success envelope: `<method_with_underscores>_response.resp_result`.
  // Error envelope: `error_response` with code/msg/sub_code/sub_msg.
  const envelopeKey = `${method.replace(/\./g, '_')}_response`;
  const envelope = json?.[envelopeKey] ?? json;
  const respResult = envelope?.resp_result ?? envelope;
  const respCode = respResult?.resp_code;
  const error = json?.error_response ?? (respCode != null && respCode !== 200 ? respResult : null);

  return {
    ok: res.ok && respCode === 200,
    httpStatus: res.status,
    method,
    respCode,
    respMsg: respResult?.resp_msg,
    result: respResult?.result ?? null,
    error,
    raw,
  };
}

// ---- High-level wrappers for the methods this project actually uses ----

/** Signature/permission smoke test — needs no business params, no tracking_id. */
export function getCategories(creds) {
  return aliexpressCall('aliexpress.affiliate.category.get', {}, creds);
}

/**
 * Keyword search across the affiliate catalogue (Standard API for Publishers).
 * @param {string} keywords
 */
export function queryProducts(keywords, creds, opts = {}) {
  return aliexpressCall('aliexpress.affiliate.product.query', {
    keywords,
    target_currency: opts.currency || 'USD', // always USD (PLN isn't supported by the API)
    target_language: opts.language || 'EN',
    ship_to_country: opts.shipTo || 'PL',
    tracking_id: opts.trackingId,
    page_size: opts.pageSize || 20,
    page_no: opts.pageNo || 1,
    sort: opts.sort,
    fields: opts.fields,
  }, creds);
}

/**
 * Full detail (price, images, rating, commission) for one or more product ids.
 * @param {string|string[]} productIds
 */
export function getProductDetail(productIds, creds, opts = {}) {
  return aliexpressCall('aliexpress.affiliate.productdetail.get', {
    product_ids: Array.isArray(productIds) ? productIds.join(',') : productIds,
    target_currency: opts.currency || 'USD', // always USD
    target_language: opts.language || 'EN',
    country: opts.shipTo || 'PL', // productdetail.get uses `country`, not `ship_to_country`
    tracking_id: opts.trackingId,
    fields: opts.fields,
  }, creds);
}

/**
 * Turn product/store/page URLs into tracked affiliate links.
 * @param {string|string[]} urls AliExpress URLs (comma-joined for batch)
 */
export function generateAffiliateLink(urls, creds, opts = {}) {
  return aliexpressCall('aliexpress.affiliate.link.generate', {
    promotion_link_type: opts.linkType ?? 0, // 0 = normal affiliate link
    source_values: Array.isArray(urls) ? urls.join(',') : urls,
    tracking_id: opts.trackingId,
  }, creds);
}
