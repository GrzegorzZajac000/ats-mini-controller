// App code (not a port).
//
// The scan engine: a state machine on the STREAM clock. The service
// feeds it the corrected capture IQ of every block while a scan runs; it
// measures every channel of the current window from one small FFT a frame
// (its own SpectrumAnalyzer, never the display's), holds on a channel
// that opens, lets go after the silence, and asks the service to retune
// ("hop") only when the plan has more than one window. Dwell, settle,
// resume-after-silence, frame cadence and activity durations count samples,
// never wall time, so a main-thread stall cannot cut a dwell short and a
// test that feeds N samples knows the time. Hit timestamps and the
// activity's "since" use the wall clock.
//
// The generation token (a hop that settles after stop() or a newer start()
// does nothing) and the pause/resume shape follow the scanner of the
// author's webusb_rtlsdr prototype (unpublished); the code is new: the
// prototype retuned per channel and compared the tuned channel with the
// median of the whole span.
//
// Allocation: per start (and per rate change), never per block. A frame
// reuses its buffers; snapshots, hits and activity rows are new objects,
// made only when they are published.

import { SpectrumAnalyzer } from '../dsp/spectrum.js';
import {
  SCAN_FFT_MAX,
  SCAN_FFT_MIN,
  channelBins,
  channelPowersDb,
  maskDc,
  noiseFloorPerBin,
  scanFftSize,
  scanFrameMs,
} from './channelPower.js';
import { scanUsableFraction } from './scanPlan.js';

// The frame cadence lives with the FFT sizing (channelPower.js), so the
// planner can size a plan without importing the engine.
export { SCAN_FRAME_MS, SCAN_LARGE_FRAME_MS, scanFrameMs } from './channelPower.js';
// Stream dropped after a hop (PLL lock + FIFO refill):
// the RTL stick's value (its capabilities' retuneSettleMs), and the default
// of the engine's `retuneSettleMs` option, which another source sets.
export const SCAN_SETTLE_MS = 20;
export const HIT_FRAMES = 2; // consecutive frames above the threshold before a channel counts as open
export const AUTO_MARGIN_DB = 10; // "Auto": the window's noise floor (per channel) + 10 dB
export const MAX_HITS = 500;
// A transmission counts after at least this long closed, so a voice
// pausing for breath stays one transmission.
export const ACTIVITY_GAP_MS = 1000;
export const MAX_ACTIVITY_ROWS = 50;
// A channel counts as open only when it reads at least as high as every
// plan neighbour whose centre is closer than this many FFT bins: the
// Blackman-Harris main lobe spans ±4 bins, so at 1 kHz steps (3.4 bins of
// 293 Hz) one carrier lit both neighbours. The cost: two stations closer
// than that show as one.
export const LOCAL_MAX_BINS = 5;
// …or than the channel's bandwidth, when that is wider: the scan VFO's for
// a channel with no mode or width of its own (a range), else the channel's
// own (widthHz: a bookmark's bandwidth or its mode's default). Measured on
// the real stick (R820T), 2026-10-16: a
// scan of 92.2–93.8 MHz at 100 kHz (5 bins = 12 kHz at 1024 points) listed
// RMF FM on 93.0 and its sidebands on 92.7–93.1 as five stations. The
// Signals grid merges by mode the same way (mergePeaks). The cost: two
// stations closer than that bandwidth show as one while both are on.
// …and a neighbour OUTSIDE the window takes the peak only when it reads this
// much higher. Each window measures the boundary pair on its own bin grid,
// and bins go to channels by centre, so the boundary falls up to a bin
// apart in the two captures: a carrier between the two points was the
// other window's peak in both, and neither window opened it. The cost: a
// carrier within ~250 Hz of a boundary may be heard in both windows
// (a test sweep at the 0.75 share, windows on one bin grid: no
// miss in 574 runs, a double hit in 102 of them, every one within
// 250–275 Hz of a boundary).
export const OUTSIDE_PEAK_MARGIN_DB = 3;

// Progress, level and countdown go out at most this often (stream time);
// transitions go out at once.
const STATE_EVERY_MS = 250;
const ACTIVITY_EVERY_MS = 1000;
const ON_SIGNAL = ['listen', 'stay', 'log'];
const AUTO_FACTOR = 10 ** (AUTO_MARGIN_DB / 10);
// The width a channel without one is measured across (planWindows' channels
// always carry widthHz; this covers a hand-built plan).
const DEFAULT_WIDTH_HZ = 12_500;
const DEFAULTS = { dwellMs: 100, resumeMs: 3000, onSignal: 'listen' };
const isDuration = ms => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0;

const widthOf = ch => (Number.isFinite(ch.widthHz) && ch.widthHz > 0 ? ch.widthHz
  : Number.isFinite(ch.bandwidthHz) && ch.bandwidthHz > 0 ? ch.bandwidthHz : DEFAULT_WIDTH_HZ);
