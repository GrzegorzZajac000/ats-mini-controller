// One VFO channel: a frequency-shifted, decimated, demodulated tap off the
// shared capture stream. The stick tunes ONE center frequency; every VFO is
// an offset from it, mixed to DC (FrequencyShifter), shaped (passband shift,
// impulse blanker), decimated toward the demodulator's ideal input rate
// (Decimator, which also supplies the channel filter), and demodulated. App
// code (not a port): webusb_rtlsdr drives a single demodulator, while the
// workspace runs several VFOs at once.
//
// The demodulator's own squelch gate stays OPEN (level 0): the channel owns
// one unified gate — dBFS or SNR metric, CTCSS tone gate, tail hang —
// driven by the demodulator's smoothed signal meter. Its thresholds are the
// VFO's whole-dB fields: the level against `squelchDbfs`, or the
// margin over the channel's own floor against `squelchSnrDb`; tail/CTCSS/
// Auto compose here because they need audio the demodulator would already
// have zeroed.
//
// Audio order after demodulation: CTCSS probe → noise reduction → auto
// notch → manual notches → high-pass → squelch gate (last, so the tail
// carries processed audio).
//
// A mode-specific stage runs only in the modes whose Radio section shows its
// control (the shared table in modeStages.js): the tone gate and
// the high-pass in NFM, NB/NR/the notches in every mode but RAW/IQ. The
// stored setting is left alone, so a CTCSS tone set in NFM neither mutes
// AM nor is lost: back in NFM it gates again. A stage the new mode brings
// back starts from a clean state.
//
// State lives in the stage instances, so a channel is continuous across
// blocks; changing offset/mode/rate rebuilds only the stage that moved. All
// scratch buffers are preallocated and reused — process() allocates nothing
// per block.

import { FrequencyShifter, Decimator, Downsampler, IIRFilter } from '../dsp/filters.js';
import { SpectralSubtractNR, ImpulseBlanker, AutoNotch, highpassCoeffs, notchCoeffs } from '../dsp/noise.js';
import { CtcssDetector } from '../dsp/ctcss.js';
import { createDemodulator, defaultBandwidthFor, isVfoMode } from './demod-factory.js';
import { modeUses } from './modeStages.js';
import {
  AGC_PRESETS,
  FILTER_SHAPE_TAPS,
  HIGHPASS_CUTOFF_HZ,
  agcDecayMsToRate,
} from '../tuning.js';

export const VFO_AUDIO_RATE = 48000;

const FM_MODES = ['nfm', 'wfm'];
const RAW_MODES = ['raw', 'iq'];
const CW_MODES = ['cw', 'cwr', 'ncw', 'ncwr'];
const REVERSE_CW_MODES = ['cwr', 'ncwr'];
// The gated stages process() asks about on every block: resolved once per
// mode change into plain booleans.
const GATED_STAGES = ['passband', 'ctcss', 'highpass', 'nb', 'nr', 'notch', 'manual'];
const stagesFor = mode => Object.fromEntries(GATED_STAGES.map(stage => [stage, modeUses(stage, mode)]));
// The noise floor rises back at this rate (dB/s) once the band goes quiet;
// it falls to a new minimum within a block.
const FLOOR_RISE_DB_PER_SEC = 3;

