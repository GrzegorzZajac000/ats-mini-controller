# RTL-SDR mode

A second device family beside the ATS Mini: an RTL2832U stick over WebUSB, or an IQ file. Engine in `src/sdr/`, interface in `src/features/sdr/`, device profile in `src/devices/rtlsdr/`. Marked experimental in the switcher.

## Nothing SDR on the initial load or in the Worker

The layout reaches only three light files: `src/sdr/status.js`, `src/sdr/sdrStore.js` and `SdrProvider.js` (plus `src/devices/families.js`). Everything else arrives through a handful of lazy entries (the session host, the workspace, the status bar entry, the dock entry), each a single inline `dynamic(…, { ssr: false })`. `SdrService` registers itself with the store when its module runs; until then `useSdr()` reports `ready: false`. See bundle-size.md before importing shared code into SDR code.

## Words

- **Family**: the switcher's choice (`ats`, `rtlsdr`). There is one IQ family; new IQ hardware is a new driver, not a new family.
- **Driver**: one kind of IQ source: a catalog entry plus a lazy `IqSource` subclass. Today `rtlsdr` and `iqfile`.
- **Source**: the running instance.
- **Capabilities**: a frozen description of what the source can do right now (ranges, sample rates, gain, HF path, bias tee, playback…). The interface reads capabilities through `useSdrCapabilities()` and never asks "is this an RTL stick".

## Adding a driver

`src/sdr/sources/`: `catalog.js` (the `DRIVERS` table; `load()` is the only way into a driver's heavy files), `IqSource.js` (the contract: `start`, `stop`, `setFrequency`, `setSampleRate`, `setGain`, `applySetting`, events), `capabilities.js` (validated descriptor), `sourceErrors.js`, `formats.js`.

A new driver is: a catalog entry, a source class, a run of the shared contract test (`tests/contract/iqSource.contract.js`) and its own fake. Generic code must not import a driver's heavy files (`tests/unit/sdrDriverBoundary.test.js`).

## SdrService

A module singleton that owns the session.

- **Connect** is single flight; a disconnect during connect cancels quietly.
- **Loss.** A stream error while running becomes state `lost`: channels dropped, recordings finalised, the radio stopped, and a banner offers Reconnect. `reconnectLost()` finds the same stick again and never reconnects by itself. Only the spectrum is inert while lost; focus is moved to the Reconnect button, never left on `<body>`.
- **Health.** A 2 Hz poll watches failed transfers, throughput (the chip's FIFO overruns silently, so "fewer samples than the rate" is the only sign of loss) and ADC clipping. Holds exist for operations that disturb the stream on purpose.
- **Settings** are stored per stick, written to memory at once and to localStorage after a short debounce. Hardware setters go through `writeSetting`, which restores the last value the stick accepted when a write is refused.
- **Events, not one big state.** Fast-changing data has its own events (`sdrLevels` at 10 Hz, `sdrHealth`, `sdrRds`, `sdrMarks`, `sdrPlayback`…). Never route such data through `sdrSettings`: every panel listens to that one.
- **VFOs**: up to six receivers inside the captured band. One outside the capture is silent and not demodulated. A recentre never puts a VFO on the capture centre (the DC spike).

## Hardware rules learned on real sticks

- Bulk reads must be whole 512-byte packets or the endpoint halts.
- I2C reads are at most 16 bytes.
- A halted endpoint gets one `clearHalt` plus a FIFO reset and one retry; repeated stalls are treated as loss.
- `close()` drains pending transfers first.
- In Auto gain the tuner's IF stage has no loop of its own, so strong stations clip: `src/sdr/sources/rtlsdr/ifAgc.js` closes that loop in software.
- RTL-SDR Blog V4 (R828D with an upconverter) and V4L (basic support) have their own path rules in `rtlsdrPaths.js`.

The end-to-end fake (`e2e/support/fakeRtlsdr.mjs`) enforces the first two.

## Recording and files

`src/sdr/recording/`: audio and IQ, WAV / RF64 / SigMF. **Never overwrite or delete a user's file**: names are probed and numbered, and only files the app created in this session are ever removed. Our IQ captures state their centre frequency in the header.

The IQ file driver (`src/sdr/sources/file/`) plays a recording as a source at the file's own rate. A file session is recognised by `capabilities.transport === 'file'`, never by "not tunable" (a stick in basic mode is not tunable either).

## Interface rules

- One source of `phone | tablet | desktop` for SDR code: `useSdrPresentation()`.
- The settings rail and the side panel never remount when the presentation changes: they are always mounted and `hidden` when closed. A remount would cancel a running measurement and lose typed input.
- Hidden surfaces stop ticking: level, clock and poll readers go through `src/features/sdr/surfaceShown.js`.
- Unbuilt features are hidden, never shown as "coming".
- No inner sideways scroller anywhere except the spectrum's own pan. Everything fits from 320 px.
- Controls a mode ignores are hidden in the interface and skipped in the DSP, from one table (`src/sdr/vfo/modeStages.js`).
- No SDR keyboard handler runs on a content page.
- Updating lists pause while focus is inside them, or have a pause switch.

## Decoders

`src/sdr/decoders/`: `registry.js`, `DecoderHost`, `DecoderChannel`, a transport to a Worker for the heavy ones. An entry declares its tap (`fm` discriminator, `iq`, `capture`, `captureIq`), its needs (minimum rate, channels) and a `process(block, rateHz, atMs)` on stream time. Views are in `src/features/sdr/SdrDecoderViews/`.

Rules for every decoder:

- Parsers are written here from public standards. No third-party parser packages.
- Encrypted traffic is flagged and never decrypted. No voice codec.
- All decoders are treated alike: listed, exportable (CSV / JSON at least). The first decoder start shows one neutral notice that what may be received differs by country and is the user's responsibility.
- Rows carry `labels` that the view renders in the page's language.
- Each decoder has a CPU budget test relative to one NFM receiver.
- The project is international: a mode is not rejected because it has no traffic in one country.

## Licences inside `src/sdr/`

See CONTRIBUTING.md, "Code from elsewhere". In short: files derived from a permissive project keep its copyright and licence notice and a "Modified by" line; everything else is written here from standards and datasheets. `tests/unit/sdrLicence.test.js` checks headers, and `public/third-party-licenses.txt` carries the notices.
