// Copyright 2013 Google Inc., 2018 Sandeep Mistry, 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype, which added
// queued transfers, the sample-rate probes and the tuner bandwidth plumbing.
// Two deliberate deviations from the prototype: the sample-rate probes no
// longer console.group/log (this app's e2e consoleGuard fails on unexpected
// console output; engine modules stay silent and report through return
// values), and applyTunerBandwidth skips a tuner that has no setBandwidth.
// The R8xx setBandwidth is now the clean-room implementation.
// requestDevice keeps the browser's rejection as the error's cause, so a
// picker the user dismissed (NotFoundError) is told apart from one that
// failed (a SecurityError when the click's activation ran out).

import { RadioError, RadioErrorType } from '../errors.js';
import { RtlCom, ControlPriority } from '../usb/rtl-com.js';
import {
  XTAL_FREQ,
  BYTES_PER_SAMPLE,
  DirectSampling,
  USB_DEVICE_FILTERS,
  DEFAULT_SAMPLE_RATE,
  MIN_SAMPLE_RATE_LOW,
  MAX_SAMPLE_RATE_LOW,
  MIN_SAMPLE_RATE_HIGH,
  MAX_SAMPLE_RATE_HIGH,
  getOptimalBufferSize,
} from '../usb/constants.js';
import { detectTuner } from '../tuner/tuner.js';
import { LO_MAX_HZ } from '../tuner/r8xx-filter.js';
import { USB_TEST_RATES_HZ, USB_TEST_SECONDS_PER_RATE } from '../tuning.js';
import '../tuner/r820t.js';

// The stick's config EEPROM, as an 8-bit I2C address (7-bit 0x50; 0x50
// itself NAKs on a real stick), read 16 bytes at a time: the RTL2832U's I2C
// master returns at most 16 bytes a read (32 failed on a real stick).
const EEPROM_I2C_ADDR = 0xa0;
const EEPROM_READ_CHUNK = 16;

// The filter measurement's reads: a short read is topped up
// at most this many times, and each transfer gets a watchdog of 20× its
// expected duration, at least 1 s (transferIn itself has no timeout).
const MEASURE_READ_MAX_PIECES = 8;
const MEASURE_READ_WATCHDOG_MIN_MS = 1000;
const MEASURE_READ_WATCHDOG_FACTOR = 20;

export class RTL2832U {
  // Use RTL2832U.open(), never `new` directly: construction alone leaves
  // the chip unprogrammed (upstream enforces this with a private
  // constructor; JS documents it instead).
  constructor(com) {
    this.com = com;
    this.tuner = null;
    this.sampleRate = DEFAULT_SAMPLE_RATE;
    this.centerFrequency = 0;
    this.ppm = 0;
    this.gain = null;
    this.directSamplingMethod = DirectSampling.Off;
    this.directSampling = DirectSampling.Off;
    this.biasTeeEnabled = false;
    this.closed = false;
    this.useQueuedTransfers = true;
    // User-pinned tuner LPF bandwidth in Hz; 0 = auto-track the sample rate.
    // Recorded even while the tuner has no setBandwidth, so the choice holds.
    this.userBandwidth = 0;
    // The user's explicit RTL digital AGC choice, restored when leaving
    // direct-sampling mode (which forces AGC on internally).
    this.rtlAgcEnabled = false;
    // Blog V4: HF through the tuner's 28.8 MHz upconverter (see
    // setHfUpconverter); ignored by every other tuner.
    this.hfUpconverter = true;
    // The tuner filter measurement (measureTunerFilter) owns the stick
    // while this is set: the public setters refuse with DeviceBusy.
    this.measuring = false;
    // The tuner's last setBandwidth result (an R8xx BandwidthState).
    this.tunerBandwidthState = null;
    // The demod IF bytes (page 1 0x19..0x1b) the measurement last wrote,
    // so a step skips the unchanged ones; any normal setIfFrequency
    // clears it.
    this.ifByteCache = null;
  }

  // App extension (not in upstream webusb_rtlsdr): allowNoTuner opens a
  // stick whose tuner is not recognised ("basic mode"): sample flow, spectrum and recording work, while tuning and
  // gain stay unavailable. Every tuner call site already null-guards; only
  // the detect-and-throw in init() is skipped.
  static async open(device, { allowNoTuner = false } = {}) {
    const com = new RtlCom(device);
    await com.open();

    const rtl = new RTL2832U(com);

    try {
      await rtl.init(allowNoTuner);
    } catch (e) {
      await com.close();
      throw e;
    }

    return rtl;
  }

  static async requestDevice() {
    if (!navigator.usb) {
      throw RadioError.noUsbSupport();
    }

    try {
      const device = await navigator.usb.requestDevice({
        filters: USB_DEVICE_FILTERS,
      });

      return device;
    } catch (e) {
      const error = RadioError.noDeviceSelected();
      error.cause = e;
      throw error;
    }
  }