export class VfoChannel {
  constructor({
    sampleRate, offsetHz = 0, mode = 'nfm', bandwidth,
    // A bare channel gates where the old level 0 did (−80 dBFS, 0 dB SNR);
    // the service always passes the VFO's own values.
    squelchDbfs = -80, squelchSnrDb = 0,
    squelchEnabled = true, squelchOpenOn = 'level', squelchTailMs = 200,
    ctcssHz = 0,
    agcPreset = 'medium', agcThresholdDbfs = -60, agcDecayMs = 250, agcHangMs = 0,
    nrEnabled = false, nrProfile = 'normal',
    nbEnabled = false, autoNotch = false, manualNotches = [],
    filterShape = 'normal', passbandHz = 0,
    deviationKhz = 5, deEmphasisUs = 50, highpass = true,
    stereo = true, cwPitchHz = 700, rawOutput = 'iq',
  } = {}) {
    this.sampleRate = sampleRate;
    this.offsetHz = offsetHz;
    this.mode = isVfoMode(mode) ? mode : 'nfm';
    // No width given: the mode's default. An undefined width
    // reached setBandwidth on every rebuild and made WFM's deviation and
    // AM's filter NaN. A defaulted width follows a later mode switch that
    // names none; a given one is kept.
    this.bandwidthDefaulted = !Number.isFinite(bandwidth);
    this.bandwidth = this.bandwidthDefaulted ? defaultBandwidthFor(this.mode) : bandwidth;
    this.shifter = new FrequencyShifter(sampleRate, -offsetHz);
    this.pbsPre = new FrequencyShifter(sampleRate, 0);
    this.decimator = null;
    this.factor = 1;
    this.demodulator = null;
    this.agcOrig = null;
    this.shiftI = new Float32Array(0);
    this.shiftQ = new Float32Array(0);
    this.pbsI = new Float32Array(0);
    this.pbsQ = new Float32Array(0);
    this.dsI = null;
    this.dsQ = null;
    this.stereoRight = null;
    // getComposite()'s answer, reused (WFM only).
    this.composite = { samples: null, rate: 0 };
    // The NFM discriminator tap: off until a decoder wants it.
    // The audio stages run in place on the demodulator's output, so the tap
    // is a copy into one growing buffer, taken only while wanted; views of
    // it are cached per block length (the 48 kHz block alternates between
    // two lengths), so a wanted tap allocates nothing per block either.
    this.discWanted = false;
    this.discBuf = null;
    this.discView = null;
    this.discViews = new Map();
    // Audio stages (bypassed unless enabled; the high-pass defaults on).
    this.blanker = new ImpulseBlanker();
    this.ctcss = new CtcssDetector({ sampleRate: VFO_AUDIO_RATE, frequency: ctcssHz > 0 ? ctcssHz : 67.0 });
    this.nr = new SpectralSubtractNR(nrProfile);
    this.autoNotchProc = new AutoNotch(VFO_AUDIO_RATE);
    const hp = highpassCoeffs(HIGHPASS_CUTOFF_HZ, VFO_AUDIO_RATE);
    this.highpassProc = new IIRFilter(hp.b, hp.a);
    this.manuals = [];
    this.squelchEnabled = squelchEnabled;
    this.squelchDbfs = squelchDbfs;
    this.squelchSnrDb = squelchSnrDb;
    this.squelchOpenOn = squelchOpenOn;
    this.squelchTailMs = squelchTailMs;
    this.tailLeft = 0;
    this.gateOpen = true;
    this.ctcssHz = ctcssHz > 0 ? ctcssHz : 0;
    this.ctcssOpen = true;
    this.noiseFloor = -100;
    this.floorSnapPending = true;
    this.lastBlockAt = 0;
    this.agcPreset = agcPreset;
    this.agcThresholdDbfs = agcThresholdDbfs;
    this.agcDecayMs = agcDecayMs;
    this.agcHangMs = agcHangMs;
    this.nrEnabled = nrEnabled;
    this.nbEnabled = nbEnabled;
    this.autoNotch = autoNotch;
    this.filterShape = filterShape;
    this.passbandHz = 0;
    this.deviationKhz = deviationKhz;
    this.deEmphasisUs = deEmphasisUs;
    this.highpass = highpass;
    this.stereo = stereo;
    this.cwPitchHz = cwPitchHz;
    this.rawOutput = rawOutput;
    this.setMode(this.mode, this.bandwidth);
    this.setManualNotches(manualNotches);
    // The NCO coefficient must follow the stored value (direct assignment
    // leaves the pre-shifter at 0 while pbsActive() reports true).
    this.setPassbandHz(passbandHz);
  }

  /** Retune the channel offset (Hz from capture center). Glitchless: the NCO phase is continuous. */
  setOffset(offsetHz) {
    if (offsetHz === this.offsetHz) return;
    this.offsetHz = offsetHz;
    this.shifter.setFrequency(this.sampleRate, -offsetHz);
  }

  getOffset() {
    return this.offsetHz;
  }