const roundDb = db => Math.round(db * 10) / 10;

/**
 * @typedef {Object} ScanSnapshot
 * @property {'idle'|'sweeping'|'holding'|'paused'} state
 * @property {string|null} reason   why it last stopped ('user', 'tuneFailed', or the service's stop reasons)
 * @property {number} channels  @property {number} windows  @property {boolean} hops  @property {boolean} recentre  @property {number} window
 * @property {number} sweep     sweeps completed + 1
 * @property {number|null} sweepMs  the last full sweep's stream time
 * @property {number} progress  0–1 through the current sweep
 * @property {{ key: string, freqHz: number, dbfs: number, resumeInMs: number|null }|null} hold
 */

export class ScanEngine {
  /**
   * hop(centreHz) → Promise (rejection: stop('tuneFailed')); onHold(channel);
   * onRelease(); onState(snapshot) on every transition and at most 4 times
   * a second of stream for progress / level / countdown; onHits(hits) on
   * change, at most once a frame; onActivity({ since, elapsedMs, rows }) at most once a second
   * of stream, only when something changed.
   */
  constructor({ hop, onHold, onRelease, onState, onHits, onActivity, wallNow = () => Date.now(), retuneSettleMs = SCAN_SETTLE_MS }) {
    const none = () => {};
    // The source's settle after a hop (capabilities.retuneSettleMs); a
    // start() may name another for its own run, and a start that names
    // none is back on this one.
    this.baseRetuneSettleMs = isDuration(retuneSettleMs) ? retuneSettleMs : SCAN_SETTLE_MS;
    this.retuneSettleMs = this.baseRetuneSettleMs;
    this.hopFn = hop;
    this.onHold = onHold ?? none;
    this.onRelease = onRelease ?? none;
    this.onState = onState ?? none;
    this.onHits = onHits ?? none;
    this.onActivity = onActivity ?? none;
    this.wallNow = wallNow;
    // Bumped by every start() and stop(): a hop that settles under an older
    // generation is ignored.
    this.gen = 0;
    this.state = 'idle';
    this.reason = null;
    this.plan = null;
    this.signature = null;
    this.dwellMs = DEFAULTS.dwellMs;
    this.resumeMs = DEFAULTS.resumeMs;
    this.onSignal = DEFAULTS.onSignal;
    this.threshold = { auto: true, dbfs: 0 };
    this.lockouts = new Set();
    this.levelBwHz = 0;
    this.levelBwHzByMode = {};
    // The scan VFO's bandwidth (Hz, 0 = not given): the local-maximum reach
    // of channels with no mode or width of their own.
    this.bandwidthHz = 0;
    // The stream clock, ms: advanced by every sample fed while a scan runs
    // and is not paused (so a pause or a stop freezes the activity too).
    this.t = 0;
    // Set up by configure() once the first block names the rate.
    this.rate = 0;
    this.analyzer = null;
    this.fftSize = 0;
    this.power = null;
    this.scratch = null;
    this.levels = null;
    this.windowBins = null;
    this.enbw = 1;
    this.frameSamples = 0;
    this.frameMs = 0;
    this.settleSamples = 0;
    this.dwellSamples = 0;
    this.usableLo = 0;
    this.usableHi = 0;
    // channelPowersDb's `level`: the frame's floor and the current window's
    // meter widths in bins (one per channel, 0 = no meter correction).
    this.level = { floorPerBin: 0, noiseBins: null };
    this.windowMeterBins = null;
    this.anyMeter = false;
    // Per window and channel: the window-relative range [lo, hi] of the
    // channels within its local-maximum reach (itself included): closer than
    // LOCAL_MAX_BINS bins or its bandwidth, whichever is wider.
    this.windowNeighbours = null;
    // Per window: the channels it MEASURES, by frequency: its own [from, to)
    // and the plan neighbours on either side within the widest reach of its
    // channels from its edge channels whose passband lies inside the capture (a channel that
    // pokes past the capture edge is skipped, not a stop), so an edge
    // channel is compared with them. `list` holds channel indices, `first`
    // the position of `from` in it. Statistics, hits and holds cover only
    // [from, to).
    this.windowMeasured = null;
    this.hitsDirty = false;
    // Where the sweep is: phase 'hop' (waiting for the hop), 'settle'
    // (dropping its stale samples), 'measure'; settleLeft NaN = the whole
    // settle once the rate is known.
    this.phase = 'idle';
    this.windowIndex = 0;
    this.settleLeft = 0;
    this.sinceFrame = 0;
    this.measured = 0;
    this.extraFrames = 0;
    this.sweep = 0;
    this.sweepMs = null;
    this.sweepStartT = 0;
    this.holdIndex = -1;
    this.holdSilentMs = 0;
    this.holdDbfs = 0;
    this.lastStateT = 0;
    // Hits (session state, oldest first) and the activity statistics.
    this.hitList = [];
    this.hitSeq = 0;
    this.sinceIso = null;
    this.sinceT = 0;
    this.lastActivityT = 0;
    this.activityDirty = false;
    this.rowCount = 0;
  }

