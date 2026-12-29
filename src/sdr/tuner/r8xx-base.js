// Copyright 2013 Google Inc., 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype, which added
// the per-stage LNA / mixer / VGA gains and AGC switches, a burst init write
// and stricter PLL-lock and LO-range checks. The prototype also had a
// setBandwidth translated from GPL code: it is deliberately absent here and
// must never be copied back.
// The R8xx setBandwidth is now the clean-room implementation.
// setIfVgaCode (2026, from the R820T2 register description only) lets the
// app's software IF gain loop move R12's VGA_CODE while the tuner's AGC runs.

import { XTAL_FREQ } from '../usb/constants.js';
import { RadioError } from '../errors.js';
import {
  AUTO_NARROWING,
  DEFAULT_IF_HZ,
  MASK_FILT_BW_HPF,
  MASK_FILT_CODE,
  MASK_FILTER_EXT,
  REG_FILT,
  REG_FILT_BW_HPF,
  REG_FILTER_EXT,
  SHIFT_FILT_BW,
  acceptFilterTable,
  chooseAuto,
  chooseConfig,
  defaultCodes,
  sanitizeFilterTable,
  validCodes,
  widthOf,
} from './r8xx-filter.js';

const R8XX_I2C_ADDR = 0x34;
const R8XX_SIGNATURE = 0x69;
const R8XX_IF_FREQ = 3570000;
const R8XX_MIN_FREQ = 24000000;
const R8XX_MAX_FREQ = 1766000000;

const R8XX_INIT_REGS = new Uint8Array([
  0x83, 0x32, 0x75, 0xc0, 0x40, 0xd6, 0x6c, 0xf5,
  0x63, 0x75, 0x68, 0x6c, 0x83, 0x80, 0x00, 0x0f,
  0x00, 0xc0, 0x30, 0x48, 0xcc, 0x60, 0x00, 0x54,
  0xae, 0x4a, 0xc0,
]);

const BIT_REVS = [
  0x0, 0x8, 0x4, 0xc, 0x2, 0xa, 0x6, 0xe,
  0x1, 0x9, 0x5, 0xd, 0x3, 0xb, 0x7, 0xf,
];

// Per-band front-end settings, picked by LO frequency (the row whose freqMhz
// is the highest one not above it); a board with its own front end passes
// its table as config.muxConfigs (the Blog V4, r820t.js). Field meanings
// follow the bit layout
// documented in jtarrio/webrtlsdr's r8xx.ts (Apache-2.0):
// - lowZDrain:        reg 0x17 bit 3, the open-drain output (1 = low Z);
// - trackingRfFilter: reg 0x1a bits 7:6 the tracking filter (01 = bypass)
//                     and bits 1:0 the RF filter (00 high, 01 mid, 10 low);
// - notchLowPass:     reg 0x1b bits 7:4 the low-pass notch filter and bits
//                     3:0 the low-pass filter (0000 = highest corner).
const MUX_CONFIGS = [
  { freqMhz: 0, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0xdf },
  { freqMhz: 50, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0xbe },
  { freqMhz: 55, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x8b },
  { freqMhz: 60, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x7b },
  { freqMhz: 65, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x69 },
  { freqMhz: 70, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x58 },
  { freqMhz: 75, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x44 },
  { freqMhz: 90, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x34 },
  { freqMhz: 110, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x24 },
  { freqMhz: 140, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x14 },
  { freqMhz: 180, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x13 },
  { freqMhz: 250, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x11 },
  { freqMhz: 280, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x00 },
  { freqMhz: 310, lowZDrain: 0x00, trackingRfFilter: 0x41, notchLowPass: 0x00 },
  { freqMhz: 588, lowZDrain: 0x00, trackingRfFilter: 0x40, notchLowPass: 0x00 },
];