  /** Follow a device sample-rate change: rebuild shift + decimation + demod rate. */
  setSampleRate(sampleRate) {
    if (sampleRate === this.sampleRate) return;
    this.sampleRate = sampleRate;
    this.shifter.setFrequency(sampleRate, -this.offsetHz);
    this.pbsPre.setFrequency(sampleRate, -this.passbandHz);
    this.rebuildChain();
  }

  setMode(mode, bandwidth) {
    if (!isVfoMode(mode)) return;
    this.mode = mode;
    const before = this.uses ?? null;
    this.uses = stagesFor(mode);
    if (before) this.resetReturningStages(before);
    if (Number.isFinite(bandwidth)) {
      this.bandwidth = bandwidth;
    } else if (this.bandwidthDefaulted) {
      this.bandwidth = defaultBandwidthFor(mode);
    }
    this.rebuildChain();
  }

  getMode() {
    return this.mode;
  }

  // A stage the mode switch turns back on starts clean, as its setter does
  // on enable: its state is from the last block of an earlier mode.
  resetReturningStages(before) {
    const back = stage => this.uses[stage] && !before[stage];
    if (back('ctcss')) {
      this.ctcss.reset();
      this.ctcssOpen = true;
    }
    if (back('highpass')) this.highpassProc.reset();
    if (back('nb')) this.blanker.reset();
    if (back('nr')) this.nr.reset();
    if (back('notch')) this.autoNotchProc.reset();
    if (back('manual')) for (const manual of this.manuals) manual.reset();
  }

  /**
   * Channel width, Hz. FM routes to the discriminator (NFM: the deviation
   * select wins — the service keeps the two rows consistent; WFM: 40% of
   * the width); filter modes take the width itself; RAW ignores it (full
   * device rate by design).
   */
  setBandwidth(bandwidth) {
    if (bandwidth !== this.bandwidth) this.bandwidthDefaulted = false;
    this.bandwidth = bandwidth;
    const demod = this.demodulator;
    if (!demod) return;
    if (typeof demod.setMaxDeviation === 'function') {
      demod.setMaxDeviation(this.mode === 'nfm' ? Math.round(this.deviationKhz * 1000) : Math.round(bandwidth * 0.4));
    } else if (typeof demod.setBandwidth === 'function') {
      demod.setBandwidth(bandwidth);
    }
  }

  setDeviationKhz(khz) {
    this.deviationKhz = khz;
    if (this.mode === 'nfm' && typeof this.demodulator?.setMaxDeviation === 'function') {
      this.demodulator.setMaxDeviation(Math.round(khz * 1000));
    }
  }

  setDeEmphasisUs(us) {
    this.deEmphasisUs = us;
    if (FM_MODES.includes(this.mode) && typeof this.demodulator?.setDeemphasisTimeConstant === 'function') {
      this.demodulator.setDeemphasisTimeConstant(us);
    }
  }

  setCwPitchHz(hz) {
    this.cwPitchHz = hz;
    // CWR mirrors the sideband with a negative BFO (the demod keeps the sign).
    if (CW_MODES.includes(this.mode) && typeof this.demodulator?.setBFOFrequency === 'function') {
      this.demodulator.setBFOFrequency(REVERSE_CW_MODES.includes(this.mode) ? -hz : hz);
    }
  }

  setStereo(enabled) {
    this.stereo = enabled === true;
    if (typeof this.demodulator?.setStereoProbe === 'function') {
      this.demodulator.setStereoProbe(this.stereo && this.mode === 'wfm');
    }
  }

  /**
   * RAW-mode output routing. 'i'/'q'/'magnitude'/'phase' map onto the RAW
   * demodulator; 'iq' decodes both branches to true stereo (I = left,
   * Q = right). The demodulator keeps metering in magnitude mode, so level
   * and squelch behave; no output runs NB, NR, the notches or the
   * high-pass — raw stays raw for measurement.
   */
  setRawOutput(output) {
    this.rawOutput = output;
    const demod = this.demodulator;
    if (!demod || !RAW_MODES.includes(this.mode)) {
      this.dsI = null;
      this.dsQ = null;
      this.stereoRight = null;
      return;
    }
    if (output === 'iq') {
      if (typeof demod.setMode === 'function') demod.setMode('magnitude');
      const rate = this.sampleRate / this.factor;
      this.dsI = new Downsampler(rate, VFO_AUDIO_RATE);
      this.dsQ = new Downsampler(rate, VFO_AUDIO_RATE);
    } else {
      if (typeof demod.setMode === 'function') demod.setMode(output);
      this.dsI = null;
      this.dsQ = null;
      this.stereoRight = null;
    }
  }

