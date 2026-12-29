# Testing

## The suites

| Command | What runs |
| --- | --- |
| `yarn test:node` | Seven plain-Node suites in `scripts/` (no test runner): logbook and feed logic, the ATS decoders, device profiles, messages, firmware archive handling, the flasher, integrations and legal copy |
| `yarn test:unit` | Vitest with jsdom: `src/**/*.test.js`, `tests/unit/`, `tests/contract/` |
| `yarn e2e` | Playwright against the build in `.next-e2e` (`yarn e2e:build` first) |
| `yarn e2e:device` | A few specs against a **real** radio: `E2E_DEVICE=/dev/cu.usbmodemXXXX yarn e2e:device` |
| `yarn gate` | All of the above plus size and Worker checks (`scripts/gate.sh`) |

`yarn lint` and `yarn build` are not enough for dependency or build-config changes: `yarn build` never runs the OpenNext adapter, where Cloudflare-specific failures show. `node scripts/check-worker-size.mjs` does.

## Fakes

- **Fake ATS Mini** (`e2e/support/fakeRadio.mjs`): behind `navigator.serial` and `navigator.bluetooth`. Scenarios for several firmware versions and forks, a silent radio, a wrong baud rate, a cancelled chooser, a port that will not open. `tests/contract/fakeRadio.test.js` runs it through the real ConnectionService so it cannot drift from the app unnoticed.
- **Fake RTL-SDR stick** (`e2e/support/fakeRtlsdr.mjs`): behind `navigator.usb`. Answers the chip's requests and the tuner's registers, enforces the hardware's limits (512-byte bulk reads, 16-byte I2C reads) and generates IQ in real time from the programmed registers. Scenarios include lost sticks, slow USB, overload, and signals for each decoder.
- **Demo radio** (`src/demo/demoRadio.js`): pinned to the fake ATS Mini byte for byte.
- **Device context doubles** (`tests/utils/contexts.js`), pinned to the real providers.

The fakes model the device, not the app. A misreading shared by a driver and its fake passes both, which is why hardware-path changes still want a real device.

## Playwright fixtures

`e2e/support/test.mjs`: a console guard (any console error fails the test), a network guard (an unmocked `/api/*` or external request fails it), API mocks, seeded storage (welcome seen, analytics refused), `radio`, and opt-in `rtlsdr`.

- Tuning specs wait for the first status frame.
- Chromium keeps only the last `--disable-features` switch: pass one merged list (`e2e/support/chromiumFeatures.mjs`).
- Layout checks compare with `page.viewportSize().width`, and measure the visible part of each element, because the body clips overflow.
- Parallel lanes need their own `--output` directory.
- Projects: `desktop-dark` and others for the main suite, `sdr-tablet`, `sdr-mobile`, `bridge`, `bridge-light`, `device`.

## What tests here can and cannot see

- **Source-shape pins.** Several suites read a source file as text and match it, where the behaviour cannot be exercised without a Worker or a real device. They prove presence, not behaviour. Match a comment-stripped copy of the source, or a pin will pass on prose that describes a deleted line.
- **Import-graph pins** walk imports from pages and layouts and fail when lazy code becomes reachable from the initial load.
- **Render counts.** React 19's `<Profiler>` does not report updates that reach a subtree only through a context above it. A render-count test needs a positive control, and context-driven updates are counted through a mocked hook.
- **jsdom limits.** It ignores `inert` on `focus()`, lands `history.back()` two tasks later, and has no layout: focus and fit bugs show only in the end-to-end suite.
- **Timing tests** (CPU budgets) need a quiet machine; see CONTRIBUTING.md.
- **Standards.** When a parser is written from a PDF standard, check tables on a rendered page rather than on extracted text (extraction shifts columns), and pin each message type with a hand-typed vector. A generator written from the same reading as the parser only proves they agree with each other.

## Writing a test

- Assert the property, not a number you worked out in your head.
- A bug fix comes with a test that fails without the fix. Break the fix once and watch the test go red.
- Do not bend a test to match the output you happen to get.
