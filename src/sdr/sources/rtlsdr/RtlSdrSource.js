// App code, written for ATS Mini Controller (2026).
//
// The RTL stick as an IqSource: the engine's Radio (src/sdr/radio/radio.js, the RTL
// session shell, not edited) extended with the generic surface. Radio
// already is most of it: start/stop/isRunning, setFrequency, setSampleRate,
// setGain, the pause tokens and the 'radio' event keep their names and
// shapes. What this adds:
//
// - setStageGain(id, v) → setLNAGain / setMixerGain / setVGAGain;
//   readStageGains() → what the tuner reports;
// - applySetting(key, v) → the RTL feature setters (the HF path, bias-T,
//   PPM, the RTL2832U AGC, the tuner bandwidth, the measured filter table);
// - applySettings(settings) → a profile's receiver settings in the order
//   the service's applyReceiverSettings sends them;
// - setFrequency(hz) carries the direct-sampling branch the HF path picks
//   for that frequency, in recenter's order, so a caller that knows nothing
//   of RTL sticks reaches HF on a classic stick;
// - getStats().clippedFraction: the share of the last 2 s of samples on an
//   ADC rail (IQConverter's count, ClipMeter);
// - in Auto, the software IF gain loop (ifAgc.js): the
//   stream's clip count and peak per 100 ms window move the R8xx's IF VGA
//   code (getStats().ifGainCode); holdGainLoop(reason, held) freezes it;
// - capabilities (rtlsdrCapabilities.js), getStats(), readSetting(key), tool(id)
//   (rtlsdrTools.js), and refusals as SourceError ('out-of-range' outside
//   every range, 'invalid' for a value the stick does not take,
//   'unsupported' for what it has not got).
//
// Basic mode (a tuner it does not know) is `tunable: false` in the
// descriptor, for the panels to gate on; the calls themselves still reach
// Radio, as the service's do today: the RTL2832U records a nominal centre
// with no PLL to program (the spectrum axis follows it) and takes gain with
// no tuner behind it.
//
// Every mapping makes exactly the Radio calls the service makes today, in
// its order (tests/unit/sdrRtlSdrSource.test.js runs the live service's
// applyReceiverSettings and recenter beside them): the service goes
// through this class with its call log unchanged.
//
// Heavy: it extends Radio, so only the catalog's import() of load.js may
// reach it (tests/unit/sdrDriverBoundary.test.js).

