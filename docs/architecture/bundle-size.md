# Bundle size and lazy loading

The app has budgets, and most of this file is about ways they were broken without anyone adding much code.

- **Worker:** 3072 KiB gzip is Cloudflare's free-plan limit; `worker-size-budget.json` holds the baseline and `node scripts/check-worker-size.mjs` fails outside ±5 %.
- **Pages:** the initial JavaScript, HTML and CSS of a page are compared with the main branch (`GATE_BASELINE=… yarn gate` prints both). A change that is not supposed to touch the start page should not move its numbers.
- **Decoders UI chunk:** at most 18 944 B gzip.

## The rule for every lazy entry

Exactly **one** inline `dynamic(() => import('./X'), { ssr: false })` per lazy module. No named loader function, no prefetch, no second `import()` site of the same module. Otherwise Turbopack emits a server-side loader and the client code lands in the Worker.

What must stay lazy and out of the Worker: the RTL-SDR engine and interface, the bridge's crypto, esptool-js, the decoder and scanner dialogs, the search palette. Import-graph tests guard each (`tests/unit/sdrLazyService.test.js`, `sdrDriverBoundary.test.js`, `bridge/hostPins.test.js`, `bridge/workerGraph.test.js`, `remoteGuestPage.test.js`), and `scripts/check-bridge-chunks.mjs` checks what the bundler really emitted.

## Shared-chunk traps

Turbopack decides which modules share a chunk from who imports them. A lazy feature that imports a module the initial load also uses changes that membership, and the bundler re-partitions the shared chunks of **every page**. Known forms:

1. **A lazy module imports an initial-load module.** Known offenders are listed as `FORBIDDEN` in `tests/unit/sdrInitialChunkImports.test.js` (for example `@/i18n/navigation`, `@/hooks/useSpotsFeed`). Where SDR code needs such a thing there is a twin without the heavy import (`@/ui/ListRow/ListRowButton`, `useSdrSpotsFeed`), or the host passes it in as a prop.
2. **A new layout-level lazy group needs a controller-only module.** Load it through one cached `import()` instead of a static import.
3. **Removing an import** from lazily loaded code can re-split chunks just as adding one can.
4. **CSS follows the same rules.** A lazy entry that the initial load mounts must not import a dialog or its styles; a component's own SCSS module can re-split the shared CSS. Do not add rules for a lazy feature to an SCSS file the initial load uses.
5. **Do not import `@/ui/MenuButton` or `@/ui/Segmented` into decoder views** (their CSS reached every page), and a lazy view must not import a module that only another lazy chunk has: pass it as a prop.

Before you import anything from outside a lazy feature's own folders into it: check whether a file of that feature already imports it. If not, measure the start page before and after.

## Other facts

- `src/ui/` has no barrel file on purpose: one would pull every primitive's CSS into every route.
- `next.config.mjs` must always define `NEXT_PUBLIC_SDR_DECODER_PROBE` and `NEXT_PUBLIC_UI_GALLERY` (as `'1'` or `''`). Turbopack removes `process.env.X === '1'` branches only when X is defined.
- A root `.env` is compiled into the Worker by the adapter, key by key. Local secrets go in `.dev.vars`.
- To count copies of something in the Worker, grep for ASCII-only strings: non-ASCII text is escaped in the bundle.
- Production CSS-module class names look like `hash_name`. Test helpers match a class ending in `_name`.