  async init(allowNoTuner = false) {
    await this.com.setUsbReg(0x2000, 0x09, 1);
    await this.com.setUsbReg(0x2158, 0x0200, 2);
    await this.com.setUsbReg(0x2148, 0x0210, 2);

    await this.com.setSysReg(0x300b, 0x22);
    await this.com.setSysReg(0x3000, 0xe8);

    await this.com.setDemodReg(1, 0x01, 0x14, 1);
    await this.com.setDemodReg(1, 0x01, 0x10, 1);

    await this.com.setDemodReg(1, 0x15, 0x00, 1);

    await this.com.setDemodReg(1, 0x16, 0x00, 1);
    await this.com.setDemodReg(1, 0x17, 0x00, 1);
    await this.com.setDemodReg(1, 0x18, 0x00, 1);

    await this.com.setDemodReg(1, 0x19, 0x00, 1);
    await this.com.setDemodReg(1, 0x1a, 0x00, 1);
    await this.com.setDemodReg(1, 0x1b, 0x00, 1);

    await this.com.setDemodReg(1, 0x1c, 0xca, 1);
    await this.com.setDemodReg(1, 0x1d, 0xdc, 1);
    await this.com.setDemodReg(1, 0x1e, 0xd7, 1);
    await this.com.setDemodReg(1, 0x1f, 0xd8, 1);
    await this.com.setDemodReg(1, 0x20, 0xe0, 1);
    await this.com.setDemodReg(1, 0x21, 0xf2, 1);
    await this.com.setDemodReg(1, 0x22, 0x0e, 1);
    await this.com.setDemodReg(1, 0x23, 0x35, 1);
    await this.com.setDemodReg(1, 0x24, 0x06, 1);
    await this.com.setDemodReg(1, 0x25, 0x50, 1);
    await this.com.setDemodReg(1, 0x26, 0x9c, 1);
    await this.com.setDemodReg(1, 0x27, 0x0d, 1);
    await this.com.setDemodReg(1, 0x28, 0x71, 1);
    await this.com.setDemodReg(1, 0x29, 0x11, 1);
    await this.com.setDemodReg(1, 0x2a, 0x14, 1);
    await this.com.setDemodReg(1, 0x2b, 0x71, 1);
    await this.com.setDemodReg(1, 0x2c, 0x74, 1);
    await this.com.setDemodReg(1, 0x2d, 0x19, 1);
    await this.com.setDemodReg(1, 0x2e, 0x41, 1);
    await this.com.setDemodReg(1, 0x2f, 0xa5, 1);

    await this.com.setDemodReg(0, 0x19, 0x05, 1);

    await this.com.setDemodReg(1, 0x93, 0xf0, 1);
    await this.com.setDemodReg(1, 0x94, 0x0f, 1);

    await this.com.setDemodReg(1, 0x11, 0x00, 1);
    await this.com.setDemodReg(1, 0x04, 0x00, 1);
    await this.com.setDemodReg(0, 0x61, 0x60, 1);
    await this.com.setDemodReg(0, 0x06, 0x80, 1);
    await this.com.setDemodReg(1, 0xb1, 0x1b, 1);
    await this.com.setDemodReg(0, 0x0d, 0x83, 1);

    // Reset GPIO0 (bias-tee) to a known-off state. The register block above
    // never touches GPIO, so a bias-tee left enabled by a previous session
    // would otherwise persist across a software reconnect (only a physical
    // replug clears it). This makes reconnect a truly clean start.
    await this.com.setGpioOutput(0);
    await this.com.setGpioBit(0, false);
    this.biasTeeEnabled = false;

    this.tuner = await detectTuner(this.com);

    if (!this.tuner) {
      if (!allowNoTuner) {
        throw RadioError.unsupportedDevice('Unknown tuner');
      }
      // Basic mode: no tuner programming at all (gain stays wherever the
      // hardware was left — "fixed gain"); the sample flow below still runs.
      await this.setFrequencyCorrection(this.ppm);
      return;
    }

    await this.tuner.open();

    await this.setGain(this.gain);
    await this.setFrequencyCorrection(this.ppm);
  }

  async setSampleRate(rate) {
    this.checkClosed();
    this.checkNotMeasuring();
    return this.setSampleRateUnchecked(rate, { applyBandwidth: true });
  }

  // The body of setSampleRate, for the filter measurement and its restore
  // (the public one refuses while a measurement runs). applyBandwidth:
  // re-apply the user's tuner bandwidth for the new rate (Auto picks its
  // configuration by the rate), which also retunes the LO and moves the
  // demod IF; the measurement switches rates without touching the filter.
  async setSampleRateUnchecked(rate, { applyBandwidth = true } = {}) {
    this.checkClosed();

    const isValidLow = rate >= MIN_SAMPLE_RATE_LOW && rate <= MAX_SAMPLE_RATE_LOW;
    const isValidHigh = rate >= MIN_SAMPLE_RATE_HIGH && rate <= MAX_SAMPLE_RATE_HIGH;

    if (!isValidLow && !isValidHigh) {
      throw RadioError.invalidParameter(
        'sampleRate',
        `must be ${MIN_SAMPLE_RATE_LOW}-${MAX_SAMPLE_RATE_LOW} or ${MIN_SAMPLE_RATE_HIGH}-${MAX_SAMPLE_RATE_HIGH} Hz`,
      );
    }

    // The resampler ratio and the reported real rate come from the NOMINAL
    // crystal: the 0x3e/0x3f ppm registers already steer the hardware to the
    // nominal rate, so the ppm-corrected crystal here would apply the
    // correction twice.
    let ratio = Math.floor((XTAL_FREQ * (1 << 22)) / rate);
    ratio &= 0x0ffffffc;

    // The resampler runs on the ratio with bit 27 copied into bit 28, so
    // the rate the stick actually delivers comes from that ratio; reading it
    // from the written value reports 2-3x the real rate for the whole
    // 225-300 kS/s band.
    const realRatio = ratio | ((ratio & 0x08000000) << 1);
    const realRate = Math.floor((XTAL_FREQ * (1 << 22)) / realRatio);

    // Serialize against the bulk stream and drain stale in-flight transfers:
    // reprogramming the resampler and soft-resetting the demod mid-stream
    // otherwise hands old-rate buffers to the DSP labelled with the new rate.
    await this.com.beginControlTransfer(ControlPriority.IMMEDIATE);

    try {
      await this.com.setDemodReg(1, 0x9f, (ratio >> 16) & 0xffff, 2);
      await this.com.setDemodReg(1, 0xa1, ratio & 0xffff, 2);

      await this.resetDemodulator();

      this.sampleRate = realRate;

      this.com.adjustForSampleRate(realRate);

      // The tuner's bandwidth for the new rate: Auto (0) chooses by the
      // rate, a manual width may stop or start fitting (a no-op for a
      // tuner without setBandwidth).
      if (applyBandwidth && this.tuner && this.directSampling === DirectSampling.Off) {
        await this.applyTunerBandwidth(this.userBandwidth);
      }

      // Clear the EPA FIFO so the first post-change buffer is not a mix of
      // old- and new-rate samples.
      await this.resetBuffer();
    } finally {
      this.com.endControlTransfer();
    }

    return realRate;
  }

