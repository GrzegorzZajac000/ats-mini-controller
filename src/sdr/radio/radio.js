// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc. One deliberate deviation from
// the prototype: start() and the streaming loop no longer
// console.group/log/warn (this app's e2e consoleGuard fails on unexpected
// console output; engine modules stay silent and report through events and
// RadioError).

import { RadioError, RadioErrorType } from '../errors.js';
import { RTL2832U } from '../device/rtl2832u.js';
import { DirectSampling, DEFAULT_SAMPLE_RATE, USB_DEVICE_FILTERS, BYTES_PER_SAMPLE, getOptimalBufferSize } from '../usb/constants.js';
import { IQConverter } from '../dsp/converters.js';
import { Decimator } from '../dsp/filters.js';
import { SpectrumAnalyzer } from '../demod/spectrum-analyzer.js';

/**
 * @typedef {'started'|'stopped'|'error'|'warning'|'samples'|'spectrum'|'audio'} RadioEventType
 * @typedef {Object} RadioEventDetail
 * @property {RadioEventType} type
 * @property {RadioError|undefined} error
 * @property {string|undefined} code       'warning' only: 'tuner-bandwidth-reset'
 * @property {Float32Array|undefined} I
 * @property {Float32Array|undefined} Q
 * @property {number|undefined} frequency
 * @property {number|undefined} sampleRate
 * @property {Object|undefined} data
 * @property {Float32Array|undefined} samples
 * @typedef {Object} RadioOptions
 * @property {number|undefined} sampleRate
 * @property {number|undefined} frequency
 * @property {number|null|undefined} gain
 * @property {number|undefined} fftSize
 * @property {number|undefined} bufferSize
 */

export class RadioEvent extends CustomEvent {
  constructor(detail) {
    super('radio', { detail });
  }
}

const RadioState = Object.freeze({
  Stopped: 0,
  Starting: 1,
  Running: 2,
  Stopping: 3,
});

export class Radio extends EventTarget {
  constructor(options = {}) {
    super();

    this.device = null;
    this.state = RadioState.Stopped;

    this.sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
    this.frequency = options.frequency ?? 100000000;
    this.gain = options.gain ?? null;
    this.ppm = 0;
    this.directSampling = DirectSampling.Off;
    this.biasTee = false;

    this.iqConverter = new IQConverter();
    this.spectrumAnalyzer = new SpectrumAnalyzer(options.fftSize ?? 2048);
    this.demodulator = null;
    this.decimator = null;
    this.decimationFactor = 1;
    this.effectiveDecimation = 1;
    this.snapInterval = 0;

    this.bufferSizeExplicit = options.bufferSize !== undefined;
    this.bufferSize = options.bufferSize ?? this.optimalReadLength(this.sampleRate);
    this.streamingLoop = null;
    this.stopRequested = false;
    this.startPromise = null;
    // App extension (not in upstream webusb_rtlsdr): the USB throughput
    // test, IQ playback and the tuner filter measurement pause the sample
    // flow. Each pause is a token (pauseStreaming); the loop parks while
    // any is held, so one holder ending (a playback finishing mid-
    // measurement) cannot restart the stream under another. stop()
    // releases them all so a paused loop exits.
    this.pauseTokens = new Set();
    this.pauseGate = null;
    this.resumeGate = null;
    // The loop is waiting at the gate (whenParked).
    this.parked = false;
    this.parkWaiters = [];

    this.spectrumEnabled = true;
    this.spectrumFps = 30;
    this.lastSpectrumTime = 0;
    this.lastSpectrum = null;

    // Coalesced gain writes: rapid slider drags only program the latest value.
    this.gainWriteInFlight = false;
    this.gainWritePromise = null;
    this.pendingGain = null;
    this.hasPendingGain = false;

    // Per-stage tuner settings persist across start()/stop() and are applied on start.
    this.pendingLNAGain = null;
    this.pendingMixerGain = null;
    this.pendingVGAGain = null;
    this.pendingTunerBandwidth = null;
    // The stick's measured IF-filter table (undefined = never set) and its
    // context ({ eepromHash }); applied before the bandwidth.
    this.pendingTunerFilterTable = undefined;
    this.pendingTunerFilterContext = {};
    this.rtlAgcEnabled = false;
    // Blog V4 HF upconverter (setHfUpconverter); kept across start()/stop().
    this.hfUpconverter = true;
    // The teardown in flight (beginStopping), or null.
    this.stoppingPromise = null;
  }