  get active() {
    return this.state !== 'idle';
  }

  /**
   * Start a plan ({ channels, windows, hops, recentre, fftSize }:
   * buildChannels + planWindows). recentre: hop to windows[0] first.
   * fftSize: the scanner FFT the windows were laid out for (their DC guard
   * depends on it); absent, the minimum for the narrowest channel. A plan
   * with the same channels as the last one keeps its activity; another plan
   * starts it over. Hits are kept (session state). False for an empty plan
   * or an fftSize that is not a power of two in 1024…8192.
   * A start over a running hold does not call onRelease: the caller owns
   * the scan VFO and puts it back itself.
   */
  start(plan, options = {}) {
    const channels = Array.isArray(plan?.channels) ? plan.channels : [];
    const windows = Array.isArray(plan?.windows) ? plan.windows : [];
    if (channels.length === 0 || windows.length === 0) return false;
    // FFT.ofLength would round a stray size up while the analyser kept the
    // size it was given: refuse it rather than measure on a broken grid.
    const given = plan.fftSize;
    const validSize = Number.isInteger(given) && given >= SCAN_FFT_MIN && given <= SCAN_FFT_MAX && (given & (given - 1)) === 0;
    if (given !== undefined && given !== null && !validSize) return false;
    this.gen++;
    const n = channels.length;
    const signature = channels.map(ch => ch.key).join(',');
    const samePlan = signature === this.signature && this.openMs?.length === n;
    // The FFT size planWindows chose (it may double the minimum to save a
    // window); a hand-built plan without one gets the minimum.
    this.plan = { channels, windows, recentre: plan.recentre === true, fftSize: validSize ? given : null };
    this.signature = signature;
    if (!samePlan) {
      this.openMs = new Float64Array(n);
      this.watchedMs = new Float64Array(n);
      this.transmissions = new Int32Array(n);
      this.closedAt = new Float64Array(n);
      // When each channel last closed, for "log" mode's resume gap: apart
      // from closedAt, because Reset statistics must not re-arm a hit.
      this.hitClosedAt = new Float64Array(n).fill(-Infinity);
      this.open = new Uint8Array(n);
    }
    this.retuneSettleMs = isDuration(options.retuneSettleMs) ? options.retuneSettleMs : this.baseRetuneSettleMs;
    // Like the settle: a start that names no scan VFO bandwidth has none.
    if (!('bandwidthHz' in options)) this.bandwidthHz = 0;
    this.run = new Int32Array(n);
    this.skipped = new Uint8Array(n);
    this.locked = new Uint8Array(n);
    this.levelDb = new Float32Array(n);
    this.applyOptions(options);
    // The lockouts this engine holds (given now, or locked out earlier)
    // mark the new plan's channels whether or not this start names them.
    this.applyLockouts();
    this.rate = 0;
    this.state = 'sweeping';
    this.reason = null;
    this.windowIndex = 0;
    this.measured = 0;
    this.extraFrames = 0;
    this.sinceFrame = 0;
    this.sweep = 1;
    this.sweepMs = null;
    this.sweepStartT = this.t;
    this.holdIndex = -1;
    this.holdSilentMs = 0;
    if (!samePlan) this.resetActivity();
    this.phase = plan.recentre === true ? 'hop' : 'measure';
    this.emitState();
    if (this.phase === 'hop') this.hopTo(0);
    return true;
  }

  /** dwell, resume, onSignal, threshold, lockouts (and levelBwHz, levelBwHzByMode, bandwidthHz) apply at once. */
  setOptions(partial = {}) {
    if (!this.plan) {
      this.applyOptions(partial);
      return true;
    }
    const bandwidthWas = this.bandwidthHz;
    this.applyOptions(partial);
    if (this.rate > 0) {
      this.dwellSamples = Math.max(this.frameSamples, Math.round((this.rate * this.dwellMs) / 1000));
      if (this.bandwidthHz !== bandwidthWas) this.layoutMeasured();
      else if ('levelBwHz' in partial || 'levelBwHzByMode' in partial) this.computeMeterBins();
    }
    const held = this.holdIndex;
    if (held >= 0 && (this.onSignal === 'log' || this.locked[held])) this.letGo();
    else if ('onSignal' in partial) this.holdSilentMs = 0;
    return true;
  }