  getSampleRate() {
    return this.sampleRate;
  }

  async setCenterFrequency(freq) {
    this.checkClosed();
    this.checkNotMeasuring();

    await this.com.beginControlTransfer(ControlPriority.IMMEDIATE);

    try {
      return await this.tuneLocked(freq);
    } finally {
      this.com.endControlTransfer();
    }
  }

  // The body of setCenterFrequency, for callers that already hold the
  // control lock (setHfUpconverter retunes inside its own; the lock is not
  // re-entrant).
  async tuneLocked(freq) {
    await this.maybeSetDirectSampling(freq);

    let actualFreq;

    if (this.directSampling !== DirectSampling.Off) {
      actualFreq = await this.setIfFrequency(freq);
    } else if (!this.tuner) {
      // App extension (basic mode): with no tuner
      // there is no PLL to program, so the requested center is recorded
      // and echoed back. Sample blocks carry it as their nominal center —
      // the spectrum axis is approximate until a known tuner is attached,
      // which the UI says next to the "basic mode" badge.
      actualFreq = freq;
    } else {
      const tuner = this.tuner;
      // The IF filter's centre rule caps the IF so the LO stays at or
      // below LO_MAX_HZ for the frequency being tuned: re-decide it before
      // the tune when this one would cross the ceiling, and after a capped
      // one (tuning back down re-centres the IF). Then the demod IF
      // follows, once the repeater is closed.
      const rebandwidth = typeof tuner.setBandwidth === 'function'
        && ((tuner.pllFrequencyFor?.(freq) ?? freq) + tuner.getIntermediateFrequency() > LO_MAX_HZ
          || tuner.getBandwidthState?.()?.loLimited === true);
      try {
        actualFreq = await this.withI2C(async () => {
          if (rebandwidth) {
            this.tunerBandwidthState = await tuner.setBandwidth(this.userBandwidth, {
              sampleRate: this.sampleRate,
              centerHz: freq,
            });
          }
          return tuner.setFrequency(freq);
        });
      } finally {
        if (rebandwidth) {
          try {
            await this.setIfFrequency(tuner.getIntermediateFrequency());
          } catch {
          }
        }
      }
    }

    this.centerFrequency = freq;

    // Flush pre-retune samples from the FIFO so the first post-retune
    // blocks belong to the new frequency (scanner squelch accuracy).
    await this.resetBuffer();

    return actualFreq;
  }

  getCenterFrequency() {
    return this.centerFrequency;
  }

  async setGain(gain) {
    this.checkClosed();
    this.checkNotMeasuring();

    await this.com.beginControlTransfer(ControlPriority.NORMAL);

    try {
      await this.setGainInternal(gain);
    } finally {
      this.com.endControlTransfer();
    }
  }

  async setGainInternal(gain) {
    this.gain = gain;

    await this.withI2C(async () => {
      if (this.directSampling !== DirectSampling.Off) {
        await this.enableRtlAgc(gain === null);
      } else if (this.tuner) {
        if (gain === null) {
          await this.tuner.setAutoGain();
        } else {
          await this.tuner.setManualGain(gain);
        }
      }
    });
  }

  getGain() {
    return this.gain;
  }

  // Toggle the RTL2832U internal digital AGC (demod page 0 reg 0x19).
  async setAgcMode(enabled) {
    this.checkClosed();
    this.checkNotMeasuring();
    this.rtlAgcEnabled = enabled;

    await this.com.beginControlTransfer(ControlPriority.NORMAL);

    try {
      await this.enableRtlAgc(enabled);
    } finally {
      this.com.endControlTransfer();
    }
  }

  // Run an arbitrary I2C (tuner) transaction under the control lock so it is
  // mutually exclusive with gain/frequency programming and the bulk stream.
  async runLockedI2C(fn) {
    this.checkClosed();
    this.checkNotMeasuring();

    await this.com.beginControlTransfer(ControlPriority.NORMAL);

    try {
      return await this.withI2C(fn);
    } finally {
      this.com.endControlTransfer();
    }
  }

  // Exception-safe open/close-I2C pair: the repeater is closed on the failure
  // path too (swallowing only the close error so it cannot mask the original
  // exception). A repeater left open corrupts subsequent demod register I/O.
  async withI2C(fn) {
    await this.com.openI2C();

    let result;

    try {
      result = await fn();
    } catch (e) {
      try {
        await this.com.closeI2C();
      } catch {
      }

      throw e;
    }

    await this.com.closeI2C();
    return result;
  }

  async setTunerBandwidth(bandwidth) {
    this.checkClosed();
    this.checkNotMeasuring();

    if (typeof bandwidth !== 'number' || !Number.isFinite(bandwidth) || bandwidth < 0) {
      throw RadioError.invalidParameter('bandwidth', 'must be 0 (Auto) or a positive width in Hz');
    }

    // 0 = Auto; an explicit width pins the filter. Recorded first, also in
    // direct sampling and without a tuner, so the choice holds and comes
    // back with the tuner (maybeSetDirectSampling re-applies it).
    this.userBandwidth = bandwidth;

    if (!this.tuner || this.directSampling !== DirectSampling.Off) {
      return;
    }

    await this.com.beginControlTransfer(ControlPriority.NORMAL);

    try {
      await this.applyTunerBandwidth(bandwidth);
    } finally {
      this.com.endControlTransfer();
    }
  }

