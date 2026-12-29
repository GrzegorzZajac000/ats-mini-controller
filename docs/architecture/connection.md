# Talking to an ATS Mini

## Layers

`src/services/ConnectionService.js` is a facade that holds at most one transport:

- `transports/UsbSerialTransport.js`: Web Serial, BYOB read loop with a default-reader fallback.
- `transports/BleTransport.js`: Web Bluetooth (Nordic UART Service), chunked writes.
- `transports/WireDecoder.js`: shared by both. Lines, memory slot / status / theme parsing, screenshot data, a buffer cap, rate-limited raw logging.
- A third transport, `demo`, is the simulated radio (below).

`src/services/SerialService.js` re-exports ConnectionService. Components and hooks import `serialService` and never touch a port.

- `serialService.sendCommand('name')`: a named command through `CommandQueue` (50 ms apart). Names and characters: `src/const/commands.js`; keys: `src/const/keyCommandMap.js`.
- `serialService.writeRaw(text)`: direct writes for tuning, seek, scan, memory upload, theme.

Flow of a key press: key or button → EventBus `command` → `useScreenshot`'s wrapper (which may ask for a screenshot afterwards) → `sendCommand` → queue → transport.

Defaults: 115200 baud, 2 MB serial buffer. The decoder caps a line at 64 kB.

## Firmware differences

Version gates live in `src/const/firmware.js` and device profiles in `src/devices/`. Add a gate there, never inline. Examples: `F<hz>\r` fast tuning and Bluetooth from 2.34, binary screenshots from 2.41, memory slot names from 2.42, "Dial: Volume" from 2.49.

A profile describes what a firmware can do (`capabilities`), and the interface asks the profile, not the version. Profiles exist for the official firmware and for forks; an unidentified radio gets a banner that asks, and a choice made without proof is re-checked on the next connection. `scripts/test-devices.mjs` pins the profiles and the copy that describes them.

## Things that are easy to break

- **Memory slots are not positional.** Match by `slotNumber`, never by array index. From 2.42 every write states the name (a write without one keeps the stored name; a bare trailing comma clears it); below 2.42 no name is ever sent. See `src/functions/memoryNames.js`.
- **Screenshots silence the status stream.** While `screenshotMode` is set the decoder collects image data; an inactivity timer (200 ms USB, 500 ms Bluetooth) ends it and a 6 s watchdog clears a stuck one. Official 2.41+ captures with `c` (a raw RGB565 BMP); a status frame may precede the image, so the decoder syncs on the BMP header.
- **What the display card shows** is decided in `src/functions/screenState.js`: the latest screenshot while auto-capture is on, otherwise a drawn imitation from status frames, with a manual capture staying until a frame changes something the screen shows.
- **Tuning** (`useTuning`, `src/functions/tune*.js`) plans from the radio's own status frame, re-plans once, never spins the dial on a band that cannot hold the target, caps the number of presses, and waits for the command queue to be idle before it starts. A tune asks for one auto-screenshot when it ends.
- **Dial: Volume.** When the radio's dial is set to change the volume, remote dial turns would change the volume instead of tuning. `src/services/dialGuard.js` detects it from the first frame after a turn, ConnectionService refuses further turns and restores the volume, and a banner explains.
- **Volume lock.** While the radio is shared (see bridge.md) volume writes are refused centrally in ConnectionService. Every volume control reads `useVolumeLock()` and stays focusable with `aria-disabled`.
- **One port, many tabs.** Chrome opens a serial port exclusively. `src/services/portLock.js` takes a shared Web Lock per held port so that a second tab can say which page holds it instead of showing a nameless error.

## The firmware installer

`/firmware` → `FirmwareWizardLoader` → `src/components/FirmwareWizard/` → `src/services/FlasherService.js` → esptool-js (loaded only here, through one `next/dynamic`).

- Pure parts: `src/functions/{zipReader,firmwareArchive,firmwareVariant,githubReleases,flashPlan,firmwareWriteLock,firmwareDownload}.js`.
- "Download and load" takes the newest release that has a build for the detected chip variant, fetches it through `/api/firmware-file/…` and checks its SHA-256 against GitHub's digest. No digest or unknown variant: no button.
- The plan writes bootloader, partition table, `boot_app0.bin` when present, and the app; never the merged image by default (it erases settings and memory slots).
- `FlasherService.connect()` attributes errors with heuristics read from esptool-js 0.6.1's source. That is why the version is pinned exactly and why `scripts/test-flasher.mjs` fails on any other version: read the comment there before you bump it.
- On a phone or tablet (the device, not the viewport) a notice replaces the wizard.

## Stations

`/api/eibi` proxies the EiBi schedule; `src/services/EibiService.js` parses it and keeps it in IndexedDB (single-flight `init()` / `refresh()`). `peek()` reads without ever downloading; code outside the Stations panel uses only `peek()`.

## The demo

"Try it without a radio" → `src/demo/startDemo.js` → `ConnectionService.connectDemo()`. `src/demo/demoRadio.js` speaks the wire format, so tuning, memory, scanner and screenshots run unchanged. `tests/contract/demoRadio.test.js` sends the demo and the end-to-end fake the same bytes and compares the answers: change a protocol fact in both.

Rule: nothing invented leaves the demo. No logbook entry, no feed post, no sharing, no analytics beyond "demo started". Ask `isDemo()` (`src/demo/demoState.js`).