  /** True when process() yields a stereo pair (RAW/IQ mode, 'iq' output). */
  isStereoOut() {
    return RAW_MODES.includes(this.mode) && this.rawOutput === 'iq' && !!this.dsI;
  }

  /**
   * The R branch of the last process() call (same contract as the returned
   * L buffer: owned, copy before retaining). Null unless isStereoOut().
   */
  getStereoRight() {
    return this.stereoRight;
  }

  setFilterShape(shape) {
    this.filterShape = shape;
    if (typeof this.demodulator?.setFilterShape === 'function') {
      this.demodulator.setFilterShape(FILTER_SHAPE_TAPS[shape] ?? 1);
    }
  }

  /**
   * Passband shift, Hz (filter modes only): an extra pre-filter shift, so
   * the filter — not the dial — moves (the wanted signal still lands at DC
   * for the demodulator; there is deliberately no shift back). Bypassed
   * bit-identically at 0 or for FM/RAW.
   */
  setPassbandHz(hz) {
    if (hz === this.passbandHz) return;
    this.passbandHz = hz;
    this.pbsPre.setFrequency(this.sampleRate, -hz);
  }

  pbsActive() {
    return this.passbandHz !== 0 && this.uses.passband;
  }

  // --- squelch ---------------------------------------------------------------

  setSquelchEnabled(enabled) {
    this.squelchEnabled = enabled === true;
  }

  /** The "Open on: level" threshold, dBFS (the service clamps and rounds it). */
  setSquelchDbfs(dbfs) {
    if (Number.isFinite(dbfs)) this.squelchDbfs = dbfs;
  }

  /** The "Open on: SNR" margin over the channel's own floor, dB. */
  setSquelchSnrDb(db) {
    if (Number.isFinite(db)) this.squelchSnrDb = db;
  }

  setSquelchOpenOn(openOn) {
    if (openOn === 'level' || openOn === 'snr') this.squelchOpenOn = openOn;
  }

  setSquelchTailMs(ms) {
    this.squelchTailMs = Math.max(0, ms);
  }

  setCtcssHz(hz) {
    const next = hz > 0 ? hz : 0;
    // Retuning resets the resonator (a stale 67 Hz state would fake a
    // verdict for the newly selected tone); Off parks at 67 Hz, unheard.
    if (next !== this.ctcssHz) this.ctcss.setFrequency(next || 67.0);
    this.ctcssHz = next;
    if (next === 0) this.ctcssOpen = true;
  }

  isSquelchOpen() {
    return this.gateOpen;
  }

  /** The tone gate's verdict: open when no tone is set or the mode has no tone gate. */
  isCtcssOpen() {
    return !this.toneGated() || this.ctcssOpen;
  }

  toneGated() {
    return this.ctcssHz > 0 && this.uses.ctcss;
  }

  getNoiseFloor() {
    return this.noiseFloor;
  }

  // --- AGC ---------------------------------------------------------------------

  setAgcPreset(preset) {
    this.agcPreset = preset;
    this.applyAgc();
  }

  setAgcCustom({ thresholdDbfs, decayMs, hangMs }) {
    if (thresholdDbfs !== undefined) this.agcThresholdDbfs = thresholdDbfs;
    if (decayMs !== undefined) this.agcDecayMs = decayMs;
    if (hangMs !== undefined) this.agcHangMs = hangMs;
    this.agcPreset = 'custom';
    this.applyAgc();
  }