  // Program the tuner's IF filter, retune the LO and move the demod IF to
  // match. Assumes the control lock is already held (setTunerBandwidth,
  // setSampleRateUnchecked, setTunerFilterTable). retune: false when the
  // caller tunes right after (leaving direct sampling, where
  // centerFrequency still holds the HF frequency).
  async applyTunerBandwidth(bandwidth, { retune = true, centerHz = this.centerFrequency } = {}) {
    if (!this.tuner || this.directSampling !== DirectSampling.Off) {
      return;
    }

    const tuner = this.tuner;

    // A tuner without an adjustable IF filter is left alone entirely: no
    // I2C, no retune, and the demod IF stays where it is.
    if (typeof tuner.setBandwidth !== 'function') {
      return;
    }

    try {
      await this.withI2C(async () => {
        // The tuner records the IF centre it chose for this bandwidth (the
        // LO ceiling needs the centre being tuned).
        this.tunerBandwidthState = await tuner.setBandwidth(bandwidth, {
          sampleRate: this.sampleRate,
          centerHz: centerHz || 0,
        });

        // Retune the LO (uses the tuner's now-updated IF) while the
        // repeater is still open so the wanted signal stays centred in
        // the new IF passband.
        if (retune && centerHz !== 0) {
          await tuner.setFrequency(centerHz);
        }
      });
    } finally {
      // Restore the demod-IF == tuner-IF invariant whether or not the
      // retune threw; best-effort because the device may already be gone.
      try {
        const ifFreq = tuner.getIntermediateFrequency();

        if (ifFreq > 0) {
          await this.setIfFrequency(ifFreq);
        }
      } catch {
      }
    }
  }

  // Hand the tuner this stick's measured IF-filter table (or null) and
  // re-apply the bandwidth with it in tuner mode. Resolves the tuner's
  // verdict ({ accepted, reason }); 'unsupported' without a tuner that
  // takes one.
  async setTunerFilterTable(table, context = {}) {
    this.checkClosed();
    this.checkNotMeasuring();

    const tuner = this.tuner;

    if (!tuner || typeof tuner.setFilterTable !== 'function') {
      return { accepted: false, reason: 'unsupported' };
    }

    await this.com.beginControlTransfer(ControlPriority.NORMAL);

    try {
      const info = tuner.setFilterTable(table, context);

      if (this.directSampling === DirectSampling.Off) {
        await this.applyTunerBandwidth(this.userBandwidth);
      }

      return info;
    } finally {
      this.com.endControlTransfer();
    }
  }

  getTunerFilterInfo() {
    return this.tuner?.getFilterTableInfo?.() ?? { accepted: false, reason: 'unsupported' };
  }

  getTunerBandwidthState() {
    return this.tuner?.getBandwidthState?.() ?? this.tunerBandwidthState ?? null;
  }

  isDirectSamplingActive() {
    return this.directSampling !== DirectSampling.Off;
  }

  async setFrequencyCorrection(ppm) {
    this.checkClosed();
    this.checkNotMeasuring();
    this.ppm = ppm;

    const ppmOffset = Math.floor(-1 * (ppm * (1 << 24)) / 1000000);

    await this.com.setDemodReg(1, 0x3e, (ppmOffset >> 8) & 0x3f, 1);
    await this.com.setDemodReg(1, 0x3f, ppmOffset & 0xff, 1);

    if (this.tuner) {
      // Apply ppm on top of the TUNER'S nominal reference (a classic
      // R828D runs from its own 16 MHz crystal, not the RTL's 28.8 MHz).
      this.tuner.setXtalFrequency(
        Math.floor(this.tuner.getNominalXtalFrequency() * (1 + ppm / 1000000)),
      );

      const ifFreq = this.tuner.getIntermediateFrequency();

      if (ifFreq !== 0) {
        await this.setIfFrequency(ifFreq);
      }

      if (this.centerFrequency !== 0) {
        await this.setCenterFrequency(this.centerFrequency);
      }
    }
  }

  getFrequencyCorrection() {
    return this.ppm;
  }

  async setDirectSamplingMethod(method) {
    this.checkClosed();
    this.checkNotMeasuring();

    if (this.directSamplingMethod === method) {
      return;
    }

    this.directSamplingMethod = method;

    if (this.centerFrequency !== 0) {
      await this.setCenterFrequency(this.centerFrequency);
    }
  }

  getDirectSamplingMethod() {
    return this.directSamplingMethod;
  }