  applyOptions(partial) {
    if (Number.isFinite(partial.dwellMs) && partial.dwellMs > 0) this.dwellMs = partial.dwellMs;
    if (Number.isFinite(partial.resumeMs) && partial.resumeMs >= 0) this.resumeMs = partial.resumeMs;
    if (ON_SIGNAL.includes(partial.onSignal)) this.onSignal = partial.onSignal;
    if ('threshold' in partial) {
      const t = partial.threshold;
      this.threshold = t && t.auto !== true && Number.isFinite(t.dbfs) ? { auto: false, dbfs: t.dbfs } : { auto: true, dbfs: 0 };
    }
    // The scan VFO's level meter width (levelNoiseBandwidthHz): with it a
    // channel reads what the squelch would; without it, its own bins only.
    if ('levelBwHz' in partial) this.levelBwHz = Number.isFinite(partial.levelBwHz) && partial.levelBwHz > 0 ? partial.levelBwHz : 0;
    if ('bandwidthHz' in partial) this.bandwidthHz = Number.isFinite(partial.bandwidthHz) && partial.bandwidthHz > 0 ? partial.bandwidthHz : 0;
    // A bookmark scan mixes modes, and each mode's meter has its own width
    // (NFM ~45 kHz, AM ~39 kHz at 2.4 MS/s): a channel of a listed mode
    // takes its own, the rest levelBwHz.
    if ('levelBwHzByMode' in partial) {
      const byMode = {};
      const given = partial.levelBwHzByMode;
      if (given && typeof given === 'object') {
        for (const [mode, hz] of Object.entries(given)) if (Number.isFinite(hz) && hz > 0) byMode[mode] = hz;
      }
      this.levelBwHzByMode = byMode;
    }
    if ('lockouts' in partial) {
      this.lockouts = new Set(Array.isArray(partial.lockouts) || partial.lockouts instanceof Set ? partial.lockouts : []);
      if (this.plan) this.applyLockouts();
    }
  }

  applyLockouts() {
    const { channels } = this.plan;
    for (let i = 0; i < channels.length; i++) {
      const locked = this.lockouts.has(channels[i].key) ? 1 : 0;
      if (locked && !this.locked[i]) this.closeChannel(i);
      this.locked[i] = locked;
    }
  }

  /** Corrected capture IQ at the effective rate, per block. Samples during a pending hop and the settle are dropped. */
  feed(I, Q, rateHz) {
    if (this.state === 'idle' || !this.plan || !(rateHz > 0)) return;
    if (rateHz !== this.rate) this.configure(rateHz);
    const n = Math.min(I.length, Q.length);
    let pos = 0;
    while (pos < n) {
      if (this.state === 'paused') {
        // The stick keeps streaming: a settle still runs out (those samples
        // are stale either way); nothing else moves while paused.
        if (this.phase === 'settle') this.settleLeft = Math.max(0, this.settleLeft - (n - pos));
        return;
      }
      if (this.phase === 'hop') {
        this.advance(n - pos);
        break;
      }
      if (this.phase === 'settle') {
        const take = Math.min(n - pos, this.settleLeft);
        this.settleLeft -= take;
        pos += take;
        this.advance(take);
        if (this.settleLeft <= 0) this.beginMeasure();
        continue;
      }
      const take = Math.min(n - pos, this.frameSamples - this.sinceFrame);
      // Only the last fftSize samples before the frame's edge reach its
      // FFT: the rest is counted, not copied. feedRange, not feed: a whole
      // block through feed() cuts two views of it.
      const skip = Math.max(0, this.frameSamples - this.fftSize - this.sinceFrame);
      if (take > skip) this.analyzer.feedRange(I, Q, pos + skip, pos + take);
      pos += take;
      this.sinceFrame += take;
      this.advance(take);
      if (this.sinceFrame >= this.frameSamples) {
        this.sinceFrame = 0;
        const gen = this.gen;
        this.frame();
        if (gen !== this.gen || this.state === 'idle') return;
      }
    }
    this.publishTicks();
  }

  pause() {
    if (this.state !== 'sweeping' && this.state !== 'holding') return false;
    this.state = 'paused';
    this.emitState();
    return true;
  }

  /** Paused: go on from there (the hold, or the place). Holding: the same as skip(). */
  resume() {
    if (this.state === 'paused') {
      this.unpause();
      this.emitState();
      return true;
    }
    if (this.state === 'holding') return this.skip();
    return false;
  }

  /** Let go of the held channel; a carrier still on is not held again until it has closed. */
  skip() {
    const i = this.holdIndex;
    if (i < 0) return false;
    if (this.open[i] || this.run[i] > 0) this.skipped[i] = 1;
    this.letGo();
    return true;
  }

  /** Let go of the held channel and ignore it from then on: its key, or null with nothing held. */
  lockOut() {
    const i = this.holdIndex;
    if (i < 0) return null;
    const { key } = this.plan.channels[i];
    this.lockouts.add(key);
    this.locked[i] = 1;
    this.closeChannel(i);
    this.letGo();
    return key;
  }