  /**
   * Drive the demodulator's own loop (each has its built-in rates for a
   * reason): presets scale them, custom sets the threshold gate + decay +
   * hang, off bypasses. RAW/FSK have no loop — nothing to drive.
   */
  applyAgc() {
    const agc = this.demodulator?.agc ?? null;
    if (!agc || !this.agcOrig) return;
    if (this.agcPreset === 'off') {
      agc.setEnabled(false);
      return;
    }
    agc.setEnabled(true);
    if (this.agcPreset === 'custom') {
      agc.setThresholdDb(this.agcThresholdDbfs);
      agc.baseAttackRate = this.agcOrig.attack;
      agc.baseDecayRate = agcDecayMsToRate(this.agcDecayMs);
      agc.targetLevel = this.agcOrig.target;
      agc.setHangMs(this.agcHangMs);
    } else {
      const scale = AGC_PRESETS[this.agcPreset] ?? AGC_PRESETS.medium;
      agc.setThresholdDb(-120);
      agc.baseAttackRate = this.agcOrig.attack * scale.attack;
      agc.baseDecayRate = this.agcOrig.decay * scale.decay;
      agc.targetLevel = this.agcOrig.target;
      agc.setHangMs(0);
    }
    // Effective rates derive from the base rates: rescale after writing them.
    agc.setSampleRate(agc.processingRate);
  }

  // --- audio stages --------------------------------------------------------------

  setNrEnabled(enabled) {
    this.nrEnabled = enabled === true;
    if (this.nrEnabled) this.nr.reset();
  }

  setNrProfile(profile) {
    this.nr.setProfile(profile);
  }

  setNbEnabled(enabled) {
    this.nbEnabled = enabled === true;
    if (this.nbEnabled) this.blanker.reset();
  }

  setAutoNotch(enabled) {
    this.autoNotch = enabled === true;
    if (this.autoNotch) this.autoNotchProc.reset();
  }

  /** Frequencies the auto notch removes now (none in a mode it does not run in). */
  getAutoNotchFrequencies() {
    return this.autoNotch && this.uses.notch ? this.autoNotchProc.getFrequencies() : [];
  }

  setManualNotches(notches) {
    const list = Array.isArray(notches) ? notches.slice(0, 8) : [];
    this.manuals = list
      .map(n => (typeof n === 'number' ? n : n?.freqHz))
      .filter(f => Number.isFinite(f) && f > 0 && f < VFO_AUDIO_RATE / 2)
      .map(freqHz => {
        const { b, a } = notchCoeffs(freqHz, VFO_AUDIO_RATE);
        return new IIRFilter(b, a);
      });
  }

  setHighpass(enabled) {
    const next = enabled === true;
    if (next && !this.highpass) this.highpassProc.reset();
    this.highpass = next;
  }

  // --- chain ---------------------------------------------------------------------

  // Rebuild decimator + demodulator for the current mode and device rate.
  // The NCO keeps its phase (only the offset/rate coefficient changes), so
  // a mode switch does not click; the new demodulator starts clean.
  rebuildChain() {
    const ideal = this.idealInputRate();
    this.factor = ideal > 0 ? Math.max(1, Math.floor(this.sampleRate / ideal)) : 1;
    if (this.factor > 1) {
      if (this.decimator) this.decimator.setFactor(this.sampleRate, this.factor);
      else this.decimator = new Decimator(this.sampleRate, this.factor);
    } else {
      this.decimator = null;
    }
    const demodRate = this.sampleRate / this.factor;
    this.demodulator = createDemodulator(this.mode, demodRate, VFO_AUDIO_RATE, this.bandwidth);
    const demod = this.demodulator;
    // The channel owns the gate: the demodulator's stays open. Fresh
    // instances default to 0, but say it explicitly (a reused instance
    // must not keep a stale threshold).
    if (typeof demod.setSquelchLevel === 'function') demod.setSquelchLevel(0);
    if (typeof demod.setFilterShape === 'function') {
      demod.setFilterShape(FILTER_SHAPE_TAPS[this.filterShape] ?? 1);
    }
    // Mode-scoped settings re-apply to the fresh instance.
    this.setBandwidth(this.bandwidth);
    this.setDeviationKhz(this.deviationKhz);
    this.setDeEmphasisUs(this.deEmphasisUs);
    this.setCwPitchHz(this.cwPitchHz);
    this.setStereo(this.stereo);
    this.setRawOutput(this.rawOutput);
    const agc = demod.agc ?? null;
    this.agcOrig = agc
      ? { attack: agc.baseAttackRate, decay: agc.baseDecayRate, target: agc.targetLevel }
      : null;
    this.applyAgc();
  }