  // App extension (Blog V4 front end): HF below 28.8 MHz through the
  // tuner's upconverter (true) or, with it off, by direct sampling below the
  // tuner's 24 MHz floor. Only a Blog V4 R828D takes it; every other stick
  // returns at once (no lock, no retune, no FIFO flush), as does a request
  // the tuner already matches. A real flip happens under the control lock,
  // after any tune in flight, and always to the LATEST request: two
  // opposite calls queued behind one tune end on the second. Inside the
  // lock the flag changes and the centre that tune left is tuned again,
  // which moves into or out of direct sampling as needed
  // (maybeSetDirectSampling reads the tuner's new minimum) — unless the new
  // path cannot reach it: below the tuner's floor with no direct-sampling
  // method set (a Blog V4 always runs with it Off), the R828D would refuse
  // the frequency. Then the flag still flips and nothing is programmed; the
  // caller recentres. Resolves to
  //   { retuned: true }                          the centre was tuned again;
  //   { retuned: false, reason: 'outOfRange' }   flipped, centre unreachable;
  //   { retuned: false, reason: 'notTuned' }     flipped, no centre yet;
  //   { retuned: false, reason: 'unchanged' }    not a V4, or already so.
  async setHfUpconverter(enabled) {
    this.checkClosed();
    this.checkNotMeasuring();
    this.hfUpconverter = enabled !== false;

    const tuner = this.tuner;
    const unchanged = { retuned: false, reason: 'unchanged' };

    if (!tuner?.isBlogV4 || typeof tuner.setUpconverterEnabled !== 'function') {
      return unchanged;
    }

    if (tuner.isUpconverterEnabled() === this.hfUpconverter) {
      return unchanged;
    }

    await this.com.beginControlTransfer(ControlPriority.IMMEDIATE);

    try {
      // The latest request, not this call's: a later call may have changed
      // it while this one waited for the lock.
      const want = this.hfUpconverter;

      if (tuner.isUpconverterEnabled() === want) {
        return unchanged;
      }

      tuner.setUpconverterEnabled(want);

      const centre = this.centerFrequency;

      if (centre === 0) {
        return { retuned: false, reason: 'notTuned' };
      }

      if (centre < tuner.getMinimumFrequency() && this.directSamplingMethod === DirectSampling.Off) {
        return { retuned: false, reason: 'outOfRange' };
      }

      await this.tuneLocked(centre);
      return { retuned: true };
    } finally {
      this.com.endControlTransfer();
    }
  }

  isHfUpconverterEnabled() {
    return this.hfUpconverter;
  }

  // Under the control lock: GPIO0 shares the SYS GPIO registers
  // (0x3001/0x3003/0x3004) with the Blog V4's GPIO5 upconverter switch,
  // which a retune writes inside its lock. Both are read-modify-write, so
  // an unlocked toggle could interleave with an input change and lose
  // either bit — and the tuner caches its input, so a lost GPIO5 bit would
  // never be written again.
  async enableBiasTee(enable) {
    this.checkClosed();
    this.checkNotMeasuring();

    await this.com.beginControlTransfer(ControlPriority.NORMAL);

    try {
      this.biasTeeEnabled = enable;
      await this.com.setGpioOutput(0);
      await this.com.setGpioBit(0, enable);
    } finally {
      this.com.endControlTransfer();
    }
  }

  isBiasTeeEnabled() {
    return this.biasTeeEnabled;
  }

  getTuner() {
    return this.tuner;
  }

  async resetBuffer() {
    this.checkClosed();
    await this.com.setUsbReg(0x2148, 0x0210, 2);
    await this.com.setUsbReg(0x2148, 0x0000, 2);
  }

  // Recover the bulk pipe after a failed read: drop stale queued transfers,
  // clear the endpoint halt (a halted endpoint rejects transferIn with
  // NetworkError, not a 'stall' status), then flush the FIFO.
  async recoverStream() {
    this.checkClosed();
    this.com.drainTransferQueue();
    await this.com.clearBulkHalt();
    await this.resetBuffer();
  }

  async readSamples(length) {
    this.checkClosed();

    const byteLength = length * BYTES_PER_SAMPLE;
    const data = this.useQueuedTransfers
      ? await this.com.getSamplesQueued(byteLength)
      : await this.com.getSamples(byteLength);

    return {
      data,
      frequency: this.centerFrequency,
      sampleRate: this.sampleRate,
      directSampling: this.directSampling !== DirectSampling.Off,
    };
  }

  getTransferStats() {
    return this.com.getTransferStats();
  }

  getDetailedTransferStats() {
    return this.com.getDetailedTransferStats();
  }

  // App extension (not in upstream webusb_rtlsdr): a configurable window
  // (the device-info dialog tests the design's five seconds per rate; the
  // connect-time probe keeps the quick 500 ms) and a cancellation check
  // so closing the dialog stops the sweep.
  async testSampleRateStability(rate, { durationMs = 500, cancelled } = {}) {
    this.checkNotMeasuring();
    const originalRate = this.sampleRate;
    const testDurationMs = durationMs;
    const bufferSize = getOptimalBufferSize(rate);
    const samplesPerBuffer = bufferSize / BYTES_PER_SAMPLE;

    try {
      await this.setSampleRate(rate);
      this.com.adjustForSampleRate(rate);
      await this.resetBuffer();
      this.com.resetTransferStats();

      const startTime = performance.now();
      let successCount = 0;
      let totalTransfers = 0;

      while (performance.now() - startTime < testDurationMs && !(typeof cancelled === 'function' && cancelled())) {
        try {
          await this.readSamples(samplesPerBuffer);
          successCount++;
        } catch {
        }
        totalTransfers++;
      }

      const stats = this.com.getDetailedTransferStats();
      const successRate = totalTransfers > 0 ? successCount / totalTransfers : 0;

      // Judge sustained throughput, not queue latency: with pipelined
      // transfers the measured per-transfer time is ~depth x block time, so
      // it labelled healthy high rates 'marginal'. Compare achieved bytes/s
      // against the nominal rate instead.
      const nominalBytesPerSecond = rate * BYTES_PER_SAMPLE;
      const throughputRatio = nominalBytesPerSecond > 0
        ? stats.bytesPerSecond / nominalBytesPerSecond
        : 0;

      let recommendation;

      if (successRate >= 0.99 && throughputRatio >= 0.98) {
        recommendation = 'excellent';
      } else if (successRate >= 0.95 && throughputRatio >= 0.90) {
        recommendation = 'good';
      } else if (successRate >= 0.85 && throughputRatio >= 0.80) {
        recommendation = 'marginal';
      } else {
        recommendation = 'not_recommended';
      }

      return {
        sampleRate: rate,
        achievable: successRate >= 0.85,
        successRate,
        avgTransferTimeMs: stats.avgTransferTimeMs,
        recommendation,
      };
    } finally {
      await this.setSampleRate(originalRate);
      this.com.adjustForSampleRate(originalRate);
    }
  }

