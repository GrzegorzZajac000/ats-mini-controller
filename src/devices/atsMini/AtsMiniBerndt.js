// H.J. Berndt firmware (hjberndt.de, V4 line).
//
// The most alien of the three firmwares this app speaks: Berndt is not a
// fork of the official firmware and does not share its wire protocol. Its
// console is line-oriented — it reads until '\n' and compares the whole
// line against a token ladder — and it has NO default branch, so an input
// it does not recognise produces zero bytes and no error. Silence is not
// an acknowledgement here, and never a refusal either.
//
// Everything this file states about the wire is collected in berndtBuild.js
// (the established facts, with what the hardware tests did and
// did not prove). The old domain-facts table that this file used to
// transcribe is superseded for baud, terminator, the command gate and
// build-dependence — do not restore a character from it.
//
// THE SAFETY RULE THAT SHAPES THE MAP BELOW. Berndt's dispatch reuses
// several of the OFFICIAL firmware's characters, and for most of them what
// they do HERE is unknown — which is the whole argument, not a weaker
// version of it. 't', 'e' and 'o' are live controls on official (status
// log, encoder click, wake display) and are compared in the BLE build's
// ladder; it is established that they are compared, and nothing
// at all about their handlers. The old documentation table read them as
// tune, ETM and BFO — and the one of those that was tested on hardware,
// 't', did not tune. One reused character IS read through to its store,
// and it is the worst of them: 'R' is our `right`, and in the BLE build it
// writes −1/+1 straight into the volatile encoder-step counter — raw rotary
// injection. Several others are also roots of prefix forms
// (`D<dd.mm.yyyy>`, `V<n>`, `B<n>`, `L<n>`), and which branch a bare
// letter takes was never established. Getting one wrong does not throw: an
// unknown handler silently does whatever it does to a stranger's
// radio, and nothing comes back to say so. So the bar for shipping a token
// is that its behaviour is established IN FULL for the build
// this radio runs — not that it appears in the dispatch ladder, and not
// that a hardware session failed to contradict it. Hardware confirmation
// is recorded per token where it exists (see BERNDT_COMMANDS below); it is
// not what any of the four rests on, and two of them have none. On a
// firmware with no default branch, no acknowledgement and a one-shot gate,
// silence carries no information, so not-refuted is not proof either way.
// Every other name is ABSENT rather than present-and-disabled: a disabled
// button still ships the mapping to useKeyboardShortcuts, WebMCP and every
// future caller.
//
// Berndt extends `AtsMiniDevice` (the family), NOT `AtsMiniOfficial`.
//
// Relative imports with an explicit `.js` extension: this module is
// reachable from a plain-Node test script (scripts/test-devices.mjs), which
// has no resolver for the `@/` alias. See AtsMiniOfficial.js for the
// established pattern. No EventBus/React/i18n/DOM import — devices stay
// pure, side-effect-free data + functions.
import { AtsMiniDevice } from './AtsMiniDevice.js';
import { parseBerndtBuild, decodeBerndtMemoryRow, BERNDT_MEMORY_ROW_RE } from './berndtBuild.js';
import config from '../../const/config.js';
import { SECTION_IDS } from '../sections.js';

/**
 * Berndt's shipped command map: the four tokens whose semantics
 * berndtBuild.js's BERNDT_VERIFIED_TOKENS establishes.
 * Derived from that set BY HAND, deliberately not generated from it —
 * shipping a character stays a decision made here.
 *
 * What hardware has and has not seen, per token, so nobody reads the four
 * as one uniform standard of evidence:
 *   '1' confirmed on a radio: a byte-exact 320x170 24bpp BMP,
 *       163254 bytes, decoded by the browser.
 *   '4' partly confirmed: a radio showed the '9999' HEADER only,
 *       reproducibly. The row format below it is the dump's known format,
 *       never from a captured row — the dump after storing two stations is
 *       still unresolved.
 *   '3' NOT CONFIRMED on a radio. Never sent to a radio; the on/off echo has
 *       never been observed.
 *   '5' NOT CONFIRMED on a radio. It was sent once, inside the 5 s gate
 *       window, so it emitted nothing — which refutes and confirms
 *       nothing.
 *
 * Every other command NAME is genuinely absent, which is how
 * `supportsCommand()` closes the button, keyboard, WebMCP and engine paths
 * at once (see ControlButtons.js/HelpFab.js, which key off
 * `supportsCommand`, never off a per-firmware id list). A name must never
 * be present with an empty/null value to mean "unsupported".
 *
 * `outputToggle` is NOT `toggleLog`. '3' gates the radio's master
 * unsolicited-output flag — the same flag that gates the ETM printer — not
 * a log stream, and the app cannot read that flag before a fragment
 * arrives. The name change is load-bearing: with no `toggleLog` key,
 * `capabilities.logToggle` is false and nothing sends '3' automatically,
 * because a wrong guess silences the radio.
 */
