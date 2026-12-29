// Tests the cron→KV cache layer end-to-end against the live API, using an
// in-memory KV mock and the real curated catalogue (src/content/gear.js).
//
// Run:  node --env-file=.dev.vars scripts/test-aliexpress-sync.mjs
//
// Node has no Cloudflare subrequest limit, so this is also the escape hatch for
// filling production KV when a Worker-side sync cannot finish the catalogue:
//
//   # 1. pull the live snapshot so per-product failures carry forward
//   npx wrangler kv key get gear:snapshot --remote \
//     --namespace-id 77d2e421480b4815ad9bcf07d29b9465 > /tmp/prev.json
//   # 2. sync locally and dump the exact KV value
//   node --env-file=.dev.vars scripts/test-aliexpress-sync.mjs --seed /tmp/prev.json --out /tmp/snapshot.json
//   # 3. push it back
//   npx wrangler kv key put gear:snapshot --path /tmp/snapshot.json --remote \
//     --namespace-id 77d2e421480b4815ad9bcf07d29b9465

import { writeFileSync, readFileSync } from 'node:fs';
import { syncGearSnapshot, readAllGearSnapshots, SNAPSHOT_KEY } from '../src/functions/aliexpressSync.js';
import { GEAR_PRODUCTS } from '../src/content/gear.js';

const APP_KEY = process.env.ALIEXPRESS_APP_KEY;
const APP_SECRET = process.env.ALIEXPRESS_APP_SECRET;
const TRACKING_ID = process.env.ALIEXPRESS_TRACKING_ID;

if (!APP_KEY || !APP_SECRET) {
  console.error('Missing creds. Run: node --env-file=.dev.vars scripts/test-aliexpress-sync.mjs');
  process.exit(1);
}

/** Read `--flag value` from argv; returns null when the flag is absent. */
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

const outPath = argValue('--out');
const seedPath = argValue('--seed');

// Minimal Cloudflare KV stand-in (get/put over a Map).
function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

async function main() {
  console.log(`Curated products: ${GEAR_PRODUCTS.length}`);
  GEAR_PRODUCTS.forEach((p) => console.log(`  • ${p.slug} | ${p.productId} | ${p.label}`));

  const kv = makeKv();
  const creds = { appKey: APP_KEY, appSecret: APP_SECRET, trackingId: TRACKING_ID };

  // Seed the mock with a previously-exported snapshot so the carry-forward path
  // behaves exactly as it does in the Worker (a product that fails here keeps
  // its last good price + affiliate link instead of vanishing).
  if (seedPath) {
    const seed = readFileSync(seedPath, 'utf8').trim();
    JSON.parse(seed); // fail loudly on a truncated/HTML wrangler output
    await kv.put(SNAPSHOT_KEY, seed);
    console.log(`\n[seed] loaded ${seedPath} (${seed.length} bytes) into ${SNAPSHOT_KEY}`);
  }

  console.log('\n[sync] running syncGearSnapshot…');
  const report = await syncGearSnapshot({ products: GEAR_PRODUCTS, creds, kv });
  console.log(`  ok=${report.ok} failed=${report.failed}`);
  report.items.forEach((i) =>
    console.log(`    ${i.ok ? 'OK  ' : 'FAIL'} ${i.productId} ${i.ok ? `price=${i.price} link=${i.hasLink} eligible=${i.eligible}` : i.error}`)
  );

  console.log(`\n[kv] keys written: ${kv.store.size}`);
  for (const k of kv.store.keys()) console.log(`    ${k}`);

  console.log('\n[read] readAllGearSnapshots (what /api/aliexpress?action=gear returns):');
  const snapshot = await readAllGearSnapshots(kv);
  console.log(`  updatedAt=${snapshot.updatedAt}  products=${snapshot.products.length}`);
  snapshot.products.forEach((p) =>
    console.log(`    • ${p.productId} | ${(p.title || '').slice(0, 50)} | ${p.price} ${p.currency || ''} | img=${p.image ? 'yes' : 'no'} | link=${p.affiliateLink ? 'yes' : 'no'}`)
  );

  console.log('\n[sample record]');
  console.log(JSON.stringify(snapshot.products[0], null, 2)?.slice(0, 900));

  // Dump the raw KV value (not a re-serialization) so what lands in production
  // is byte-identical to what the Worker would have written.
  if (outPath) {
    const value = await kv.get(SNAPSHOT_KEY);
    if (!value) {
      // report.ok === 0 leaves the snapshot untouched — writing an empty file
      // here and pushing it would blank the catalogue.
      console.error(`\n[out] nothing to write: sync stored no snapshot (ok=${report.ok}). File NOT written.`);
      process.exit(1);
    }
    writeFileSync(outPath, value);
    console.log(`\n[out] wrote ${outPath} (${value.length} bytes, ${snapshot.products.length} products)`);
    console.log('      push it with:');
    console.log(`      npx wrangler kv key put ${SNAPSHOT_KEY} --path ${outPath} --remote --namespace-id 77d2e421480b4815ad9bcf07d29b9465`);
  }

  console.log('\nDone.');
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