  /**
   * Stop (reason: 'user', 'tuneFailed' or the service's stop reasons). Over a hold it
   * does not call onRelease: the caller owns the scan VFO and restores it.
   */
  stop(reason = 'user') {
    if (this.state === 'idle') return false;
    this.gen++;
    // Close what is open at this instant: the clock freezes now, so the
    // activity reads as it stood, and the same plan started again does
    // not count a carrier still on as a new transmission.
    if (this.plan) for (let i = 0; i < this.plan.channels.length; i++) this.closeChannel(i);
    this.state = 'idle';
    this.reason = typeof reason === 'string' ? reason : 'user';
    this.phase = 'idle';
    this.holdIndex = -1;
    this.holdSilentMs = 0;
    this.emitState();
    if (this.activityDirty) this.publishActivity();
    return true;
  }

  /** @returns {ScanSnapshot} a new object */
  snapshot() {
    const plan = this.plan;
    const windows = plan ? plan.windows.length : 0;
    let hold = null;
    if (this.holdIndex >= 0) {
      const ch = plan.channels[this.holdIndex];
      const counting = this.onSignal === 'listen' && this.holdSilentMs > 0;
      hold = {
        key: ch.key,
        freqHz: ch.freqHz,
        dbfs: roundDb(this.holdDbfs),
        resumeInMs: counting ? Math.max(0, Math.round(this.resumeMs - this.holdSilentMs)) : null,
      };
    }
    const dwell = this.dwellSamples > 0 ? Math.min(1, this.measured / this.dwellSamples) : 0;
    return {
      state: this.state,
      reason: this.reason,
      channels: plan ? plan.channels.length : 0,
      windows,
      hops: windows > 1,
      recentre: plan ? plan.recentre : false,
      window: this.windowIndex,
      sweep: this.sweep,
      sweepMs: this.sweepMs === null ? null : Math.round(this.sweepMs),
      progress: windows > 0 ? Math.min(1, (this.windowIndex + dwell) / windows) : 0,
      hold,
    };
  }

  /** Hit: { id, at (ISO UTC), key, freqHz, dbfs, label, bookmarkId }, oldest first, at most MAX_HITS (a copy). */
  hits() {
    return this.hitList.slice();
  }

  clearHits() {
    if (this.hitList.length === 0) return;
    this.hitList = [];
    this.hitsDirty = false;
    this.onHits([]);
  }

  /** { since (ISO UTC), elapsedMs (stream time since), rows: { key, freqHz, label, openMs, watchedMs, transmissions, live }[] } by openMs, at most 50. */
  activity() {
    const rows = [];
    if (this.plan && this.openMs && this.rowCount > 0) {
      const { channels } = this.plan;
      const ranked = [];
      for (let i = 0; i < channels.length; i++) if (this.openMs[i] > 0) ranked.push(i);
      ranked.sort((a, b) => this.openMs[b] - this.openMs[a] || channels[a].freqHz - channels[b].freqHz);
      for (const i of ranked.slice(0, MAX_ACTIVITY_ROWS)) {
        rows.push({
          key: channels[i].key,
          freqHz: channels[i].freqHz,
          label: channels[i].label,
          openMs: Math.round(this.openMs[i]),
          watchedMs: Math.round(this.watchedMs[i]),
          transmissions: this.transmissions[i],
          live: this.open[i] === 1,
        });
      }
    }
    return { since: this.sinceIso, elapsedMs: Math.round(this.t - this.sinceT), rows };
  }

  resetActivity() {
    if (this.openMs) {
      this.openMs.fill(0);
      this.watchedMs.fill(0);
      this.closedAt.fill(-Infinity);
      // A transmission under way when the statistics start over is one.
      for (let i = 0; i < this.open.length; i++) this.transmissions[i] = this.open[i];
    }
    this.rowCount = 0;
    this.sinceIso = new Date(this.wallNow()).toISOString();
    this.sinceT = this.t;
    this.publishActivity();
  }

  // --- internals ----------------------------------------------------------------

