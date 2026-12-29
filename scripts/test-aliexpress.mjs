// Live integration test for the AliExpress Affiliate API client.
//
// Run:  node --env-file=.dev.vars scripts/test-aliexpress.mjs
//
// It (1) discovers which sign_method + timestamp style this account accepts,
// (2) checks the production lib (src/functions/aliexpress.js) against it, then
// (3) runs a real search -> productdetail -> link.generate chain. Secrets are
// never printed. Read-only calls only.

import { createHmac, createHash } from 'node:crypto';
import { buildBaseString, getCategories } from '../src/functions/aliexpress.js';

const GATEWAY = 'https://api-sg.aliexpress.com/sync';
const APP_KEY = process.env.ALIEXPRESS_APP_KEY;
const APP_SECRET = process.env.ALIEXPRESS_APP_SECRET;
const TRACKING_ID = process.env.ALIEXPRESS_TRACKING_ID;

const mask = (s) => (s ? `${s.slice(0, 4)}***${s.slice(-2)} (len ${s.length})` : '(missing)');

if (!APP_KEY || !APP_SECRET) {
  console.error('Missing ALIEXPRESS_APP_KEY / ALIEXPRESS_APP_SECRET.');
  console.error('Run with:  node --env-file=.dev.vars scripts/test-aliexpress.mjs');
  process.exit(1);
}
console.log('AliExpress Affiliate API — live test');
console.log(`  app_key=${mask(APP_KEY)}  app_secret=${mask(APP_SECRET)}  tracking_id=${TRACKING_ID || '(none)'}\n`);

const tsFor = (style) =>
  style === 'gmt8'
    ? new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
    : String(Date.now());

/** Raw call using an explicit sign_method + timestamp style (for diagnostics). */
async function call(method, business, { signMethod, tsStyle }) {
  const draft = {
    app_key: APP_KEY, method, sign_method: signMethod,
    timestamp: tsFor(tsStyle), format: 'json', v: '2.0', ...business,
  };
  const params = Object.fromEntries(Object.entries(draft).filter(([, v]) => v != null && v !== ''));
  const base = buildBaseString(params);
  params.sign = signMethod === 'sha256'
    ? createHmac('sha256', APP_SECRET).update(base, 'utf8').digest('hex').toUpperCase()
    : createHash('md5').update(APP_SECRET + base + APP_SECRET, 'utf8').digest('hex').toUpperCase();

  const res = await fetch(`${GATEWAY}?${new URLSearchParams(params)}`, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* non-JSON */ }
  const envelope = json?.[`${method.replace(/\./g, '_')}_response`] ?? json;
  const rr = envelope?.resp_result ?? envelope;
  return {
    httpStatus: res.status,
    code: rr?.resp_code,
    msg: rr?.resp_msg,
    err: json?.error_response,
    result: rr?.result ?? null,
    raw,
  };
}

function products(result) {
  const p = result?.products?.product ?? result?.products ?? result?.product ?? [];
  return Array.isArray(p) ? p : p ? [p] : [];
}
const oneLine = (p) =>
  `    • ${p.product_id} | ${(p.product_title || '').slice(0, 60)} | ` +
  `${p.target_sale_price ?? p.sale_price ?? '?'} ${p.target_sale_price_currency ?? p.sale_price_currency ?? ''} | ` +
  `img=${p.product_main_image_url ? 'yes' : 'no'} | comm=${p.commission_rate ?? '?'}`;