const BERNDT_COMMANDS = Object.freeze({
  screenshot: '1',
  showMemorySlots: '4',
  showStationList: '5',
  outputToggle: '3',
});

/**
 * Berndt's capabilities. Like Monster's, these never vary by version —
 * Berndt sends no status frame at all (see `statusStream: 'sparse'`
 * below), so there is no version field to resolve against. The observed
 * BUILD is deliberately not a capability dimension either: it is displayed
 * (see createStatusAggregator's `build` field), never widening what the
 * app sends. berndtBuild.js carries that rule and the reason.
 */
const BERNDT_CAPABILITIES = Object.freeze({
  // No monolithic status frame exists on Berndt — only sparse fragments
  // (RSSI/SNR pairs in AM, free-text RadioText in FM). See
  // createStatusAggregator below, which is the only thing that can
  // reconstruct an app-status-shaped object from them.
  statusStream: 'sparse',
  // `F` exists only in the September build's dispatch, and only as a
  // token — see buildTune below, which refuses unconditionally.
  fastTune: false,
  // One command per gate window (see commandGapMs in the constructor):
  // multi-command sequences are REFUSED by their engines, never slowed.
  // A 63-press volume ramp at 5.2 s apart is 5.5 minutes, uncancellable
  // and indistinguishable from a hang.
  burstCommands: false,
  // '3' is a labelled, user-initiated control, never an automatic send —
  // false here is what keeps shouldSendLogToggleOnConnect from firing it.
  logToggle: false,
  // Nothing about a Berndt capture is known to stop the radio's own
  // output, so nothing is re-sent afterwards.
  screenshotDisablesLog: false,
  // Raw binary BMP over the wire, not the hex stream Monster and official
  // before 2.41 use.
  screenshot: 'binary-bmp',
  // A capture takes seconds and spends the one-command-per-5-s window, so
  // the app never starts one unasked and offers a Cancel while it runs (see
  // shouldAutoScreenshot and RadioDisplayCard). Separate from `screenshot`:
  // official 2.41+ sends the same binary format quickly.
  screenshotSlow: true,
  // Long, device-supplied safety net for WireDecoder's binary accumulator,
  // used only if the transfer stalls for real: a healthy capture keeps
  // bytes flowing continuously, and completion is normally driven by the
  // byte count the BMP header itself declares (WireDecoder.ingestBytes),
  // not by inactivity. This is NOT the same knob as the USB/BLE hex
  // screenshotTimeout (200/500 ms, config.js) — that short duration IS the
  // end-of-transfer signal for a hex stream with no declared length, and
  // would truncate a live binary transfer at its very first gap.
  screenshotBinaryTimeoutMs: 10000,
  // READ-ONLY MEMORY, AND THE SHAPE IS HOW THAT IS ENFORCED.
  //
  // `memory` is the WRITABLE-STORE key. Official and Monster both declare
  // it as `{ slots, writable: true, format }`, and every write path in the
  // app keys off its truthiness alone, never off its `writable` field:
  // MemorySidebar computes `hasMemory = Boolean(capabilities.memory)` and
  // that one boolean is what mounts the Slots tab with its Edit, Delete,
  // Load and Upload buttons; useMemorySlots derives `slotCount` from
  // `capabilities.memory?.slots ?? 0`, which is what makes "save station to
  // slot" refuse here; useWebMcp registers its two memory tools on the same
  // truthiness. So `memory: { slots: 64, writable: false }` would NOT be a
  // read-only declaration — it would silently switch a full write UI on. A
  // null here is the only shape that says read-only to those consumers.
  //
  // The decoded, read-only dump therefore lives under its OWN key, with the
  // same `writable` vocabulary carrying the opposite value, so the contrast
  // between the two firmwares is one grep apart. Nothing in the app writes
  // through `memoryDump`, and there is no builder behind it —
  // buildMemoryWrite returns null unconditionally.
  memory: null,
  // What the '4' dump IS, now that it decodes: 64 records, a '9999' header,
  // and rows this profile's parseMemoryLine turns into slots (see
  // decodeBerndtMemoryRow in berndtBuild.js, and BERNDT_BAND_TABLE /
  // BERNDT_MODE_TABLE for the index tables behind it).
  //
  // `decoded: true` is a statement about the FORMAT: the band table, the
  // mode table and the frequency units are all established,
  // for all three builds. It is NOT a statement about hardware — no radio has
  // ever emitted a row of this dump, only the bare '9999' header, so every
  // decoded value rests on the known format and none of it is observed.
  // berndtBuild.js keeps those two apart deliberately.
  //
  // `writable: false` is the whole reason this key is separate from
  // `memory`, not a hedge on it.
  memoryDump: Object.freeze({
    slots: 64,
    header: '9999',
    format: 'berndt-csv5',
    decoded: true,
    writable: false,
    bands: 21,
    modes: 4,
  }),
  // No theme protocol on Berndt at all — not "legacy", not "unknown", just
  // absent.
  theme: false,
  // No `seek` key at all, deliberately: 'N'/'n' are not shipped, and a
  // false/'emulated' value would invite a caller to try one of them.
  //
  // Sweeping by repeated commands is not viable, and the reason is now
  // measured rather than unknown: the gate admits about one command every
  // 5 s, so even a 50-point sweep runs over four minutes.
  spectrumScan: false,
  calibration: false,
  sleep: false,
});