export class R8xxBase {
  constructor(com, config = {}) {
    this.com = com;
    this.shadowRegs = new Uint8Array(R8XX_INIT_REGS);
    this.i2cAddr = config.i2cAddr ?? R8XX_I2C_ADDR;
    // The tuner's own nominal reference; ppm correction is applied on top of
    // this by the device layer (setXtalFrequency).
    this.nominalXtalFreq = config.xtalFreq ?? XTAL_FREQ;
    this.xtalFreq = this.nominalXtalFreq;
    this.vcoPowerRef = config.vcoPowerRef ?? 2;
    this.muxConfigs = config.muxConfigs ?? MUX_CONFIGS;
    this.defaultIfFreq = config.ifFreq ?? R8XX_IF_FREQ;
    this.currentIfFreq = this.defaultIfFreq;
    this.currentFreq = 0;
    this.currentGain = null;
    this.hasLock = false;

    this.lnaGain = 0;
    this.mixerGain = 0;
    this.vgaGain = 0;
    this.lnaAgcEnabled = true;
    this.mixerAgcEnabled = true;

    // IF filter (setBandwidth). The FILT_CODE the calibration in open()
    // found, kept per session and written back whenever the default filter
    // returns; null until open(). The stick's measured table (raw, as
    // stored, and its sanitised copy) is judged against the session by
    // acceptFilterTable, again on every open() (the calibration code may
    // move); only an accepted table drives a measured configuration.
    this.filterCalCode = null;
    this.filterTableRaw = null;
    this.filterTable = null;
    this.filterContext = { eepromHash: null };
    this.filterTableInfo = { accepted: false, reason: 'none' };
    this.bandwidthState = this.defaultBandwidthState();
  }

  static async check(com, i2cAddr = R8XX_I2C_ADDR) {
    await com.openI2C();
    let found = false;

    try {
      const data = await com.getI2CReg(i2cAddr, 0x00);
      found = data === R8XX_SIGNATURE;
    } catch {
      found = false;
    }

    await com.closeI2C();
    return found;
  }

  static getInfo() {
    return {
      name: 'R820T',
      i2cAddress: R8XX_I2C_ADDR,
      minFrequency: R8XX_MIN_FREQ,
      maxFrequency: R8XX_MAX_FREQ,
      ifFrequency: R8XX_IF_FREQ,
    };
  }

  async open() {
    await this.com.setDemodReg(1, 0xb1, 0x1a, 1);
    await this.com.setDemodReg(0, 0x08, 0x4d, 1);
    await this.com.setDemodReg(1, 0x15, 0x01, 1);

    await this.com.openI2C();

    this.shadowRegs = new Uint8Array(R8XX_INIT_REGS);
    this.currentIfFreq = this.defaultIfFreq;

    // Burst the 27 init registers in ≤8-byte chunks via the R820T register
    // auto-increment instead of 27 individual I2C control transfers.
    const chunkSize = 8;

    for (let off = 0; off < R8XX_INIT_REGS.length; off += chunkSize) {
      const chunk = R8XX_INIT_REGS.subarray(off, off + chunkSize);
      await this.com.setI2CRegBuffer(this.i2cAddr, 0x05 + off, chunk);
    }

    await this.initElectronics();

    await this.com.closeI2C();

    // The default filter is what the init table and the calibration just
    // left; a stored table is judged again against the new calibration code.
    this.filterTableInfo = this.judgeFilterTable();
    this.bandwidthState = this.defaultBandwidthState();
  }

  async close() {
    await this.writeRegMask(0x06, 0xb1, 0xff);
    await this.writeRegMask(0x05, 0xb3, 0xff);
    await this.writeRegMask(0x07, 0x3a, 0xff);
    await this.writeRegMask(0x08, 0x40, 0xff);
    await this.writeRegMask(0x09, 0xc0, 0xff);
    await this.writeRegMask(0x0a, 0x3a, 0xff);
    await this.writeRegMask(0x0c, 0x35, 0xff);
    await this.writeRegMask(0x0f, 0x68, 0xff);
    await this.writeRegMask(0x11, 0x03, 0xff);
    await this.writeRegMask(0x17, 0xf4, 0xff);
    await this.writeRegMask(0x19, 0x0c, 0xff);
  }

  async setFrequency(freq) {
    if (freq < R8XX_MIN_FREQ || freq > R8XX_MAX_FREQ) {
      throw RadioError.invalidParameter('frequency', `must be between ${R8XX_MIN_FREQ} and ${R8XX_MAX_FREQ} Hz`);
    }

    const loFreq = freq + this.currentIfFreq;

    // The PLL's mixer divider bottoms out at /2 for LOs up to 1770 MHz; a
    // higher LO (reachable only with an IF above the 3.57 MHz default)
    // would drive divNum negative and land the LO hundreds of MHz off.
    // Fail loudly instead of tuning somewhere else.
    if (loFreq > 1770000000) {
      throw RadioError.invalidParameter(
        'frequency',
        `must be at most ${1770000000 - this.currentIfFreq} Hz with the current ${this.currentIfFreq} Hz IF (tuner LO limit 1770 MHz)`,
      );
    }

    await this.setMux(loFreq);
    const realFreq = await this.setPll(loFreq);

    if (!this.hasLock) {
      throw RadioError.tunerError('PLL not locked at requested frequency');
    }

    // Chip-specific input-path selection once the PLL has locked (a no-op
    // for the R820T; the R828D picks its RF input, see r820t.js).
    await this.selectInput(freq);

    this.currentFreq = realFreq - this.currentIfFreq;

    return this.currentFreq;
  }

