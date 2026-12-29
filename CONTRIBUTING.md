# Contributing

Thank you for wanting to help. This file says how to get the app running, where the usual kinds of contribution go, and which rules a change has to meet. The code itself is described in [docs/architecture/](docs/architecture/README.md).

Questions and ideas: open an issue. Security problems: [SECURITY.md](SECURITY.md).

## Set up

```bash
nvm use                      # Node from .nvmrc (26.x)
npm install --global corepack && corepack enable
yarn install
yarn dev                     # http://localhost:3000
```

- **Use Yarn 4 through Corepack.** `yarn --version` must print 4.x. Never run `npm install` in this repository: it rewrites `yarn.lock` and Yarn 4 then refuses to run (`git checkout yarn.lock && rm package-lock.json && rm -rf node_modules && yarn install` repairs it).
- **No account or secret is needed.** Without Cloudflare bindings the routes that use a database or a key answer 503 and their pages show an empty state. If you do need secrets locally, they go in `.dev.vars`, never in a root `.env` (the build would compile a root `.env` into the Worker).
- `yarn install` patches four files of Next's dev runtime (`scripts/patch-next-dev-runtime.mjs`) so a long `yarn dev` session does not crash. It only warns if it cannot.

## You do not need a radio

- **Demo.** "Try it without a radio" on the start page runs a simulated ATS Mini (`src/demo/`) through the real connection code: tuning, memory, scanner, screenshots.
- **Fake ATS Mini** (`e2e/support/fakeRadio.mjs`): stands behind `navigator.serial` and `navigator.bluetooth` in the Playwright suite, in many firmware variants and failure modes.
- **Fake RTL-SDR stick** (`e2e/support/fakeRtlsdr.mjs`): stands behind `navigator.usb`, answers the chip's and the tuner's registers and produces IQ with carriers where you ask for them.
- **IQ files.** In RTL-SDR mode "Open an IQ file" plays a recording as if it were a receiver.

A change that touches the wire protocol or the hardware path should still be tried on a real device before it is merged. If you have none, say so in the pull request and someone who does will try it.

## Checks

```bash
yarn lint
yarn test            # test:node (seven plain-Node suites) + test:unit (Vitest, jsdom)
yarn build
yarn e2e:build && yarn e2e      # Playwright; once per machine: yarn playwright install chromium
yarn gate            # all of it plus size and Worker checks; logs in .gate/
```

CI runs lint, the data checks, both test sets, the build and the Worker build on every pull request. It does not run the end-to-end suite or the timing tests; run those yourself for changes they cover.

Things to know:

- **Timing tests.** Tests that measure CPU cost (`tests/unit/helpers/decoderBudget.js`) compare against a baseline measured in the same run, but they still need a quiet machine. If one fails while the rest of the suite is running, run its file alone before you look for a cause. `CPU_BUDGETS=skip yarn test:unit` leaves them out.
- **One unit test reads the build** (`tests/unit/staticRedirects.test.js`) and is skipped until `yarn build` has run.
- **Some suites read source files as text** and match them (pins on the firmware installer, the API routes, licence headers). When such a pin fails on your change, read what it guards before you edit it.
- **End-to-end.** `yarn e2e:build` builds into `.next-e2e` with test switches on. The suite fails on any console error and on any request it did not expect. A few specs are marked as expected failures (`test.fail`) on purpose.
- **Sizes are part of the contract.** The initial JavaScript and CSS of each page, and the size of the Worker (`worker-size-budget.json`, free-plan limit 3 MiB gzip), are watched. `docs/architecture/bundle-size.md` explains the traps; `yarn gate` prints the numbers.

## What a change needs