// A bare number with no companion field (no tab-separated pair) is not a
// shape this aggregator can interpret on its own — recording it under a
// guessed field would be worse than dropping it. See createStatusAggregator.
const RSSI_SNR_RE = /^-?\d+\t-?\d+$/;
const NUMERIC_ONLY_RE = /^-?\d+$/;

// The '3' handler's echo, the only self-generated acknowledgement this
// firmware has. Exact match only — see the ingest comment for why a
// contains-match would be wrong.
const OUTPUT_ECHO_RE = /^(on|off)$/i;

// Berndt's dashboard omits the one section it genuinely cannot serve:
// `memory`. Note what that omission now rests on. The dump DECODES, so it
// is no longer "there is nothing to show" — it is that the memory section
// IS the write surface (Edit/Delete/Load/Upload, all gated on
// `Boolean(capabilities.memory)` alone), and this firmware's write protocol
// is unproven. A read-only slot view would be a different component; none
// exists yet. TUNE stays: it carries the
// decoder and scanner triggers too, which have nothing to do with what
// this firmware accepts — TunePanel hides its own frequency-entry form.
//
// An omitted section is a panel that simply is not there, with nothing on
// screen to say why. ControlButtons carries the sentence for each one
// (OMITTED_SECTION_NOTES there); dropping a section from this list without
// adding its entry there is what scripts/test-devices.mjs refuses.
const BERNDT_DASHBOARD = [
  { id: SECTION_IDS.CONNECTION },
  { id: SECTION_IDS.DISPLAY },
  { id: SECTION_IDS.TUNE },
  { id: SECTION_IDS.CONTROLS },
  { id: SECTION_IDS.TERMINAL },
  { id: SECTION_IDS.PROPAGATION },
  { id: SECTION_IDS.AUDIO },
  { id: SECTION_IDS.LOGBOOK },
];