import { Radio } from '../../radio/radio.js';
import { ClipMeter } from '../../dsp/converters.js';
import { DirectSampling } from '../../usb/constants.js';
import { DIRECT_SAMPLING_MAX_HZ } from '../../tuning.js';
import { SourceError } from '../sourceErrors.js';
import { HF_MODES, RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from './rtlsdrCapabilities.js';
import {
  coerceHfMode, directMethodFor, hfRuleSettings, isV4Device, isV4LiteDevice, isV4LiteStrings, isV4Strings,
} from './rtlsdrPaths.js';
import { describeDevice, preStartDeviceInfo, tunerNameOf } from './rtlsdrIdentity.js';
import { createRtlsdrTools } from './rtlsdrTools.js';
import { IF_AGC_WINDOW_MS, createIfAgc } from './ifAgc.js';

const STAGE_SETTERS = Object.freeze({ lna: 'setLNAGain', mixer: 'setMixerGain', vga: 'setVGAGain' });
const BRANCH = Object.freeze({ off: DirectSampling.Off, i: DirectSampling.I, q: DirectSampling.Q });
// The device tools (rtlsdrTools.js); 'calibrate' is in the capabilities too,
// but it runs on the stream (PPM against a carrier), not on the device.
const DEVICE_TOOLS = Object.freeze(['usbTest', 'eeprom', 'tunerFilter']);

const refuse = (code, message) => Promise.reject(new SourceError(code, message));

export class RtlSdrSource extends Radio {
  static staticCapabilities() {
    return RTLSDR_STATIC_CAPABILITIES;
  }

  /**
   * Radio's options ({ sampleRate, frequency, gain, fftSize, bufferSize })
   * plus `device`, the USBDevice the caller chose (its strings tell a Blog
   * V4 before the stick opens, as the service's connect decides it), and
   * `hfMode`, the profile's HF path (as stored: a stale branch on a V4 is
   * what the service sends too; applySetting('hfPath') coerces).
   */
  constructor({ device = null, hfMode = 'auto', ...options } = {}) {
    super(options);
    this.usbDevice = device;
    this.hfMode = HF_MODES.includes(hfMode) ? hfMode : 'auto';
    // Memory only, as the service's: the strings until the stick opens,
    // then the tuner and the basic-mode verdict too.
    this.deviceInfo = device ? preStartDeviceInfo(device) : null;
    this.basicMode = false;
    this.tools = null;
    this.clipMeter = new ClipMeter();
    // The software IF loop: its state machine, the window being counted
    // (one object, reused), the write in flight, and whether it ran on the
    // last block (a loop that comes back starts from what the tuner has).
    this.ifAgc = createIfAgc();
    this.ifWindow = { samples: 0, clipped: 0, peak: 0, skip: 0 };
    this.ifWriting = null;
    this.ifActive = false;
  }

  /** The descriptor of this stick now (frozen; the same object for the same identity and HF path). */
  get capabilities() {
    return rtlsdrCapabilities(this.deviceInfo, { hfMode: this.hfMode });
  }

  /** A Blog V4: its strings before the open, strings + R828D after (the service's isV4Stick). */
  isV4() {
    if (this.deviceInfo?.tuner) return isV4Device(this.deviceInfo);
    return this.usbDevice ? isV4Strings(this.usbDevice) : false;
  }

  /**
   * A Blog V4L (basic support): its strings before the open, strings + the
   * R828S its identity names after; never a V4. Its HF path stays off.
   */
  isV4L() {
    if (this.deviceInfo) return isV4LiteDevice(this.deviceInfo);
    return this.usbDevice ? isV4LiteStrings(this.usbDevice) : false;
  }

  /**
   * Open the stick the caller chose and stream. basicMode opens one whose
   * tuner is unknown (spectrum and recording, no tuning, no gain); the
   * verdict holds only when no tuner was found.
   */
  async start(target, options = {}) {
    if (!target) return refuse('invalid', 'start() needs the device the caller chose');
    this.ifAgc.release('stop');
    this.ifActive = false;
    this.usbDevice = target;
    this.deviceInfo = preStartDeviceInfo(target);
    await super.start(target, options);
    this.basicMode = Boolean(options.basicMode) && !this.getDevice()?.getTuner();
    this.deviceInfo = describeDevice(target, { tuner: tunerNameOf(this), basicMode: this.basicMode });
  }

  // The direct-sampling branch the HF path picks for a stick frequency.
  branchFor(deviceHz) {
    return BRANCH[directMethodFor(hfRuleSettings({ hfMode: this.hfMode }, this.isV4L()), deviceHz, this.isV4())];
  }

  /**
   * Tune the stick (device Hz: an external converter's shift is the
   * caller's, frequencyMap.js). Refused outside every range of the current
   * HF path. The branch follows in the service's recenter order: a target
   * the tuner takes is tuned first (the device leaves direct sampling by
   * itself there), a target below the floor gets its branch first, or the
   * tuner would be asked for an HF centre it refuses.
   * @returns {Promise<number>} the frequency programmed
   */
  async setFrequency(deviceHz) {
    if (typeof deviceHz !== 'number' || !Number.isFinite(deviceHz)) return refuse('invalid', `Not a frequency: ${String(deviceHz)}`);
    const reachable = this.capabilities.ranges.some(r => deviceHz >= r.fromHz && deviceHz <= r.toHz);
    if (!reachable) return refuse('out-of-range', `${deviceHz} Hz is outside the stick's ranges on this HF path`);
    const branch = this.branchFor(deviceHz);
    if (deviceHz >= DIRECT_SAMPLING_MAX_HZ) {
      const real = await super.setFrequency(deviceHz);
      await super.setDirectSamplingMethod(branch);
      this.ifRetuned();
      return real;
    }
    await super.setDirectSamplingMethod(branch);
    const real = await super.setFrequency(deviceHz);
    this.ifRetuned();
    return real;
  }

  /** Stop: the IF loop's write in flight lands before the device closes. */
  async stop() {
    this.ifAgc.hold('stop');
    if (this.ifWriting) await this.ifWriting;
    return super.stop();
  }

  /** Only the rates the stick offers. @returns {Promise<number>} the rate delivered */
  async setSampleRate(hz) {
    if (!this.capabilities.sampleRates.includes(hz)) return refuse('invalid', `Not an offered rate: ${String(hz)}`);
    const real = await super.setSampleRate(hz);
    this.ifRestart();
    return real;
  }

  /**
   * null = the tuner's AGC; else dB. Not range-checked: the R8xx takes its
   * nearest step, and a profile's stored gain (loadProfile keeps it as it
   * is) reaches the stick that way today.
   */
  async setGain(db) {
    if (db !== null && (typeof db !== 'number' || !Number.isFinite(db))) return refuse('invalid', `Not a gain: ${String(db)}`);
    return super.setGain(db);
  }

  /** One R8xx stage (capabilities.gain.stages: lna, mixer, vga), a whole code inside its range. */
  async setStageGain(stageId, value) {
    const stage = this.capabilities.gain.stages.find(s => s.id === stageId);
    if (!stage) return refuse('unsupported', `No gain stage ${String(stageId)}`);
    if (!Number.isInteger(value) || value < stage.min || value > stage.max) return refuse('invalid', `${stageId} outside ${stage.min}…${stage.max}`);
    return this[STAGE_SETTERS[stageId]](value);
  }

  /** The stage codes the tuner reports (a composite gain moves all three), or null. */
  readStageGains() {
    const tuner = this.getDevice()?.getTuner();
    try {
      const lna = tuner?.getLNAGain?.();
      const mixer = tuner?.getMixerGain?.();
      const vga = tuner?.getVGAGain?.();
      if (Number.isInteger(lna) && Number.isInteger(mixer) && Number.isInteger(vga)) return { lna, mixer, vga };
    } catch {
      // A tuner that fails to self-report.
    }
    return null;
  }

  /**
   * The RTL feature setters by key (IqSource SETTING_KEYS):
   * - 'hfPath' (HF_MODES; coerced on a V4 as setHfMode does): the
   *   upconverter is on for 'auto' only. Running, that is setHfMode's one
   *   call, its verdict ({ retuned, reason }) back; the branch follows on
   *   the next setFrequency, which the caller makes (the centre may have
   *   to move first). Stopped, the branch for the stored frequency is
   *   stored too, and start() applies both before the first tune;
   * - 'biasT' (boolean), 'ppm' (a finite number: decimals too), 'digitalAgc' (boolean);
   * - 'bandwidth' (0 = Auto, or one of capabilities.bandwidth.optionsHz);
   * - 'filterTable' ({ table, context }): the tuner's verdict back.
   * 'offsetTuning' and anything else: unsupported (Radio has no such feature).
   */
  async applySetting(key, value) {
    switch (key) {
      case 'hfPath': {
        const mode = coerceHfMode(value, this.isV4(), this.isV4L());
        if (mode === null) return refuse('invalid', `Not an HF path: ${String(value)}`);
        const running = this.isRunning();
        // Taken only once the stick took it: a refused switch leaves the
        // path, and the ranges and branch that follow it, as they were.
        const verdict = await this.setHfUpconverter(mode === 'auto');
        this.hfMode = mode;
        // A V4 flip retunes the stick by itself: another signal for the IF loop.
        if (verdict?.retuned === true) this.ifRetuned();
        if (!running) await super.setDirectSamplingMethod(this.branchFor(this.frequency));
        return verdict;
      }
      case 'biasT':
        return this.enableBiasTee(value === true);
      case 'ppm':
        if (typeof value !== 'number' || !Number.isFinite(value)) return refuse('invalid', `Not a ppm: ${String(value)}`);
        return this.setFrequencyCorrection(value);
      case 'digitalAgc':
        return this.setAgcMode(value === true);
      case 'bandwidth':
        if (value !== 0 && !this.capabilities.bandwidth.optionsHz.includes(value)) return refuse('invalid', `Not an offered width: ${String(value)}`);
        return this.setTunerBandwidth(value);
      case 'filterTable':
        return this.setTunerFilterTable(value?.table ?? null, value?.context ?? {});
      default:
        return refuse('unsupported', `No setting ${String(key)} on an RTL stick`);
    }
  }

  /**
   * A profile's receiver settings ({ ppm, rtlAgc, gainMode, gain, stageGain,
   * hfMode, tunerBandwidth }), in the one order the service's
   * applyReceiverSettings uses: ppm, RTL AGC, (reapply: the gain mode, gain
   * and stage gains), the HF path and the direct-sampling branch for the
   * stored frequency, the tuner bandwidth. Before start the radio stores
   * them and its start applies them before the rate and the first tune;
   * on reapply (after a filter measurement) each step runs on its own: one
   * that fails does not stop the next. The sample rate is the caller's
   * (the service's setSampleRate, with its scan and recording rules).
   */
  async applySettings(s, { reapply = false } = {}) {
    const step = reapply
      ? async fn => {
        try {
          await fn();
        } catch {
          // The stream's own error path reports a stick that is gone.
        }
      }
      : fn => fn();
    if ((this.getFrequencyCorrection?.() ?? 0) !== s.ppm) await step(() => this.setFrequencyCorrection(s.ppm));
    if ((this.isAgcModeEnabled?.() ?? false) !== s.rtlAgc) await step(() => this.setAgcMode(s.rtlAgc));
    if (reapply) {
      const manual = s.gainMode === 'manual';
      // Auto over a tuner already in Auto: setAutoGain would only put the
      // IF loop's code back to 11. After a filter
      // measurement the stages are manual, and Auto is set again.
      if (manual || !this.tunerInAuto()) await step(() => super.setGain(manual ? s.gain : null));
      if (manual) {
        await step(() => this.setLNAGain(s.stageGain.lna));
        await step(() => this.setMixerGain(s.stageGain.mixer));
        await step(() => this.setVGAGain(s.stageGain.vga));
      }
    }
    // As stored (the service sends a stale V4 branch as it is, too).
    this.hfMode = HF_MODES.includes(s.hfMode) ? s.hfMode : this.hfMode;
    await step(() => this.setHfUpconverter(s.hfMode === 'auto' && !this.isV4L()));
    await step(() => super.setDirectSamplingMethod(this.branchFor(this.frequency)));
    if (reapply || s.tunerBandwidth > 0) await step(() => this.setTunerBandwidth(s.tunerBandwidth));
  }

  /**
   * What the stick reports for a setting (IqSource#readSetting):
   * 'bandwidth' → the tuner's last filter state (the requested width, the
   * passband, the codes and warnings the Source panel shows), or null; any
   * other key → null.
   */
  readSetting(key) {
    if (key !== 'bandwidth') return null;
    try {
      return this.getDevice()?.getTunerBandwidthState?.() ?? null;
    } catch {
      // A device that is going away (a stale handle after a loss) reports nothing.
      return null;
    }
  }

  /** Radio's block handling, then the block's clip count into the 2 s meter and the IF loop. */
  processSampleBlock(block) {
    super.processSampleBlock(block);
    const pairs = block.data.length >> 1;
    this.clipMeter.add(pairs, this.iqConverter.clipped, block.sampleRate);
    this.feedIfLoop(pairs, this.iqConverter.clipped, this.iqConverter.peak, block.sampleRate);
  }

  /**
   * Freeze the software IF loop for a reason (a hopping scan, the filter
   * measurement, the USB test) or release it. @returns {boolean} true: this
   * source has such a loop
   */
  holdGainLoop(reason, held) {
    if (held) this.ifAgc.hold(String(reason));
    else this.ifAgc.release(String(reason));
    this.ifRestart();
    return true;
  }

  // The tuner the loop drives, when it may: running, Auto (the tuner's AGC
  // on LNA and mixer, no manual gain), the tuner path (not direct sampling),
  // a tuner that has the write, a full open.
  ifLoopTuner() {
    if (!this.isRunning() || this.gain !== null || this.basicMode) return null;
    const device = this.getDevice();
    if (!device || (device.directSampling ?? 0) !== DirectSampling.Off) return null;
    const tuner = device.getTuner?.();
    if (!tuner || typeof tuner.setIfVgaCode !== 'function' || !tuner.lnaAgcEnabled || !tuner.mixerAgcEnabled) return null;
    return tuner;
  }

  // The tuner runs on its own AGC with no manual gain: what setAutoGain leaves.
  tunerInAuto() {
    if (this.gain !== null) return false;
    const tuner = this.getDevice()?.getTuner?.();
    return Boolean(tuner?.lnaAgcEnabled && tuner?.mixerAgcEnabled && (tuner.getGain?.() ?? null) === null);
  }

  /** The windows start over (a rate change, a hold, a write); the code stays. */
  ifRestart() {
    const w = this.ifWindow;
    w.samples = 0;
    w.clipped = 0;
    w.peak = 0;
  }

  // The stick moved: fresh windows and the loop's retune rule (fast climb).
  ifRetuned() {
    this.ifRestart();
    // The block in the queue may still be the old frequency.
    this.ifWindow.skip = 1;
    this.ifAgc.retuned();
  }

  feedIfLoop(pairs, clipped, peak, rateHz) {
    const tuner = this.ifLoopTuner();
    if (!tuner) {
      this.ifActive = false;
      return;
    }
    const w = this.ifWindow;
    // A loop that (re)starts, or a code someone else wrote (setAutoGain puts
    // 11 back; a reopened tuner), takes the tuner's code as its own.
    if (!this.ifWriting && (!this.ifActive || tuner.getVGAGain() !== this.ifAgc.code)) {
      this.ifAgc.reset(tuner.getVGAGain());
      if (this.ifActive) this.ifAgc.retuned();
      this.ifRestart();
    }
    this.ifActive = true;
    if (this.ifWriting || this.ifAgc.held) return;
    if (w.skip > 0) {
      w.skip--;
      return;
    }
    w.samples += pairs;
    w.clipped += clipped;
    if (peak > w.peak) w.peak = peak;
    if (w.samples < (rateHz * IF_AGC_WINDOW_MS) / 1000) return;
    const next = this.ifAgc.update({ clippedFraction: w.clipped / w.samples, peak: w.peak });
    this.ifRestart();
    if (next !== null) this.writeIfCode(tuner);
  }

  // One write at a time under the control lock (withI2C), always the
  // loop's latest code; the block after it may predate it and is skipped.
  writeIfCode(tuner) {
    this.ifWriting = (async () => {
      try {
        while (this.isRunning() && !this.ifAgc.held && tuner.getVGAGain() !== this.ifAgc.code) {
          if (!(await this.withI2C(() => tuner.setIfVgaCode(this.ifAgc.code)))) break;
        }
      } catch {
        // A stick going away, or a filter measurement that took the device:
        // the stream's own error path reports the first, a hold the second.
      } finally {
        this.ifWriting = null;
        this.ifRestart();
        this.ifWindow.skip = 1;
      }
    })();
  }

  /**
   * The device's transfer stats (IqSource#getStats and more) plus
   * `clippedFraction` (0 … 1, the last 2 s of samples on an ADC rail) once a
   * block has streamed; null with no device.
   */
  getStats() {
    const device = this.getDevice();
    if (!device) return null;
    let stats;
    try {
      stats = device.getDetailedTransferStats();
    } catch {
      return null;
    }
    const clipped = this.clipMeter.fraction();
    if (!stats) return stats;
    const extra = {};
    if (clipped !== null) extra.clippedFraction = clipped;
    if (this.ifActive && this.ifLoopTuner()) extra.ifGainCode = this.ifAgc.code;
    return Object.keys(extra).length === 0 ? stats : { ...stats, ...extra };
  }

  /** usbTest, eeprom or tunerFilter (rtlsdrTools.js) when the capabilities list it; else null. */
  tool(id) {
    if (!DEVICE_TOOLS.includes(id) || !this.capabilities.tools[id]) return null;
    this.tools ??= createRtlsdrTools(this);
    return this.tools[id];
  }
}