  // Hook for input-path switching, overridden by tuners that need it. It
  // runs after every retune with the frequency the PLL was asked for; a
  // tuner that remembers its current input must forget it in open(), which
  // resets the shadow registers to the init table.
  async selectInput(_freq) {
  }

  getFrequency() {
    return this.currentFreq;
  }

  async setAutoGain() {
    await this.writeRegMask(0x05, 0x00, 0x10);
    await this.writeRegMask(0x07, 0x10, 0x10);
    await this.writeRegMask(0x0c, 0x0b, 0x9f);
    this.lnaAgcEnabled = true;
    this.mixerAgcEnabled = true;
    this.vgaGain = 0x0b;
    this.currentGain = null;
  }

  async setManualGain(gain) {
    let fullsteps = Math.floor(gain / 3.5);
    const halfsteps = gain - 3.5 * fullsteps >= 2.3 ? 1 : 0;

    if (fullsteps < 0) {
      fullsteps = 0;
    }

    if (fullsteps > 15) {
      fullsteps = 15;
    }

    const steps = fullsteps === 15 ? 0 : halfsteps;

    const lnaValue = fullsteps + steps;
    const mixerValue = fullsteps;

    await this.writeRegMask(0x05, 0x10, 0x10);
    await this.writeRegMask(0x07, 0x00, 0x10);
    await this.writeRegMask(0x0c, 0x08, 0x9f);
    await this.writeRegMask(0x05, lnaValue, 0x0f);
    await this.writeRegMask(0x07, mixerValue, 0x0f);

    // Keep the per-stage mirror in sync so later setLNAAGC(false) etc.
    // restore THESE values instead of stale zeros.
    this.lnaGain = lnaValue;
    this.mixerGain = mixerValue;
    this.vgaGain = 8;
    this.lnaAgcEnabled = false;
    this.mixerAgcEnabled = false;

    this.currentGain = gain;
  }

  getGain() {
    return this.currentGain;
  }

  getMinimumFrequency() {
    return R8XX_MIN_FREQ;
  }

  getMaximumFrequency() {
    return R8XX_MAX_FREQ;
  }

  getIntermediateFrequency() {
    return this.currentIfFreq;
  }

  setXtalFrequency(freq) {
    this.xtalFreq = freq;
  }

  getXtalFrequency() {
    return this.xtalFreq;
  }

  getNominalXtalFrequency() {
    return this.nominalXtalFreq;
  }

  async setLNAGain(gain) {
    const clampedGain = Math.max(0, Math.min(15, Math.round(gain)));
    this.lnaGain = clampedGain;
    this.lnaAgcEnabled = false;
    // The composite gain no longer describes the hardware state.
    this.currentGain = null;

    await this.writeRegMask(0x05, 0x10, 0x10);
    await this.writeRegMask(0x05, clampedGain, 0x0f);
  }

  getLNAGain() {
    return this.lnaGain;
  }

  async setMixerGain(gain) {
    const clampedGain = Math.max(0, Math.min(15, Math.round(gain)));
    this.mixerGain = clampedGain;
    this.mixerAgcEnabled = false;
    this.currentGain = null;

    await this.writeRegMask(0x07, 0x00, 0x10);
    await this.writeRegMask(0x07, clampedGain, 0x0f);
  }

  getMixerGain() {
    return this.mixerGain;
  }

  async setVGAGain(gain) {
    const clampedGain = Math.max(0, Math.min(15, Math.round(gain)));
    this.vgaGain = clampedGain;
    this.currentGain = null;

    // Single write: clear bit7 (AGC) and bit4, set the gain nibble at once,
    // instead of momentarily forcing VGA code 8 with a throwaway write.
    await this.writeRegMask(0x0c, clampedGain & 0x0f, 0x9f);
  }