  configure(rate) {
    const { channels } = this.plan;
    this.rate = rate;
    let narrowest = Infinity;
    for (const ch of channels) narrowest = Math.min(narrowest, widthOf(ch));
    // The plan's size, else the size from the 25 ms frame (as planWindows
    // sizes it); then the cadence from the size.
    const fftSize = this.plan.fftSize ?? scanFftSize(rate, narrowest);
    this.fftSize = fftSize;
    this.frameSamples = Math.max(fftSize, Math.round((rate * scanFrameMs(fftSize)) / 1000));
    this.frameMs = (this.frameSamples * 1000) / rate;
    this.settleSamples = Math.round((rate * this.retuneSettleMs) / 1000);
    this.dwellSamples = Math.max(this.frameSamples, Math.round((rate * this.dwellMs) / 1000));
    const shape = { fftSize, window: 'blackman-harris', averaging: 1 };
    if (this.analyzer) this.analyzer.configure(shape);
    else this.analyzer = new SpectrumAnalyzer(shape);
    this.analyzer.reset();
    this.enbw = this.analyzer.enbw;
    if (this.power?.length !== fftSize) {
      this.power = new Float32Array(fftSize);
      this.scratch = new Float32Array(fftSize);
    }
    // The noise floor comes from the usable middle of the capture (the
    // edges roll off and would pull the median down).
    const halfUsable = (fftSize * scanUsableFraction(rate)) / 2;
    this.usableLo = Math.max(0, Math.ceil(fftSize / 2 - halfUsable));
    this.usableHi = Math.min(fftSize - 1, Math.floor(fftSize / 2 + halfUsable));
    this.layoutMeasured();
    this.sinceFrame = 0;
    if (Number.isNaN(this.settleLeft)) this.settleLeft = this.settleSamples;
  }

  // The local-maximum reach of channel i (Hz): LOCAL_MAX_BINS bins, or its
  // bandwidth when wider.
  reachOf(i) {
    const ch = this.plan.channels[i];
    const own = ch.mode || (Number.isFinite(ch.bandwidthHz) && ch.bandwidthHz > 0) ? widthOf(ch) : this.bandwidthHz;
    return Math.max(LOCAL_MAX_BINS * (this.rate / this.fftSize), own);
  }

  // Which channels each window measures, their bins and meter widths, and
  // each one's neighbours: on configure, and when the scan VFO's bandwidth
  // (the reach of a range's channels) changes.
  layoutMeasured() {
    const { channels, windows } = this.plan;
    const rate = this.rate;
    const fftSize = this.fftSize;
    const inCapture = (ch, centreHz) => Math.abs(ch.freqHz - centreHz) + widthOf(ch) / 2 <= rate / 2;
    const reaches = new Float64Array(channels.length);
    for (let i = 0; i < channels.length; i++) reaches[i] = this.reachOf(i);
    let widest = 0;
    this.windowMeasured = windows.map(w => {
      // Outside the window, whatever any of its channels compares itself with.
      let reach = 0;
      for (let i = w.from; i < w.to; i++) reach = Math.max(reach, reaches[i]);
      const below = [];
      for (let j = w.from - 1; j >= 0 && channels[w.from].freqHz - channels[j].freqHz < reach; j--) {
        if (inCapture(channels[j], w.centreHz)) below.push(j);
      }
      const above = [];
      for (let j = w.to; j < channels.length && channels[j].freqHz - channels[w.to - 1].freqHz < reach; j++) {
        if (inCapture(channels[j], w.centreHz)) above.push(j);
      }
      const list = new Int32Array(below.length + (w.to - w.from) + above.length);
      let at = 0;
      for (let k = below.length - 1; k >= 0; k--) list[at++] = below[k];
      for (let i = w.from; i < w.to; i++) list[at++] = i;
      for (const j of above) list[at++] = j;
      widest = Math.max(widest, list.length);
      return { list, first: below.length };
    });
    if (!this.levels || this.levels.length < widest) this.levels = new Float32Array(widest);
    this.windowBins = windows.map((w, k) => {
      const measured = Array.from(this.windowMeasured[k].list, i => channels[i]);
      return channelBins(measured, 0, measured.length, { fftSize, rateHz: rate, centreHz: w.centreHz, defaultBwHz: DEFAULT_WIDTH_HZ });
    });
    this.computeMeterBins();
    // Neighbour ranges over each measured list (positions in it): those
    // closer than the channel's own reach (a list is sorted by frequency).
    this.windowNeighbours = this.windowMeasured.map(({ list }) => {
      const hz = k => channels[list[k]].freqHz;
      const range = new Int32Array(list.length * 2);
      for (let k = 0; k < list.length; k++) {
        const reach = reaches[list[k]];
        let lo = k;
        while (lo > 0 && hz(k) - hz(lo - 1) < reach) lo--;
        let hi = k;
        while (hi + 1 < list.length && hz(hi + 1) - hz(k) < reach) hi++;
        range[k * 2] = lo;
        range[k * 2 + 1] = hi;
      }
      return range;
    });
  }

  // The meter widths in bins, per window and measured channel (positions
  // in its measured list, as channelPowersDb reads them).
  computeMeterBins() {
    const { channels } = this.plan;
    const binHz = this.rate / this.analyzer.fftSize;
    let any = false;
    this.windowMeterBins = this.windowMeasured.map(({ list }) => {
      const bins = new Float32Array(list.length);
      for (let k = 0; k < list.length; k++) {
        const i = list[k];
        // The channel's own width (the service measures it per mode and bandwidth),
        // else its mode's, else the scan VFO's.
        const own = channels[i].levelBwHz;
        const hz = (Number.isFinite(own) && own > 0 ? own : null) ?? this.levelBwHzByMode[channels[i].mode] ?? this.levelBwHz;
        bins[k] = hz > 0 ? hz / binHz : 0;
        if (hz > 0) any = true;
      }
      return bins;
    });
    this.anyMeter = any;
  }