  optimalReadLength(sampleRate) {
    return Math.max(1, Math.floor(getOptimalBufferSize(sampleRate) / BYTES_PER_SAMPLE));
  }

  // App extensions (not in upstream webusb_rtlsdr): an already-granted
  // USBDevice opens WITHOUT the browser picker, so reconnecting a paired
  // stick never prompts (null keeps the upstream prompt behaviour), and
  // basicMode opens a stick with an unrecognised tuner for spectrum and
  // recording without tuning or gain.
  async start(usbDevice = null, { basicMode = false } = {}) {
    if (this.state !== RadioState.Stopped) {
      throw RadioError.deviceBusy();
    }

    this.state = RadioState.Starting;
    this.stopRequested = false;

    let resolveStart;
    this.startPromise = new Promise(resolve => { resolveStart = resolve; });

    try {
      const target = usbDevice ?? await RTL2832U.requestDevice();

      this.device = await RTL2832U.open(target, { allowNoTuner: basicMode });

      // Snapshot each value BEFORE the write that applies it: a setter that
      // runs during this window updates local state but skips hardware
      // (state is Starting), so a value read after the await could be one
      // the device never received. What is recorded is what was sent, and
      // anything that diverged is re-applied just before the transition to
      // Running.
      const applied = {
        sampleRate: 0,
        frequency: 0,
        gain: null,
        ppm: 0,
        agc: false,
        directSampling: DirectSampling.Off,
        biasTee: false,
        lna: null,
        mixer: null,
        vga: null,
        bandwidth: null,
        filterTable: undefined,
        hfUpconverter: true,
      };

      // Both before the first tune: a Blog V4 picks its HF path once, and a
      // VFO below the tuner's floor (24 MHz on an R820T) is tuned by direct
      // sampling at once instead of reaching the tuner, which refuses it.
      const hfUpconverter = this.hfUpconverter;
      await this.device.setHfUpconverter(hfUpconverter);
      applied.hfUpconverter = hfUpconverter;

      const directSampling = this.directSampling;
      if (directSampling !== DirectSampling.Off) {
        await this.device.setDirectSamplingMethod(directSampling);
      }
      applied.directSampling = directSampling;

      const sampleRate = this.sampleRate;
      await this.device.setSampleRate(sampleRate);
      const realRate = this.device.getSampleRate();
      applied.sampleRate = realRate;
      // Keep a rate requested meanwhile; the reconcile below sends it.
      if (this.sampleRate === sampleRate) {
        this.sampleRate = realRate;
      }

      if (!this.bufferSizeExplicit) {
        // Match the read length to the device's optimal transfer size so
        // the pipelined queue depth actually delivers its target latency.
        this.bufferSize = this.optimalReadLength(this.sampleRate);
      }

      this.updateDecimationChain();

      const frequency = this.frequency;
      await this.device.setCenterFrequency(frequency);
      applied.frequency = frequency;

      const gain = this.gain;
      await this.device.setGain(gain);
      applied.gain = gain;

      const stages = {
        lna: this.pendingLNAGain,
        mixer: this.pendingMixerGain,
        vga: this.pendingVGAGain,
        filterTable: this.pendingTunerFilterTable,
        bandwidth: this.pendingTunerBandwidth,
      };
      // A bandwidth the device refused fell back to Auto (0) in there.
      if ((await this.applyPendingStageSettings()).bandwidthReset) stages.bandwidth = 0;
      Object.assign(applied, stages);

      const agc = this.rtlAgcEnabled;
      if (agc) {
        await this.device.setAgcMode(true);
      }
      applied.agc = agc;

      const ppm = this.ppm;
      if (ppm !== 0) {
        await this.device.setFrequencyCorrection(ppm);
      }
      applied.ppm = ppm;

      const biasTee = this.biasTee;
      if (biasTee) {
        await this.device.enableBiasTee(true);
      }
      applied.biasTee = biasTee;

      await this.device.resetBuffer();

      // Re-apply anything a setter changed while start() was mid-flight.
      await this.reconcileStartupSettings(applied);

      this.state = RadioState.Running;

      this.dispatchEvent(new RadioEvent({ type: 'started' }));

      this.streamingLoop = this.runStreamingLoop();
    } catch (e) {
      this.state = RadioState.Stopped;

      if (this.device) {
        try {
          await this.device.close();
        } catch {
        }
        this.device = null;
      }

      const error = e instanceof RadioError ? e : RadioError.usbTransferError('start', e);
      this.dispatchEvent(new RadioEvent({ type: 'error', error }));
      throw error;
    } finally {
      resolveStart();
      this.startPromise = null;
    }
  }