export class AtsMiniBerndt extends AtsMiniDevice {
  constructor() {
    super({
      id: 'berndt',
      label: 'Berndt (hjberndt.de)',
      // http, not https — the site's TLS certificate is self-signed and
      // would trip browsers' mixed-content-ish warnings for no benefit.
      docsUrl: 'http://www.hjberndt.de/dvb/pocketSI4735DualCoreDecoder.html',
      // The app default. The ESP32-S3 talks native USB CDC and the
      // firmware has no baud setting, so the rate is not the firmware's to
      // choose — the 9600 this file used to declare was wrong. That is
      // reasoning from the firmware's behaviour, not a hardware measurement: a board
      // using a CH340/CP2102 bridge would contradict it, which is why the
      // 9600 option stays in ConnectionPanel's selector.
      defaultBaudRate: config.serial.defaultBaudRate,
      // The console reads a whole line (`readStringUntil('\n')`, no trim)
      // before comparing it, so a bare character is never dispatched. An
      // unterminated write instead sits in the reader until its 1000 ms
      // Stream timeout expires.
      terminator: '\n',
      // The gate: the dispatch runs a command only when more than 5 s have
      // passed since the last one; anything inside the window is swallowed
      // with zero bytes out. 5200 is a margin over that threshold, NOT a
      // measurement — the stamp point is unmeasured, and whether input the
      // dispatch ignores also restarts the window is unknown. First number
      // to re-tune against hardware.
      commandGapMs: 5200,
      commands: BERNDT_COMMANDS,
      dashboard: BERNDT_DASHBOARD,
      extraControls: [
        // `result: 'terminal'` on the two dump commands. Their visible
        // product is still raw text in the Terminal panel — which opens
        // closed — so the flag is what makes ControlButtons say where the
        // reply lands. `outputToggle` has none: its result is the on/off
        // echo already shown beside the button.
        //
        // 'showMemorySlots' is no longer undecoded: its rows now parse into
        // slots (parseMemoryLine above). What it still has is no PANEL —
        // the memory section is the write UI, so it stays out of Berndt's
        // dashboard below, and the terminal remains where a user sees the
        // dump. 'showStationList' genuinely is undecoded; nothing reads
        // '5'.
        { command: 'showMemorySlots', labelKey: 'extraControls.showMemorySlots', result: 'terminal' },
        { command: 'showStationList', labelKey: 'extraControls.showStationList', result: 'terminal' },
        { command: 'outputToggle', labelKey: 'extraControls.outputToggle' },
      ],
      capabilities: BERNDT_CAPABILITIES,
    });
  }

  /**
   * Capabilities never vary by version (see BERNDT_CAPABILITIES' doc
   * comment above: there is no version field to resolve against in the
   * first place), so both the baseline and resolveCapabilities() are the
   * same frozen object. It takes no build argument, deliberately.
   * @returns {Readonly<Object>}
   */
  resolveCapabilities() {
    return BERNDT_CAPABILITIES;
  }

  /**
   * The family's shared memory/status/theme precedence (see
   * AtsMiniDevice.classifyLine) mostly does not apply here — there is no
   * monolithic status frame and no theme protocol at all — but ONE of the
   * three kinds now does: a '4' dump row decodes, so it is claimed as
   * `memory` and routed to parseMemoryLine below.
   *
   * Claiming it matters for a second reason beyond the decode. An
   * unclaimed line falls through to `createStatusAggregator`, whose last
   * branch treats any uninterpretable non-empty line as FM RadioText — so
   * before this, every row of a memory dump was reported to the status
   * panel as a station's text. Wrong, and visibly so.
   *
   * The raw row still reaches the terminal either way: WireDecoder logs the
   * received line before it consults this method.
   *
   * Everything else stays unclaimed on purpose. Sparse status
   * reconstruction is the aggregator's job, which is a separate, stateful
   * entry point rather than something a single-line classification can
   * drive.
   * @param {string} line
   * @returns {{kind: 'memory', payload: string}|null}
   */
  classifyLine(line) {
    if (typeof line === 'string' && BERNDT_MEMORY_ROW_RE.test(line)) {
      return { kind: 'memory', payload: line };
    }
    return null;
  }