  idealInputRate() {
    // Probe without keeping: every demodulator reports its own ideal rate
    // (RAW omits it → full device rate).
    const probe = createDemodulator(this.mode, this.sampleRate, VFO_AUDIO_RATE, this.bandwidth);
    return typeof probe.getIdealInputRate === 'function' ? probe.getIdealInputRate() : 0;
  }

  /**
   * Demodulate one capture block to mono audio at VFO_AUDIO_RATE.
   * @param {Float32Array} I
   * @param {Float32Array} Q
   * @returns {Float32Array} owned by the demodulator (or the RAW resampler);
   *   copy before retaining. Stages run in place on it.
   */
  process(I, Q) {
    const n = I.length;
    if (this.shiftI.length < n) {
      this.shiftI = new Float32Array(n);
      this.shiftQ = new Float32Array(n);
    }
    const sI = this.shiftI.subarray(0, n);
    const sQ = this.shiftQ.subarray(0, n);
    this.shifter.processBlock(I, Q, sI, sQ);
    let dI = sI;
    let dQ = sQ;
    if (this.pbsActive()) {
      if (this.pbsI.length < n) {
        this.pbsI = new Float32Array(n);
        this.pbsQ = new Float32Array(n);
      }
      const pI = this.pbsI.subarray(0, n);
      const pQ = this.pbsQ.subarray(0, n);
      this.pbsPre.processBlock(sI, sQ, pI, pQ);
      dI = pI;
      dQ = pQ;
    }
    const uses = this.uses;
    if (this.nbEnabled && uses.nb) this.blanker.process(dI, dQ);
    if (this.decimator) {
      const decimated = this.decimator.process(dI, dQ);
      dI = decimated.I;
      dQ = decimated.Q;
    }
    if (this.isStereoOut()) {
      this.discView = null;
      // Meter through the demodulator (discarded), listen through the pair.
      this.demodulator.demodulate(dI, dQ);
      const left = this.dsI.process(dI);
      const right = this.dsQ.process(dQ);
      this.stereoRight = right;
      if (!this.updateGate(left.length)) {
        left.fill(0);
        right.fill(0);
      }
      return left;
    }
    this.stereoRight = null;
    this.demodulator.keepLinear = this.cleanWanted === true;
    let audio = this.demodulator.demodulate(dI, dQ);
    this.discView = this.discWanted && this.mode === 'nfm' ? this.copyDiscriminator(audio) : null;
    // The tone gate probes the raw demod audio: NR may eat the tone it
    // listens for, and the squelch gate would mute it entirely.
    if (this.toneGated()) this.ctcssOpen = this.ctcss.process(audio);
    if (this.nrEnabled && uses.nr) this.nr.process(audio, audio);
    if (this.autoNotch && uses.notch) this.autoNotchProc.process(audio, audio);
    if (uses.manual) for (const manual of this.manuals) manual.processBlock(audio, audio);
    if (this.highpass && uses.highpass) this.highpassProc.processBlock(audio, audio);
    if (!this.updateGate(audio.length)) audio.fill(0);
    return audio;
  }

  /**
   * The unified gate: metric (level/SNR) AND tone (NFM only), with a tail
   * hang on any close. Block-granular: a tail alive at the block start holds the whole
   * block open.
   */
  updateGate(blockLen) {
    const level = this.demodulator?.getSignalLevel() ?? -120;
    const now = performance.now();
    if (this.floorSnapPending || this.lastBlockAt === 0) {
      this.noiseFloor = level;
      this.floorSnapPending = false;
    } else if (level < this.noiseFloor) {
      this.noiseFloor = level;
    } else {
      const dt = Math.min(1, Math.max(0, (now - this.lastBlockAt) / 1000));
      this.noiseFloor = Math.min(level, this.noiseFloor + FLOOR_RISE_DB_PER_SEC * dt);
    }
    this.lastBlockAt = now;
    let metricOpen = true;
    if (this.squelchEnabled) {
      metricOpen = this.squelchOpenOn === 'snr'
        ? level - this.noiseFloor > this.squelchSnrDb
        : level > this.squelchDbfs;
    }
    const wantOpen = metricOpen && this.isCtcssOpen();
    if (wantOpen) {
      this.tailLeft = Math.round((this.squelchTailMs / 1000) * VFO_AUDIO_RATE);
      this.gateOpen = true;
    } else if (this.tailLeft > 0) {
      this.tailLeft -= blockLen;
      this.gateOpen = true;
    } else {
      this.gateOpen = false;
    }
    return this.gateOpen;
  }