  async stop() {
    if (this.state === RadioState.Stopped) {
      return;
    }

    // App extension: a teardown already under way (the loop's own, after
    // persistent errors, or another stop) is waited for, not skipped: a
    // reconnect on the same USBDevice must not race the old device.close().
    if (this.state === RadioState.Stopping) {
      await this.stoppingPromise;
      return;
    }

    // A stop() issued while start() is still bringing the device up must not
    // be a silent no-op: request the stop, then wait for start() to settle.
    this.stopRequested = true;
    this.releaseAllPauses();

    if (this.state === RadioState.Starting && this.startPromise) {
      try {
        await this.startPromise;
      } catch {
      }
    }

    if (this.state !== RadioState.Running) {
      // start() failed and already tore down.
      return;
    }

    this.state = RadioState.Stopping;
    const finished = this.beginStopping();

    try {
      if (this.streamingLoop) {
        await this.streamingLoop;
        this.streamingLoop = null;
      }

      // Let a coalesced gain write finish against the still-open device.
      if (this.gainWritePromise) {
        await this.gainWritePromise.catch(() => {});
        this.gainWritePromise = null;
      }

      if (this.device) {
        try {
          await this.device.close();
        } catch {
        }
        this.device = null;
      }

      this.state = RadioState.Stopped;
      this.lastSpectrum = null;
      this.dispatchEvent(new RadioEvent({ type: 'stopped' }));
    } finally {
      finished();
    }
  }

  // The teardown in flight, for stop() calls that arrive meanwhile. Returns
  // the function that settles it.
  beginStopping() {
    let settle;
    this.stoppingPromise = new Promise(resolve => { settle = resolve; });
    return () => {
      this.stoppingPromise = null;
      settle();
    };
  }

  isRunning() {
    return this.state === RadioState.Running;
  }