  /**
   * Berndt has no monolithic status frame (see BERNDT_CAPABILITIES.
   * statusStream above), so there is nothing for a single-line parse to
   * reconstruct on its own — an official or Monster frame is correctly
   * rejected, and a genuine Berndt fragment (an RSSI/SNR pair, or
   * RadioText) is *also* correctly rejected here, because a lone line
   * cannot recover the fields it didn't carry. That reconstruction is
   * `createStatusAggregator`'s job (below), which persists state across
   * many `ingest()` calls instead of pretending a stateless single-line
   * parse can do it.
   * @param {string} _line
   * @returns {null}
   */
  parseStatusLine(_line) {
    return null;
  }

  /**
   * Decode one '4' dump row. The family's `#XX,BAND,FREQ,MODE` format does
   * not apply — this is Berndt's own `%02d,%05d,%d,%d,%d` — so the work
   * happens in decodeBerndtMemoryRow (berndtBuild.js, the one file that
   * owns the established facts) and this method only reshapes the result into
   * the slot object the rest of the app already consumes.
   *
   * `index` and `frequency` (Hz) carry the names the app's slot shape uses,
   * so a decoded Berndt row is interchangeable with an official one
   * wherever slots are READ. The Berndt-only fields ride along under their
   * own names rather than displacing any of those:
   *   bfo         signed Hz, already folded into `frequency` on non-FM
   *   freqRaw     the record's uint16 before any scaling
   *   bandIndex   the raw `+2` byte, kept even when it names no band
   *   modeIndex   the raw `+3` byte, likewise
   *   coherent    whether the two index bytes agree about the units
   *
   * Read-only by construction: there is no inverse (buildMemoryWrite below
   * returns null), so nothing can round-trip what this produces back onto
   * the wire.
   * @param {string} line
   * @returns {{index: number, band: string|null, frequency: number|null,
   *   mode: string|null, bfo: number, freqRaw: number, bandIndex: number,
   *   modeIndex: number, coherent: boolean}|null}
   */
  parseMemoryLine(line) {
    const row = decodeBerndtMemoryRow(line);
    if (!row) return null;
    return {
      index: row.slotNumber,
      band: row.band,
      frequency: row.frequencyHz,
      mode: row.mode,
      bfo: row.bfo,
      freqRaw: row.freqRaw,
      bandIndex: row.bandIndex,
      modeIndex: row.modeIndex,
      coherent: row.coherent,
    };
  }

  /**
   * Still no writable memory protocol for Berndt, and the reason has
   * CHANGED — which is the thing to read before touching this.
   *
   * It is no longer "the app cannot compute the band and mode indices". It
   * can: both tables are known and parseMemoryLine above decodes a row
   * with them. What is missing is the upload PROTOCOL. '9999' enters a bulk
   * receive mode, it is on BERNDT_FORBIDDEN_TOKENS for that reason, and the
   * upload parser carries a pacing constraint that this app's
   * one-write-per-5.2 s pacing violates — so an uploader written today
   * would not merely fail, it would fail partway through a 64-record
   * EEPROM overwrite. That is an implementation plus one bench test, not a
   * gap in what is known, and neither has happened.
   *
   * Returns null ("cannot express this write") rather than inheriting the
   * family's `#XX,BAND,FREQ,MODE\r` format, which this device does not
   * speak in either direction.
   * @param {Object} _slot
   * @returns {null}
   */
  buildMemoryWrite(_slot) {
    return null;
  }