  getVGAGain() {
    return this.vgaGain;
  }

  // App extension: the software IF loop's write in
  // Auto. R12[3:0] is VGA_CODE (0 = -12 dB … 15 = +40.5 dB, 3.5 dB a step,
  // R820T2 register description p.8); VGA_MODE (bit 4) stays 0, so the code
  // sets the gain, and nothing else in R12 moves. Only while the LNA and the
  // mixer run on the tuner's AGC (setAutoGain): a manual gain or stage owns
  // the VGA, and the call writes nothing. The caller holds the control lock
  // (Radio#withI2C). Resolves true when written.
  async setIfVgaCode(code) {
    if (!this.lnaAgcEnabled || !this.mixerAgcEnabled || (this.shadowRegs[0x0c - 0x05] & 0x10) !== 0) return false;
    const clamped = Math.max(0, Math.min(15, Math.round(code)));
    this.vgaGain = clamped;
    await this.writeRegMask(0x0c, clamped, 0x0f);
    return true;
  }

  async setLNAAGC(enabled) {
    this.lnaAgcEnabled = enabled;
    this.currentGain = null;

    if (enabled) {
      await this.writeRegMask(0x05, 0x00, 0x10);
    } else {
      await this.writeRegMask(0x05, 0x10, 0x10);
      await this.writeRegMask(0x05, this.lnaGain, 0x0f);
    }
  }

  isLNAAGCEnabled() {
    return this.lnaAgcEnabled;
  }

  async setMixerAGC(enabled) {
    this.mixerAgcEnabled = enabled;
    this.currentGain = null;

    if (enabled) {
      await this.writeRegMask(0x07, 0x10, 0x10);
    } else {
      await this.writeRegMask(0x07, 0x00, 0x10);
      await this.writeRegMask(0x07, this.mixerGain, 0x0f);
    }
  }

  isMixerAGCEnabled() {
    return this.mixerAgcEnabled;
  }

  // --- IF filter (clean-room; r8xx-filter.js holds the rules) -------------

  /** The FILT_CODE the calibration in open() found (0..15), or null before open(). */
  getFilterCalCode() {
    return this.filterCalCode;
  }

  /** The filter fields as programmed (from the shadow registers). */
  getFilterCodes() {
    const r10 = this.shadowRegs[REG_FILT - 0x05];
    const r11 = this.shadowRegs[REG_FILT_BW_HPF - 0x05];
    const r30 = this.shadowRegs[REG_FILTER_EXT - 0x05];
    return {
      filtBw: (r11 >> SHIFT_FILT_BW) & 0x03,
      filtCode: r10 & MASK_FILT_CODE,
      hpf: r11 & 0x0f,
      filterExt: (r30 & MASK_FILTER_EXT) ? 1 : 0,
    };
  }

  /**
   * Raw masked write of the IF filter fields (R10, R11, R30 in that order,
   * always all three), leaving every other bit of those registers as it is:
   * R10[7:4] (filter power, the fixed 1), R11[7] and R11[4] (writing 1 there
   * starts a calibration), R30[5:0]. The I2C repeater must be open. Codes
   * are checked first: a field out of range throws with nothing written.
   */
  async programFilterCodes(codes) {
    if (!validCodes(codes)) {
      throw RadioError.invalidParameter('filter codes', 'filtBw 0..3, filtCode 0..15, hpf 0..15, filterExt 0 or 1');
    }
    const ext = codes.filterExt === true || codes.filterExt === 1;
    await this.writeRegMask(REG_FILT, codes.filtCode, MASK_FILT_CODE);
    await this.writeRegMask(REG_FILT_BW_HPF, (codes.filtBw << SHIFT_FILT_BW) | codes.hpf, MASK_FILT_BW_HPF);
    await this.writeRegMask(REG_FILTER_EXT, ext ? MASK_FILTER_EXT : 0x00, MASK_FILTER_EXT);
  }

  /**
   * The frequency the PLL is asked for when tuning rfHz (the LO ceiling is
   * computed on it): the RF itself here; the Blog V4 R828D adds its
   * upconverter's 28.8 MHz on the HF path (r820t.js).
   */
  pllFrequencyFor(rfHz) {
    return rfHz;
  }