  // Bounded multi-pass reconcile of setters that raced the startup sequence:
  // each re-apply awaits, leaving a residual window a single pass would miss.
  async reconcileStartupSettings(applied) {
    for (let pass = 0; pass < 3 && this.device; pass++) {
      const device = this.device;
      let changed = false;

      // Same order as start(): the HF path and the direct-sampling method
      // before any tune. Each value is snapshotted before its write; one
      // changed during that write differs from what is recorded and is
      // sent on the next pass.
      if (this.hfUpconverter !== applied.hfUpconverter) {
        const hfUpconverter = this.hfUpconverter;
        await device.setHfUpconverter(hfUpconverter);
        applied.hfUpconverter = hfUpconverter;
        changed = true;
      }

      if (this.directSampling !== applied.directSampling) {
        const directSampling = this.directSampling;
        await device.setDirectSamplingMethod(directSampling);
        applied.directSampling = directSampling;
        changed = true;
      }

      if (this.sampleRate !== applied.sampleRate) {
        const sampleRate = this.sampleRate;
        await device.setSampleRate(sampleRate);
        const realRate = device.getSampleRate();
        applied.sampleRate = realRate;

        if (this.sampleRate === sampleRate) {
          this.sampleRate = realRate;
        }

        if (!this.bufferSizeExplicit) {
          this.bufferSize = this.optimalReadLength(this.sampleRate);
        }

        this.updateDecimationChain();
        changed = true;
      }

      if (this.frequency !== applied.frequency) {
        const frequency = this.frequency;
        const realFreq = await device.setCenterFrequency(frequency);
        applied.frequency = realFreq;

        if (this.frequency === frequency) {
          this.frequency = realFreq;
        }

        changed = true;
      }

      if (this.gain !== applied.gain) {
        const gain = this.gain;
        await device.setGain(gain);
        applied.gain = gain;
        changed = true;
      }

      if (this.ppm !== applied.ppm) {
        const ppm = this.ppm;
        await device.setFrequencyCorrection(ppm);
        applied.ppm = ppm;
        changed = true;
      }

      if (this.rtlAgcEnabled !== applied.agc) {
        const agc = this.rtlAgcEnabled;
        await device.setAgcMode(agc);
        applied.agc = agc;
        changed = true;
      }

      if (this.biasTee !== applied.biasTee) {
        const biasTee = this.biasTee;
        await device.enableBiasTee(biasTee);
        applied.biasTee = biasTee;
        changed = true;
      }

      if (
        this.pendingLNAGain !== applied.lna ||
        this.pendingMixerGain !== applied.mixer ||
        this.pendingVGAGain !== applied.vga ||
        this.pendingTunerFilterTable !== applied.filterTable ||
        this.pendingTunerBandwidth !== applied.bandwidth
      ) {
        const stages = {
          lna: this.pendingLNAGain,
          mixer: this.pendingMixerGain,
          vga: this.pendingVGAGain,
          filterTable: this.pendingTunerFilterTable,
          bandwidth: this.pendingTunerBandwidth,
        };
        if ((await this.applyPendingStageSettings()).bandwidthReset) stages.bandwidth = 0;
        Object.assign(applied, stages);
        changed = true;
      }

      if (!changed) {
        break;
      }
    }
  }

  /** Pause the sample flow; resolves nothing, returns this holder's token. */
  pauseStreaming() {
    const token = Symbol('pause');
    this.pauseTokens.add(token);
    if (!this.pauseGate) {
      this.pauseGate = new Promise(resolve => {
        this.resumeGate = resolve;
      });
    }
    return token;
  }

  /** Release one token; the loop resumes when none is left. An unknown or missing token is a no-op. */
  resumeStreaming(token) {
    if (!token || !this.pauseTokens.delete(token)) return;
    if (this.pauseTokens.size === 0) this.openPauseGate();
  }

  /** Release every token (stop()). */
  releaseAllPauses() {
    this.pauseTokens.clear();
    this.openPauseGate();
  }

  isStreamPaused() {
    return this.pauseTokens.size > 0;
  }

  // Kept for callers that read the old flag.
  get streamPaused() {
    return this.isStreamPaused();
  }

  openPauseGate() {
    const resume = this.resumeGate;
    this.pauseGate = null;
    this.resumeGate = null;
    resume?.();
  }

  /**
   * Resolves true once the loop waits at the pause gate (or when no loop
   * runs), false after timeoutMs: pauseStreaming() returns before an
   * in-flight readSamples finishes, and the measurement must not touch
   * the stick until the loop has let go of it.
   */
  whenParked({ timeoutMs = 2000 } = {}) {
    if (this.parked || !this.streamingLoop) return Promise.resolve(true);
    return new Promise(resolve => {
      const waiter = { resolve, timer: null };
      waiter.timer = setTimeout(() => {
        this.parkWaiters = this.parkWaiters.filter(w => w !== waiter);
        resolve(false);
      }, timeoutMs);
      this.parkWaiters.push(waiter);
    });
  }