  // App extension (not in upstream webusb_rtlsdr): the sweep covers
  // The design's six dialog rates at five seconds each, reports each finished
  // rate through onRate, and stops early when cancelled() turns true
  // (the dialog closed) — the caller keeps the partial results.
  async testAllSampleRates({ durationMs = USB_TEST_SECONDS_PER_RATE * 1000, onRate, cancelled } = {}) {
    this.checkNotMeasuring();
    // Only rates setSampleRate accepts (225001-300000 or 900001-3200000 Hz);
    // 512000 sat in the unsupported gap and aborted the whole scan.
    const testRates = USB_TEST_RATES_HZ;

    const results = [];

    for (const [index, rate] of testRates.entries()) {
      if (typeof cancelled === 'function' && cancelled()) break;
      try {
        const result = await this.testSampleRateStability(rate, { durationMs, cancelled });
        results.push(result);
      } catch (e) {
        results.push({
          sampleRate: rate,
          achievable: false,
          successRate: 0,
          avgTransferTimeMs: 0,
          recommendation: 'not_recommended',
        });
      }
      if (typeof onRate === 'function') onRate(results[results.length - 1], index, testRates.length);
    }

    return results;
  }

  // App extension (not in upstream webusb_rtlsdr): read the 256-byte
  // config EEPROM over I2C in 16-byte chunks (single-byte offsets; the
  // RTL2832U's I2C master returns at most 16 bytes a read, I2C_MAX_READ). The
  // I2C helpers take 8-bit addresses (the R820T is probed at 0x34, its
  // 7-bit 0x1A), so the EEPROM's 7-bit 0x50 is 0xA0 here. It runs under
  // the control lock, like every other tuner-bus transaction, so a retune
  // or a gain write cannot interleave with it. READ-ONLY by design —
  // The design's hint says writing it can brick a stick, so no write path
  // exists anywhere in this app. Returns the raw bytes; the flag layout is
  // unverified, so nothing here parses them (the Bias-T "forced on"
  // detection waits on a hardware-verified dump).
  async readEeprom() {
    this.checkNotMeasuring();
    const out = new Uint8Array(256);
    await this.runLockedI2C(async () => {
      for (let offset = 0; offset < 256; offset += EEPROM_READ_CHUNK) {
        const chunk = await this.com.getI2CRegBuffer(EEPROM_I2C_ADDR, offset, EEPROM_READ_CHUNK);
        out.set(new Uint8Array(chunk).subarray(0, EEPROM_READ_CHUNK), offset);
      }
    });
    return out;
  }

  async getMaxAchievableSampleRate() {
    this.checkNotMeasuring();
    const testRates = [3200000, 2880000, 2400000, 2048000, 1800000, 1536000];

    for (const rate of testRates) {
      const result = await this.testSampleRateStability(rate);

      if (result.achievable && result.recommendation !== 'not_recommended') {
        return rate;
      }
    }

    return 1536000;
  }

  /**
   * "Measure tuner filter": the stick is prepared,
   * the orchestrator (./filter-measurement.js, loaded here on the first
   * run) sweeps it through a port of internal calls, and the stick is
   * restored whatever the outcome. While it runs the public setters throw
   * DeviceBusy; readSamples does not (the parked radio loop never calls
   * it, and a throw there would kill the loop).
   *
   * Options pass through to the orchestrator (onProgress, cancelled,
   * targetsHz, maxRate, eepromHash, now, wallNow, plan, measureStep);
   * `runner` replaces the orchestrator (tests). Resolves the orchestrator's
   * result, or { status: 'failed', code } for unsupported-tuner,
   * direct-sampling or busy (nothing changed), usb (DeviceClosed,
   * UsbTransferError), internal (anything else unexpected; restored) and
   * restore (the rate could not be put back, the result is dropped).
   * Never rejects for these.
   */
  async measureTunerFilter({ runner = null, onProgress = null, ...options } = {}) {
    this.checkClosed();

    const tuner = this.tuner;

    if (!tuner || typeof tuner.programFilterCodes !== 'function') {
      return { status: 'failed', code: 'unsupported-tuner' };
    }

    if (this.directSampling !== DirectSampling.Off) {
      return { status: 'failed', code: 'direct-sampling' };
    }

    if (this.measuring) {
      return { status: 'failed', code: 'busy' };
    }

    this.measuring = true;
    const saved = {
      sampleRate: this.sampleRate,
      rtlAgcEnabled: this.rtlAgcEnabled,
      useQueuedTransfers: this.useQueuedTransfers,
    };
    let last = { phase: 'prepare', done: 0, total: 0, fraction: 0, etaMs: null, current: null };
    const report = progress => {
      last = progress;
      if (typeof onProgress === 'function') onProgress(progress);
    };

    let result;
    let restore = { ok: true, errors: [] };

    try {
      try {
        report(last);
        const orchestrator = await import('./filter-measurement.js');
        await this.prepareFilterMeasurement(orchestrator.MEAS_SAMPLE_RATE);
        const run = runner ?? orchestrator.measureTunerFilter;
        result = await run(this.filterMeasurePort(), { ...options, onProgress: report });
      } catch (e) {
        result = {
          status: 'failed',
          code: e?.type === RadioErrorType.DeviceClosed || e?.type === RadioErrorType.UsbTransferError ? 'usb' : 'internal',
          detail: e?.message ?? String(e),
        };
      }

      report({ ...last, phase: 'restore', etaMs: null });
      restore = await this.restoreAfterFilterMeasurement(saved);
    } finally {
      this.measuring = false;
    }

    if (!restore.ok) {
      return { status: 'failed', code: 'restore', detail: restore.errors.map(e => e?.message ?? String(e)).join('; ') };
    }

    return result;
  }