  /**
   * Hand the tuner this stick's measured table (or null). Sync, no I/O:
   * the device layer re-applies the bandwidth after it. Resolves the
   * verdict ({ accepted, reason }, r8xx-filter.js acceptFilterTable); a
   * table that is not accepted behaves as no table.
   */
  setFilterTable(table, { eepromHash = null } = {}) {
    this.filterTableRaw = table ?? null;
    this.filterTable = sanitizeFilterTable(table);
    this.filterContext = { eepromHash: eepromHash ?? null };
    this.filterTableInfo = this.judgeFilterTable();
    return { ...this.filterTableInfo };
  }

  getFilterTableInfo() {
    return { ...this.filterTableInfo };
  }

  judgeFilterTable() {
    return acceptFilterTable(this.filterTableRaw, {
      tuner: this.constructor.getInfo().name,
      calCode: this.filterCalCode,
      eepromHash: this.filterContext.eepromHash,
    });
  }

  defaultBandwidthState({ requestedHz = 0, reason = null } = {}) {
    const cal = this.filterCalCode;
    const noExt = this.filterTableInfo?.accepted ? this.filterTable?.openDefaultNoExt : null;
    return {
      mode: 'default',
      requestedHz,
      ifHz: DEFAULT_IF_HZ,
      loLimited: false,
      passband: noExt
        ? { lowHz: noExt.lowHz, highHz: noExt.highHz, widthHz: noExt.highHz - noExt.lowHz, low1Hz: null, high1Hz: null }
        : null,
      codes: cal === null ? null : defaultCodes(cal),
      reason,
      warnings: [],
    };
  }

  /**
   * Program the IF channel filter for a width (0 = Auto) and move the IF
   * centre with it; the caller retunes the LO and the demod IF follows
   * (RTL2832U.applyTunerBandwidth). Writes only R10, R11 and R30.
   *
   * - No accepted table: the default filter open() programs (calibrated
   *   FILT_CODE, FILT_BW 11, HPF 1011, FILTER_EXT on) at IF 3.57 MHz, for
   *   Auto and for any manual width ('no-table').
   * - Auto with a table: with AUTO_NARROWING on, the narrowest
   *   configuration whose -1 dB edges cover the capture plus a margin;
   *   none (or no known rate): the default filter ('no-fit' / 'no-rate').
   *   Off, Auto is the default filter.
   * - A manual width with a table: the narrowest configuration at least
   *   that wide that fits around its IF; else the widest that holds the IF
   *   ('clamped'); else the default filter ('no-fit'). A capped IF that
   *   breaks the fit near the top of the range is applied with 'lo-limit'.
   *
   * Measured configurations run with FILTER_EXT off. sampleRate / centerHz
   * that are not finite and positive count as unknown (0); centerHz feeds
   * the LO ceiling through pllFrequencyFor. Resolves the new state.
   */
  async setBandwidth(hz, { sampleRate = 0, centerHz = 0 } = {}) {
    if (typeof hz !== 'number' || !Number.isFinite(hz) || hz < 0) {
      throw RadioError.invalidParameter('bandwidth', 'must be 0 (Auto) or a positive width in Hz');
    }
    if (this.filterCalCode === null) {
      throw RadioError.tunerError('filter not calibrated; open() first');
    }
    const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0;
    const centre = Number.isFinite(centerHz) && centerHz > 0 ? centerHz : 0;
    const pllHz = centre > 0 ? this.pllFrequencyFor(centre) : 0;
    const table = this.filterTableInfo.accepted ? this.filterTable : null;

    let state;
    let pick = null;
    let reason = null;
    if (!table) {
      reason = 'no-table';
    } else if (hz === 0) {
      if (fs === 0) reason = 'no-rate';
      else {
        pick = chooseAuto(table, { sampleRate: fs, pllHz });
        // With narrowing off (AUTO_NARROWING) the default filter is Auto's
        // choice, not a failed fit.
        if (!pick) reason = AUTO_NARROWING ? 'no-fit' : null;
      }
    } else {
      pick = chooseConfig(table, hz, { sampleRate: fs, pllHz });
      if (!pick) reason = 'no-fit';
    }

    if (pick) {
      const { config } = pick;
      state = {
        mode: hz === 0 ? 'auto' : 'manual',
        requestedHz: hz,
        ifHz: pick.ifHz,
        loLimited: pick.loLimited,
        passband: {
          lowHz: config.lowHz,
          highHz: config.highHz,
          widthHz: widthOf(config),
          low1Hz: config.low1Hz ?? null,
          high1Hz: config.high1Hz ?? null,
        },
        codes: { filtBw: config.filtBw, filtCode: config.filtCode, hpf: config.hpf, filterExt: 0 },
        reason: pick.reason ?? null,
        warnings: [...(pick.warnings ?? [])],
      };
    } else {
      // The default IF never reaches the ceiling: 1766 MHz + 3.57 MHz stays
      // below LO_MAX_HZ.
      state = this.defaultBandwidthState({ requestedHz: hz, reason });
    }

    await this.programFilterCodes(state.codes);
    this.currentIfFreq = state.ifHz;
    this.bandwidthState = state;
    return this.getBandwidthState();
  }