  wakeParkWaiters() {
    const waiters = this.parkWaiters;
    this.parkWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(true);
    }
  }

  async runStreamingLoop() {
    const maxConsecutiveErrors = 5;
    let consecutiveErrors = 0;

    while (!this.stopRequested && this.device) {
      if (this.pauseTokens.size > 0 && this.pauseGate) {
        this.parked = true;
        this.wakeParkWaiters();
        await this.pauseGate;
        this.parked = false;
        continue;
      }
      try {
        const block = await this.device.readSamples(this.bufferSize);
        consecutiveErrors = 0;
        this.processSampleBlock(block);
      } catch (e) {
        if (this.stopRequested) {
          break;
        }

        consecutiveErrors++;

        const error = e instanceof RadioError ? e : RadioError.usbTransferError('read samples', e);

        // A transient hiccup (short read, stall recovery, marginal
        // throughput at 3.2 MS/s) is recovered silently; the 'error'
        // event fires only when the stream actually dies, so apps do
        // not surface scary errors for self-healed glitches.
        if (consecutiveErrors >= maxConsecutiveErrors) {
          this.dispatchEvent(new RadioEvent({ type: 'error', error }));
          break;
        }

        try {
          // Full pipe recovery (clearHalt + FIFO flush): a halted
          // bulk endpoint keeps rejecting transferIn with
          // NetworkError, which a bare FIFO reset does not fix.
          await this.device.recoverStream();
        } catch {
        }

        await new Promise(resolve => setTimeout(resolve, 5 * consecutiveErrors));
      }
    }

    // The loop died on persistent errors (not a user stop): tear down so
    // the Radio does not report a live stream over a dead pipe. Not via
    // stop() — it awaits this very promise. The synchronous state check +
    // immediate Stopping transition makes this race-safe with stop().
    if (!this.stopRequested && this.state === RadioState.Running) {
      this.state = RadioState.Stopping;
      this.streamingLoop = null;
      const finished = this.beginStopping();

      try {
        if (this.gainWritePromise) {
          await this.gainWritePromise.catch(() => {});
          this.gainWritePromise = null;
        }

        if (this.device) {
          try {
            await this.device.close();
          } catch {
          }
          this.device = null;
        }

        this.state = RadioState.Stopped;
        this.dispatchEvent(new RadioEvent({ type: 'stopped' }));
      } finally {
        finished();
      }
    }
  }

  processSampleBlock(block) {
    const { I, Q } = this.iqConverter.convert(block.data);

    this.dispatchEvent(new RadioEvent({
      type: 'samples',
      I,
      Q,
      frequency: block.frequency,
      sampleRate: block.sampleRate,
    }));

    // The FFT + spectrum dispatch is display-only; throttle it to the target
    // frame rate rather than running it for every USB block (125-400/s).
    if (this.spectrumEnabled) {
      const now = performance.now();

      if (now - this.lastSpectrumTime >= 1000 / this.spectrumFps) {
        this.lastSpectrumTime = now;

        const spectrumData = this.spectrumAnalyzer.analyze(
          I,
          Q,
          block.frequency,
          block.sampleRate,
        );

        this.lastSpectrum = spectrumData;

        this.dispatchEvent(new RadioEvent({
          type: 'spectrum',
          data: spectrumData,
        }));
      }
    }

    if (this.demodulator) {
      let demodI = I;
      let demodQ = Q;
      let demodRate = block.sampleRate;

      if (this.decimator && this.effectiveDecimation > 1) {
        const decimated = this.decimator.process(I, Q);
        demodI = decimated.I;
        demodQ = decimated.Q;
        demodRate = this.decimator.getEffectiveSampleRate();
      }

      // Keep the demodulator configured for its actual input rate even when
      // decimation is off, so a device-rate change never leaves stale gain /
      // filter coefficients behind.
      if (Math.abs(this.demodulator.getSampleRate() - demodRate) > 100) {
        this.demodulator.setSampleRate(demodRate);
      }

      const audio = this.demodulator.demodulate(demodI, demodQ);

      this.dispatchEvent(new RadioEvent({
        type: 'audio',
        samples: audio,
      }));
    }
  }

  // Rebuild the pre-demodulation IQ decimation chain. The effective factor is
  // the larger of the user's manual factor and the automatic per-mode channel
  // decimation derived from the demodulator's ideal input rate.
  updateDecimationChain() {
    const deviceRate = this.sampleRate;
    let factor = Math.max(1, Math.floor(this.decimationFactor));

    const demod = this.demodulator;

    if (demod && typeof demod.getIdealInputRate === 'function') {
      const ideal = demod.getIdealInputRate();

      if (ideal > 0) {
        factor = Math.max(factor, Math.max(1, Math.floor(deviceRate / ideal)));
      }
    }

    this.effectiveDecimation = factor;

    if (factor > 1) {
      if (this.decimator) {
        this.decimator.setFactor(deviceRate, factor);
      } else {
        this.decimator = new Decimator(deviceRate, factor);
      }
    } else {
      this.decimator = null;
    }

    if (this.demodulator) {
      const demodRate = deviceRate / factor;

      if (Math.abs(this.demodulator.getSampleRate() - demodRate) > 100) {
        this.demodulator.setSampleRate(demodRate);
      }
    }
  }

  async setFrequency(freq) {
    freq = this.snapFrequency(freq);
    this.frequency = freq;

    if (this.device && this.state === RadioState.Running) {
      const realFreq = await this.device.setCenterFrequency(freq);
      this.frequency = realFreq;
      return realFreq;
    }

    return freq;
  }

  getFrequency() {
    return this.frequency;
  }

  setSnapInterval(intervalHz) {
    this.snapInterval = Math.max(0, intervalHz);
  }

  getSnapInterval() {
    return this.snapInterval;
  }

  snapFrequency(freq) {
    if (this.snapInterval > 0) {
      return Math.round(freq / this.snapInterval) * this.snapInterval;
    }

    return freq;
  }

  async setSampleRate(rate) {
    this.sampleRate = rate;

    if (this.device && this.state === RadioState.Running) {
      const realRate = await this.device.setSampleRate(rate);
      this.sampleRate = realRate;

      if (!this.bufferSizeExplicit) {
        this.bufferSize = this.optimalReadLength(realRate);
      }

      this.updateDecimationChain();

      return realRate;
    }

    return rate;
  }

  getSampleRate() {
    return this.sampleRate;
  }

  setDecimationFactor(factor) {
    this.decimationFactor = Math.max(1, Math.floor(factor));
    this.updateDecimationChain();
  }

  getDecimationFactor() {
    return this.decimationFactor;
  }

  getEffectiveSampleRate() {
    return this.sampleRate / this.effectiveDecimation;
  }

  async setGain(gain) {
    this.gain = gain;

    if (!this.device || this.state !== RadioState.Running) {
      return;
    }

    // Coalesce rapid gain changes (slider drags): only the latest value is
    // programmed, and a new request is skipped while a write is in flight so
    // it cannot pile up control transfers that stall the sample stream.
    this.pendingGain = gain;
    this.hasPendingGain = true;

    if (this.gainWriteInFlight) {
      return;
    }

    this.gainWriteInFlight = true;

    // Track the drain loop so stop() can wait for the in-flight I2C write
    // instead of closing the device underneath it.
    this.gainWritePromise = (async () => {
      try {
        while (this.hasPendingGain && this.device && this.state === RadioState.Running) {
          const next = this.pendingGain;
          this.hasPendingGain = false;
          await this.device.setGain(next);
        }
      } finally {
        this.gainWriteInFlight = false;
      }
    })();

    return this.gainWritePromise;
  }

  getGain() {
    return this.gain;
  }

  // Enable/disable the RTL2832U's internal digital AGC: a gain stage in the
  // demodulator chip, independent of the tuner's gain, off by default.
  async setAgcMode(enabled) {
    this.rtlAgcEnabled = enabled;

    if (this.device && this.state === RadioState.Running) {
      await this.device.setAgcMode(enabled);
    }
  }

  isAgcModeEnabled() {
    return this.rtlAgcEnabled;
  }

  async setFrequencyCorrection(ppm) {
    this.ppm = ppm;

    if (this.device && this.state === RadioState.Running) {
      await this.device.setFrequencyCorrection(ppm);
    }
  }

  getFrequencyCorrection() {
    return this.ppm;
  }

  async setDirectSamplingMethod(method) {
    this.directSampling = method;

    if (this.device && this.state === RadioState.Running) {
      await this.device.setDirectSamplingMethod(method);
    }
  }

  getDirectSamplingMethod() {
    return this.directSampling;
  }

  async enableBiasTee(enable) {
    this.biasTee = enable;

    if (this.device && this.state === RadioState.Running) {
      await this.device.enableBiasTee(enable);
    }
  }

  isBiasTeeEnabled() {
    return this.biasTee;
  }

  // App extension (Blog V4 front end): true = HF below 28.8 MHz through the
  // stick's upconverter, false = HF by direct sampling. Safe before the
  // stick opens (the connect flow calls it first): the value is stored and
  // start() applies it before the first tune; while running it goes
  // straight to the device, which retunes. Other sticks ignore it.
  // Resolves to the device's result while running (see
  // RTL2832U#setHfUpconverter: { retuned: false, reason: 'outOfRange' }
  // means the current centre needs a recentre on the new path), else to
  // { retuned: false, reason: 'notRunning' }.
  async setHfUpconverter(enabled) {
    this.hfUpconverter = enabled !== false;

    if (this.device && this.state === RadioState.Running) {
      return this.device.setHfUpconverter(this.hfUpconverter);
    }

    return { retuned: false, reason: 'notRunning' };
  }

  isHfUpconverterEnabled() {
    return this.hfUpconverter;
  }

  setDemodulator(demod) {
    this.demodulator = demod;
    // Rebuilds the per-mode decimation chain and syncs the new demodulator's
    // sample rate to its actual (decimated) input rate.
    this.updateDecimationChain();
  }

  getDemodulator() {
    return this.demodulator;
  }

  // Most recently computed spectrum (dBFS, DC-centered), or null before the
  // first frame. Consumers like the scanner read the tuned channel's power and
  // noise floor from it without running their own FFT.
  getLatestSpectrum() {
    return this.lastSpectrum;
  }

  setFFTSize(size) {
    this.spectrumAnalyzer.setFFTSize(size);
  }

  getFFTSize() {
    return this.spectrumAnalyzer.getFFTSize();
  }

  setSpectrumAveraging(alpha) {
    this.spectrumAnalyzer.setAveraging(alpha);
  }

  setSpectrumEnabled(enabled) {
    this.spectrumEnabled = enabled;
  }

  isSpectrumEnabled() {
    return this.spectrumEnabled;
  }

  setSpectrumFrameRate(fps) {
    this.spectrumFps = Math.max(1, Math.min(60, fps));
  }

  getDevice() {
    return this.device;
  }

  async setLNAGain(gain) {
    this.pendingLNAGain = gain;

    if (!this.isRunningWithTuner('setLNAGain')) {
      return;
    }

    const tuner = this.device.getTuner();
    await this.withI2C(() => tuner.setLNAGain(gain));
  }

  async setMixerGain(gain) {
    this.pendingMixerGain = gain;

    if (!this.isRunningWithTuner('setMixerGain')) {
      return;
    }

    const tuner = this.device.getTuner();
    await this.withI2C(() => tuner.setMixerGain(gain));
  }

  async setVGAGain(gain) {
    this.pendingVGAGain = gain;

    if (!this.isRunningWithTuner('setVGAGain')) {
      return;
    }

    const tuner = this.device.getTuner();
    await this.withI2C(() => tuner.setVGAGain(gain));
  }

  async setTunerBandwidth(bandwidth) {
    this.pendingTunerBandwidth = bandwidth;

    if (this.device && this.state === RadioState.Running) {
      // The device coordinates the tuner LPF, the demod IF and the retune
      // under one control lock (a bandwidth change moves the IF center).
      await this.device.setTunerBandwidth(bandwidth);
    }
  }

  // The stick's measured IF-filter table (or null) and its context
  // ({ eepromHash }). Stored for start(), which applies it before the
  // bandwidth; while running it goes to the device, which re-applies the
  // bandwidth with it. Resolves the tuner's verdict ({ accepted, reason })
  // while running, else { accepted: false, reason: 'notRunning' }.
  async setTunerFilterTable(table, context = {}) {
    this.pendingTunerFilterTable = table ?? null;
    this.pendingTunerFilterContext = { ...context };

    if (this.device && this.state === RadioState.Running && typeof this.device.setTunerFilterTable === 'function') {
      return this.device.setTunerFilterTable(this.pendingTunerFilterTable, this.pendingTunerFilterContext);
    }

    return { accepted: false, reason: 'notRunning' };
  }

  isRunningWithTuner(method) {
    if (!this.device || this.state !== RadioState.Running) {
      return false;
    }

    const tuner = this.device.getTuner();
    return !!tuner && typeof tuner[method] === 'function';
  }

  async applyPendingStageSettings() {
    const tuner = this.device?.getTuner();
    const outcome = { bandwidthReset: false };

    if (!tuner) {
      return outcome;
    }

    if (this.pendingLNAGain !== null && tuner.setLNAGain) {
      await this.withI2C(() => tuner.setLNAGain(this.pendingLNAGain));
    }

    if (this.pendingMixerGain !== null && tuner.setMixerGain) {
      await this.withI2C(() => tuner.setMixerGain(this.pendingMixerGain));
    }

    if (this.pendingVGAGain !== null && tuner.setVGAGain) {
      await this.withI2C(() => tuner.setVGAGain(this.pendingVGAGain));
    }

    if (this.pendingTunerFilterTable !== undefined && this.device && typeof this.device.setTunerFilterTable === 'function') {
      await this.device.setTunerFilterTable(this.pendingTunerFilterTable, this.pendingTunerFilterContext);
    }

    if (this.pendingTunerBandwidth !== null && this.device) {
      try {
        await this.device.setTunerBandwidth(this.pendingTunerBandwidth);
      } catch (e) {
        // A stored width the device refuses must not fail the start: back
        // to Auto, and say so (the service resets its setting).
        if (!(e instanceof RadioError) || e.type !== RadioErrorType.InvalidParameter) throw e;
        this.pendingTunerBandwidth = 0;
        await this.device.setTunerBandwidth(0);
        outcome.bandwidthReset = true;
        this.dispatchEvent(new RadioEvent({ type: 'warning', code: 'tuner-bandwidth-reset' }));
      }
    }

    return outcome;
  }

  // Route per-stage tuner I2C through the device's control-lock so it is
  // mutually exclusive with setGain / setCenterFrequency and the bulk stream;
  // otherwise a closeI2C from one path can land mid-transaction of another and
  // silently drop tuner register writes.
  async withI2C(fn) {
    if (!this.device) {
      throw RadioError.deviceClosed();
    }

    return this.device.runLockedI2C(fn);
  }

  static isSupported() {
    return typeof navigator !== 'undefined' && 'usb' in navigator;
  }

  static getDeviceFilters() {
    return USB_DEVICE_FILTERS;
  }
}