  /**
   * The WFM composite of the last process() call, for the RDS decoder: the
   * discriminator output, DC-blocked but before the 15 kHz mono filter, so
   * the 19 kHz pilot and the 57 kHz subcarrier are still in it, at the
   * demodulator's rate (the capture rate over the decimation). The buffer
   * is the demodulator's and valid until the next process(), and so is the
   * returned object: one per channel, updated in place (no allocation per
   * block). Null in any other mode (no composite exists) and before the
   * first block.
   * @returns {{ samples: Float32Array, rate: number }|null}
   */
  getComposite() {
    if (this.mode !== 'wfm') return null;
    const samples = this.demodulator?.getRawFMOutput?.() ?? null;
    if (!samples) return null;
    const composite = this.composite;
    composite.samples = samples;
    composite.rate = this.sampleRate / this.factor;
    return composite;
  }

  /**
   * The `fm` decoder tap: the host turns it on while a decoder
   * run wants this VFO's discriminator, off when the last such run ends.
   * Off, process() does no work for it at all.
   * @param {boolean} on
   */
  wantDiscriminator(on) {
    const next = Boolean(on);
    if (next === this.discWanted) return;
    this.discWanted = next;
    this.discView = null;
    if (!next) {
      this.discBuf = null;
      this.discViews.clear();
    }
  }

  /** The clean audio tap: the host turns it on while a decoder run wants this VFO's. */
  wantCleanAudio(on) {
    this.cleanWanted = Boolean(on);
  }

  /**
   * The SSB demodulator's output of the last process() call, before AGC,
   * noise reduction, the notches, the high-pass and the squelch gate.
   * Borrowed and read only, valid until the next process(). Null in any
   * other mode and while not wanted.
   * @returns {Float32Array|null}
   */
  getCleanAudio() {
    return this.cleanWanted ? this.demodulator?.linearOutput ?? null : null;
  }

  /**
   * The NFM discriminator output of the last process() call at
   * VFO_AUDIO_RATE: the demodulator's audio BEFORE the CTCSS probe, noise
   * reduction, the notches, the high-pass and the squelch gate, so
   * sub-audible tones and FSK survive and a packet's start is not cut by
   * the squelch. Borrowed and read only, valid until the next process().
   * Null in any other mode, while not wanted, and before the first block.
   * @returns {Float32Array|null}
   */
  getDiscriminator() {
    return this.mode === 'nfm' ? this.discView : null;
  }

  copyDiscriminator(audio) {
    const n = audio.length;
    if (!this.discBuf || this.discBuf.length < n) {
      this.discBuf = new Float32Array(Math.max(n, 1024));
      this.discViews.clear();
    }
    let view = this.discViews.get(n);
    if (!view) {
      if (this.discViews.size >= 8) this.discViews.clear();
      view = this.discBuf.subarray(0, n);
      this.discViews.set(n, view);
    }
    view.set(audio);
    return view;
  }

  getSignalLevel() {
    return this.demodulator?.getSignalLevel() ?? -120;
  }

  isPilotLocked() {
    return this.demodulator?.isPilotLocked?.() ?? false;
  }

  snapSignalLevel() {
    this.demodulator?.snapSignalLevel?.();
    this.floorSnapPending = true;
  }

  reset() {
    this.shifter.reset();
    this.pbsPre.reset();
    this.decimator?.reset();
    this.demodulator?.reset();
    this.dsI?.reset();
    this.dsQ?.reset();
    this.blanker.reset();
    this.ctcss.reset();
    this.nr.reset();
    this.autoNotchProc.reset();
    this.highpassProc.reset();
    for (const manual of this.manuals) manual.reset();
    this.tailLeft = 0;
    this.gateOpen = true;
    this.ctcssOpen = true;
    this.floorSnapPending = true;
  }
}
