# Overview

ATS Mini Controller is a Next.js app (App Router, Turbopack) served from Cloudflare Workers. Almost everything interesting runs in the browser: the server renders pages, proxies a few public data sources and stores three small tables.

## Stack

- **Next.js 16, React 19.** Layout and content pages are server components; the controller is a client tree.
- **SCSS modules** with design tokens. **lucide-react** for icons.
- **next-intl**, four locales: `en`, `pl`, `de`, `it`.
- **Cloudflare Workers** through `@opennextjs/cloudflare` and `wrangler`.
- **Yarn 4** (`nodeLinker: node-modules`), pinned by `packageManager`. **Node** from `.nvmrc`; Workers Builds reads that file, so it is also production's Node.
- **Browser APIs:** Web Serial, Web Bluetooth, WebUSB, IndexedDB, getUserMedia, File System Access.
- **esptool-js** pinned at exactly `0.6.1` for the firmware installer (`scripts/test-flasher.mjs` explains why and guards the version).

Some dependencies are held back on purpose (ESLint 9, TypeScript 6, Sass 1, jsdom 31.0). The reason is next to each pin: `package.json` `resolutions` are security floors for transitive packages, and the test that breaks first names the blocker.

## Folders

```text
src/
├── app/            App Router: [locale]/layout.js, [locale]/page.js (controller), content routes, api/
├── ui/<Name>/      Primitives (Button, Dialog, Sheet, Tabs, Field, Select…). No barrel file.
├── shell/          Header, footer, status bar menus, search palette, dialogs, pre-paint script
├── features/
│   ├── controller/ The ATS Mini interface: ControllerView, DeviceSession, cards, panels, radio dock
│   ├── overlays/   Gallery, scanner, decoder, theme editor, share dialogs, toasts
│   ├── content/    Blocks and views for guides and other content pages
│   ├── sdr/        RTL-SDR interface (lazy chunks only)
│   ├── bridge/     Host side of "Share radio"
│   └── remote/     Guest page of "Share radio"
├── components/     Panel bodies hosted in cards (propagation, audio, logbook, terminal, FirmwareWizard…)
├── context/        DeviceStatusContext, DeviceControlContext
├── hooks/          useSerial, useTuning, useScreenshot, useMemorySlots, useToast…
├── services/       ConnectionService, EibiService, FlasherService, transports/
├── bridge/         Remote bridge: protocol, crypto, WebRTC helpers, server/ (Worker), host/, guest/
├── sdr/            RTL-SDR engine: sources/ (drivers), usb, device, tuner, dsp, demod, vfo, scan, decoders…
├── devices/        Device profiles and capabilities; families.js (the device switcher's table)
├── decoders/       CW / RTTY / FT8 / SSTV for the ATS Mini's audio
├── demo/           The simulated radio
├── class/          EventBus, CommandQueue
├── const/          bands, commands, config, firmware gates, site identity…
├── functions/      Pure helpers
├── content/        Guides, legal documents, gear catalogue, about
├── consent/, analytics/, reporting/   Consent store and UI, GA4 door, error and user reports
├── i18n/           Routing, request config, messages/{locale}/*.json
└── styles/         tokens.css, base.css, mixins
```

Root: `worker.ts` (Worker entry: wraps OpenNext, adds cron jobs, edge caches and the bridge's WebSocket route), `wrangler.jsonc`, `open-next.config.ts`, `migrations/` (D1 schemas, applied by hand).

## The shell

- The locale layout loads `tokens.css` and `base.css`, the fonts, JSON-LD, and **DeviceSession**: the device providers live in the layout, so the port, status, memory slots and gallery survive client navigation. Shortcuts, overlays and panels are page level.
- **Device families.** The header's switcher chooses `ats` or `rtlsdr` (`src/devices/families.js`, `src/shell/deviceFamilyStore.js`). The controller page renders the ATS interface or, for a profile with `dashboardComponent: 'sdr'`, the lazy SDR workspace.
- **Phones.** Below 640 px the Radio view is the page; Tune, Memory and Stations are bottom sheets (`MobileSheet`, the same element at every width so nothing remounts). `viewStore` keeps the open sheet in the URL hash with one history entry, so Back closes it.
- **Radio dock.** With a radio connected, content pages show a radio panel at the start edge (docked from 1280 px, a rail on tablets, a mini bar on phones).
- **Tokens.** `node scripts/generate-tokens.mjs` turns `design/tokens/*.json` into `src/styles/tokens.css`, `_type.scss` and `tokens.meta.js`. `tests/unit/redesignStyles.test.js` forbids colour literals in `src/{ui,shell,features}`.
- **CSS facts that bite:** `base.css` gives every `button` a background (a bare button needs `background: transparent`) and has a reduced-motion switch that exempts `[data-motion]`. A class that sets `display` defeats `hidden`: restate `[hidden] { display: none }`. `base.css` sets `scroll-padding-top`; do not add `scroll-margin-top` to headings.
- **Toasts** are a queue: never shorter than 6 s, paused on hover and focus, at most three.
- **Search (⌘K)** uses a generated index per locale (`scripts/generate-search-index.mjs`, committed).

## Events

`src/class/EventBus.js` is a singleton that decouples the serial layer from the interface. Common events: `command` (send a named command), `serialLog` (a parsed status frame, about twice a second), `memorySlot`, `screenshot` / `screenshotProgress` / `screenshotEnd`, `connectionChange` / `deviceLost`, `radio:tuneStarted`, `themeData`, `eibi:*`, `addLog`. Always remove listeners in the effect's clean-up.

## Performance patterns

- Status frames reach only the cards that show live values (`DeviceStatusContext`). `DeviceControlContext` callbacks stay referentially stable. The Memory and Stations sidebar must not read the status context (a test counts its renders).
- `useTuning` reads the status from a ref so its callbacks stay stable.
- Heavy dialogs load on first open; the spectrum draws through `requestAnimationFrame`.
- Hooks that fetch (propagation, weather, spots) fetch only while their panel is open.
- React runs in StrictMode in development: keep `setState` updaters pure, and in effect clean-ups read live service state, not captured props.

## API routes

All under `src/app/api/`: `eibi` (schedule proxy), `solar`, `weather` (MET Norway; the credit in the interface is a licence requirement), `dxc`, `pota`, `firmware-releases`, `firmware-file/<tag>/<name>` (only the firmware project's own release archives: never make it a general proxy), `heard` (the community feed), `sponsors`, `bmc-webhook`, `aliexpress`, `consent`, `report`, `client-error`.

- Cached routes keep **two** cache entries: the fresh one and a long-lived `…/last-good` that failure branches serve with a short `Cache-Control`. Copy both halves in a new route.
- Route handlers must not call next-intl's server API and must not import the guide or gear content: each would compile a second copy of every locale or every guide into the Worker. `tests/unit/routeHandlerMessages.test.js` guards the first.
- Secrets are read from the Cloudflare binding first, `process.env` second.
