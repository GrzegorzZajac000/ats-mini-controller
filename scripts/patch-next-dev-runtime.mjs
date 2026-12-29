// Guards `next dev` against vercel/next.js#96140: React's dev-only RSC
// "async debug info" instrumentation (compiled into Next's vendored
// app-page*.runtime.dev.js bundles) registers an async_hooks hook whose
// `init` stores every async resource in a Map and prunes it only from the
// GC-driven `destroy` hook. Under sustained dev traffic (Turbopack's HMR
// async iterators are a steady source) the map outgrows V8's hard Map limit
// of 2^24 entries and `Map.set` throws "RangeError: Map maximum size
// exceeded" inside the hook, killing the dev server. No released Next or
// React version fixes this (verified through 16.3.x/canary, 2026-08), and
// there is no env-var kill switch — the hook installs unconditionally.
//
// This inserts an early return into that `init` once the map holds 200k
// entries. Past the cap, new async resources simply get no debug info (the
// surrounding React code already tolerates absent entries — resources
// created before the hook enables have none either), and `destroy` keeps
// pruning the map back below the cap, so debug info comes back as GC runs.
//
// Run from `postinstall`, so it survives every install. Deliberately a
// best-effort no-op — NOT a hard failure — when the anchor is missing:
// the *.dev.js bundles are used only by `next dev`, production builds (and
// the Cloudflare Workers deploy) never load them, so a future Next version
// changing the code must not break `yarn install` anywhere. It warns
// instead; if the warning appears after a Next upgrade, check the issue and
// either update ANCHOR or delete this script. Idempotent: a file already
// carrying the guard is skipped.
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'node_modules', 'next', 'dist', 'compiled', 'next-server');

const FILES = [
  'app-page.runtime.dev.js',
  'app-page-turbo.runtime.dev.js',
  'app-page-experimental.runtime.dev.js',
  'app-page-turbo-experimental.runtime.dev.js',
];

const ANCHOR = 'createHook({init:function(asyncId,type,triggerAsyncId,resource){';
const GUARD = 'if(pendingOperations.size>2e5)return;';

for (const name of FILES) {
  // The whole per-file body is best-effort: an unreadable or read-only
  // node_modules (container layers, CI caches with foreign ownership) must
  // degrade to a warning, not fail `yarn install` over a dev-only guard.
  try {
    const file = path.join(DIR, name);
    if (!existsSync(file)) {
      console.warn(`patch-next-dev-runtime: ${name} not found — skipped`);
      continue;
    }
    const src = readFileSync(file, 'utf8');
    if (src.includes(GUARD)) continue; // already patched
    const patched = src.replace(ANCHOR, ANCHOR + GUARD);
    if (patched === src) {
      console.warn(
        `patch-next-dev-runtime: anchor not found in ${name} — Next changed; ` +
          'the dev-only Map-overflow guard (vercel/next.js#96140) was NOT applied.'
      );
      continue;
    }
    // Unlink first so the write can never travel through a hardlink into a
    // shared package store (this repo pins nodeLinker: node-modules in copy
    // mode, where this is a no-op — the unlink is insurance against a
    // future nmMode/linker change corrupting `next` machine-wide).
    unlinkSync(file);
    writeFileSync(file, patched);
    console.log(`patch-next-dev-runtime: guarded ${name}`);
  } catch (err) {
    console.warn(`patch-next-dev-runtime: ${name}: ${err.message} — skipped (guard not applied)`);
  }
}
