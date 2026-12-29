// RTL-SDR (RTL2832U + R820T/R828D and friends) over WebUSB.
//
// The second device family this app drives, and the first one that is not a
// serial-line radio at all: there is no command vocabulary, no status frame,
// no memory-slot protocol — the stick streams raw 8-bit I/Q sample blocks
// over a bulk endpoint and everything else (tuning, gain, demodulation,
// decoding) happens in this app. So this class extends `Device` directly,
// not `AtsMiniDevice`: NOTHING of the ATS wire shape applies, and inheriting
// it would mean overriding every method back to "none of that".
//
// What this file owns is the device-model surface only: registry identity,
// the "we have no serial commands" contract answers, and the capabilities
// that keep every ATS-shaped consumer quiet. The USB engine lives in
// src/sdr/: its USB, demodulator-chip and tuner layer is a modified port of
// Apache-2.0 code (rtlsdrjs, Google's Radio Receiver, jtarrio/webrtlsdr; the
// notices are in each file and in public/third-party-licenses.txt), and the
// DSP and demodulators are app code first written in the author's
// webusb_rtlsdr prototype (unpublished), apart from the two pieces credited
// in src/sdr/dsp/filters.js (FIRFilter.lowPass) and
// src/sdr/demod/am-demodulator.js (the AM carrier tracker), which are
// Apache-2.0 derived as their headers say. The session singleton is
// SdrService; the React state is SdrProvider (DeviceSession, next to the ATS
// providers, so the stick survives a client-side trip to a guide like the
// ATS port does).
//
// `dashboardComponent: 'sdr'` (a KEY, not a component — see Device.js) takes
// the ControllerView escape hatch: the SDR workspace owns the whole page
// and declares no dashboard sections, so `dashboard` is empty ON PURPOSE.
// scripts/test-devices.mjs exempts hatch devices from the non-empty-
// dashboard and omission-sentence checks for exactly this reason — an empty
// dashboard here is not a hole in the ATS page, it is a different page.
//
// Relative imports with an explicit `.js` extension: this module is
// reachable from a plain-Node test script (scripts/test-devices.mjs), which
// has no resolver for the `@/` alias. No EventBus/React/i18n/DOM import —
// devices stay pure, side-effect-free data + functions.

import { Device } from '../Device.js';

// No serial commands exist on this hardware. The map is EMPTY rather than
// absent (supportsCommand/buildCommand still answer, with false/null),
// which is how every command-keyed surface — control buttons, keyboard
// shortcuts, WebMCP, the tuning engine's pre-checks — closes at once.
const RTLSDR_COMMANDS = Object.freeze({});

// Capabilities in the ATS vocabulary, every one of them honest about what
// the stick does not have. Anything SDR-shaped (sample rate, gain table,
// tuner identity, stream health) lives in SdrService/SdrProvider state, not
// here — capabilities describe the RADIO's protocol surface, and the stick's
// protocol surface is sample blocks, which no ATS consumer reads.
const RTLSDR_CAPABILITIES = Object.freeze({
  // No status frame exists — not even sparse fragments. Consumers compare
  // against 'sparse' explicitly (never truthiness alone), so this distinct
  // value keeps every one of them on its "no verifiable status" path.
  statusStream: 'none',
  // No absolute-frequency wire command (buildTune returns null); tuning is
  // an engine call, not a device command.
  fastTune: false,
  // No command vocabulary at all, so no bursts of it either.
  burstCommands: false,
  // Nothing to toggle on connect: the stick streams as soon as the engine
  // programs it, with no log flag in between.
  logToggle: false,
  // No screenshot protocol — the SDR workspace exports its own spectrum PNG.
  screenshot: null,
  // No radio-side memory slots. SDR bookmarks are app-side data (SdrProvider
  // + localStorage), exactly why Berndt's `memory: null` precedent applies:
  // a null here is the only shape that keeps the ATS write UI unmounted.
  memory: null,
  // No theme protocol.
  theme: false,
  // The ATS sweep/seek engines drive serial commands; the SDR scanner is its
  // own engine behind its own UI.
  spectrumScan: false,
  // No sleep or calibration wire protocol (PPM calibration is engine-side).
  sleep: false,
  calibration: false,
});

export class RtlsdrDevice extends Device {
  constructor() {
    super({
      id: 'rtlsdr',
      label: 'RTL-SDR',
      docsUrl: 'https://www.rtl-sdr.com/',
      // No serial port exists: the stick is a WebUSB bulk device, not CDC.
      // Null (not a rate) so no transport ever opens a port for this id.
      defaultBaudRate: null,
      terminator: '',
      commandGapMs: 0,
      commands: RTLSDR_COMMANDS,
      // Empty ON PURPOSE — see this file's header comment. The workspace
      // renders through the dashboardComponent hatch below, not the section
      // walker, so no LAYOUT_SLOT/sectionRegistry/omission entries exist.
      dashboard: [],
      dashboardComponent: 'sdr',
      extraControls: [],
      capabilities: RTLSDR_CAPABILITIES,
    });
  }

  /**
   * Capabilities never vary by version: there is no version field anywhere
   * in the sample stream to resolve against, and tuner differences (R820T
   * vs R828D vs E4000...) change the ENGINE's gain tables and control set,
   * never this ATS-vocabulary surface.
   * @returns {Readonly<Object>}
   */
  resolveCapabilities() {
    return RTLSDR_CAPABILITIES;
  }

  /**
   * The stick emits sample blocks, never text lines — nothing classifies.
   * @param {string} _line
   * @returns {null}
   */
  classifyLine(_line) {
    return null;
  }

  /**
   * No monolithic status frame exists (see statusStream above).
   * @param {string} _line
   * @returns {null}
   */
  parseStatusLine(_line) {
    return null;
  }

  /**
   * No radio-side memory slots exist (see memory above).
   * @param {string} _line
   * @returns {null}
   */
  parseMemoryLine(_line) {
    return null;
  }

  /**
   * No absolute-frequency wire command exists: tuning programs the tuner
   * PLL through the engine (src/sdr/), not the serial command path, so this
   * returns null unconditionally and `capabilities.fastTune` is false so no
   * ATS caller gets here.
   * @param {number} _freqHz
   * @param {string|null} _mode
   * @returns {null}
   */
  buildTune(_freqHz, _mode) {
    return null;
  }

  /**
   * Still no writable memory protocol — there are no radio-side slots to
   * write. SDR bookmarks persist in the browser, never on the stick.
   * @param {Object} _slot
   * @returns {null}
   */
  buildMemoryWrite(_slot) {
    return null;
  }

  /**
   * No status fragments exist either — the stream is binary I/Q, and its
   * health (dropped transfers, throughput) is engine state, not an
   * aggregator over text lines.
   * @returns {null}
   */
  createStatusAggregator() {
    return null;
  }
}
