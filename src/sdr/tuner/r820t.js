// Copyright 2013 Google Inc., 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype, which
// registers both tuners for detection and feeds a classic R828D its own
// 16 MHz crystal. The Blog V4 front end (its mux table, the 28.8 MHz HF
// upconverter on GPIO5 and the air / cable1 / cable2 input switch) is ported
// from jtarrio/webrtlsdr's r828d.ts. Changed here: the upconverter can be
// switched off (setUpconverterEnabled, for HF by direct sampling instead),
// open() forgets the cached input so the next tune writes it again (the
// init table has just overwritten those bits), and exactly 28.8 MHz goes to
// cable1 like every other frequency the tuner takes directly (r828d.ts
// routes it to cable2 without upconverting it).

import { RadioError } from '../errors.js';
import { XTAL_FREQ } from '../usb/constants.js';
import { BLOG_V4_UPCONVERTER_HZ, isBlogV4Strings } from './blogV4.js';
import { R8xxBase } from './r8xx-base.js';
import { registerTuner } from './tuner.js';

// The Blog V4 identity and offset live in blogV4.js (no driver code), so
// the service and the UI can import them without loading this module;
// re-exported here for the tuner layer's own callers.
export { BLOG_V4_UPCONVERTER_HZ, isBlogV4Strings };

// A Blog V4 takes cable1 below 250 MHz and the air input above; a classic
// R828D switches from cable1 to air above 345 MHz.
const BLOG_V4_AIR_FROM_HZ = 250_000_000;
const CLASSIC_AIR_ABOVE_HZ = 345_000_000;

const INPUT = Object.freeze({ AIR: 0, CABLE1: 1, CABLE2: 2 });

// The Blog V4's own mux table (rows and values as in jtarrio/webrtlsdr's
// MUX_CFGS_RTLSDRBLOGV4; field meanings in r8xx-base.js).
const MUX_CONFIGS_BLOG_V4 = [
  { freqMhz: 0, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0xdf },
  { freqMhz: 2.2, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0xdf },
  { freqMhz: 50, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0xbe },
  { freqMhz: 55, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x8b },
  { freqMhz: 60, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x7b },
  { freqMhz: 65, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x69 },
  { freqMhz: 70, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x58 },
  { freqMhz: 75, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x44 },
  { freqMhz: 85, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x44 },
  { freqMhz: 90, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x34 },
  { freqMhz: 110, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x24 },
  { freqMhz: 112, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x24 },
  { freqMhz: 140, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x14 },
  { freqMhz: 172, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x14 },
  { freqMhz: 180, lowZDrain: 0x00, trackingRfFilter: 0x02, notchLowPass: 0x13 },
  { freqMhz: 242, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x13 },
  { freqMhz: 250, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x11 },
  { freqMhz: 280, lowZDrain: 0x08, trackingRfFilter: 0x02, notchLowPass: 0x00 },
  { freqMhz: 310, lowZDrain: 0x08, trackingRfFilter: 0x41, notchLowPass: 0x00 },
  { freqMhz: 588, lowZDrain: 0x08, trackingRfFilter: 0x40, notchLowPass: 0x00 },
];

export class R820T extends R8xxBase {
  constructor(com) {
    super(com);
  }

  static async check(com) {
    return R8xxBase.check(com, 0x34);
  }

  static getInfo() {
    return {
      name: 'R820T',
      i2cAddress: 0x34,
      minFrequency: 24000000,
      maxFrequency: 1766000000,
      ifFrequency: 3570000,
    };
  }
}

