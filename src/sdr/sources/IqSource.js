// App code, written for ATS Mini Controller (2026).
//
// The interface every IQ driver implements: the RTL session shell's own
// public surface (src/sdr/radio/radio.js), generalised. start/stop,
// setFrequency, setSampleRate, setGain, the pause tokens and the 'radio'
// event keep Radio's names and shapes, so SdrService.handleRadioEvent and
// every existing fake keep working; the three RTL stage setters become
// setStageGain(id, value), the RTL feature setters (bias-T, the HF
// upconverter, direct sampling, the digital AGC, PPM, the tuner bandwidth,
// the measured filter table) become applySetting(key, value), and the
// transfer statistics become getStats().
//
// Every default here means "this source has none of that": a subclass
// overrides what its capabilities offer. Nothing in this file talks to
// hardware.
//
// Events: dispatches `new CustomEvent('radio', { detail })`, detail one of
//   { type: 'started' } | { type: 'stopped' }
//   { type: 'samples', I: Float32Array, Q: Float32Array }   BORROWED, valid until the next block
//   { type: 'error', error: SourceError|RadioError }         the stream died (after start) or start failed
//   { type: 'warning', code: string }                        e.g. 'tuner-bandwidth-reset'

import { NO_CAPABILITIES } from './capabilities.js';
import { SourceError } from './sourceErrors.js';

// The optional features applySetting takes, by key.
export const SETTING_KEYS = Object.freeze(['hfPath', 'biasT', 'ppm', 'digitalAgc', 'bandwidth', 'offsetTuning', 'filterTable']);

const unsupported = what => Promise.reject(new SourceError('unsupported', `This source has no ${what}`));

export class IqSource extends EventTarget {
  constructor() {
    super();
    // Pause tokens, as Radio keeps them: the stream parks while any is held,
    // so one holder ending cannot restart it under another.
    this.pauseTokens = new Set();
  }

  /** Static, pre-open descriptor (the catalog copies it). @returns {import('./capabilities.js').SourceCapabilities} */
  static staticCapabilities() {
    return NO_CAPABILITIES;
  }

  /** What this open source can do now. @returns {import('./capabilities.js').SourceCapabilities} */
  get capabilities() {
    return this.constructor.staticCapabilities();
  }

  /**
   * Open the target and start streaming. Settings stored before start
   * (setters called while stopped) are applied in the driver's own order
   * before the first block.
   * @param {*} target   USBDevice | File | URL (driver-specific), already chosen by the caller
   * @param {{ basicMode?: boolean }} [options]
   */
  async start(target, options) {
    return unsupported('stream');
  }

  async stop() {}

  isRunning() {
    return false;
  }

  /** @param {number} deviceHz @returns {Promise<number>} the frequency really programmed */
  async setFrequency(deviceHz) {
    return unsupported('tuning');
  }

  getFrequency() {
    return 0;
  }

  /** @param {number} hz @returns {Promise<number>} the rate really delivered */
  async setSampleRate(hz) {
    return unsupported('sample rate choice');
  }

  getSampleRate() {
    return 0;
  }

  /** @param {number|null} db  null = hardware auto (only when capabilities.gain.auto) */
  async setGain(db) {
    return unsupported('gain');
  }

  /** @param {string} stageId one of capabilities.gain.stages[].id */
  async setStageGain(stageId, value) {
    return unsupported(`gain stage ${String(stageId)}`);
  }

  /** @returns {Object<string, number>|null} what the device reports for each stage */
  readStageGains() {
    return null;
  }

  /**
   * Optional features by key (SETTING_KEYS); refuses with
   * SourceError('unsupported') for a key the capabilities do not offer.
   * @returns {Promise<Object|undefined>} the driver's verdict (e.g. { retuned, reason } for 'hfPath')
   */
  async applySetting(key, value) {
    return unsupported(`setting ${String(key)}`);
  }

  /** What the device reports for a setting (the read twin of applySetting); null when it reports nothing for that key. */
  readSetting(key) {
    return null;
  }

  /**
   * Freeze (held true) or release, for a reason, a gain loop the driver runs
   * in software on the stream (the RTL stick's IF loop in Auto); the
   * service holds it while a measurement needs a fixed gain (a hopping
   * scan, the filter measurement, the USB test).
   * @returns {boolean} false: this source has no such loop
   */
  holdGainLoop(reason, held) {
    return false;
  }

  /** Take a pause token (IQ playback, tools); the stream parks while any is held. */
  pauseStreaming() {
    const token = Symbol('pause');
    this.pauseTokens.add(token);
    return token;
  }

  /** Release one token; an unknown or missing token is a no-op. */
  resumeStreaming(token) {
    if (token) this.pauseTokens.delete(token);
  }

  isStreamPaused() {
    return this.pauseTokens.size > 0;
  }

  /** Resolves true once the stream loop has let go of the device (at once: nothing streams here). */
  whenParked(options) {
    return Promise.resolve(true);
  }

  /** @returns {{ totalTransfers: number, droppedTransfers: number, totalBytes: number, controlEpoch: number }|null} */
  getStats() {
    return null;
  }

  /** @returns {Object|null} a tool object (when capabilities.tools[id] is present), else null */
  tool(id) {
    return null;
  }

  /** For subclasses: dispatch one 'radio' event. */
  emitRadio(detail) {
    this.dispatchEvent(new CustomEvent('radio', { detail }));
  }
}