  // Prepare, in this order: ONE immediate control
  // lock (it waits up to 250 ms for any in-flight queued URB), queued
  // transfers off inside it, a FIFO reset, release; only then the rate.
  // setUseQueuedTransfers(false) alone forgets in-flight transfers without
  // waiting, and a FIFO reset with URBs pending can halt the endpoint.
  async prepareFilterMeasurement(rate) {
    await this.com.beginControlTransfer(ControlPriority.IMMEDIATE);

    try {
      this.setUseQueuedTransfers(false);
      await this.resetBuffer();
    } finally {
      this.com.endControlTransfer();
    }

    await this.setSampleRateUnchecked(rate, { applyBandwidth: false });

    await this.com.beginControlTransfer(ControlPriority.NORMAL);

    try {
      await this.enableRtlAgc(false);
    } finally {
      this.com.endControlTransfer();
    }

    this.ifByteCache = null;
  }

  // The orchestrator's port: internal calls only, never the
  // guarded public setters. The LO the port moves is the tuner's alone:
  // centerFrequency stays, so the restore retunes to it.
  filterMeasurePort() {
    const tuner = this.tuner;
    const locked = async (priority, fn) => {
      await this.com.beginControlTransfer(priority);

      try {
        return await fn();
      } finally {
        this.com.endControlTransfer();
      }
    };

    return {
      tuner: tuner.constructor.getInfo().name,
      calCode: tuner.getFilterCalCode(),
      // RF = LO - IF; above 345 MHz both R828D boards take the air input
      // with the V4 upconverter off (selectInput inside setFrequency).
      setLo: async loHz => {
        const ifHz = tuner.getIntermediateFrequency();
        const actual = await locked(ControlPriority.NORMAL, () => this.withI2C(() => tuner.setFrequency(loHz - ifHz)));
        await locked(ControlPriority.IMMEDIATE, () => this.resetBuffer());
        return (tuner.pllFrequencyFor?.(actual) ?? actual) + ifHz;
      },
      setFilter: codes => locked(ControlPriority.NORMAL, () => this.withI2C(() => tuner.programFilterCodes(codes))),
      setGains: ({ lna, mixer, vga }) => locked(ControlPriority.NORMAL, () => this.withI2C(async () => {
        await tuner.setLNAGain(lna);
        await tuner.setMixerGain(mixer);
        await tuner.setVGAGain(vga);
      })),
      // Never inside withI2C: setIfFrequency must not run with the
      // repeater open.
      setDemodIf: (hz, { resetFifo = true } = {}) => locked(ControlPriority.IMMEDIATE, async () => {
        const real = await this.setIfFrequencyCached(hz);
        if (resetFifo) await this.resetBuffer();
        return real;
      }),
      setRate: async rate => {
        this.ifByteCache = null;
        return this.setSampleRateUnchecked(rate, { applyBandwidth: false });
      },
      read: samples => this.readFull(samples),
    };
  }