// R828D shares the R8xx driver but sits at I2C 0x74 and expects a VCO
// fine-tune reference of 1 rather than 2. Classic R828D dongles clock the
// tuner from a dedicated 16 MHz crystal; only the RTL-SDR Blog V4 feeds it
// the RTL2832's shared 28.8 MHz reference.
//
// setFrequency takes RF Hz on every board. On a Blog V4 with the
// upconverter on, RF below 28.8 MHz is tuned as RF + 28.8 MHz through the
// cable2 (HF) input, and the frequency it returns is RF again.
export class R828D extends R8xxBase {
  constructor(com) {
    const isBlogV4 = isBlogV4Strings(com.getDeviceStrings());

    super(com, {
      i2cAddr: 0x74,
      vcoPowerRef: 1,
      xtalFreq: isBlogV4 ? XTAL_FREQ : 16000000,
      muxConfigs: isBlogV4 ? MUX_CONFIGS_BLOG_V4 : undefined,
    });

    this.isBlogV4 = isBlogV4;
    this.upconverterEnabled = true;
    // The input last written (INPUT.*); -1 = unknown, so the next tune
    // writes it whatever it is.
    this.input = -1;
    // The tune in progress: its RF and whether it takes the HF path, both
    // decided once when setFrequency starts. selectInput picks the input
    // from them, not from the (possibly upconverted) PLL frequency nor from
    // an upconverter flag flipped mid-tune.
    this.rfTarget = 0;
    this.hfPath = false;
  }

  async open() {
    await super.open();
    // open() rewrote the input bits with the init table's values.
    this.input = -1;
  }

  // Blog V4 only (a no-op elsewhere): true = HF below 28.8 MHz goes through
  // the upconverter (the default), false = the tuner starts at 24 MHz and
  // the device layer can take HF by direct sampling. Takes effect on the
  // next setFrequency; the device layer retunes.
  setUpconverterEnabled(enabled = true) {
    this.upconverterEnabled = enabled !== false;
  }

  isUpconverterEnabled() {
    return this.upconverterEnabled;
  }

  usesUpconverter(rfHz) {
    return this.isBlogV4 && this.upconverterEnabled && rfHz < BLOG_V4_UPCONVERTER_HZ;
  }

  // The PLL frequency for rfHz (the LO ceiling of the IF filter's centre
  // rule is computed on it): RF + 28.8 MHz on the V4's HF path.
  pllFrequencyFor(rfHz) {
    return this.usesUpconverter(rfHz) ? rfHz + BLOG_V4_UPCONVERTER_HZ : rfHz;
  }

  async setFrequency(rfHz) {
    if (rfHz < 0) {
      throw RadioError.invalidParameter('frequency', 'must not be negative');
    }

    const hfPath = this.usesUpconverter(rfHz);
    const offset = hfPath ? BLOG_V4_UPCONVERTER_HZ : 0;
    this.rfTarget = rfHz;
    this.hfPath = hfPath;

    const tuned = await super.setFrequency(rfHz + offset);

    this.currentFreq = tuned - offset;
    return this.currentFreq;
  }

  getMinimumFrequency() {
    return this.isBlogV4 && this.upconverterEnabled ? 0 : super.getMinimumFrequency();
  }

  async selectInput(_pllHz) {
    const rfHz = this.rfTarget;
    let input;

    if (!this.isBlogV4) {
      input = rfHz > CLASSIC_AIR_ABOVE_HZ ? INPUT.AIR : INPUT.CABLE1;
    } else if (this.hfPath) {
      input = INPUT.CABLE2;
    } else {
      input = rfHz < BLOG_V4_AIR_FROM_HZ ? INPUT.CABLE1 : INPUT.AIR;
    }

    if (input === this.input) {
      return;
    }

    if (this.isBlogV4) {
      // Reg 0x06 bit 3 is set only for cable2; reg 0x05 bits 6:5 are 00 for
      // air, 11 for cable1 and 01 for cable2 (as r828d.ts programs them).
      await this.writeRegMask(0x06, input === INPUT.CABLE2 ? 0x08 : 0x00, 0x08);
      await this.writeRegMask(0x05, input === INPUT.AIR ? 0x00 : input === INPUT.CABLE1 ? 0x60 : 0x20, 0x60);
      // GPIO5 low switches the upconverter on: only on the HF path.
      await this.com.setGpioOutput(5);
      await this.com.setGpioBit(5, input === INPUT.CABLE2 ? 0 : 1);
    } else {
      await this.writeRegMask(0x05, input === INPUT.AIR ? 0x00 : 0x60, 0x60);
    }

    this.input = input;
  }

  static async check(com) {
    return R8xxBase.check(com, 0x74);
  }

  static getInfo() {
    return {
      name: 'R828D',
      i2cAddress: 0x74,
      minFrequency: 24000000,
      maxFrequency: 1766000000,
      ifFrequency: 3570000,
    };
  }
}

registerTuner(R820T);
registerTuner(R828D);