- **Tests.** New behaviour comes with a test; a bug fix comes with a test that fails without the fix.
- **All four languages.** Interface text lives in `src/i18n/messages/{en,pl,de,it}/`, one JSON file per namespace. Add or change a key in all four; `node scripts/test-messages.mjs` checks that they match. `yarn dev` and `yarn build` regenerate the aggregated files. Address the user informally in every language (German "du"). See `docs/architecture/i18n.md`, in particular where text may and may not go.
- **Accessibility.** WCAG 2.2 AA is a requirement: everything works from the keyboard, focus is visible and never lost to `<body>`, controls have names, text has contrast, nothing depends on colour alone, moving content can be paused. Prefer `aria-disabled` with a stated reason over a native `disabled` that drops focus.
- **Style.** JavaScript with JSX, no TypeScript. `@/` means `src/`. SCSS modules with design tokens (`src/styles/tokens.css`); no colour literals in `src/ui`, `src/shell`, `src/features`. Follow the file you are in. No drive-by reformatting: keep a pull request to its subject.
- **Small pull requests.** One subject each. Say what you checked and paste the result lines.

## Where things go

| You want to | Look at |
| --- | --- |
| Translate or fix interface text | `src/i18n/messages/<locale>/`, `docs/architecture/i18n.md` |
| Add a language | `src/i18n/routing.js`, a new message folder; open an issue first |
| Support a firmware fork or a new firmware version | `src/devices/` (profiles and capabilities), `src/const/firmware.js` (version gates), `scripts/test-devices.mjs` |
| Change how the app talks to the radio | `src/services/` (ConnectionService, transports, WireDecoder), `docs/architecture/connection.md` |
| Support another SDR receiver | a driver in `src/sdr/sources/` (catalog entry, `IqSource` subclass, contract test), `docs/architecture/sdr.md` |
| Add a decoder | `src/sdr/decoders/` (registry entry, `process(block, rateHz, atMs)`), `docs/architecture/sdr.md` |
| Write or correct a guide | `src/content/en/guide.js` and the translations beside it; bump `src/content/guideUpdated.js`, run `node scripts/generate-search-index.mjs` |
| Fix a layout or a component | `src/ui/` (primitives), `src/shell/`, `src/features/`, `docs/architecture/overview.md` |
| Work on the remote bridge | `src/bridge/`, `docs/architecture/bridge.md` |

## Code from elsewhere

The app is licensed under the AGPL-3.0-or-later, and some rules are stricter than the licence asks, to keep the provenance of every file clear.

- **Say where code comes from.** If any part of your change is taken or translated from another project, name the project, the commit and the licence in the pull request.
- **Accepted for code brought into the repository:** MIT, BSD-2/3-Clause, Apache-2.0, ISC, zlib, The Unlicense, CC0 (MPL-2.0 only as an unmodified dependency).
- **Not accepted, also not as a "port" or a translation:** code under GPL, LGPL or AGPL from other projects, and anything without a licence. For radio work this means: do not copy from, and do not write with one eye on, librtlsdr, rtl-sdr-blog, the Linux kernel tuner drivers, rtl_433, multimon-ng, dump1090, SDRTrunk, DSD, OP25 and similar. Take the facts from public standards and datasheets and write the code here.
- **A file derived from a permissive project** keeps the upstream copyright line and licence notice at its top, followed by "Modified by <you> for ATS Mini Controller (<year>): <what changed>", and gets an entry in `public/third-party-licenses.txt`. `tests/unit/sdrLicence.test.js` checks the headers.
- **Protocol parsers** are written here from the published standard; no third-party parser packages.
- **Decoders never break encryption and carry no voice codec.** Encrypted traffic is flagged, not decoded.
- **Data** (station lists, airports, maps) needs a licence that allows redistribution, and a credit.

## Sign-off

Contributions are accepted under the project's licence (AGPL-3.0-or-later). Sign your commits to certify the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or have the right to submit it.

```bash
git commit -s -m "Scanner: keep the marker on the tuned channel"
```

Commit messages: one short line saying what changes for the user or the developer, in English.

## Privacy rules for code

- Nothing is sent anywhere automatically without the visitor's consent to analytics. The only exceptions are a "Send report" the visitor presses and the record of their own consent choice. Do not add telemetry, error beacons or third-party requests outside that.
- Analytics events go through `src/analytics/track.js` and its allowlist only, with fixed words as values: never free text, serial numbers, locations or addresses.
- The app stores no client addresses and has no accounts.
- If a change alters what is stored or sent, the privacy policy has to change with it; say so in the pull request.