  // The measurement's read: queued transfers are off, so each readSamples
  // is one transferIn (possibly short; RtlCom requests it in whole 512-byte
  // packets and keeps any surplus), topped up to the full count, at most
  // MEASURE_READ_MAX_PIECES transfers, each under a watchdog. No lock is
  // held (getSamples awaits the control lock itself).
  async readFull(samples) {
    const want = samples * BYTES_PER_SAMPLE;
    const out = new Uint8Array(want);
    let got = 0;

    for (let piece = 0; piece < MEASURE_READ_MAX_PIECES && got < want; piece++) {
      const remaining = Math.ceil((want - got) / BYTES_PER_SAMPLE);
      const expectedMs = (remaining / Math.max(1, this.sampleRate)) * 1000;
      const timeoutMs = Math.max(MEASURE_READ_WATCHDOG_MIN_MS, MEASURE_READ_WATCHDOG_FACTOR * expectedMs);
      const pending = this.readSamples(remaining);
      let timer = null;
      const watchdog = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); });
      let block;

      try {
        block = await Promise.race([pending, watchdog]);
      } catch (e) {
        // getSamples already cleared a halt and retried once: leave the
        // pipe clean for the step's retry, then report.
        await this.recoverStream().catch(() => {});
        throw e;
      } finally {
        clearTimeout(timer);
      }

      if (block === null) {
        // Abandoned, not awaited: a late rejection must not surface.
        pending.catch(() => {});
        await this.recoverStream();
        throw RadioError.usbTransferError('measurement read (watchdog)');
      }

      const bytes = block.data instanceof Uint8Array ? block.data : new Uint8Array(block.data);
      const n = Math.min(bytes.length, want - got);
      out.set(bytes.subarray(0, n), got);
      got += n;
    }

    if (got < want) {
      throw RadioError.usbTransferError('measurement read (short)');
    }

    return out;
  }

  // Restore, every step in its own try so a failing one does
  // not stop the next: the RTL AGC, the rate (which re-applies the user's
  // bandwidth, retunes the unchanged centre and reprograms the demod IF;
  // retried once), the gain, queued transfers and a FIFO reset.
  async restoreAfterFilterMeasurement(saved) {
    const errors = [];
    const attempt = async fn => {
      try {
        await fn();
        return true;
      } catch (e) {
        errors.push(e);
        return false;
      }
    };
    const locked = fn => async () => {
      await this.com.beginControlTransfer(ControlPriority.NORMAL);

      try {
        await fn();
      } finally {
        this.com.endControlTransfer();
      }
    };

    this.ifByteCache = null;
    await attempt(locked(() => this.enableRtlAgc(saved.rtlAgcEnabled)));
    const rate = () => this.setSampleRateUnchecked(saved.sampleRate, { applyBandwidth: true });
    const rateOk = await attempt(rate) || await attempt(rate);
    await attempt(locked(() => this.setGainInternal(this.gain)));
    await attempt(async () => {
      this.setUseQueuedTransfers(saved.useQueuedTransfers);
      await this.resetBuffer();
    });

    return { ok: rateOk, errors };
  }

  setUseQueuedTransfers(enabled) {
    if (!enabled && this.useQueuedTransfers) {
      this.com.drainTransferQueue();
    }

    this.useQueuedTransfers = enabled;
  }

  isUsingQueuedTransfers() {
    return this.useQueuedTransfers;
  }

  async openI2C() {
    this.checkClosed();
    await this.com.openI2C();
  }

  async closeI2C() {
    this.checkClosed();
    await this.com.closeI2C();
  }

  async close() {
    if (this.closed) {
      return;
    }

    this.closed = true;

    this.com.drainTransferQueue();

    try {
      if (this.tuner) {
        const tuner = this.tuner;
        await this.withI2C(() => tuner.close());
      }
    } catch {
      // Best-effort tuner standby: an unplug mid-close must not leave
      // the USB interface claimed.
    }

    await this.com.close();
  }

  checkClosed() {
    if (this.closed) {
      throw RadioError.deviceClosed();
    }
  }

  // Defence in depth behind the service's exclusive mode: nothing but the
  // measurement and its restore programs the stick while it runs.
  checkNotMeasuring() {
    if (this.measuring) {
      throw RadioError.deviceBusy();
    }
  }

  getXtalFrequency() {
    return Math.floor(XTAL_FREQ * (1 + this.ppm / 1000000));
  }

  async resetDemodulator() {
    await this.com.setDemodReg(1, 0x01, 0x14, 1);
    await this.com.setDemodReg(1, 0x01, 0x10, 1);
  }

  async setIfFrequency(freq) {
    // A normal write: the measurement's byte cache no longer describes
    // the registers.
    this.ifByteCache = null;
    const xtalFreq = this.getXtalFrequency();
    const multiplier = Math.floor(-1 * (freq * (1 << 22)) / xtalFreq);

    await this.com.setDemodReg(1, 0x19, (multiplier >> 16) & 0x3f, 1);
    await this.com.setDemodReg(1, 0x1a, (multiplier >> 8) & 0xff, 1);
    await this.com.setDemodReg(1, 0x1b, multiplier & 0xff, 1);

    return Math.floor((-1 * multiplier * xtalFreq) / (1 << 22));
  }

  // setIfFrequency for the measurement's steps: a byte equal to the last
  // one this run wrote to its register is skipped (each demod write is a
  // write plus a read-back, two round trips; a 250 kHz step usually
  // changes only the low two bytes).
  async setIfFrequencyCached(freq) {
    const xtalFreq = this.getXtalFrequency();
    const multiplier = Math.floor(-1 * (freq * (1 << 22)) / xtalFreq);
    const bytes = [(multiplier >> 16) & 0x3f, (multiplier >> 8) & 0xff, multiplier & 0xff];
    const cache = this.ifByteCache ?? [null, null, null];

    for (let i = 0; i < 3; i++) {
      if (cache[i] !== bytes[i]) {
        // Forget the byte before the write: a failed write leaves it unknown.
        cache[i] = null;
        this.ifByteCache = cache;
        await this.com.setDemodReg(1, 0x19 + i, bytes[i], 1);
        cache[i] = bytes[i];
      }
    }

    this.ifByteCache = cache;
    return Math.floor((-1 * multiplier * xtalFreq) / (1 << 22));
  }

  async maybeSetDirectSampling(frequency) {
    if (!this.tuner) {
      return;
    }

    const lowFrequency = frequency < this.tuner.getMinimumFrequency();
    const method = lowFrequency ? this.directSamplingMethod : DirectSampling.Off;

    if (this.directSampling === method) {
      return;
    }

    const tunerWasOn = this.directSampling === DirectSampling.Off;
    const useDirectSampling = method !== DirectSampling.Off;
    const previous = this.directSampling;
    const tuner = this.tuner;

    // Commit up front (setGainInternal below reads this.directSampling),
    // but roll back on failure so the next call retries the full switch —
    // both branches are idempotent (close() writes standby registers,
    // open() rewrites the whole init set).
    this.directSampling = method;

    try {
      if (useDirectSampling) {
        if (tunerWasOn) {
          await this.withI2C(() => tuner.close());
        }

        await this.com.setDemodReg(1, 0xb1, 0x1a, 1);
        await this.com.setDemodReg(1, 0x15, 0x00, 1);

        const regValue = method === DirectSampling.I ? 0x80 : 0x90;
        await this.com.setDemodReg(0, 0x06, regValue, 1);

        await this.enableRtlAgc(true);
      } else {
        await this.withI2C(() => tuner.open());
        // open() put the default filter back: the user's bandwidth again,
        // without a retune (centerFrequency still holds the HF frequency;
        // setCenterFrequency tunes right after).
        await this.applyTunerBandwidth(this.userBandwidth, { retune: false });

        const ifFreq = tuner.getIntermediateFrequency();

        if (ifFreq !== 0) {
          await this.setIfFrequency(ifFreq);
        }

        await this.com.setDemodReg(1, 0x15, 0x01, 1);
        await this.com.setDemodReg(0, 0x06, 0x80, 1);
        // Restore the user's explicit AGC choice rather than forcing
        // it off (entering direct sampling forces it on internally).
        await this.enableRtlAgc(this.rtlAgcEnabled);
        await this.setGainInternal(this.getGain());
      }
    } catch (e) {
      this.directSampling = previous;
      throw e;
    }
  }

  async enableRtlAgc(enable) {
    await this.com.setDemodReg(0, 0x19, enable ? 0x25 : 0x05, 1);
  }
}