  /** The last setBandwidth result (or the default filter open() left). */
  getBandwidthState() {
    const s = this.bandwidthState;
    return {
      ...s,
      passband: s.passband ? { ...s.passband } : null,
      codes: s.codes ? { ...s.codes } : null,
      warnings: [...s.warnings],
    };
  }

  async writeReg(reg, value) {
    this.shadowRegs[reg - 0x05] = value;
    await this.com.setI2CReg(this.i2cAddr, reg, value);
  }

  async writeRegMask(reg, value, mask) {
    const idx = reg - 0x05;
    const current = this.shadowRegs[idx];
    const newValue = (current & ~mask) | (value & mask);
    this.shadowRegs[idx] = newValue;
    await this.com.setI2CReg(this.i2cAddr, reg, newValue);
  }

  async readRegBuffer(addr, length) {
    const data = await this.com.getI2CRegBuffer(this.i2cAddr, addr, length);

    for (let i = 0; i < data.length; i++) {
      const b = data[i];
      data[i] = (BIT_REVS[b & 0xf] << 4) | BIT_REVS[b >> 4];
    }

    return data;
  }

  async initElectronics() {
    await this.writeRegMask(0x0c, 0x00, 0x0f);
    await this.writeRegMask(0x13, 0x31, 0x3f);
    await this.writeRegMask(0x1d, 0x00, 0x38);

    const filterCap = await this.calibrateFilter();
    this.filterCalCode = filterCap;

    await this.writeRegMask(0x0a, 0x10 | filterCap, 0x1f);
    await this.writeRegMask(0x0b, 0x6b, 0xef);
    await this.writeRegMask(0x07, 0x00, 0x80);
    await this.writeRegMask(0x06, 0x10, 0x30);
    await this.writeRegMask(0x1e, 0x40, 0x60);
    await this.writeRegMask(0x05, 0x00, 0x80);
    await this.writeRegMask(0x1f, 0x00, 0x80);
    await this.writeRegMask(0x0f, 0x00, 0x80);
    await this.writeRegMask(0x19, 0x60, 0x60);
    await this.writeRegMask(0x1d, 0xe5, 0xc7);
    await this.writeRegMask(0x1c, 0x24, 0xf8);
    await this.writeRegMask(0x0d, 0x53, 0xff);
    await this.writeRegMask(0x0e, 0x75, 0xff);
    await this.writeRegMask(0x05, 0x00, 0x60);
    await this.writeRegMask(0x06, 0x00, 0x08);
    await this.writeRegMask(0x11, 0x38, 0x08);
    await this.writeRegMask(0x17, 0x30, 0x30);
    await this.writeRegMask(0x0a, 0x40, 0x60);
    await this.writeRegMask(0x1d, 0x00, 0x38);
    await this.writeRegMask(0x1c, 0x00, 0x04);
    await this.writeRegMask(0x06, 0x00, 0x40);
    await this.writeRegMask(0x1a, 0x30, 0x30);
    await this.writeRegMask(0x1d, 0x18, 0x38);
    await this.writeRegMask(0x1c, 0x24, 0x04);
    await this.writeRegMask(0x1e, 0x0d, 0x1f);
    await this.writeRegMask(0x1a, 0x20, 0x30);
  }

  async calibrateFilter() {
    let firstTry = true;

    for (;;) {
      await this.writeRegMask(0x0b, 0x60, 0x60);
      await this.writeRegMask(0x0f, 0x04, 0x04);
      await this.writeRegMask(0x10, 0x00, 0x03);

      await this.setPll(56000000);

      if (!this.hasLock) {
        throw RadioError.tunerError('PLL not locked -- cannot calibrate filter');
      }

      await this.writeRegMask(0x0b, 0x10, 0x10);
      await this.writeRegMask(0x0b, 0x00, 0x10);
      await this.writeRegMask(0x0f, 0x00, 0x04);

      const data = await this.readRegBuffer(0x00, 5);
      let filterCap = data[4] & 0x0f;

      if (filterCap === 0x0f) {
        filterCap = 0;
      }

      if (filterCap === 0 || !firstTry) {
        return filterCap;
      }

      firstTry = false;
    }
  }