async function main() {
  // ---- 1. discover a working sign/timestamp combo ----
  console.log('[1] Signature + key check via aliexpress.affiliate.category.get');
  const combos = [
    { signMethod: 'sha256', tsStyle: 'epoch', label: 'sha256 + epoch-ms' },
    { signMethod: 'sha256', tsStyle: 'gmt8', label: 'sha256 + GMT+8 string' },
    { signMethod: 'md5', tsStyle: 'epoch', label: 'md5 + epoch-ms' },
    { signMethod: 'md5', tsStyle: 'gmt8', label: 'md5 + GMT+8 string' },
  ];
  let working = null;
  for (const c of combos) {
    const r = await call('aliexpress.affiliate.category.get', {}, c);
    const ok = r.code === 200;
    const note = r.msg || r.err?.sub_msg || r.err?.msg || r.err?.code || '';
    console.log(`    ${ok ? 'OK  ' : 'FAIL'} ${c.label.padEnd(24)} http=${r.httpStatus} resp_code=${r.code ?? '-'} ${note}`);
    if (ok && !working) { working = c; }
  }
  if (!working) {
    console.log('\n  No working combo. Raw of the sha256+epoch attempt:');
    console.log('  ' + (await call('aliexpress.affiliate.category.get', {}, combos[0])).raw.slice(0, 600));
    process.exit(2);
  }
  console.log(`  => Working combo: ${working.label}`);

  // ---- 2. confirm the production lib matches ----
  console.log('\n[2] Production lib src/functions/aliexpress.js (sha256 + epoch-ms default)');
  const lib = await getCategories({ appKey: APP_KEY, appSecret: APP_SECRET });
  console.log(`    lib getCategories -> ok=${lib.ok} resp_code=${lib.respCode} ${lib.respMsg || ''}`);
  if (!lib.ok) {
    console.log(`    NOTE: lib default differs from working combo (${working.label}). The lib may need a timestamp/sign tweak — see docs 02.`);
  }

  // ---- 3. real search -> detail -> link ----
  console.log('\n[3] aliexpress.affiliate.product.query  keywords="ATS Mini"');
  let q = await call('aliexpress.affiliate.product.query',
    { keywords: 'ATS Mini', target_currency: 'USD', target_language: 'EN', ship_to_country: 'PL', tracking_id: TRACKING_ID, page_size: 5 },
    working);
  let list = products(q.result);
  console.log(`    resp_code=${q.code ?? '-'} ${q.msg || q.err?.sub_msg || ''}  products=${list.length}`);
  if (!list.length) {
    console.log('    (no "ATS Mini" hits — retrying with keywords="shortwave radio receiver")');
    q = await call('aliexpress.affiliate.product.query',
      { keywords: 'shortwave radio receiver', target_currency: 'USD', target_language: 'EN', ship_to_country: 'PL', tracking_id: TRACKING_ID, page_size: 5 },
      working);
    list = products(q.result);
    console.log(`    resp_code=${q.code ?? '-'}  products=${list.length}`);
  }
  list.slice(0, 5).forEach((p) => console.log(oneLine(p)));
  if (q.code !== 200) console.log('    raw:', q.raw.slice(0, 500));

  const sampleId = list[0]?.product_id;
  const sampleUrl = list[0]?.product_detail_url || (sampleId ? `https://www.aliexpress.com/item/${sampleId}.html` : null);

  if (sampleId) {
    console.log(`\n[4] aliexpress.affiliate.productdetail.get  product_ids=${sampleId}`);
    const d = await call('aliexpress.affiliate.productdetail.get',
      { product_ids: String(sampleId), target_currency: 'USD', target_language: 'EN', country: 'PL', tracking_id: TRACKING_ID },
      working);
    const dp = products(d.result);
    console.log(`    resp_code=${d.code ?? '-'} ${d.msg || d.err?.sub_msg || ''}  items=${dp.length}`);
    dp.slice(0, 1).forEach((p) => console.log(oneLine(p)));
    if (d.code !== 200) console.log('    raw:', d.raw.slice(0, 400));
  } else {
    console.log('\n[4] productdetail.get skipped (no product id from step 3)');
  }

  console.log('\n[5] aliexpress.affiliate.link.generate');
  if (!TRACKING_ID) {
    console.log('    SKIPPED — ALIEXPRESS_TRACKING_ID not set (required). Add it to .env to test link generation.');
  } else if (!sampleUrl) {
    console.log('    SKIPPED — no source URL from step 3.');
  } else {
    const l = await call('aliexpress.affiliate.link.generate',
      { promotion_link_type: 0, source_values: sampleUrl, tracking_id: TRACKING_ID }, working);
    console.log(`    resp_code=${l.code ?? '-'} ${l.msg || l.err?.sub_msg || ''}`);
    console.log('    source:', sampleUrl);
    console.log('    result:', JSON.stringify(l.result)?.slice(0, 400));
    if (l.code !== 200) console.log('    raw:', l.raw.slice(0, 400));
  }

  console.log('\nDone.');
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