  /**
   * Berndt ships no absolute-frequency command: returns null
   * unconditionally, which every call site already handles (see
   * fastTuneFrequency in src/functions/tuneToFrequency.js), and
   * `capabilities.fastTune` is false so none of them get here.
   *
   * `F` does exist as a dispatch token, but only in the September build,
   * and nothing establishes what it does with its argument. The previous
   * implementation divided by 10 kHz on FM and 1 kHz elsewhere — inherited
   * from Monster's wire format via the old domain-facts table, not from
   * this firmware — and refused an unresolved mode rather than guess a
   * divisor, because `buildTune(98500000, null)` falling through to the
   * kHz branch returns a value ten times the correct FM one. That guard
   * was right and its reasoning still holds; it is simply not enough here,
   * where the divisor itself is the guess. A wrong divisor is a wildly
   * wrong frequency on a stranger's radio. One hardware session settles
   * it: send `F` with a known argument after 5 s of silence and read the
   * display.
   * @param {number} _freqHz
   * @param {string|null} _mode
   * @returns {null}
   */
  buildTune(_freqHz, _mode) {
    return null;
  }

  /**
   * Berndt emits no status frame — only fragments, mode-dependent: an
   * `RSSI<TAB>SNR` pair in AM (e.g. "28\t12"), free-text RadioText in FM,
   * plus the boot banner and the '3' handler's on/off echo. This merges
   * whatever has been `ingest()`-ed so far into a single object shaped
   * like the app's device status, filling in only the fields actually
   * observed. Every other field stays `null` — NEVER `0`, because a `0`
   * would render as a real measurement in the status panel and lie to the
   * user about signal strength or frequency.
   *
   * Stateful by design (unlike parseStatusLine/classifyLine above, which
   * are pure and stateless): each call returns a fresh, independent
   * `{ ingest, snapshot }` pair, closed over its own private `fields` — the
   * device instance itself holds none of this state (devices are pure; see
   * Device.js's header comment). `snapshot()` returns a NEW object every
   * call — the internal fields are never handed out directly — so a caller
   * mutating its own copy (e.g. `const s = agg.snapshot(); s.rssi = 999;`)
   * can never corrupt the aggregator's own state.
   * @returns {{ingest: (line: string) => void, snapshot: () => Object}}
   */
  createStatusAggregator() {
    let fields = {
      version: null,
      frequency: null,
      frequencyHz: null,
      bfo: null,
      bandCal: null,
      bandName: null,
      mode: null,
      stepIdx: null,
      bandwidthIdx: null,
      agcIdx: null,
      volume: null,
      rssi: null,
      snr: null,
      tuningCapacitor: null,
      voltage: null,
      seqNum: null,
      // Berndt-only additions — no slot for these in the official status
      // shape above, so they are additions, not substitutions.
      radioText: null,
      // The `__DATE__` banner, printed once at boot. `null` (the app
      // connected afterwards) is the ORDINARY case, not a rare one.
      build: null,
      // The master unsolicited-output flag, as echoed by '3'. Displayed,
      // never acted on: nothing may send '3' to "correct" it.
      outputEnabled: null,
    };

    function ingest(rawLine) {
      const line = typeof rawLine === 'string' ? rawLine.trim() : '';
      if (!line) return; // blank/whitespace-only — nothing to interpret

      if (RSSI_SNR_RE.test(line)) {
        const [rssiStr, snrStr] = line.split('\t');
        fields = { ...fields, rssi: parseInt(rssiStr, 10), snr: parseInt(snrStr, 10) };
        return;
      }

      if (NUMERIC_ONLY_RE.test(line)) {
        // A lone number, no companion field — see the const's own comment.
        return;
      }

      const build = parseBerndtBuild(line);
      if (build) {
        fields = { ...fields, build };
        return;
      }

      // The '3' echo, matched on the WHOLE line only. RadioText is free
      // text and can contain either word, so a contains-match would
      // silently report the radio's output state from a station's text.
      // Even an exact match is an observation, not an acknowledgement —
      // nothing may attribute it to a command of ours. The echo itself is
      // known from protocol analysis and has never been seen on
      // hardware, so `outputEnabled` stays null until a radio actually
      // prints one of the two words.
      if (OUTPUT_ECHO_RE.test(line)) {
        fields = { ...fields, outputEnabled: line.toLowerCase() === 'on' };
        return;
      }

      // Non-empty and none of the above: FM RadioText.
      fields = { ...fields, radioText: line };
    }

    function snapshot() {
      return { ...fields };
    }

    return { ingest, snapshot };
  }
}