  async setMux(freq) {
    const freqMhz = freq / 1000000;
    let i = 0;

    for (i = 0; i < this.muxConfigs.length - 1; i++) {
      if (freqMhz < this.muxConfigs[i + 1].freqMhz) {
        break;
      }
    }

    const config = this.muxConfigs[i];

    await this.writeRegMask(0x17, config.lowZDrain, 0x08);
    await this.writeRegMask(0x1a, config.trackingRfFilter, 0xc3);
    await this.writeRegMask(0x1b, config.notchLowPass, 0xff);
    await this.writeRegMask(0x10, 0x00, 0x0b);
    await this.writeRegMask(0x08, 0x00, 0x3f);
    await this.writeRegMask(0x09, 0x00, 0x3f);
  }

  async setPll(freq) {
    const pllRef = Math.floor(this.xtalFreq);

    await this.writeRegMask(0x10, 0x00, 0x10);
    await this.writeRegMask(0x1a, 0x00, 0x0c);
    await this.writeRegMask(0x12, 0x80, 0xe0);

    let divNum = Math.min(6, Math.floor(Math.log(1770000000 / freq) / Math.LN2));
    const mixDiv = 1 << (divNum + 1);

    const data = await this.readRegBuffer(0x00, 5);
    const vcoFineTune = (data[4] & 0x30) >> 4;

    // When the VCO fine-tune reading (status byte 4, bits 5:4) is off the
    // power reference, the divider register is nudged by one step; that only
    // compensates the chip's internal band offset. The frequency maths keeps
    // the ORIGINAL mixDiv: recomputing it from the nudged divNum landed the
    // LO an octave off whenever vcoFineTune != vcoPowerRef.
    if (vcoFineTune > this.vcoPowerRef) {
      divNum--;
    } else if (vcoFineTune < this.vcoPowerRef) {
      divNum++;
    }

    // Keep the register field and the mixDiv math from diverging if the
    // band-offset tweak pushed divNum outside 0..6.
    divNum = Math.max(0, Math.min(6, divNum));

    await this.writeRegMask(0x10, divNum << 5, 0xe0);

    const vcoFreq = freq * mixDiv;
    const nint = Math.floor(vcoFreq / (2 * pllRef));
    const vcoFra = vcoFreq % (2 * pllRef);

    // The PLL's integer divider has a range that halves as the VCO power
    // reference doubles: at most 63 with the R820T's reference of 2, 127 with
    // the R828D's reference of 1. Beyond it the PLL cannot lock.
    if (nint > Math.floor(128 / this.vcoPowerRef) - 1) {
      this.hasLock = false;
      throw RadioError.tunerError('PLL: frequency out of integer-divider range');
    }

    const ni = Math.floor((nint - 13) / 4);
    const si = (nint - 13) % 4;

    await this.writeRegMask(0x14, ni + (si << 6), 0xff);
    await this.writeRegMask(0x12, vcoFra === 0 ? 0x08 : 0x00, 0x08);

    const sdm = Math.min(65535, Math.floor((32768 * vcoFra) / pllRef));

    await this.writeRegMask(0x16, sdm >> 8, 0xff);
    await this.writeRegMask(0x15, sdm & 0xff, 0xff);

    await this.getPllLock();

    await this.writeRegMask(0x1a, 0x08, 0x08);

    return (2 * pllRef * (nint + sdm / 65536)) / mixDiv;
  }

  async getPllLock() {
    let firstTry = true;

    for (;;) {
      const data = await this.readRegBuffer(0x00, 3);

      if (data[2] & 0x40) {
        this.hasLock = true;
        return;
      }

      if (!firstTry) {
        // Second read still shows no lock: report failure instead of
        // masking it as success (which surfaced as a plausible frequency
        // readout while the VCO was actually unlocked -> only noise).
        this.hasLock = false;
        return;
      }

      await this.writeRegMask(0x12, 0x60, 0xe0);
      firstTry = false;
    }
  }
}