  advance(samples) {
    this.t += (samples * 1000) / this.rate;
  }

  beginMeasure() {
    this.phase = 'measure';
    this.sinceFrame = 0;
    this.analyzer?.reset();
  }

  unpause() {
    this.state = this.holdIndex >= 0 ? 'holding' : 'sweeping';
    // The FIFO holds samples from before the pause: the next frame takes a
    // whole frame of fresh ones.
    if (this.phase === 'measure') this.beginMeasure();
  }

  hopTo(index) {
    const gen = this.gen;
    const { windows } = this.plan;
    // A run of frames above the threshold belongs to one visit.
    const old = windows[this.windowIndex];
    if (old) for (let i = old.from; i < old.to; i++) this.run[i] = 0;
    this.windowIndex = index;
    this.phase = 'hop';
    this.measured = 0;
    this.extraFrames = 0;
    let pending;
    try {
      pending = Promise.resolve(this.hopFn(windows[index].centreHz));
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(
      () => {
        if (gen !== this.gen || this.phase !== 'hop') return;
        this.phase = 'settle';
        this.settleLeft = this.rate > 0 ? this.settleSamples : Number.NaN;
      },
      () => {
        if (gen !== this.gen) return;
        this.stop('tuneFailed');
      },
    );
  }

  // One frame of the current window: measure, update the statistics, hold
  // or let go, and move the dwell on.
  frame() {
    const plan = this.plan;
    const w = plan.windows[this.windowIndex];
    if (!this.analyzer.powerFrame(this.power)) return;
    const floor = noiseFloorPerBin(this.power, this.usableLo, this.usableHi, this.scratch);
    // DC is no signal: the stick's spike (DC removal off) would hold the
    // channel next to it under Auto, the remover's notch would hide one.
    maskDc(this.power, floor);
    const level = this.level;
    level.floorPerBin = floor;
    const meterBins = this.windowMeterBins[this.windowIndex];
    level.noiseBins = meterBins;
    const bins = this.windowBins[this.windowIndex];
    channelPowersDb(this.power, bins, this.enbw, this.levels, this.anyMeter ? level : null);
    const dt = this.frameMs;
    const now = this.t;
    const auto = this.threshold.auto;
    const enbw = this.enbw;
    const levels = this.levels;
    const neighbours = this.windowNeighbours[this.windowIndex];
    let best = -1;
    let bestDb = -Infinity;
    let changed = false;
    // k indexes the measured list, which may start before the window.
    const { first } = this.windowMeasured[this.windowIndex];
    const ownEnd = first + (w.to - w.from);
    for (let k = first, i = w.from; i < w.to; k++, i++) {
      if (this.locked[i]) continue;
      const db = levels[k];
      this.levelDb[i] = db;
      let threshold = this.threshold.dbfs;
      if (auto) {
        // Floor + AUTO_MARGIN_DB across the channel's own bins, moved onto
        // the meter's scale like the reading itself.
        const count = bins[2 * k + 1] - bins[2 * k] + 1;
        const extra = meterBins[k] > 0 ? meterBins[k] - count : 0;
        threshold = 10 * Math.log10(Math.max((floor * (count * AUTO_FACTOR + extra)) / enbw, 1e-20));
      }
      this.watchedMs[i] += dt;
      // A neighbour in the window that reads higher (a tie goes to the
      // lower channel) holds the carrier: this one only sees its main lobe.
      // One outside the window must read OUTSIDE_PEAK_MARGIN_DB higher. A
      // locked-out neighbour counts too, so its carrier does not open the
      // next one.
      let peak = true;
      for (let j = neighbours[2 * k], last = neighbours[2 * k + 1]; j <= last; j++) {
        if (j === k) continue;
        const other = levels[j];
        const beaten = j >= first && j < ownEnd
          ? other > db || (other === db && j < k)
          : other >= db + OUTSIDE_PEAK_MARGIN_DB;
        if (beaten) {
          peak = false;
          break;
        }
      }
      if (peak && db > threshold) {
        const run = ++this.run[i];
        if (this.open[i]) {
          // Still open (also through a Reset, which zeroed its time).
          if (this.openMs[i] === 0) this.rowCount++;
          this.openMs[i] += dt;
        } else if (run >= HIT_FRAMES) {
          // Open: the frames that confirmed it were open too.
          this.open[i] = 1;
          if (this.openMs[i] === 0) this.rowCount++;
          this.openMs[i] += run * dt;
          const openedAt = now - (run - 1) * dt;
          if (openedAt - this.closedAt[i] >= ACTIVITY_GAP_MS) this.transmissions[i]++;
          if (this.onSignal === 'log' && openedAt - this.hitClosedAt[i] >= this.resumeMs) this.addHit(i, db);
          changed = true;
        }
        if (this.open[i] && !this.skipped[i] && run >= HIT_FRAMES && db > bestDb) {
          best = i;
          bestDb = db;
        }
      } else {
        this.run[i] = 0;
        this.skipped[i] = 0;
        if (this.open[i]) {
          this.open[i] = 0;
          this.closedAt[i] = now;
          this.hitClosedAt[i] = now;
          changed = true;
        }
      }
    }
    if (changed || this.rowCount > 0) this.activityDirty = true;
    // The frame's hits go out together. A callback may stop or restart the
    // scan: then this frame (its window, its strongest channel) is stale.
    const gen = this.gen;
    this.flushHits();
    if (gen !== this.gen) return;
    if (this.state === 'holding') {
      const i = this.holdIndex;
      this.holdDbfs = this.levelDb[i];
      if (this.onSignal === 'listen') {
        if (this.run[i] > 0) this.holdSilentMs = 0;
        else this.holdSilentMs += dt;
        if (this.holdSilentMs >= this.resumeMs) this.letGo();
      }
    } else if (this.state === 'sweeping' && this.onSignal !== 'log' && best >= 0) {
      this.holdOn(best, bestDb);
    }
    if (gen !== this.gen || this.state !== 'sweeping') return;
    this.measured += this.frameSamples;
    if (this.measured >= this.dwellSamples) this.endDwell();
  }

  endDwell() {
    const { windows } = this.plan;
    const w = windows[this.windowIndex];
    // A channel one frame short of HIT_FRAMES gets its frame before the
    // window moves on (a key-up in the dwell's last frame is not lost).
    if (this.extraFrames < HIT_FRAMES - 1) {
      for (let i = w.from; i < w.to; i++) {
        if (this.run[i] > 0 && !this.open[i] && !this.locked[i]) {
          this.extraFrames++;
          return;
        }
      }
    }
    const next = this.windowIndex + 1;
    if (next >= windows.length) {
      this.sweep++;
      this.sweepMs = this.t - this.sweepStartT;
      this.sweepStartT = this.t;
    }
    this.measured = 0;
    this.extraFrames = 0;
    if (windows.length > 1) this.hopTo(next % windows.length);
  }

  holdOn(i, db) {
    const gen = this.gen;
    this.state = 'holding';
    this.holdIndex = i;
    this.holdSilentMs = 0;
    this.holdDbfs = db;
    this.onHold(this.plan.channels[i]);
    if (gen !== this.gen) return;
    this.addHit(i, db);
    this.flushHits();
    if (gen !== this.gen) return;
    this.emitState();
  }

  // End the hold (and a pause with it): back to sweeping, from the dwell
  // where the hold found it.
  letGo() {
    const gen = this.gen;
    const wasPaused = this.state === 'paused';
    this.holdIndex = -1;
    this.holdSilentMs = 0;
    if (wasPaused) this.unpause();
    else this.state = 'sweeping';
    this.onRelease();
    if (gen !== this.gen) return;
    this.emitState();
  }

  closeChannel(i) {
    this.run[i] = 0;
    if (this.open?.[i]) {
      this.open[i] = 0;
      this.closedAt[i] = this.t;
      this.hitClosedAt[i] = this.t;
      this.activityDirty = true;
    }
  }

  addHit(i, db) {
    const ch = this.plan.channels[i];
    this.hitList.push({
      id: String(++this.hitSeq),
      at: new Date(this.wallNow()).toISOString(),
      key: ch.key,
      freqHz: ch.freqHz,
      dbfs: roundDb(db),
      label: ch.label ?? null,
      bookmarkId: ch.bookmarkId ?? null,
    });
    if (this.hitList.length > MAX_HITS) this.hitList.splice(0, this.hitList.length - MAX_HITS);
    this.hitsDirty = true;
  }

  flushHits() {
    if (!this.hitsDirty) return;
    this.hitsDirty = false;
    this.onHits(this.hitList.slice());
  }

  emitState() {
    this.lastStateT = this.t;
    this.onState(this.snapshot());
  }

  publishActivity() {
    this.activityDirty = false;
    this.lastActivityT = this.t;
    this.onActivity(this.activity());
  }

  publishTicks() {
    if (this.state === 'sweeping' || this.state === 'holding') {
      if (this.t - this.lastStateT >= STATE_EVERY_MS) this.emitState();
    }
    if (this.activityDirty && this.t - this.lastActivityT >= ACTIVITY_EVERY_MS) this.publishActivity();
  }
}
