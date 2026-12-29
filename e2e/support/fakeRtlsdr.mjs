// A fake RTL-SDR stick (RTL2832U + R820T / R828D) behind navigator.usb, in
// two parts: a WebUSB bus (installFakeUsbBus) and the stick on it
// (createFakeRtlsdrDevice). installFakeRtlsdr puts one stick on one bus, as
// the specs always had it: a future fake of another USB receiver (createFakeHackrfDevice…)
// plugs into the same bus.
//
// It emulates the HARDWARE, not the app: the app's own RtlCom, RTL2832U,
// tuner drivers, Radio and DSP run unmodified against it. What it models:
//
// - the bus: the WebUSB surface Chromium gives a page (requestDevice /
//   getDevices, the connect and disconnect events, USBDevice open / reset /
//   claim / control and bulk transfers / close), including the errors
//   Chromium raises for a closed device, an unclaimed endpoint, a cancelled
//   picker, a missing user gesture and an unplugged device. It knows a
//   device only by its descriptors, its configuration and the handful of
//   calls below; the device model answers the transfers;
// - the stick, the RTL2832U's vendor control requests: wIndex carries the
//   block (demod pages 0x0n, USB 0x100, SYS 0x200, I2C 0x600) with 0x10 set
//   on writes, wValue the register (demod: addr << 8 | 0x20; I2C: the 8-bit
//   bus address). Each block is a register file: a read returns what was
//   last written there, or the fake's reset value;
// - the I2C bus behind it: the tuner answers only while the demod's I2C
//   repeater is open (page 1 reg 0x01 bit 3), at 0x34 (R820T) or 0x74
//   (R828D); its reads always start at register 0 and come back
//   bit-reversed, as the chip sends them (register 0 reads 0x69 on the
//   wire); the config EEPROM answers at 0xA0 on the stick's own bus, is
//   read-only here, and holds the same strings as the USB descriptors;
// - what reaches the ADC: synthetic carriers at ABSOLUTE antenna Hz. The
//   centre comes from the registers the app programmed (the tuner PLL's
//   N / SDM / divider, the demod IF and spectrum-inversion bits), so a
//   wrong register shows up as a carrier in the wrong place, not as a
//   mirrored app value. A Blog V4 hears HF only through cable2 with its
//   upconverter on (GPIO5 an output, driven low) and VHF / UHF only on
//   cable1 or air; with the tuner in standby, direct sampling hears HF on
//   the ADC branch the board wires (none on a V4). A carrier may be an FM
//   broadcast (`fm`): its composite (a 19 kHz pilot and, with `fm.rds`, an
//   RDS subcarrier carrying the station's PI, PS, PTY and RadioText) moves
//   its phase, built from IEC 62106 facts (offset words, the 0x5B9
//   checkword, differential + biphase coding at 1187.5 bit/s on 57 kHz); or
//   an NFM transmitter with a steady tone (`fm.toneHz`, no `rds`). A carrier
//   may be keyed (`keying`): a transmitter that comes and goes, hard on and
//   off, timed on the stream's own sample clock (every sample the fake
//   generated or skipped, at the rate it ran), so a stalled page sees the
//   same transmissions in its samples that a real stick would have sent;
//   its phase keeps turning while it is off;
// - the bulk IQ endpoint: 8-bit unsigned interleaved I/Q at the programmed
//   sample rate, phase-continuous across transfers (restarting a carrier's
//   phase per block would add spectral junk of the fake's own), plus a
//   little seeded noise, delivered in real time (one transfer per timer
//   task, so the page's event loop runs between them). The FIFO holds while
//   the EPA control register (USB 0x2148) is non-zero and restarts fresh
//   when it is cleared. Transfers must be whole 512-byte packets, as on the
//   real stick: a misaligned transferIn fails ("A transfer error has
//   occurred.") and leaves the endpoint halted, so every later transferIn
//   resolves with status 'stall' until clearHalt('in', 1) (or a USB reset);
// - the RTL2832U's I2C block returns at most 16 bytes per control read; a
//   longer one stalls, which Chromium reports as status 'stall'.
//
// The 512-byte rule, the 16-byte I2C limit and the `r820t` scenario's EEPROM
// image were measured on a real stick (0bda:2838 Realtek RTL2838UHIDIR,
// R820T). Reset values, the PLL-lock and calibration answers and the other
// scenarios' EEPROM bytes are the fake's own plausible choices; the
// tuner register meanings follow the bit layout jtarrio/webrtlsdr
// (Apache-2.0) documents, which the app's drivers use too. No GPL source was
// read for this file.
//
// Every function the page runs is SELF-CONTAINED on purpose, like
// fakeRadio.mjs: e2e/support/test.mjs ships installFakeRtlsdr's source text
// into the page with addInitScript, and tests/contract/fakeRtlsdr.test.js
// runs the same functions in jsdom against the real engine, which keeps
// this fake honest. installFakeUsbBus and createFakeRtlsdrDevice reference
// nothing outside their own bodies; installFakeRtlsdr's source text (its
// toString, below) carries both inside it, so the init script stands alone.

import { FAKE_DAB_DATA, FAKE_DAB_SPEC } from './fakeDabLoop.mjs';
import { FAKE_LRPT_DATA, FAKE_LRPT_SPEC } from './fakeLrptLoop.mjs';
import { FAKE_BEACONS } from './fakeBeaconLoops.mjs';
import { FAKE_DMR_MODEAC } from './fakeDmrModeAcLoops.mjs';
import { FAKE_TETRA } from './fakeTetraLoops.mjs';
import { FAKE_DPMR_DSTAR } from './fakeDpmrDstarLoops.mjs';

/**
 * A WebUSB bus behind `target.navigator.usb`: the browser's side of USB.
 * Devices join it with add(model); the bus owns what Chromium owns (the
 * picker, the permission, the USBDevice objects, open / claimed state, the
 * connect and disconnect events and their errors) and hands every transfer
 * to the device's model.
 *
 * A model is { identity: { vendorId, productId, manufacturerName,
 * productName, serialNumber }, configuration (a USBConfiguration),
 * attach(port), open() (throws to refuse), close(), reset(),
 * control(direction, setup, bytes, length) → { status, data? },
 * transferIn(endpoint, length), clearHalt(direction, endpoint),
 * unplugged(), pluggedIn() }; transferOut(endpoint, data) is optional.
 *
 * @param {Window} target
 * @param {{ requireGesture?: boolean, picker?: 'ok'|'cancel' }} [options]
 *   requireGesture: requestDevice needs transient user activation (where the
 *   browser reports it); picker: what the user does in the chooser.
 * @returns {{ usb: EventTarget, options: Object, counters: { pickerCalls: number }, add: Function }}
 */
export function installFakeUsbBus(target, options = {}) {
  const bus = { requireGesture: true, picker: 'ok', ...options };
  const counters = { pickerCalls: 0 };
  const DOMEx = target.DOMException || DOMException;
  const fail = (name, message) => new DOMEx(message, name);
  const ports = [];

  const toBytes = data => {
    if (data == null) return new Uint8Array(0);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    return new Uint8Array(data).slice();
  };

  const usb = new EventTarget();
  usb.onconnect = null;
  usb.ondisconnect = null;
  function fire(type, dev) {
    const event = new Event(type);
    Object.defineProperty(event, 'device', { value: dev });
    usb.dispatchEvent(event);
    const handler = usb[`on${type}`];
    if (typeof handler === 'function') handler.call(usb, event);
  }

  const NOT_IN_INTERFACE = 'The specified endpoint is not part of a claimed and selected alternate interface.';

  class FakeUSBDevice {
    constructor(port) {
      const { identity } = port.model;
      this.usbVersionMajor = 2;
      this.usbVersionMinor = 0;
      this.usbVersionSubminor = 0;
      this.deviceClass = 0;
      this.deviceSubclass = 0;
      this.deviceProtocol = 0;
      this.vendorId = identity.vendorId;
      this.productId = identity.productId;
      this.deviceVersionMajor = 1;
      this.deviceVersionMinor = 0;
      this.deviceVersionSubminor = 0;
      this.manufacturerName = identity.manufacturerName;
      this.productName = identity.productName;
      this.serialNumber = identity.serialNumber;
      this._port = port;
      this._opened = false;
      this._gone = false;
      this._claimed = new Set();
    }

    get opened() { return this._opened; }
    // The OS has configured the device by the time a page sees it.
    get configuration() { return this._port.model.configuration; }
    get configurations() { return [this._port.model.configuration]; }

    _alive() {
      if (this._gone) throw fail('NotFoundError', 'The device was disconnected.');
    }

    _mustBeOpen() {
      this._alive();
      if (!this._opened) throw fail('InvalidStateError', 'The device must be opened first.');
    }

    _interface(number) {
      return this.configuration.interfaces.find(i => i.interfaceNumber === number) ?? null;
    }

    // The endpoint must belong to a claimed interface's selected alternate.
    _endpoint(direction, endpoint) {
      const owner = this.configuration.interfaces.find(i => this._claimed.has(i.interfaceNumber)
        && i.alternate.endpoints.some(e => e.endpointNumber === endpoint && e.direction === direction));
      if (!owner) throw fail('NotFoundError', NOT_IN_INTERFACE);
    }

    async open() {
      this._alive();
      this._port.model.open();
      this._opened = true;
    }

    async close() {
      this._alive();
      this._port.model.close();
      this._claimed.clear();
      this._opened = false;
    }

    async forget() {
      this._port.granted = false;
      if (this._opened) await this.close();
    }

    async reset() {
      this._mustBeOpen();
      this._port.model.reset();
    }

    async selectConfiguration(value) {
      this._mustBeOpen();
      if (value !== this.configuration.configurationValue) throw fail('NotFoundError', 'The configuration value provided is not supported by the device.');
    }

    async claimInterface(number) {
      this._mustBeOpen();
      if (!this._interface(number)) throw fail('NotFoundError', 'The interface number provided is not supported by the device in its current configuration.');
      this._claimed.add(number);
    }

    async releaseInterface(number) {
      this._mustBeOpen();
      this._claimed.delete(number);
    }

    async selectAlternateInterface(number, alternate) {
      this._mustBeOpen();
      if (!this._claimed.has(number)) throw fail('InvalidStateError', 'The interface is not claimed.');
      const iface = this._interface(number);
      if (![iface.alternate, ...iface.alternates].some(a => a.alternateSetting === alternate)) {
        throw fail('NotFoundError', 'The alternate setting provided is not supported by the device in its current configuration.');
      }
    }

    async controlTransferIn(setup, length) {
      this._mustBeOpen();
      const result = this._port.model.control('in', setup, null, length);
      if (result.status !== 'ok') return { status: result.status, data: undefined };
      const buffer = new ArrayBuffer(result.data.length);
      new Uint8Array(buffer).set(result.data);
      return { status: 'ok', data: new DataView(buffer) };
    }

    async controlTransferOut(setup, data) {
      this._mustBeOpen();
      const bytes = toBytes(data);
      const result = this._port.model.control('out', setup, bytes, 0);
      return { status: result.status, bytesWritten: result.status === 'ok' ? bytes.length : 0 };
    }

    async clearHalt(direction, endpoint) {
      this._mustBeOpen();
      this._endpoint(direction, endpoint);
      this._port.model.clearHalt(direction, endpoint);
    }

    async transferIn(endpoint, length) {
      this._mustBeOpen();
      this._endpoint('in', endpoint);
      return this._port.model.transferIn(endpoint, length);
    }

    async transferOut(endpoint, data) {
      this._mustBeOpen();
      this._endpoint('out', endpoint);
      if (typeof this._port.model.transferOut !== 'function') throw fail('NotFoundError', NOT_IN_INTERFACE);
      return this._port.model.transferOut(endpoint, toBytes(data));
    }
  }

  usb.getDevices = async () => ports.filter(p => p.granted && p.plugged).map(p => p.device);
  usb.requestDevice = async requestOptions => {
    if (!requestOptions || !Array.isArray(requestOptions.filters)) {
      throw new TypeError("Failed to execute 'requestDevice' on 'USB': required member filters is undefined.");
    }
    const activation = target.navigator.userActivation;
    if (bus.requireGesture && activation && !activation.isActive) {
      throw fail('SecurityError', 'Must be handling a user gesture to show a permission request.');
    }
    counters.pickerCalls++;
    const plugged = ports.filter(p => p.plugged);
    if (bus.picker === 'cancel' || plugged.length === 0) throw fail('NotFoundError', 'No device selected.');
    // The chooser lists the plugged devices a filter matches; the user takes the first.
    const port = plugged.find(p => requestOptions.filters.some(f => (f.vendorId === undefined || f.vendorId === p.model.identity.vendorId)
      && (f.productId === undefined || f.productId === p.model.identity.productId)));
    if (!port) throw fail('NotFoundError', 'No device selected.');
    port.granted = true;
    return port.device;
  };

  /**
   * Put a device on the bus. Returns its port: the USBDevice object the
   * page sees now (`device`), its permission and plug state, and the
   * hands that pull it out (unplug: pending transfers reject, 'disconnect'
   * fires) and plug it back in (plugIn: a new USBDevice object with the
   * same identity, the model powered up afresh, 'connect' fires; a granted
   * device stays granted).
   */
  function add(model, { granted = false, plugged = true } = {}) {
    const port = {
      model,
      granted,
      plugged,
      device: null,
      get opened() { return port.device._opened; },
      get claimed() { return [...port.device._claimed]; },
      unplug() {
        if (!port.plugged) return;
        port.plugged = false;
        const dev = port.device;
        dev._gone = true;
        dev._opened = false;
        dev._claimed.clear();
        model.unplugged();
        fire('disconnect', dev);
      },
      plugIn() {
        if (port.plugged) return;
        model.pluggedIn();
        port.device = new FakeUSBDevice(port);
        port.plugged = true;
        fire('connect', port.device);
      },
    };
    port.device = new FakeUSBDevice(port);
    ports.push(port);
    model.attach(port);
    return port;
  }

  Object.defineProperty(target.navigator, 'usb', { value: usb, configurable: true });
  return { usb, options: bus, counters, add };
}

/**
 * The stick: an RTL2832U with its tuner, EEPROM and IQ stream, as a model
 * for installFakeUsbBus (identity, configuration, the transfer handlers)
 * plus the test API the specs read (snapshot, counters, requests, eeprom,
 * set, disconnect). `config` is the scenario (the defaults below); the
 * fields the bus owns (picker, requireGesture, granted, plugged) are kept
 * in it for the wrapper, which hands them to the bus.
 * @param {Object} [userConfig]
 * @param {Window} [target] where the clock and DOMException come from
 */
export function createFakeRtlsdrDevice(userConfig = {}, target = globalThis) {
  const cfg = {
    tuner: 'r828d', // r820t | r828d | none
    board: 'blogV4', // blogV4 | generic
    vendorId: 0x0bda,
    productId: 0x2838,
    manufacturerName: 'RTLSDRBlog',
    productName: 'Blog V4',
    serialNumber: '00000001',
    picker: 'ok', // ok | cancel (the bus's: what the user does in the chooser)
    open: 'ok', // ok | fail
    granted: false, // already paired with this origin (getDevices lists it; the bus's)
    plugged: true, // the bus's
    requireGesture: true, // requestDevice needs transient user activation (where the browser reports it; the bus's)
    lostAfterMs: 0, // > 0: unplugged this long after the first bulk transfer, once (a reconnect stays up; set({ lostAfterMs }) arms it again)
    throughput: 1, // share of the programmed rate the bus carries (< 1: transfers arrive late, the rest is lost)
    xtalPpm: 0, // the stick's crystal error
    tunerXtalHz: null, // null: 16 MHz for a classic R828D, else the RTL's 28.8 MHz
    pllLocks: true,
    filterCap: 0, // the R8xx filter calibration result (status byte 4, bits 3:0)
    directSamplingInput: 'none', // none | i | q: the ADC branch an antenna reaches with the tuner off
    noiseLsb: 1.5, // RMS noise per I/Q component, in 8-bit steps
    // true: the carriers follow the tuner gain the app programmed (LNA and
    // mixer codes, R05/R07 [3:0], 1.75 dB a code each; the IF VGA code,
    // R0C [3:0], 3.5 dB a code from code 8), relative to the manual 19.7 dB
    // the app programs by default (LNA 5, mixer 5, VGA 8), so at that gain a
    // carrier sits at its `dbfs`. In Auto (the LNA and mixer AGC bits) the
    // tuner AGC is modelled as holding those same codes and the VGA as the
    // app leaves it. false (every scenario but `hot`): the gain changes
    // nothing, as before.
    gainModel: false,
    seed: 0x2545f491,
    // Antenna signals: absolute Hz and level in dBFS (a full-scale complex
    // tone is 0 dBFS). Kept off any centre the specs tune to: the app's DC
    // removal would eat a carrier sitting at 0 Hz. A carrier with
    // `fm: { deviationHz, rds: { pi, ps, pty, rt, tp, ta, ms, di } }` is an
    // FM broadcast (`rds` optional; tp/ta/ms/di default to off/off/music/
    // stereo); with `fm: { deviationHz, toneHz }` (no `rds`) an NFM
    // transmission of a steady tone, `deviationHz` its peak. A carrier with
    // `keying: { onMs, offMs, offsetMs = 0 }` is on while
    // ((streamMs + offsetMs) mod (onMs + offMs)) < onMs. A carrier with
    // `ppm`, `gmsk` or `afsk` sends digital frames, one with `morse` or
    // `fsk2` keyed or shifted text, one with `ctcss` or `dcs` a sub-audible
    // tone (alone or on `afsk`) (createDigitalModulator;
    // `keying` does not apply: its period is its keying).
    // `extraCarriers` (a scenario's own stations) join this list.
    carriers: [
      { hz: 99_600_000, dbfs: -26 },
      { hz: 100_300_000, dbfs: -20 },
      { hz: 145_200_000, dbfs: -24 },
      { hz: 145_800_000, dbfs: -18 },
      { hz: 7_074_000, dbfs: -22 },
      { hz: 7_200_000, dbfs: -28 },
    ],
    ...userConfig,
  };
  if (Array.isArray(cfg.extraCarriers)) cfg.carriers = [...cfg.carriers, ...cfg.extraCarriers];

  const XTAL_HZ = 28_800_000;
  const UPCONVERTER_HZ = 28_800_000;
  const TWO_POW_22 = 4194304;
  const TUNER_ADDR = { r820t: 0x34, r828d: 0x74 };
  // The VCO fine-tune each chip reports once its PLL settles (status byte 4,
  // bits 5:4): the value the driver compares its reference against, so the
  // divider it writes is the one it computes the frequency with.
  const VCO_FINE_TUNE = { r820t: 2, r828d: 1 };
  const EEPROM_ADDR = 0xa0;
  const BULK_ENDPOINT = 1;
  const BULK_PACKET = 512;
  const I2C_READ_MAX = 16;

  const now = () => (target.performance && target.performance.now ? target.performance.now() : Date.now());
  const DOMEx = target.DOMException || DOMException;
  const fail = (name, message) => new DOMEx(message, name);
  const reverse8 = b => {
    let r = 0;
    for (let i = 0; i < 8; i++) r |= ((b >> i) & 1) << (7 - i);
    return r;
  };

  // ── Bookkeeping for the specs ──────────────────────────────────────
  const counters = {
    control: { demodRead: 0, demodWrite: 0, usbRead: 0, usbWrite: 0, sysRead: 0, sysWrite: 0, tunerRead: 0, tunerWrite: 0, eepromRead: 0, eepromWrite: 0, i2cNack: 0, i2cTooLong: 0, stall: 0 },
    // transferErrors: misaligned reads; stalled: transfers answered 'stall' on a halted endpoint.
    bulk: { transfers: 0, bytes: 0, rejected: 0, overrunSamples: 0, transferErrors: 0, stalled: 0 },
    opens: 0,
    resets: 0,
  };
  const seen = new Map(); // "kind address" → count: every distinct request the app made

  function note(kind, address) {
    counters.control[kind] = (counters.control[kind] || 0) + 1;
    const key = `${kind} ${address}`;
    seen.set(key, (seen.get(key) || 0) + 1);
  }

  // ── The chip (reset on every plug-in: a replug power-cycles it) ────
  function freshChip() {
    const demod = [];
    for (let p = 0; p < 16; p++) demod.push(new Uint8Array(256));
    const tunerRegs = new Uint8Array(32);
    tunerRegs[0x00] = 0x96; // the R8xx chip id; on the wire, bit-reversed, 0x69
    tunerRegs[0x05] = 0x80; // standby until the driver powers it up
    return {
      demod,
      usb: new Map(),
      sys: new Map([[0x3001, 0x00], [0x3002, 0x00], [0x3003, 0x00], [0x3004, 0xff]]),
      tunerRegs,
      eepromPointer: 0,
      fifoHeld: true, // EPA held in reset until the driver releases it
      bulkHalted: false, // the IN endpoint after a transfer error, until clearHalt
    };
  }

  let chip = freshChip();
  // The stick's place on the bus (installFakeUsbBus's port: plugged, the
  // USBDevice object), set when the bus takes the model (attach).
  let port = null;

  const xtalHz = () => XTAL_HZ * (1 + cfg.xtalPpm / 1e6);
  const tunerXtalHz = () => {
    if (cfg.tunerXtalHz) return cfg.tunerXtalHz * (1 + cfg.xtalPpm / 1e6);
    return cfg.tuner === 'r828d' && cfg.board !== 'blogV4' ? 16_000_000 : xtalHz();
  };
  const readSys = addr => chip.sys.get(addr) ?? 0;

  function sampleRate() {
    const p1 = chip.demod[1];
    const ratio = ((p1[0x9f] << 24) | (p1[0xa0] << 16) | (p1[0xa1] << 8) | p1[0xa2]) >>> 0;
    if (!ratio) return 0;
    // The resampler runs on the ratio with bit 27 copied into bit 28.
    const real = (ratio | ((ratio & 0x08000000) << 1)) >>> 0;
    return (xtalHz() * TWO_POW_22) / real;
  }

  function ifHz() {
    const p1 = chip.demod[1];
    let m = ((p1[0x19] & 0x3f) << 16) | (p1[0x1a] << 8) | p1[0x1b];
    if (m & 0x200000) m -= 0x400000; // 22-bit two's complement
    return (-m * xtalHz()) / TWO_POW_22;
  }

  const inverted = () => (chip.demod[1][0x15] & 0x01) !== 0;
  const repeaterOpen = () => (chip.demod[1][0x01] & 0x08) !== 0;
  const tunerPresent = () => cfg.tuner === 'r820t' || cfg.tuner === 'r828d';
  const tunerPowered = () => tunerPresent() && (chip.tunerRegs[0x05] & 0x80) === 0;
  const adcBranch = () => (chip.demod[0][0x06] === 0x90 ? 'q' : 'i');

  function gpio(n) {
    const mask = 1 << n;
    const output = (readSys(0x3003) & mask) !== 0 && (readSys(0x3004) & mask) === 0;
    return { output, value: (readSys(0x3001) & mask) ? 1 : 0 };
  }

  function loHz() {
    const r = chip.tunerRegs;
    const divNum = (r[0x10] >> 5) & 0x07;
    const mixDiv = 2 << divNum;
    const nint = 4 * (r[0x14] & 0x3f) + (r[0x14] >> 6) + 13;
    const sdm = (r[0x16] << 8) | r[0x15];
    return (2 * tunerXtalHz() * (nint + sdm / 65536)) / mixDiv;
  }

  // R828D: reg 0x05 bits 6:5 = 00 air, 11 cable1, 01 cable2, and reg 0x06
  // bit 3 enables the cable2 LNA. The R820T has one input.
  function input() {
    if (cfg.tuner !== 'r828d') return 'air';
    const sel = chip.tunerRegs[0x05] & 0x60;
    if (sel === 0x20 && (chip.tunerRegs[0x06] & 0x08)) return 'cable2';
    if (sel === 0x00) return 'air';
    return 'cable1';
  }

  const upconverterOn = () => cfg.board === 'blogV4' && gpio(5).output && gpio(5).value === 0;

  // Where the ADC is pointed, and each carrier's baseband offset in Hz.
  function frontEnd() {
    if (tunerPowered()) {
      const centreIn = loHz() - ifHz();
      const hfPath = cfg.board === 'blogV4' && input() === 'cable2' && upconverterOn();
      const offsets = cfg.carriers.map(c => {
        let fIn = c.hz;
        if (cfg.board === 'blogV4') {
          if (c.hz < UPCONVERTER_HZ) {
            if (!hfPath) return null;
            fIn = c.hz + UPCONVERTER_HZ;
          } else if (input() === 'cable2') {
            return null;
          }
        }
        // High-side LO: the tuner's IF is LO - RF, so the spectrum comes out
        // mirrored unless the demod's inversion bit is set.
        return inverted() ? fIn - centreIn : centreIn - fIn;
      });
      // dir: +1 when baseband runs the same way as RF (an FM deviation up is
      // a higher baseband frequency), -1 when mirrored.
      return { mode: 'tuner', rfCentreHz: hfPath ? centreIn - UPCONVERTER_HZ : centreIn, offsets, hfPath, dir: inverted() ? 1 : -1 };
    }
    const branch = adcBranch();
    const wired = cfg.directSamplingInput === branch;
    const centre = ifHz();
    const offsets = cfg.carriers.map(c => {
      if (!wired || c.hz >= XTAL_HZ / 2) return null;
      return inverted() ? centre - c.hz : c.hz - centre;
    });
    return { mode: tunerPresent() ? `direct-${branch}` : 'no-tuner', rfCentreHz: centre, offsets, hfPath: false, dir: inverted() ? -1 : 1 };
  }

  // ── IQ generation ──────────────────────────────────────────────────
  let rng = cfg.seed >>> 0 || 1;
  const uniform = () => {
    rng ^= rng << 13; rng >>>= 0;
    rng ^= rng >>> 17;
    rng ^= rng << 5; rng >>>= 0;
    return rng / 4294967296;
  };
  // Noise comes from a table of triangular noise ((u1 + u2 - 1) has an RMS
  // of 1/sqrt(6)) read from a random start per transfer: two lookups a
  // sample instead of four generator calls keeps the fake's own share of
  // the page's main thread small at 2.4 MS/s, where the app's DSP runs too.
  const NOISE_SIZE = 1 << 16;
  let noiseTable = null;
  function buildNoise() {
    noiseTable = new Float32Array(NOISE_SIZE);
    const scale = cfg.noiseLsb * Math.sqrt(6);
    for (let i = 0; i < NOISE_SIZE; i++) noiseTable[i] = scale * (uniform() + uniform() - 1);
  }
  buildNoise();

  // ── FM broadcasts: the composite, one cycle of it as a table ───────
  //
  // At 228 kHz the 57 kHz subcarrier is exactly four samples a cycle (cos
  // of n·π/2: 1, 0, -1, 0), the 19 kHz pilot twelve and an RDS bit 192, so
  // a table of whole bits loops with every tone in phase. One cycle is the
  // station's groups once (PS as four 0A groups, then the RadioText as 2A
  // groups); with an odd number of 1-bits the differential coder would end
  // on the other state, so the table holds two cycles and the seam is
  // seamless. Per output sample the carrier's phase advances by its offset
  // plus deviation × composite (read between table samples, linearly), and
  // I/Q come from a sine table: no Math.sin per sample at 2.4 MS/s, where
  // the app's DSP shares this thread.
  const COMPOSITE_RATE = 228_000;
  const SAMPLES_PER_BIT = 192;
  const PILOT_LEVEL = 0.08; // 6 kHz of a 75 kHz deviation
  const RDS_LEVEL = 0.06; // about 3 kHz once the table is read at another rate
  const SINE_SIZE = 4096;
  const SINE = new Float32Array(SINE_SIZE);
  for (let i = 0; i < SINE_SIZE; i++) SINE[i] = Math.sin((2 * Math.PI * i) / SINE_SIZE);
  const RDS_OFFSET = { A: 0x0fc, B: 0x198, C: 0x168, D: 0x1b4 };
  const RDS_POLY = 0x5b9; // x^10 + x^8 + x^7 + x^5 + x^4 + x^3 + 1

  // 16 data bits + the 10-bit checkword (the remainder mod RDS_POLY) XOR the offset word.
  function rdsBlock(data, offset) {
    let reg = (data & 0xffff) << 10;
    for (let i = 25; i >= 10; i--) if ((reg >> i) & 1) reg ^= RDS_POLY << (i - 10);
    return ((data & 0xffff) << 10) | ((reg & 0x3ff) ^ RDS_OFFSET[offset]);
  }

  function pushGroup(bits, words) {
    ['A', 'B', 'C', 'D'].forEach((offset, i) => {
      const block = rdsBlock(words[i], offset);
      for (let b = 25; b >= 0; b--) bits.push((block >> b) & 1);
    });
  }

  function stationBits(rds) {
    const pi = rds.pi & 0xffff;
    const head = type => ((type & 0xf) << 12) | ((rds.tp ? 1 : 0) << 10) | (((rds.pty ?? 0) & 0x1f) << 5);
    const code = (text, at) => (text.charCodeAt(at) || 0x20) & 0xff;
    const bits = [];
    const ps = String(rds.ps ?? '');
    const di = rds.di ?? 0b0001; // d0 stereo, static PTY
    for (let seg = 0; seg < 4; seg++) {
      // 0A: TA, MS, one DI bit (d3 first), the segment; block C says "no AF" (224) + a filler (205).
      const low = ((rds.ta ? 1 : 0) << 4) | ((rds.ms === false ? 0 : 1) << 3) | (((di >> (3 - seg)) & 1) << 2) | seg;
      pushGroup(bits, [pi, head(0) | low, 0xe0cd, (code(ps, 2 * seg) << 8) | code(ps, 2 * seg + 1)]);
    }
    const rt = `${String(rds.rt ?? '').slice(0, 63)}\r`;
    for (let seg = 0; seg < Math.ceil(rt.length / 4); seg++) {
      // 2A, text A/B flag 0: four characters a group, a carriage return ends the text.
      const c = k => code(rt, 4 * seg + k);
      pushGroup(bits, [pi, head(2) | seg, (c(0) << 8) | c(1), (c(2) << 8) | c(3)]);
    }
    return bits;
  }

  // An NFM transmitter's steady tone: whole tone periods at the composite
  // rate, so the table loops in phase (1 kHz: one period of 228 samples).
  // The fewest periods that fill a whole number of samples, up to a
  // second's worth; past that the closest fit, a tone a hair off its Hz.
  // Peak 1, so the carrier's deviation is `deviationHz` at the tone's crest.
  function toneTable(toneHz) {
    let periods = 1;
    let bestError = Infinity;
    for (let m = 1; (COMPOSITE_RATE * m) / toneHz <= COMPOSITE_RATE; m++) {
      const exact = (COMPOSITE_RATE * m) / toneHz;
      const error = Math.abs(exact - Math.round(exact));
      if (error < bestError - 1e-9) {
        periods = m;
        bestError = error;
      }
      if (error < 1e-6) break;
    }
    const length = Math.max(2, Math.round((COMPOSITE_RATE * periods) / toneHz));
    const table = new Float32Array(length + 1);
    for (let n = 0; n <= length; n++) table[n] = Math.cos((2 * Math.PI * periods * n) / length);
    return { table, length, at: 0, phase: 0 };
  }

  function compositeTable(fm) {
    if (!fm.rds && fm.toneHz > 0) return toneTable(fm.toneHz);
    const bits = fm.rds ? stationBits(fm.rds) : [];
    const ones = bits.reduce((sum, b) => sum + b, 0);
    const totalBits = bits.length * (ones % 2 ? 2 : 1);
    const length = totalBits > 0 ? totalBits * SAMPLES_PER_BIT : COMPOSITE_RATE / 1000;
    // One spare sample: the reader interpolates towards table[i + 1].
    const table = new Float32Array(length + 1);
    let diff = 0;
    const SUBCARRIER = [1, 0, -1, 0];
    for (let k = 0; k < totalBits; k++) {
      diff ^= bits[k % bits.length];
      const symbol = diff ? RDS_LEVEL : -RDS_LEVEL;
      for (let j = 0; j < SAMPLES_PER_BIT; j++) {
        const n = k * SAMPLES_PER_BIT + j;
        // Biphase: the symbol, then its negation for the bit's second half.
        table[n] = (j < SAMPLES_PER_BIT / 2 ? symbol : -symbol) * SUBCARRIER[n & 3];
      }
    }
    for (let n = 0; n < length; n++) table[n] += PILOT_LEVEL * Math.cos((2 * Math.PI * n) / 12);
    table[length] = table[0];
    return { table, length, at: 0, phase: 0 };
  }

  // ── Digital carriers: PPM, GMSK, AFSK, Morse, FSK2, CTCSS, DCS ──
  //
  // A carrier with `ppm`, `gmsk`, `afsk`, `morse`, `fsk2`, `amMsk`, `ctcss` or `dcs` (see createDigitalModulator)
  // sends its opaque frames, one a period, on the stream clock; its
  // baseband is turned to the carrier's offset by its phasor and added
  // in at its level. The modulator below is a COPY of
  // tests/unit/helpers/decoderSignals.js's (the page cannot import it):
  // tests/unit/sdrDecoderSignals.test.js holds the two to the same
  // samples, so change both together. Written from the spec texts only
  // (ICAO Annex 10 Vol. IV, ITU-R M.1371, Bell 202, TAPR AX.25 v2.2,
  // ITU-R M.1677, ITU-T S.1, EIA/TIA-603 and the DCS code facts).
  function createDigitalModulator(carrier) {
    const main = ['ppm', 'gmsk', 'afsk', 'morse', 'fsk2', 'amMsk', 'd8psk', 'ook'].find(k => carrier[k]) ?? null;
    const sub = carrier.ctcss ? 'ctcss' : carrier.dcs ? 'dcs' : null;
    if (carrier.ctcss && carrier.dcs) throw new Error('createDigitalModulator: ctcss and dcs together');
    if (sub && ((main && main !== 'afsk') || carrier.fm)) {
      throw new Error('createDigitalModulator: ctcss or dcs rides alone or on afsk');
    }
    const kind = main ?? (sub ? 'tone' : null);
    if (!kind) throw new Error('createDigitalModulator: no ppm, gmsk, afsk, morse, fsk2, amMsk, ctcss or dcs');
    const spec = kind === 'tone' ? {} : carrier[kind];
    const TWO_PI = 2 * Math.PI;
    const bytesOf = hex => {
      const clean = String(hex).replace(/[^0-9a-fA-F]/g, '');
      const out = [];
      for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
      return out;
    };
    const frames = (Array.isArray(spec.frames) ? spec.frames : []).map(bytesOf).filter(b => b.length > 0);
    const offsetS = (Number(spec.offsetMs) || 0) / 1000;
    const baud = Number(spec.baud) > 0 ? Number(spec.baud) : kind === 'gmsk' ? 9600 : kind === 'fsk2' ? 45.45 : kind === 'amMsk' ? 2400 : kind === 'd8psk' ? 10_500 : 1200;
    const markHz = Number(spec.markHz) > 0 ? Number(spec.markHz) : 1200;
    const spaceHz = Number(spec.spaceHz) > 0 ? Number(spec.spaceHz) : 2200;
    const deviationHz = Number(spec.deviationHz) > 0 ? Number(spec.deviationHz) : 3000;
    // Sample times are nudged by a tenth of a nanosecond, so an instant that
    // falls on a symbol or period edge lands on the same side however the
    // stream time was summed (a transfer at a time, or all at once).
    const EDGE_S = 1e-10;
    const FLAG = [0, 1, 1, 1, 1, 1, 1, 0];
    const lsbBits = bytes => {
      const bits = [];
      for (const b of bytes) for (let i = 0; i < 8; i++) bits.push((b >> i) & 1);
      return bits;
    };
    const stuffed = bits => {
      const out = [];
      let ones = 0;
      for (const bit of bits) {
        out.push(bit);
        ones = bit ? ones + 1 : 0;
        if (ones === 5) {
          out.push(0);
          ones = 0;
        }
      }
      return out;
    };
    // NRZI from a mark (+1): a 0 changes the level, a 1 keeps it.
    const nrzi = bits => {
      const levels = new Int8Array(bits.length);
      let level = 1;
      for (let i = 0; i < bits.length; i++) {
        if (bits[i] === 0) level = -level;
        levels[i] = level;
      }
      return levels;
    };
    const hdlc = (bytes, head, tailFlags) => {
      const bits = [...head, ...FLAG, ...stuffed(lsbBits(bytes))];
      for (let i = 0; i < tailFlags; i++) bits.push(...FLAG);
      return bits;
    };

    // Morse (ITU-R M.1677): one keyed level a unit.
    const MORSE = {
      A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
      K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
      U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..', 0: '-----', 1: '.----', 2: '..---',
      3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.', '.': '.-.-.-',
      ',': '--..--', '?': '..--..', '/': '-..-.', '=': '-...-',
    };
    // ITA2 (ITU-T S.1): the letters case by code, and the figures both ITA2
    // and the US teleprinter code agree on. 0x1B is FIGS, 0x1F is LTRS.
    const ITA2_LTRS = '\0E\nA SIU\rDRJNFCKTZLWHYPQOBG\x1bMXV\x1f';
    const ITA2_FIGS = { 3: 0x01, '-': 0x03, 8: 0x06, 7: 0x07, 4: 0x0a, ',': 0x0c, ':': 0x0e, '(': 0x0f, 5: 0x10, ')': 0x12, 2: 0x13, 6: 0x15, 0: 0x16, 1: 0x17, 9: 0x18, '?': 0x19, '.': 0x1c, '/': 0x1d };
    const ita2Codes = text => {
      const codes = [0x1f];
      let figs = false;
      for (const ch of String(text).toUpperCase()) {
        if (ch === ' ' || ch === '\r' || ch === '\n') {
          codes.push(ITA2_LTRS.indexOf(ch));
          continue;
        }
        const letter = ITA2_LTRS.indexOf(ch);
        if (letter > 0 && ch >= 'A' && ch <= 'Z') {
          if (figs) codes.push(0x1f);
          figs = false;
          codes.push(letter);
        } else if (ch in ITA2_FIGS) {
          if (!figs) codes.push(0x1b);
          figs = true;
          codes.push(ITA2_FIGS[ch]);
        } else {
          throw new Error(`createDigitalModulator: no ITA2 code for ${JSON.stringify(ch)}`);
        }
      }
      return codes;
    };
    // DCS: the 12 data bits are the octal code's 9 bits and the marker 100
    // (bit 11 set); the codeword c(x) = x¹¹ d(x) + (x¹¹ d(x) mod g(x)), bit i
    // the coefficient of xⁱ, is sent from bit 11 (the code's LSB) up to bit
    // 22, then parity bits 0 to 10, over and over; inverted sends every bit
    // complemented. 1 is +deviation.
    let dcsBits = null;
    if (sub === 'dcs') {
      const digits = typeof carrier.dcs.code === 'number' ? String(carrier.dcs.code).padStart(3, '0') : String(carrier.dcs.code ?? '');
      if (!/^[0-7]{1,3}$/.test(digits)) throw new Error('createDigitalModulator: dcs code is up to three octal digits');
      const data = parseInt(digits, 8) | 0x800;
      const G = 0xc75; // 1 + x² + x⁴ + x⁵ + x⁶ + x¹⁰ + x¹¹
      let r = data << 11;
      for (let b = 22; b >= 11; b--) if ((r >> b) & 1) r ^= G << (b - 11);
      const word = (data << 11) | r;
      dcsBits = new Uint8Array(23);
      for (let i = 0; i < 23; i++) dcsBits[i] = ((word >> ((11 + i) % 23)) & 1) ^ (carrier.dcs.inverted ? 1 : 0);
    }
    const subSpec = sub ? carrier[sub] : null;
    const subDevHz = subSpec ? (Number(subSpec.deviationHz) > 0 ? Number(subSpec.deviationHz) : 500) : 0;
    const ctcssHz = sub === 'ctcss' ? Number(subSpec.hz) : 0;
    if (sub === 'ctcss' && !(ctcssHz > 0)) throw new Error('createDigitalModulator: ctcss needs hz');
    const DCS_BAUD = 134.4;

    // Per frame: what goes on air and for how long (seconds).
    let bursts;
    let defaultPeriodS = kind === 'ppm' ? 0.001 : 1;
    if (kind === 'tone') {
      bursts = [{ duration: Infinity }];
    } else if (kind === 'morse') {
      const wpm = Number(spec.wpm) > 0 ? Number(spec.wpm) : 20;
      const unitS = 1.2 / wpm;
      const units = [];
      const words = String(spec.text ?? '').toUpperCase().trim().split(/\s+/).filter(Boolean);
      words.forEach((word, w) => {
        if (w > 0) units.push(0, 0, 0, 0, 0, 0); // 7 with the 1 after the last character
        [...word].forEach((ch, c) => {
          const code = MORSE[ch];
          if (!code) throw new Error(`createDigitalModulator: no Morse code for ${JSON.stringify(ch)}`);
          if (c > 0) units.push(0, 0);
          [...code].forEach((el, e) => {
            if (e > 0) units.push(0);
            units.push(1);
            if (el === '-') units.push(1, 1);
          });
          units.push(0);
        });
      });
      const levels = Int8Array.from(units);
      bursts = [{ levels, unitS, duration: levels.length * unitS }];
      defaultPeriodS = (levels.length + 6) * unitS;
    } else if (kind === 'fsk2') {
      // Half-bit levels (1.5 stop bits), +1 mark, −1 space.
      const half = [];
      const put = (level, halves) => {
        for (let i = 0; i < halves; i++) half.push(level);
      };
      const leadHalves = Math.max(0, Math.round(((Number(spec.leadMs) >= 0 && spec.leadMs != null ? Number(spec.leadMs) : 150) / 1000) * baud * 2));
      put(1, leadHalves);
      if (spec.bits != null) {
        for (const b of typeof spec.bits === 'string' ? spec.bits.replace(/[^01]/g, '') : spec.bits) put(Number(b) ? 1 : -1, 2);
      } else {
        const stopHalves = Math.max(2, Math.round((Number(spec.stopBits) > 0 ? Number(spec.stopBits) : 1.5) * 2));
        for (const code of ita2Codes(spec.text ?? '')) {
          put(-1, 2);
          for (let i = 0; i < 5; i++) put((code >> i) & 1 ? 1 : -1, 2);
          put(1, stopHalves);
        }
      }
      put(1, 2);
      const levels = Int8Array.from(half);
      bursts = [{ levels, duration: levels.length / (2 * baud) }];
      defaultPeriodS = bursts[0].duration + 1;
    } else if (kind === 'amMsk') {
      // ACARS: the bits (or each hex frame's bytes, LSB first)
      // as tones, 2400 Hz for a bit equal to the one before it, 1200 Hz for a
      // change (the bit before the first is a 1, the pre-key's).
      const sources = spec.bits != null ? [typeof spec.bits === 'string' ? [...spec.bits.replace(/[^01]/g, '')].map(Number) : Array.from(spec.bits, Number)] : (Array.isArray(spec.hex) ? spec.hex : [spec.hex]).map(bytesOf).filter(b => b.length > 0).map(lsbBits);
      bursts = sources.map(bits => {
        const high = new Uint8Array(bits.length);
        let prev = 1;
        for (let i = 0; i < bits.length; i++) {
          high[i] = bits[i] === prev ? 1 : 0;
          prev = bits[i];
        }
        return { high, duration: bits.length / baud };
      });
      defaultPeriodS = Math.max(0, ...bursts.map(b => b.duration)) + 1;
    } else if (kind === 'd8psk') {
      // VDL Mode 2 (ICAO Annex 10 Vol III / ETSI EN 301 841-1, as
      // vdl2Signal.js reads it): each burst a string of phase changes n
      // ('0'…'7', n·π/4, the ramp and unique word included), raised-cosine
      // pulses (α 0.6, ±6 symbols) at `baud` (10 500 sym/s); symbol k sits
      // 6 symbols + k into the burst, so the leading tail is inside it.
      const groups = Array.isArray(spec.symbols) ? spec.symbols : [spec.symbols];
      bursts = groups.map(text => {
        const digits = [...String(text ?? '')].filter(c => c >= '0' && c <= '7').map(Number);
        const c = new Float64Array(digits.length);
        const s = new Float64Array(digits.length);
        let ph = 0;
        for (let k = 0; k < digits.length; k++) {
          ph += (digits[k] * Math.PI) / 4;
          c[k] = Math.cos(ph);
          s[k] = Math.sin(ph);
        }
        return { c, s, duration: (digits.length + 12) / baud };
      }).filter(b => b.c.length > 0);
      defaultPeriodS = Math.max(0, ...bursts.map(b => b.duration)) + 1;
    } else if (kind === 'ook') {
      // An Oregon Scientific OOK packet (as
      // sdrDecoderIsmProtocol.test.js reads it): on-air bits ('0'/'1' or a
      // list of such strings, one a burst), Manchester with the first half
      // equal to the bit, `halfUs` a half (1e6 / 2048 µs), every mark
      // `shortenUs` shorter and every space as much longer (the
      // transmitter's turn-on and turn-off), the leading and trailing off
      // halves dropped; the carrier is on (1, 0) during a mark.
      const halfUs = Number(spec.halfUs) > 0 ? Number(spec.halfUs) : 1e6 / 2048;
      const shortenUs = Number.isFinite(Number(spec.shortenUs)) ? Number(spec.shortenUs) : 0;
      const groups = Array.isArray(spec.bits) ? spec.bits : [spec.bits];
      bursts = groups.map(text => {
        const bits = [...String(text ?? '')].filter(ch => ch === '0' || ch === '1').map(Number);
        const runs = [];
        for (const b of bits) for (const h of [b, 1 - b]) {
          if (runs.length && runs[runs.length - 1].on === h) runs[runs.length - 1].n += 1;
          else runs.push({ on: h, n: 1 });
        }
        while (runs.length && !runs[0].on) runs.shift();
        while (runs.length && !runs[runs.length - 1].on) runs.pop();
        const starts = new Float64Array(runs.length);
        const on = new Uint8Array(runs.length);
        let at = 0;
        runs.forEach((r, i) => {
          starts[i] = at;
          on[i] = r.on;
          at += (r.n * halfUs + (r.on ? -shortenUs : shortenUs)) / 1e6;
        });
        return { starts, on, duration: at };
      }).filter(b => b.on.length > 0);
      defaultPeriodS = Math.max(0, ...bursts.map(b => b.duration)) + 1;
    } else if (kind === 'ppm') {
      bursts = frames.map(bytes => {
        const bits = [];
        for (const b of bytes) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
        return { bits, duration: (8 + bits.length) * 1e-6 };
      });
    } else if (kind === 'gmsk') {
      const training = [];
      for (let i = 0; i < 24; i++) training.push(i % 2);
      bursts = frames.map(bytes => {
        const levels = nrzi(hdlc(bytes, training, 1));
        return { levels, duration: levels.length / baud };
      });
    } else if (spec.bits != null) {
      // DSC (ITU-R M.493-15): plain bits, no HDLC and no NRZI; 1 on
      // markHz, 0 on spaceHz (DSC VHF: markHz 1300, spaceHz 2100).
      const raw = typeof spec.bits === 'string' ? [...spec.bits.replace(/[^01]/g, '')].map(Number) : Array.from(spec.bits, Number);
      const levels = Int8Array.from(raw, b => (b ? 1 : -1));
      bursts = [{ levels, duration: levels.length / baud }];
      defaultPeriodS = bursts[0].duration + 1;
    } else {
      const preamble = [];
      const flags = Number.isInteger(spec.preambleFlags) && spec.preambleFlags >= 0 ? spec.preambleFlags : 8;
      for (let i = 0; i < flags - 1; i++) preamble.push(...FLAG);
      bursts = frames.map(bytes => {
        const levels = nrzi(hdlc(bytes, preamble, 2));
        return { levels, duration: levels.length / baud };
      });
    }

    // GMSK's frequency pulse, a 1-symbol rectangle through a Gaussian filter
    // of bandwidth BT/T: p(x) = Φ((x + ½)/σ) − Φ((x − ½)/σ), x in symbols,
    // σ = √ln2 / (2π BT); tabulated over ±2 symbols, 64 points a symbol.
    // Φ from erf, Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7).
    const PULSE_RES = 64;
    const PULSE_SPAN = 2;
    let pulse = null;
    if (kind === 'gmsk') {
      const bt = Number(spec.bt) > 0 ? Number(spec.bt) : 0.4;
      const sigma = Math.sqrt(Math.LN2) / (TWO_PI * bt);
      const erf = x => {
        const s = x < 0 ? -1 : 1;
        const a = Math.abs(x);
        const t = 1 / (1 + 0.3275911 * a);
        const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
        return s * y;
      };
      const phi = x => 0.5 * (1 + erf(x / Math.SQRT2));
      pulse = new Float64Array(2 * PULSE_SPAN * PULSE_RES + 2);
      for (let i = 0; i < pulse.length; i++) {
        const x = i / PULSE_RES - PULSE_SPAN;
        pulse[i] = phi((x + 0.5) / sigma) - phi((x - 0.5) / sigma);
      }
    }
    const pulseAt = x => {
      const u = (x + PULSE_SPAN) * PULSE_RES;
      if (u <= 0 || u >= pulse.length - 1) return 0;
      const i = u | 0;
      return pulse[i] + (u - i) * (pulse[i + 1] - pulse[i]);
    };

    // PPM: the share of [u0, u1) µs (burst time) its pulses cover.
    const periodS = Number(spec.periodMs) > 0 ? Number(spec.periodMs) / 1000 : defaultPeriodS;
    const PREAMBLE = [0, 1, 3.5, 4.5];
    const overlap = (u0, u1, s) => Math.max(0, Math.min(u1, s + 0.5) - Math.max(u0, s));
    const ppmCoverage = (bits, u0, u1) => {
      let c = 0;
      if (u0 < 5) for (const s of PREAMBLE) c += overlap(u0, u1, s);
      const from = Math.max(0, Math.floor(u0 - 8) - 1);
      const to = Math.min(bits.length - 1, Math.floor(u1 - 8));
      for (let i = from; i <= to; i++) c += overlap(u0, u1, 8 + i + (bits[i] ? 0 : 0.5));
      return c;
    };

    let phase = 0; // the carrier's FM phase (GMSK, AFSK), radians
    let tonePhase = 0; // the AFSK audio oscillator's, radians

    function render(re, im, n, rate, t0) {
      let any = false;
      const count = kind === 'tone' || kind === 'morse' || kind === 'fsk2' || (kind === 'afsk' && spec.bits != null) ? 1 : kind === 'amMsk' || kind === 'd8psk' || kind === 'ook' ? bursts.length : frames.length;
      if (count === 0 || !(rate > 0)) {
        re.fill(0, 0, n);
        im.fill(0, 0, n);
        return false;
      }
      const dt = 1 / rate;
      for (let k = 0; k < n; k++) {
        const tRaw = t0 + k * dt - offsetS;
        const t = tRaw + EDGE_S;
        const cycle = kind === 'tone' ? 0 : Math.floor(t / periodS);
        const tau = t - cycle * periodS;
        const frame = ((cycle % count) + count) % count;
        const burst = bursts[frame];
        if (kind === 'ppm') {
          // A sample interval may reach into the next period's burst.
          let u0 = (tRaw - cycle * periodS) * 1e6;
          const w = dt * 1e6;
          let c = 0;
          if (u0 < burst.duration * 1e6) c = ppmCoverage(burst.bits, u0, u0 + w);
          if (tau + dt > periodS) {
            const next = bursts[(frame + 1) % frames.length];
            u0 -= periodS * 1e6;
            c += ppmCoverage(next.bits, u0, u0 + w);
          }
          re[k] = c / w;
          im[k] = 0;
          if (c > 0) any = true;
          continue;
        }
        if (tau >= burst.duration || (kind === 'morse' && burst.levels[Math.floor(tau / burst.unitS)] === 0)) {
          re[k] = 0;
          im[k] = 0;
          continue;
        }
        if (kind === 'morse') {
          // Unmodulated: the receiver's BFO makes the pitch.
          re[k] = 1;
          im[k] = 0;
          any = true;
          continue;
        }
        if (kind === 'd8psk') {
          const x = tau * baud - 6; // symbols from the first symbol's centre
          const last = burst.c.length - 1;
          let r = 0;
          let q = 0;
          for (let j = Math.max(0, Math.ceil(x - 6)); j <= Math.min(last, Math.floor(x + 6)); j++) {
            const u = x - j;
            const sinc = u === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u);
            const d = 1 - (1.2 * u) ** 2;
            const h = Math.abs(d) < 1e-9 ? (Math.PI / 4) * sinc : (sinc * Math.cos(0.6 * Math.PI * u)) / d;
            r += h * burst.c[j];
            q += h * burst.s[j];
          }
          re[k] = r;
          im[k] = q;
          if (r !== 0 || q !== 0) any = true;
          continue;
        }
        if (kind === 'ook') {
          let lo = 0;
          let hi = burst.starts.length - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (burst.starts[mid] <= tau) lo = mid;
            else hi = mid - 1;
          }
          re[k] = burst.on[lo];
          im[k] = 0;
          if (burst.on[lo]) any = true;
          continue;
        }
        if (kind === 'amMsk') {
          // AM (double sideband with carrier) of the MSK audio, depth 0.8 by default.
          const depth = Number(spec.depth) >= 0 && spec.depth != null ? Number(spec.depth) : 0.8;
          const s = Math.min(burst.high.length - 1, Math.floor(tau * baud));
          tonePhase += (TWO_PI * (burst.high[s] ? 2400 : 1200)) / rate;
          if (tonePhase > TWO_PI) tonePhase -= TWO_PI;
          re[k] = (1 + depth * Math.sin(tonePhase)) / (1 + depth);
          im[k] = 0;
          any = true;
          continue;
        }
        if (sub === 'ctcss') phase += (TWO_PI * subDevHz * Math.sin(TWO_PI * ctcssHz * tRaw)) / rate;
        else if (sub === 'dcs') phase += (TWO_PI * subDevHz * (dcsBits[((Math.floor(t * DCS_BAUD) % 23) + 23) % 23] ? 1 : -1)) / rate;
        if (kind === 'tone') {
          // Only the sub-audible tone.
        } else if (kind === 'fsk2') {
          const level = burst.levels[Math.min(burst.levels.length - 1, Math.floor(tau * baud * 2))];
          const shiftHz = Number(spec.shiftHz) > 0 ? Number(spec.shiftHz) : 170;
          phase += (TWO_PI * (spec.markHigh === false || spec.markLow === true ? -level : level) * (shiftHz / 2)) / rate;
        } else if (kind === 'gmsk') {
          const x = tau * baud; // symbols into the burst
          const s = Math.floor(x);
          let f = 0;
          for (let j = Math.max(0, s - PULSE_SPAN); j <= Math.min(burst.levels.length - 1, s + PULSE_SPAN); j++) {
            f += burst.levels[j] * pulseAt(x - j - 0.5);
          }
          // h = 0.5: a peak deviation of a quarter of the bit rate.
          phase += (TWO_PI * (baud / 4) * f) / rate;
        } else {
          const s = Math.min(burst.levels.length - 1, Math.floor(tau * baud));
          tonePhase += (TWO_PI * (burst.levels[s] > 0 ? markHz : spaceHz)) / rate;
          if (tonePhase > TWO_PI) tonePhase -= TWO_PI;
          phase += (TWO_PI * deviationHz * Math.sin(tonePhase)) / rate;
        }
        if (phase > Math.PI) phase -= TWO_PI;
        else if (phase < -Math.PI) phase += TWO_PI;
        re[k] = Math.cos(phase);
        im[k] = Math.sin(phase);
        any = true;
      }
      return any;
    }

    let scratch = null;
    function skip(n, rate, t0) {
      if (kind === 'ppm' || n <= 0) return;
      if (!scratch || scratch.length < n) scratch = { re: new Float32Array(n), im: new Float32Array(n) };
      render(scratch.re, scratch.im, n, rate, t0);
    }

    return { kind, sub, dcsBits, render, skip };
  }

  // ── VOR / ILS, 406 MHz beacons, ELT, G3RUH, selcall, NCDXF ──
  //
  // `beacon: { kind, ... }` carriers whose baseband is computed in the page by
  // COPIES of the generators (tests/unit/helpers/{vorGen,sarsatGen,eltGen,
  // g3ruhGen,selcallGen,ncdxfGen}.js; the page cannot import them). The
  // parameters and the stored bits are in e2e/support/fakeBeaconLoops.mjs;
  // tests/unit/sdrFakeBeaconLoops.test.js holds each copy to its helper's own
  // samples and the stored bits to the helpers' messages. Noise is the
  // fake's own (the helpers are rendered noise-free for the comparison).
  //
  // - `vor`   { vorKind: 'cvor' | 'dvor' | 'localizer', radialDeg, ident,
  //             wpm, identPeriodS, leadS, identDepth, identPitchHz, ddm,
  //             seed }: the AM envelope 1 + m(t) of vorSignal, one ident per
  //             period, looped on the stream clock (period an integer number
  //             of 30 Hz cycles).
  // - `sarsat` { bitsHex, bitCount, periodMs, offsetMs }: writeBurst's
  //             160 ms carrier then the frame at 400 bit/s, biphase-L,
  //             +-1.1 rad, 150 us edges; a FAKE-ONLY cadence (a real
  //             beacon repeats about every 50 s).
  // - `elt`   { hiHz, loHz, sweepRateHz, duty, amp, seed }: eltSweep's audio
  //             as an AM carrier, 1 + audio.
  // - `g3ruh` { airHex, airCount, deviationHz, rolloff, periodMs, offsetMs,
  //             leadMs, tailMs }: g3ruhSignal's FM phase for the stored
  //             on-air bits.
  // - `selcall` { tones: [[hz, ms]], leadMs, tailMs, amp, seed, deviationHz,
  //             periodMs, offsetMs }: selcallAudio's tones as NFM.
  // - `ncdxf` { freqHz, wpm, startUtcMs? }: ncdxfAudio's keying as a keyed
  //             carrier on the UTC schedule; UTC is startUtcMs + stream time
  //             when given, else the page's clock (Date.now) at the first
  //             render, which a frozen Playwright clock makes repeatable.
  function createBeaconModulator(carrier) {
    const spec = carrier.beacon;
    const TWO_PI = 2 * Math.PI;
    const mod = (a, m) => ((a % m) + m) % m;
    const rng = seed => {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    const MORSE = {
      A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
      N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
      0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
    };
    // morseWindows, copied from tests/unit/helpers/talkOffCorpus.js.
    const morseWindows = (text, wpm, startS = 0) => {
      const dit = 1.2 / wpm;
      const on = [];
      let t = startS;
      [...String(text).toUpperCase()].forEach(ch => {
        if (ch === ' ') { t += 4 * dit; return; }
        const code = MORSE[ch];
        if (!code) return;
        [...code].forEach((el, ei) => {
          if (ei) t += dit;
          const len = el === '.' ? dit : 3 * dit;
          on.push([t, t + len]);
          t += len;
        });
        t += 3 * dit;
      });
      return { windows: on, endS: t };
    };
    const hexBits = (hex, count) => {
      const out = new Array(count);
      for (let i = 0; i < count; i++) out[i] = (parseInt(hex[i >> 2], 16) >> (3 - (i & 3))) & 1;
      return out;
    };
    const none = (re, im, n) => { re.fill(0, 0, n); im.fill(0, 0, n); return false; };
    const kind = spec.kind;

    // The FM phase table of one transmission (radians, 48 kHz, one spare entry) played as a keyed NFM carrier.
    const fmPlayer = (phi, audioRate, onMs, periodMs, offsetMs) => (re, im, n, rate, t0) => {
      if (!(rate > 0)) return none(re, im, n);
      const len = phi.length - 1;
      const periodS = periodMs / 1000;
      const onS = onMs / 1000;
      let any = false;
      for (let k = 0; k < n; k++) {
        const tau = mod(t0 + k / rate + offsetMs / 1000, periodS);
        if (tau >= onS) { re[k] = 0; im[k] = 0; continue; }
        const u = tau * audioRate;
        let p;
        if (u >= len) p = phi[len];
        else {
          const i = u | 0;
          p = phi[i] + (u - i) * (phi[i + 1] - phi[i]);
        }
        re[k] = Math.cos(p);
        im[k] = Math.sin(p);
        any = true;
      }
      return any;
    };

    if (kind === 'vor') {
      // ── copied from tests/unit/helpers/vorGen.js (vorSignal), noise-free, one ident a period ──
      const VOR_RATE = 32_000;
      const seconds = spec.identPeriodS ?? 8;
      const n = Math.round(seconds * VOR_RATE);
      const u = rng(spec.seed ?? 1);
      const theta = ((spec.radialDeg ?? 0) * Math.PI) / 180;
      const w30 = TWO_PI * 30;
      const leadS = spec.leadS ?? 1;
      const identDepth = spec.identDepth ?? 0.1;
      const identPitchHz = spec.identPitchHz ?? 1020;
      const windows = spec.ident ? morseWindows(spec.ident, spec.wpm ?? 7, 0).windows.map(([a, b]) => [leadS + a, leadS + b]) : [];
      const edge = 0.005 * VOR_RATE;
      let wi = 0;
      u(); // carrierPhase0 (the fake's carrier phase is its own)
      const p90 = u() * TWO_PI;
      const p150 = u() * TWO_PI;
      const ddm = spec.ddm ?? 0;
      const amp = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / VOR_RATE;
        let m = 0;
        if (spec.vorKind === 'cvor') {
          m += 0.3 * Math.cos(w30 * t - theta);
          m += 0.3 * Math.cos(TWO_PI * 9960 * t + 16 * Math.sin(w30 * t));
        } else if (spec.vorKind === 'dvor') {
          m += 0.3 * Math.cos(w30 * t);
          m += 0.3 * Math.cos(TWO_PI * 9960 * t + 16 * Math.sin(w30 * t + theta));
        } else if (spec.vorKind === 'localizer') {
          m += (0.2 + ddm / 2) * Math.cos(TWO_PI * 90 * t + p90) + (0.2 - ddm / 2) * Math.cos(TWO_PI * 150 * t + p150);
        }
        while (wi < windows.length && t > windows[wi][1] + 0.006) wi++;
        if (wi < windows.length) {
          const [a, b] = windows[wi];
          if (t >= a && t <= b) {
            const g = Math.max(0, Math.min(1, (i - a * VOR_RATE) / edge, (b * VOR_RATE - i) / edge));
            m += identDepth * g * Math.sin(TWO_PI * identPitchHz * t);
          }
        }
        amp[i] = 1 + m;
      }
      // ── end of the copy ──
      const render = (re, im, count, rate, t0) => {
        if (!(rate > 0)) return none(re, im, count);
        const step = VOR_RATE / rate;
        let pos = mod(t0 * VOR_RATE, n);
        for (let k = 0; k < count; k++) {
          const i0 = pos | 0;
          const i1 = i0 + 1 === n ? 0 : i0 + 1;
          re[k] = amp[i0] + (amp[i1] - amp[i0]) * (pos - i0);
          im[k] = 0;
          pos += step;
          if (pos >= n) pos -= n;
        }
        return true;
      };
      return { kind, amp, rateHz: VOR_RATE, render, skip() {} };
    }

    if (kind === 'sarsat') {
      // ── copied from tests/unit/helpers/sarsatGen.js (writeBurst), at the carrier's own frequency ──
      const BIT_RATE = 400;
      const bits = hexBits(spec.bitsHex, spec.bitCount);
      const halves = [];
      for (const b of bits) {
        const first = b ? 1 : -1;
        halves.push(first, -first);
      }
      const PRE_S = 0.16;
      const RISE_S = 0.00015;
      const burstS = PRE_S + halves.length / (2 * BIT_RATE);
      // ── end of the copy (writeBurst's per-sample branch is pmAt, in seconds into the burst) ──
      const pmAt = tau => {
        if (tau < PRE_S) return 0;
        const x = (tau - PRE_S) * 2 * BIT_RATE + 1e-9;
        const h = Math.min(halves.length - 1, Math.floor(x));
        const into = (x - h) / (2 * BIT_RATE);
        let pm = halves[h];
        const prev = h > 0 ? halves[h - 1] : 0;
        if (into < RISE_S && prev !== halves[h]) pm = prev + (halves[h] - prev) * (into / RISE_S);
        return pm * 1.1;
      };
      const periodS = (spec.periodMs ?? 5000) / 1000;
      const offsetS = (spec.offsetMs ?? 0) / 1000;
      const render = (re, im, n, rate, t0) => {
        if (!(rate > 0)) return none(re, im, n);
        let any = false;
        for (let k = 0; k < n; k++) {
          const tau = mod(t0 + k / rate + offsetS, periodS);
          if (tau >= burstS) { re[k] = 0; im[k] = 0; continue; }
          const pm = pmAt(tau);
          re[k] = Math.cos(pm);
          im[k] = Math.sin(pm);
          any = true;
        }
        return any;
      };
      return { kind, burstS, render, skip() {} };
    }

    if (kind === 'elt') {
      // ── copied from tests/unit/helpers/eltGen.js (eltSweep), one sweep period, noise-free ──
      const AUDIO_RATE = 48_000;
      const hiHz = spec.hiHz ?? 1500;
      const loHz = spec.loHz ?? 450;
      const sweepRateHz = spec.sweepRateHz ?? 3;
      const duty = spec.duty ?? 0.45;
      const amp = spec.amp ?? 0.3;
      const period = 1 / sweepRateHz;
      const on = duty * period;
      const n = Math.round(period * AUDIO_RATE);
      const audio = new Float32Array(n + 1);
      const u = rng(spec.seed ?? 1);
      let phase = u() * 2 * Math.PI;
      for (let i = 0; i < n; i++) {
        const t = i / AUDIO_RATE;
        const local = t % period;
        if (local >= on) continue;
        const x = local / on;
        const f = hiHz - (hiHz - loHz) * x;
        phase += (2 * Math.PI * f) / AUDIO_RATE;
        audio[i] = amp * Math.sin(phase);
      }
      // ── end of the copy ──
      const render = (re, im, count, rate, t0) => {
        if (!(rate > 0)) return none(re, im, count);
        for (let k = 0; k < count; k++) {
          const p = mod(t0 + k / rate, period) * AUDIO_RATE;
          const i = p | 0;
          const a = audio[i];
          re[k] = 1 + a + (audio[i + 1] - a) * (p - i);
          im[k] = 0;
        }
        return true;
      };
      return { kind, audio: audio.subarray(0, n), rateHz: AUDIO_RATE, render, skip() {} };
    }

    if (kind === 'g3ruh') {
      // ── copied from tests/unit/helpers/g3ruhGen.js (rcPulse and g3ruhSignal's FM loop), noise-free ──
      const RATE = 48_000;
      const BITRATE = 9600;
      const rcPulse = (x, beta) => {
        if (x === 0) return 1;
        const sinc = Math.sin(Math.PI * x) / (Math.PI * x);
        const den = 1 - (2 * beta * x) ** 2;
        if (Math.abs(den) < 1e-9) return (Math.PI / 4) * sinc;
        return (sinc * Math.cos(Math.PI * beta * x)) / den;
      };
      const air = hexBits(spec.airHex, spec.airCount);
      const sps = RATE / BITRATE;
      const lead = Math.round(((spec.leadMs ?? 50) / 1000) * RATE);
      const tail = Math.round(((spec.tailMs ?? 50) / 1000) * RATE);
      const dataN = Math.round(air.length * sps);
      const n = lead + dataN + tail;
      const deviationHz = spec.deviationHz ?? 3000;
      const rolloff = spec.rolloff ?? 0.5;
      const span = 4;
      const phi = new Float64Array(n + 1);
      let phase = 0;
      for (let k = 0; k < n; k++) {
        const pos = (k - lead) / sps;
        let level = 0;
        if (k >= lead && k < lead + dataN) {
          const j0 = Math.floor(pos);
          for (let j = Math.max(0, j0 - span); j <= Math.min(air.length - 1, j0 + span); j++) level += (air[j] ? 1 : -1) * rcPulse(pos - j - 0.5, rolloff);
        }
        phase += (TWO_PI * (deviationHz * level)) / RATE;
        phi[k + 1] = phase;
      }
      // ── end of the copy (phi[k + 1] is the phase of sample k; phi[0] = 0 is the start) ──
      return { kind, phi, rateHz: RATE, lead, dataN, render: fmPlayer(phi, RATE, (n / RATE) * 1000, spec.periodMs ?? 2000, spec.offsetMs ?? 0), skip() {} };
    }

    if (kind === 'selcall') {
      // ── copied from tests/unit/helpers/selcallGen.js (selcallAudio), noise-free ──
      const RATE = 48_000;
      const amp = spec.amp ?? 0.3;
      const lead = Math.round(((spec.leadMs ?? 100) / 1000) * RATE);
      const tail = Math.round(((spec.tailMs ?? 100) / 1000) * RATE);
      const lens = spec.tones.map(([, ms]) => Math.round(ms / 1000 * RATE));
      const total = lead + lens.reduce((a, b) => a + b, 0) + tail;
      const samples = new Float32Array(total);
      let at = lead;
      const u = rng(spec.seed ?? 1);
      let phase = u() * 2 * Math.PI;
      spec.tones.forEach(([hz], i) => {
        const w = (2 * Math.PI * hz) / RATE;
        for (let k = 0; k < lens[i]; k++) {
          samples[at + k] = amp * Math.sin(phase);
          phase += w;
        }
        at += lens[i];
      });
      // ── end of the copy ──
      const dev = spec.deviationHz ?? 3000;
      const phi = new Float64Array(total + 1);
      for (let i = 0; i < total; i++) phi[i + 1] = phi[i] + (TWO_PI * dev * samples[i]) / RATE;
      return { kind, audio: samples, rateHz: RATE, render: fmPlayer(phi, RATE, (total / RATE) * 1000, spec.periodMs ?? 4000, spec.offsetMs ?? 0), skip() {} };
    }

    // ncdxf
    // ── copied from tests/unit/helpers/ncdxfGen.js (the schedule and ncdxfAudio's keying) ──
    const FREQS = [14_100_000, 18_110_000, 21_150_000, 24_930_000, 28_200_000];
    const CALLS = ['4U1UN', 'VE8AT', 'W6WX', 'KH6RS', 'ZL6B', 'VK6RBP', 'JA2IGY', 'RR9O', 'VR2B', '4S7B', 'ZS6DN', '5Z4B', '4X6TU', 'OH2B', 'CS3B', 'LU4AA', 'OA4B', 'YV5B'];
    const SLOT_MS = 10_000;
    const CYCLE_MS = 180_000;
    const DASHES_MS = [[4000, 5000], [5500, 6500], [7000, 8000], [8500, 9500]];
    const beaconAt = (atMs, freqHz) => {
      const fi = FREQS.indexOf(freqHz);
      if (fi < 0) return null;
      const slotStartMs = Math.floor(atMs / SLOT_MS) * SLOT_MS;
      const slot = Math.floor((((atMs % CYCLE_MS) + CYCLE_MS) % CYCLE_MS) / SLOT_MS);
      const index = (((slot - fi) % 18) + 18) % 18;
      return { index, call: CALLS[index], slotStartMs };
    };
    const wpm = spec.wpm ?? 22;
    const edge = 0.005;
    const levels = DASHES_MS.map((_, i) => 10 ** (-i / 2));
    let cachedSlot = null;
    let keyed = [];
    // Gain (0 ... 1) of the carrier at UTC epoch `utcMs`: the call sign and the 100 W dash at 1, then 10 dB steps.
    const gainAt = utcMs => {
      const b = beaconAt(utcMs, spec.freqHz);
      if (b.slotStartMs !== cachedSlot) {
        cachedSlot = b.slotStartMs;
        keyed = morseWindows(b.call, wpm, 0).windows.map(([a, c]) => [a, c, 0]);
        DASHES_MS.forEach(([a, c], i) => keyed.push([a / 1000, c / 1000, i]));
      }
      const t = (utcMs - b.slotStartMs) / 1000;
      let g = 0;
      for (const [a, c, level] of keyed) {
        if (t < a || t > c) continue;
        g += levels[level] * Math.max(0, Math.min(1, (t - a) / edge, (c - t) / edge));
      }
      return g;
    };
    // ── end of the copy ──
    let anchorMs = null;
    const render = (re, im, count, rate, t0) => {
      if (!(rate > 0)) return none(re, im, count);
      // UTC at stream time t0: pinned by startUtcMs, else the page's clock, re-anchored when the stream
      // clock has drifted more than 1.5 s from it (the stream time stands still while the FIFO is held
      // or the page stalls; the decoder reads the page's clock and tolerates 5 s).
      if (Number.isFinite(spec.startUtcMs)) anchorMs = spec.startUtcMs;
      else {
        const wall = Date.now();
        if (anchorMs === null || Math.abs(wall - (anchorMs + t0 * 1000)) > 1500) anchorMs = wall - t0 * 1000;
      }
      // The gain is evaluated every 0.25 ms and held (the keying edges are 5 ms): per sample it
      // cost half the stream at 2.4 MS/s.
      const hold = Math.max(1, Math.round(rate / 4000));
      let any = false;
      for (let k = 0; k < count; k += hold) {
        const g = gainAt(anchorMs + (t0 + k / rate) * 1000);
        const end = Math.min(count, k + hold);
        for (let j = k; j < end; j++) { re[j] = g; im[j] = 0; }
        if (g > 0) any = true;
      }
      return any;
    };
    return { kind, gainAt, beaconAt, render, skip() {} };
  }

  // ── A DMR repeater and SSR Mode A/C replies ──
  //
  // `dmrModeAc: { kind, ... }` carriers whose baseband is computed in the page by
  // COPIES of the generators (tests/unit/helpers/dmrGen.js and
  // modeacGen.js; the page cannot import them). The parameters and the stored
  // bits are in e2e/support/fakeDmrModeAcLoops.mjs. Noise is the fake's own.
  //
  // - `dmr` { symbolsHex, periodMs }: 4FSK at 4800 sym/s from the stored
  //             symbols (a byte of symbolsHex is 4 symbols, 2 bits each:
  //             00 -> +1, 01 -> +3, 10 -> -1, 11 -> -3, the dmrGen
  //             bitsToSymbols order), looped on the stream clock. The
  //             carrier phase turns with the symbol's deviation (+-648 Hz
  //             inner, +-1944 Hz outer, the dmrGen level check), constant
  //             envelope.
  // - `modeac` { replies: [{ atMs, code, spi? }], periodMs }: the replies'
  //             pulses (0.45 us at the 1.45 us positions of modeacGen's
  //             replyPositions: F1, the code bits, F2, SPI) as a unit
  //             envelope, looped on the stream clock.
  function createDmrModeAcModulator(carrier) {
    const spec = carrier.dmrModeAc;
    const TWO_PI = 2 * Math.PI;
    const mod = (a, m) => ((a % m) + m) % m;
    const none = (re, im, n) => { re.fill(0, 0, n); im.fill(0, 0, n); return false; };
    const kind = spec.kind;

    if (kind === 'dmr') {
      // ── copied from tests/unit/helpers/dmrGen.js (bitsToSymbols, srrc,
      // dmrIq), noise-free, looped: the SYNCs, CACH and Slot Type ride in
      // the stored symbols, so the decoder syncs, reads the colour code
      // and finds the voice call. dmrIq's pulse sum is precomputed once
      // into 8 samples a symbol (the render then holds the stream rate);
      // the symbols wrap, so the loop is seamless ──
      const hex = String(spec.symbolsHex || '');
      const count = hex.length * 2;
      const symbols = new Int8Array(count);
      for (let i = 0; i < hex.length; i++) {
        const v = parseInt(hex[i], 16);
        symbols[2 * i] = [1, 3, -1, -3][(v >> 2) & 3];
        symbols[2 * i + 1] = [1, 3, -1, -3][v & 3];
      }
      const SYMBOL_RATE = 4800;
      const STEP_HZ = 648;
      const ALPHA = 0.2;
      const SPAN = 8;
      const srrc = x => {
        if (x === 0) return 1 - ALPHA + (4 * ALPHA) / Math.PI;
        if (Math.abs(Math.abs(x) - 1 / (4 * ALPHA)) < 1e-9) {
          return (ALPHA / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * ALPHA)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * ALPHA)));
        }
        const num = Math.sin(Math.PI * x * (1 - ALPHA)) + 4 * ALPHA * x * Math.cos(Math.PI * x * (1 + ALPHA));
        return num / (Math.PI * x * (1 - (4 * ALPHA * x) ** 2));
      };
      const OVERSAMPLE = 8;
      const table = new Float32Array(count * OVERSAMPLE + 1);
      for (let i = 0; i < table.length; i++) {
        const x = i / OVERSAMPLE;
        const k0 = Math.ceil(x - SPAN);
        let f = 0;
        for (let k = k0; k <= Math.floor(x + SPAN); k++) f += symbols[mod(k, count)] * srrc(x - k);
        table[i] = f;
      }
      const periodS = count / SYMBOL_RATE;
      let phase = 0;
      const render = (re, im, n, rate, t0) => {
        if (!(rate > 0) || count === 0) return none(re, im, n);
        for (let k = 0; k < n; k++) {
          const u = mod(t0 + k / rate, periodS) * SYMBOL_RATE * OVERSAMPLE;
          const i = Math.floor(u);
          const f = u - i;
          const dev = table[i] * (1 - f) + table[Math.min(table.length - 1, i + 1)] * f;
          phase += (TWO_PI * dev * STEP_HZ) / rate;
          re[k] = Math.cos(phase);
          im[k] = Math.sin(phase);
        }
        return true;
      };
      return { kind, render, skip() {} };
    }

    if (kind === 'modeac') {
      // ── copied from tests/unit/helpers/modeacGen.js (BIT_POSITION,
      // replyPositions): position i = 0..17 at 1.45 i us (F1, C1, A1, C2,
      // A2, C4, A4, X, B1, D1, B2, D2, B4, D4, F2, -, -, SPI), pulses
      // 0.45 us, unit envelope ──
      const BIT_POSITION = { 11: 6, 10: 4, 9: 2, 8: 12, 7: 10, 6: 8, 5: 5, 4: 3, 3: 1, 2: 13, 1: 11, 0: 9 };
      const POSITION_US = 1.45;
      const PULSE_US = 0.45;
      const replies = (spec.replies || []).map(rep => {
        const code = typeof rep.code === 'string' ? parseInt(rep.code, 8) : rep.code;
        const at = [0, 14];
        for (let b = 11; b >= 0; b--) if ((code >> b) & 1) at.push(BIT_POSITION[b]);
        if (rep.spi) at.push(17);
        return { atMs: Number(rep.atMs) || 0, starts: at.map(i => (Number(rep.atMs) || 0) / 1000 + (i * POSITION_US) / 1e6) };
      });
      const periodS = (Number(spec.periodMs) || 1000) / 1000;
      const render = (re, im, n, rate, t0) => {
        if (!(rate > 0) || replies.length === 0) return none(re, im, n);
        const pulseS = PULSE_US / 1e6;
        let any = false;
        for (let k = 0; k < n; k++) {
          const tau = mod(t0 + k / rate, periodS);
          let g = 0;
          for (const rep of replies) {
            for (const s of rep.starts) {
              // The reply looped into this period: the pulse train sits at
              // rep.atMs of every period.
              const dt = tau - (s - Math.floor(s / periodS) * periodS);
              if (dt >= 0 && dt < pulseS) { g = 1; break; }
            }
            if (g > 0) break;
          }
          re[k] = g;
          im[k] = 0;
          if (g > 0) any = true;
        }
        return any;
      };
      return { kind, render, skip() {} };
    }

    throw new Error(`createDmrModeAcModulator: no dmr, modeac (${kind})`);
  }

  // `tetra: { kind, ... }` carriers whose baseband is computed in the page by
  // COPIES of the generators (tests/unit/helpers/tetraGen.js; the page
  // cannot import them). The parameters and the stored bits are in
  // e2e/support/fakeTetraLoops.mjs. Noise is the fake's own.
  //
  // - `tetra` { slotsHex, periodMs }: π/4-DQPSK at 18 000 sym/s from the
  //             stored 510-bit bursts (a hex digit is 4 bits, first bit =
  //             MSB of the first digit; each slot's last two bits are pad
  //             zeros), looped on the stream clock. The SYNCs, SYSINFO,
  //             MCCH call and neighbour blocks ride in the stored bits, so
  //             the decoder locks, reads the cell and finds the call. The
  //             72 kS/s (4 samples a symbol) SRRC (α = 0.35) baseband is
  //             precomputed once with a de-rotated phase path, so the loop
  //             wraps seamlessly; the render resamples it at the stream
  //             rate. Constant envelope.
  function createTetraModulator(carrier) {
    const spec = carrier.tetra;
    const mod = (a, m) => ((a % m) + m) % m;
    const none = (re, im, n) => { re.fill(0, 0, n); im.fill(0, 0, n); return false; };
    const kind = spec.kind;
    if (kind !== 'tetra') throw new Error(`createTetraModulator: no tetra (${kind})`);
    // ── copied from tests/unit/helpers/tetraGen.js (the chains) and the
    // EN 300 392-2 dibit map with the textbook SRRC, noise-free, looped ──
    const DPHI = { '11': -0.75 * Math.PI, '01': 0.75 * Math.PI, '00': 0.25 * Math.PI, '10': -0.25 * Math.PI };
    const srrc = x => {
      const a = 0.35;
      if (Math.abs(x) < 1e-9) return 1 - a + (4 * a) / Math.PI;
      if (Math.abs(Math.abs(x) - 1 / (4 * a)) < 1e-9) {
        return (a / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * a)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * a)));
      }
      return (Math.sin(Math.PI * x * (1 - a)) + 4 * a * x * Math.cos(Math.PI * x * (1 + a))) / (Math.PI * x * (1 - (4 * a * x) ** 2));
    };
    const digits = (spec.slotsHex ?? []).map(s => String(s));
    const steps = [];
    for (const s of digits) {
      const bits = [];
      for (const ch of s) {
        const v = parseInt(ch, 16);
        bits.push((v >> 3) & 1, (v >> 2) & 1, (v >> 1) & 1, v & 1);
      }
      for (let i = 0; i + 1 < 510; i += 2) steps.push(DPHI[`${bits[i]}${bits[i + 1]}`]);
    }
    const count = steps.length;
    const SPS = 4;
    const SPAN = 8;
    const total = steps.reduce((a, b) => a + b, 0);
    const corr = count > 0 ? total / count : 0;
    const cPath = new Float32Array(count + 1);
    const sPath = new Float32Array(count + 1);
    cPath[0] = 1;
    let acc = 0;
    for (let k = 0; k < count; k++) {
      acc += steps[k] - corr;
      cPath[k + 1] = Math.cos(acc);
      sPath[k + 1] = Math.sin(acc);
    }
    let e = 0;
    for (let m = -Math.ceil(SPAN * SPS); m <= Math.ceil(SPAN * SPS); m++) e += srrc(m / SPS) ** 2;
    const norm = Math.sqrt(SPS / e);
    const M = count * SPS;
    const baseI = new Float32Array(Math.max(1, M));
    const baseQ = new Float32Array(Math.max(1, M));
    const at = k => ((k % count) + count) % count;
    for (let o = 0; o < M; o++) {
      const t = o / SPS;
      let r = 0;
      let q = 0;
      for (let k = Math.floor(t) - SPAN; k <= Math.ceil(t) + SPAN; k++) {
        const gv = srrc(t - k) * norm;
        // Symbol k occupies [k, k + 1): cPath[0] = 1 is the S(0) reference.
        r += gv * cPath[at(k) + 1];
        q += gv * sPath[at(k) + 1];
      }
      baseI[o] = r;
      baseQ[o] = q;
    }
    const tableRate = 18_000 * SPS;
    const loopS = M > 0 ? M / tableRate : 1;
    const render = (re, im, n, rate, t0) => {
      if (!(rate > 0) || M === 0) return none(re, im, n);
      for (let k = 0; k < n; k++) {
        const pos = mod(t0 + k / rate, loopS) * tableRate;
        const i = Math.floor(pos);
        const f = pos - i;
        const j = (i + 1) % M;
        re[k] = baseI[i] * (1 - f) + baseI[j] * f;
        im[k] = baseQ[i] * (1 - f) + baseQ[j] * f;
      }
      return true;
    };
    return { kind, render, skip() {} };
  }

  // ── A DMR Tier I channel, a dPMR item and a D-STAR packet ──
  //
  // `dpmrDstar: { kind, ... }` carriers whose baseband is computed in the page by
  // COPIES of the generators (tests/unit/helpers/dmrGen.js, dpmrGen.js
  // and dstarGen.js; the page cannot import them). The parameters and the
  // stored symbols/bits are in e2e/support/fakeDpmrDstarLoops.mjs. Noise is the
  // fake's own.
  //
  // - `dmrTier1` { symbolsHex, periodMs }: 4FSK at 4800 sym/s from the
  //             stored symbols (a byte of symbolsHex is 4 symbols, 2 bits
  //             each: 00 -> +1, 01 -> +3, 10 -> -1, 11 -> -3, the dmrGen
  //             bitsToSymbols order), looped on the stream clock — the
  //             same SRRC path as createDmrModeAcModulator's `dmr` kind. The
  //             SYNCs, CACH and Slot Type ride in the stored symbols, so
  //             the decoder latches Tier I, reads the colour code and finds
  //             the direct-mode voice call. Constant envelope.
  // - `dpmr` { bitsHex, periodMs }: the stored dPMR item bits (first bit =
  //             MSB of the first digit), sent as rectangular 4FSK at
  //             2400 sym/s (±1050/±350 Hz, the dpmrGen DIBIT_DEV map),
  //             looped on the stream clock. The header, CCH and end ride
  //             in the stored bits, so the decoder finds the call.
  // - `dstar` { bitsHex, periodMs }: the stored D-STAR packet bits (first
  //             bit = MSB of the first digit), sent as rectangular CPFSK
  //             at 4800 bit/s (±1200 Hz, the dstarGen stand-in for GMSK),
  //             looped on the stream clock. The header, slow data and
  //             terminator ride in the stored bits, so the decoder finds
  //             the call.
  function createDpmrDstarModulator(carrier) {
    const spec = carrier.dpmrDstar;
    const TWO_PI = 2 * Math.PI;
    const lmod = (a, m) => ((a % m) + m) % m;
    const none = (re, im, n) => { re.fill(0, 0, n); im.fill(0, 0, n); return false; };
    const kind = spec.kind;

    if (kind === 'dmrTier1') {
      // ── copied from tests/unit/helpers/dmrGen.js (bitsToSymbols, srrc,
      // dmrIq), noise-free, looped: the same path as createDmrModeAcModulator's
      // `dmr` kind, over the stored Tier I symbols ──
      const hex = String(spec.symbolsHex || '');
      const count = hex.length * 2;
      const symbols = new Int8Array(count);
      for (let i = 0; i < hex.length; i++) {
        const v = parseInt(hex[i], 16);
        symbols[2 * i] = [1, 3, -1, -3][(v >> 2) & 3];
        symbols[2 * i + 1] = [1, 3, -1, -3][v & 3];
      }
      const SYMBOL_RATE = 4800;
      const STEP_HZ = 648;
      const ALPHA = 0.2;
      const SPAN = 8;
      const srrc = x => {
        if (x === 0) return 1 - ALPHA + (4 * ALPHA) / Math.PI;
        if (Math.abs(Math.abs(x) - 1 / (4 * ALPHA)) < 1e-9) {
          return (ALPHA / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * ALPHA)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * ALPHA)));
        }
        const num = Math.sin(Math.PI * x * (1 - ALPHA)) + 4 * ALPHA * x * Math.cos(Math.PI * x * (1 + ALPHA));
        return num / (Math.PI * x * (1 - (4 * ALPHA * x) ** 2));
      };
      const OVERSAMPLE = 8;
      const table = new Float32Array(count * OVERSAMPLE + 1);
      for (let i = 0; i < table.length; i++) {
        const x = i / OVERSAMPLE;
        const k0 = Math.ceil(x - SPAN);
        let f = 0;
        for (let k = k0; k <= Math.floor(x + SPAN); k++) f += symbols[lmod(k, count)] * srrc(x - k);
        table[i] = f;
      }
      const periodS = count / SYMBOL_RATE;
      let phase = 0;
      const render = (re, im, n, rate, t0) => {
        if (!(rate > 0) || count === 0) return none(re, im, n);
        for (let k = 0; k < n; k++) {
          const u = lmod(t0 + k / rate, periodS) * SYMBOL_RATE * OVERSAMPLE;
          const i = Math.floor(u);
          const f = u - i;
          const dev = table[i] * (1 - f) + table[Math.min(table.length - 1, i + 1)] * f;
          phase += (TWO_PI * dev * STEP_HZ) / rate;
          re[k] = Math.cos(phase);
          im[k] = Math.sin(phase);
        }
        return true;
      };
      return { kind, render, skip() {} };
    }

    if (kind === 'dpmr' || kind === 'dstar') {
      // ── copied from tests/unit/helpers/dpmrGen.js (DIBIT_DEV) and
      // dstarGen.js (the CPFSK stand-in), noise-free, looped ──
      const hex = String(spec.bitsHex || '');
      const bits = [];
      for (const ch of hex) {
        const v = parseInt(ch, 16);
        bits.push((v >> 3) & 1, (v >> 2) & 1, (v >> 1) & 1, v & 1);
      }
      const symRate = kind === 'dpmr' ? 2400 : 4800;
      const devOf = kind === 'dpmr'
        ? (a, b) => ({ '00': 350, '01': 1050, '10': -350, '11': -1050 })[`${a}${b}`]
        : a => (a ? 1200 : -1200);
      const step = kind === 'dpmr' ? 2 : 1;
      const count = Math.floor(bits.length / step);
      const periodS = count / symRate;
      let phase = 0;
      const render = (re, im, n, rate, t0) => {
        if (!(rate > 0) || count === 0) return none(re, im, n);
        for (let k = 0; k < n; k++) {
          const s = Math.floor(lmod(t0 + k / rate, periodS) * symRate);
          const dev = kind === 'dpmr' ? devOf(bits[2 * s], bits[2 * s + 1]) : devOf(bits[s]);
          phase += (TWO_PI * dev) / rate;
          re[k] = Math.cos(phase);
          im[k] = Math.sin(phase);
        }
        return true;
      };
      return { kind, render, skip() {} };
    }

    throw new Error(`createDpmrDstarModulator: no dmrTier1, dpmr, dstar (${kind})`);
  }

  // ── Sample loops: DAB+ and DTMF ─────────────────────
  //
  // Two carriers whose baseband is a stored loop rather than frames:
  //
  // - `dabLoop: { data, rateHz }`: the dabLoop ensemble (tests/unit/
  //   helpers/dabGen.js), 480 ms that loop seamlessly, carried as its OFDM
  //   carrier phases (e2e/support/fakeDabLoop.mjs: per frame and symbol the
  //   1536 carriers' quarter-turn indices, the PRS absolute and every later
  //   symbol differential, deflated, base64) and turned back into I/Q here by
  //   an inverse DFT of each symbol, the guard interval and the null symbol
  //   (EN 300 401 §14). It plays ONLY at exactly `rateHz` (2.048 MS/s):
  //   at any other rate the carrier is absent. The loop position is the
  //   stream time. tests/unit/sdrDecoderSignalsDab.test.js holds this
  //   synthesis to dabLoop's own I/Q.
  // - `dtmfFm: { digits, toneMs, gapMs, leadMs, amp, seed, deviationHz,
  //   onMs, offMs, offsetMs }`: an NFM transmitter keyed onMs on / offMs
  //   off on the stream clock, whose audio from the start of each on-time
  //   is dtmfBurst(digits, …) below, a COPY of tests/unit/helpers/
  //   dtmfGen.js's (the page cannot import it; the same test holds the two
  //   to the same samples), deviationHz per unit of audio.
  // - `lrptLoop: { data, rateHz, symbolRateHz, alpha, oqpsk, invertG2,
  //   periodSamples, playRatesHz }`: the lrptLoop with ONE
  //   packet sequence count for every APID (e2e/support/
  //   fakeLrptLoop.mjs: the loop's CADUs, base64), coded and shaped here by
  //   COPIES of lrptGen.js's convEncode (tail-biting), qpskSymbols and the
  //   circular RRC of modulate, into a seamless loop at rateHz (150 kS/s).
  //   It plays ONLY at the rates in playRatesHz (1.8 and 2.4 MS/s), upsampled
  //   by linear interpolation; elsewhere the carrier is absent. The loop
  //   position is the stream time. tests/unit/sdrFakeLrptLoop.test.js holds
  //   this synthesis to lrptLoop's own I/Q.
  function createSampleLoopModulator(carrier) {
    const TWO_PI = 2 * Math.PI;
    const mod = (a, m) => ((a % m) + m) % m;
    if (carrier.lrptLoop) {
      const spec = carrier.lrptLoop;
      // ── copied from tests/unit/helpers/lrptGen.js (convEncode, parity, qpskSymbols, rrc, rrcTable, modulate's circular path) ──
      const parity = x => {
        x ^= x >> 4;
        x ^= x >> 2;
        x ^= x >> 1;
        return x & 1;
      };
      const convEncode = (bytes, { invertG2, state = 0 }) => {
        const bits = new Uint8Array(bytes.length * 16);
        let w = state & 0x3f;
        let o = 0;
        for (let i = 0; i < bytes.length; i++) {
          for (let b = 7; b >= 0; b--) {
            w = (((bytes[i] >> b) & 1) << 6) | w;
            bits[o++] = parity(w & 0x79);
            bits[o++] = parity(w & 0x5b) ^ (invertG2 ? 1 : 0);
            w >>= 1;
          }
        }
        return { bits, state: w };
      };
      const qpskSymbols = bits => {
        const n = bits.length >> 1;
        const i = new Float32Array(n);
        const q = new Float32Array(n);
        for (let k = 0; k < n; k++) {
          i[k] = 1 - 2 * bits[2 * k];
          q[k] = 1 - 2 * bits[2 * k + 1];
        }
        return { i, q };
      };
      const rrc = (t, alpha) => {
        if (Math.abs(t) < 1e-9) return 1 - alpha + (4 * alpha) / Math.PI;
        if (alpha > 0 && Math.abs(Math.abs(t) - 1 / (4 * alpha)) < 1e-9) {
          return (alpha / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
        }
        const num = Math.sin(Math.PI * t * (1 - alpha)) + 4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
        const den = Math.PI * t * (1 - (4 * alpha * t) ** 2);
        return num / den;
      };
      const RRC_SPAN = 7;
      const RRC_STEPS = 128;
      const rrcTable = alpha => {
        const n = 2 * RRC_SPAN * RRC_STEPS + 1;
        const table = new Float64Array(n + 1);
        for (let k = 0; k < n; k++) {
          const x = k / RRC_STEPS - RRC_SPAN;
          const edge = Math.abs(x) - (RRC_SPAN - 1);
          table[k] = rrc(x, alpha) * (edge > 0 ? Math.cos((Math.PI / 2) * edge) ** 2 : 1);
        }
        return table;
      };
      const modulateCircular = ({ i: si, q: sq, rateHz, symbolRateHz, alpha, oqpsk, samples }) => {
        const nsym = si.length;
        const sps = rateHz / symbolRateHz;
        const out = { i: new Float32Array(samples), q: new Float32Array(samples) };
        const table = rrcTable(alpha);
        const tap = x => {
          const p = (x + RRC_SPAN) * RRC_STEPS;
          const k = Math.floor(p);
          const f = p - k;
          return table[k] * (1 - f) + table[k + 1] * f;
        };
        const at = k => ((k % nsym) + nsym) % nsym;
        for (let m = 0; m < samples; m++) {
          const t = m / sps;
          let vi = 0;
          let vq = 0;
          const k0 = Math.floor(t);
          for (let k = k0 - RRC_SPAN; k <= k0 + RRC_SPAN + 1; k++) {
            const dI = t - k;
            if (dI > -RRC_SPAN && dI < RRC_SPAN) vi += si[at(k)] * tap(dI);
            const dQ = t - k - (oqpsk ? 0.5 : 0);
            if (dQ > -RRC_SPAN && dQ < RRC_SPAN) vq += sq[at(k)] * tap(dQ);
          }
          out.i[m] = vi;
          out.q[m] = vq;
        }
        return out;
      };
      // ── end of the copy ──
      const raw = atob(String(spec.data));
      const stream = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) stream[i] = raw.charCodeAt(i);
      const { state } = convEncode(stream, { invertG2: spec.invertG2 });
      const { bits } = convEncode(stream, { invertG2: spec.invertG2, state });
      const loop = modulateCircular({ ...qpskSymbols(bits), rateHz: spec.rateHz, symbolRateHz: spec.symbolRateHz, alpha: spec.alpha, oqpsk: Boolean(spec.oqpsk), samples: spec.periodSamples });
      const L = loop.i.length;
      const plays = rate => (spec.playRatesHz ?? []).some(r => Math.abs(rate - r) < 1);
      const render = (re, im, n, rate, t0) => {
        if (!plays(rate)) {
          re.fill(0, 0, n);
          im.fill(0, 0, n);
          return false;
        }
        const step = spec.rateHz / rate;
        let pos = mod(t0 * spec.rateHz, L);
        for (let k = 0; k < n; k++) {
          const i0 = Math.floor(pos);
          const f = pos - i0;
          const i1 = i0 + 1 === L ? 0 : i0 + 1;
          re[k] = loop.i[i0] + (loop.i[i1] - loop.i[i0]) * f;
          im[k] = loop.q[i0] + (loop.q[i1] - loop.q[i0]) * f;
          pos += step;
          if (pos >= L) pos -= L;
        }
        return true;
      };
      return { kind: 'lrptLoop', ready: Promise.resolve({ re: loop.i, im: loop.q }), render, skip() {} };
    }
    if (carrier.dtmfFm) {
      const spec = carrier.dtmfFm;
      const DTMF_LOW_HZ = [697, 770, 852, 941];
      const DTMF_HIGH_HZ = [1209, 1336, 1477, 1633];
      const DTMF_KEYPAD = ['123A', '456B', '789C', '*0#D'];
      const dtmfPair = key => {
        const k = String(key).toUpperCase();
        for (let row = 0; row < 4; row++) {
          const col = DTMF_KEYPAD[row].indexOf(k);
          if (col >= 0) return { low: DTMF_LOW_HZ[row], high: DTMF_HIGH_HZ[col] };
        }
        return null;
      };
      const rng = (seed = 1) => {
        let a = seed >>> 0;
        return () => {
          a = (a + 0x6d2b79f5) >>> 0;
          let t = a;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      };
      const gauss = uniform => () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
      // dtmfBurst, copied from tests/unit/helpers/dtmfGen.js.
      const dtmfBurst = (digits, {
        toneMs = 60, gapMs = 60, twistDb = 0, offsetPct = 0, lowPct, highPct, snrDb = null,
        amp = 0.2, leadMs = 0, tailMs = 0, rateHz = 48_000, seed = 1,
      } = {}) => {
        const keys = [...String(digits)];
        const pairs = keys.map(key => {
          const pair = dtmfPair(key);
          if (!pair) throw new RangeError(`not a DTMF key: ${key}`);
          return pair;
        });
        const toN = ms => Math.round((ms * rateHz) / 1000);
        const toneN = toN(toneMs);
        const gapN = toN(gapMs);
        const total = toN(leadMs) + keys.length * toneN + Math.max(0, keys.length - 1) * gapN + toN(tailMs);
        const out = new Float32Array(total);
        const u = rng(seed);
        const lowMul = 1 + (lowPct ?? offsetPct) / 100;
        const highMul = 1 + (highPct ?? offsetPct) / 100;
        const highAmp = amp * 10 ** (twistDb / 20);
        const marks = [];
        let at = toN(leadMs);
        for (let d = 0; d < keys.length; d++) {
          const wl = (2 * Math.PI * pairs[d].low * lowMul) / rateHz;
          const wh = (2 * Math.PI * pairs[d].high * highMul) / rateHz;
          const pl = 2 * Math.PI * u();
          const ph = 2 * Math.PI * u();
          for (let n = 0; n < toneN; n++) out[at + n] = amp * Math.sin(wl * n + pl) + highAmp * Math.sin(wh * n + ph);
          marks.push({ key: keys[d], startSample: at, endSample: at + toneN });
          at += toneN + gapN;
        }
        if (snrDb !== null && snrDb !== undefined) {
          const power = (amp * amp + highAmp * highAmp) / 2;
          const sigma = Math.sqrt(power / 10 ** (snrDb / 10));
          const g = gauss(rng(seed ^ 0x9e3779b9));
          for (let n = 0; n < total; n++) out[n] += sigma * g();
        }
        return { samples: out, rateHz, digits: marks };
      };
      const AUDIO_RATE = 48_000;
      const audio = dtmfBurst(spec.digits, {
        toneMs: spec.toneMs, gapMs: spec.gapMs, leadMs: spec.leadMs, amp: spec.amp, seed: spec.seed, rateHz: AUDIO_RATE,
      }).samples;
      // The FM phase at each audio sample (radians), one spare for interpolation.
      const dev = Number(spec.deviationHz) > 0 ? Number(spec.deviationHz) : 3000;
      const phi = new Float64Array(audio.length + 1);
      for (let n = 0; n < audio.length; n++) phi[n + 1] = phi[n] + (TWO_PI * dev * audio[n]) / AUDIO_RATE;
      const onS = (Number(spec.onMs) || 2000) / 1000;
      const periodS = onS + (Number(spec.offMs) || 6000) / 1000;
      const offsetS = (Number(spec.offsetMs) || 0) / 1000;
      const render = (re, im, n, rate, t0) => {
        let any = false;
        if (!(rate > 0)) {
          re.fill(0, 0, n);
          im.fill(0, 0, n);
          return false;
        }
        for (let k = 0; k < n; k++) {
          const tau = mod(t0 + k / rate + offsetS, periodS);
          if (tau >= onS) {
            re[k] = 0;
            im[k] = 0;
            continue;
          }
          const u = tau * AUDIO_RATE;
          let p;
          if (u >= audio.length) p = phi[audio.length];
          else {
            const i = u | 0;
            p = phi[i] + (u - i) * (phi[i + 1] - phi[i]);
          }
          re[k] = Math.cos(p);
          im[k] = Math.sin(p);
          any = true;
        }
        return any;
      };
      return { kind: 'dtmfFm', audio, render, skip() {} };
    }

    // The DAB+ loop.
    const spec = carrier.dabLoop;
    const rateHz = Number(spec.rateHz) || 2_048_000;
    const TU = 2048;
    const GUARD = 504;
    const TS = TU + GUARD;
    const TNULL = 2656;
    const SYMBOLS = 76;
    const K = 1536;
    const FRAME = TNULL + SYMBOLS * TS;
    let loopRe = null;
    let loopIm = null;
    // One complex radix-2 FFT of length TU in place, sign +1 (the inverse, unscaled).
    const bitRev = new Uint16Array(TU);
    for (let i = 0, bits = Math.log2(TU); i < TU; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      bitRev[i] = r;
    }
    const cosT = new Float64Array(TU / 2);
    const sinT = new Float64Array(TU / 2);
    for (let i = 0; i < TU / 2; i++) {
      cosT[i] = Math.cos((TWO_PI * i) / TU);
      sinT[i] = Math.sin((TWO_PI * i) / TU);
    }
    const ifft = (re, im) => {
      for (let i = 0; i < TU; i++) {
        const j = bitRev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      for (let size = 2; size <= TU; size <<= 1) {
        const half = size >> 1;
        const step = TU / size;
        for (let start = 0; start < TU; start += size) {
          for (let j = 0; j < half; j++) {
            const wr = cosT[j * step];
            const wi = sinT[j * step];
            const a = start + j;
            const b = a + half;
            const xr = re[b] * wr - im[b] * wi;
            const xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr;
            im[b] = im[a] - xi;
            re[a] += xr;
            im[a] += xi;
          }
        }
      }
    };
    // data → I/Q (async: the inflate is a stream).
    const build = async () => {
      const raw = atob(String(spec.data));
      const packed = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) packed[i] = raw.charCodeAt(i);
      const stream = new Response(packed).body.pipeThrough(new DecompressionStream('deflate-raw'));
      const q = new Uint8Array(await new Response(stream).arrayBuffer());
      const frames = Math.round((q.length * 4) / (SYMBOLS * K));
      const outRe = new Float32Array(frames * FRAME);
      const outIm = new Float32Array(frames * FRAME);
      const zRe = new Float64Array(TU);
      const zIm = new Float64Array(TU);
      const tRe = new Float64Array(TU);
      const tIm = new Float64Array(TU);
      const scale = 1 / Math.sqrt(K);
      const R = Math.SQRT1_2;
      let idx = 0;
      for (let fr = 0; fr < frames; fr++) {
        let at = fr * FRAME + TNULL;
        for (let l = 1; l <= SYMBOLS; l++) {
          for (let k = -768; k <= 768; k++) {
            if (k === 0) continue;
            const m = (q[idx >> 2] >> ((idx & 3) * 2)) & 3;
            idx++;
            const b = (k + TU) % TU;
            if (l === 1) {
              // The PRS: a quarter turn m.
              zRe[b] = m === 0 ? 1 : m === 2 ? -1 : 0;
              zIm[b] = m === 1 ? 1 : m === 3 ? -1 : 0;
            } else {
              // DQPSK: z times e^{j(π/4 + m·π/2)}.
              const cr = m === 0 || m === 3 ? R : -R;
              const ci = m === 0 || m === 1 ? R : -R;
              const pr = zRe[b];
              const pi = zIm[b];
              zRe[b] = pr * cr - pi * ci;
              zIm[b] = pr * ci + pi * cr;
            }
          }
          tRe.set(zRe);
          tIm.set(zIm);
          ifft(tRe, tIm);
          for (let n = 0; n < TS; n++) {
            const src = (n - GUARD + TU) % TU;
            outRe[at + n] = tRe[src] * scale;
            outIm[at + n] = tIm[src] * scale;
          }
          at += TS;
        }
      }
      loopRe = outRe;
      loopIm = outIm;
      return { re: outRe, im: outIm };
    };
    const ready = build();
    const render = (re, im, n, rate, t0) => {
      if (!loopRe || Math.abs(rate - rateHz) >= 1) {
        re.fill(0, 0, n);
        im.fill(0, 0, n);
        return false;
      }
      const L = loopRe.length;
      let i = mod(Math.round(t0 * rateHz), L);
      for (let k = 0; k < n; k++) {
        re[k] = loopRe[i];
        im[k] = loopIm[i];
        if (++i === L) i = 0;
      }
      return true;
    };
    return { kind: 'dabLoop', ready, render, skip() {} };
  }

  let digitalRe = new Float32Array(0);
  let digitalIm = new Float32Array(0);

  // One phasor per carrier (an FM one: its composite table and phase), kept
  // across transfers and retunes, and its keying, normalised (null: always on).
  let phasors = [];
  let fmStates = [];
  let keyings = [];
  let digitals = [];
  function buildCarriers() {
    phasors = cfg.carriers.map((_, k) => ({ re: Math.cos(k * 1.3), im: Math.sin(k * 1.3) }));
    digitals = cfg.carriers.map(c => (c.beacon ? createBeaconModulator(c) : c.dmrModeAc ? createDmrModeAcModulator(c) : c.tetra ? createTetraModulator(c) : c.dpmrDstar ? createDpmrDstarModulator(c) : c.dabLoop || c.dtmfFm || c.lrptLoop ? createSampleLoopModulator(c) : c.ppm || c.gmsk || c.afsk || c.morse || c.fsk2 || c.amMsk || c.d8psk || c.ook || c.ctcss || c.dcs ? createDigitalModulator(c) : null));
    fmStates = cfg.carriers.map(c => (c.fm ? compositeTable(c.fm) : null));
    keyings = cfg.carriers.map(c => keyingOf(c.keying));
  }

  // ── Keyed transmitters, on the stream's own clock ──────────────────
  //
  // streamMs counts every sample the fake generated or skipped, at the rate
  // it ran: the stick's time base, not the page's. A page whose main thread
  // stalls collects a backlog late, but those samples were taken on time,
  // so each transmission sits in them where a real stick would have put it;
  // a stream on hold (the FIFO in reset, the stick unplugged) moves no
  // transmitter on. Keying is hard on / off, and the carrier's phase keeps
  // turning while it is off.
  let streamMs = 0;
  const mod = (a, m) => ((a % m) + m) % m;

  function keyingOf(keying) {
    if (!keying) return null;
    const onMs = Math.max(0, Number(keying.onMs) || 0);
    const offMs = Math.max(0, Number(keying.offMs) || 0);
    if (offMs === 0) return null; // never off: a steady carrier
    return { onMs, period: onMs + offMs, offsetMs: Number(keying.offsetMs) || 0 };
  }

  const keyedOn = (key, t) => !key || mod(t + key.offsetMs, key.period) < key.onMs;
  buildCarriers();

  // The on and off runs of `key` over n samples from stream time t0, as
  // [from, to, on] sample ranges: a single run when the transfer crosses no
  // edge, which is nearly always (an edge every few hundred ms, a transfer
  // every few ms).
  function keyRuns(key, t0, n, msPerSample) {
    const runs = [];
    for (let i = 0; i < n;) {
      const t = t0 + i * msPerSample;
      const phase = mod(t + key.offsetMs, key.period);
      const on = phase < key.onMs;
      const edge = t + (on ? key.onMs - phase : key.period - phase);
      const j = Math.min(n, Math.max(i + 1, Math.ceil((edge - t0) / msPerSample)));
      const last = runs[runs.length - 1];
      if (last && last[2] === on) last[1] = j;
      else runs.push([i, j, on]);
      i = j;
    }
    return runs;
  }

  // The gain the tuner applies now, in dB from the default manual setting
  // (see `gainModel`). Coarse on purpose: what clips and what does not.
  const GAIN_REF_CODES = 10; // LNA 5 + mixer 5: the app's manual 19.7 dB
  const GAIN_REF_VGA = 8; // what the app's manual gain writes to R0C [3:0]
  function gainOffsetDb() {
    if (!cfg.gainModel) return 0;
    const r = chip.tunerRegs;
    const lnaAuto = (r[0x05] & 0x10) === 0;
    const mixerAuto = (r[0x07] & 0x10) !== 0;
    const lna = lnaAuto ? 5 : r[0x05] & 0x0f;
    const mixer = mixerAuto ? 5 : r[0x07] & 0x0f;
    const vga = r[0x0c] & 0x0f;
    return (lna + mixer - GAIN_REF_CODES) * 1.75 + (vga - GAIN_REF_VGA) * 3.5;
  }

  function visibleCarriers(rate) {
    const tones = [];
    const fms = [];
    const digis = [];
    const fe = frontEnd();
    const gainDb = gainOffsetDb();
    fe.offsets.forEach((off, k) => {
      if (off === null || !rate || Math.abs(off) > rate * 0.45) return;
      const carrier = cfg.carriers[k];
      const amp = 128 * 10 ** ((carrier.dbfs + gainDb) / 20);
      const key = keyings[k];
      if (digitals[k]) {
        // Its own frames are its keying; a mirrored spectrum mirrors its baseband (as FM's).
        const step = (2 * Math.PI * off) / rate;
        digis.push({ m: digitals[k], p: phasors[k], amp, dir: fe.dir, step, cr: Math.cos(step), ci: Math.sin(step) });
        return;
      }
      if (fmStates[k]) {
        // Phase steps in sine-table units: the offset, plus deviation × composite.
        fms.push({
          s: fmStates[k],
          amp,
          key,
          offStep: (off / rate) * SINE_SIZE,
          devStep: ((fe.dir * (carrier.fm.deviationHz ?? 75_000)) / rate) * SINE_SIZE,
          tableStep: COMPOSITE_RATE / rate,
        });
        return;
      }
      const step = (2 * Math.PI * off) / rate;
      tones.push({ p: phasors[k], amp, key, step, cr: Math.cos(step), ci: Math.sin(step) });
    });
    return { tones, fms, digis };
  }

  // A tone's phasor turned on by `samples` in one step.
  function turnTone(c, samples) {
    const turn = (c.step * samples) % (2 * Math.PI);
    const cr = Math.cos(turn);
    const ci = Math.sin(turn);
    const re = c.p.re * cr - c.p.im * ci;
    c.p.im = c.p.re * ci + c.p.im * cr;
    c.p.re = re;
  }

  // An FM carrier moved on by its offset alone: the deviation it would have
  // added is a bounded phase nobody hears.
  function turnFm(c, samples) {
    c.s.at = (c.s.at + c.tableStep * samples) % c.s.length;
    c.s.phase = mod(c.s.phase + c.offStep * samples, SINE_SIZE);
  }

  // Samples the host never collected (an overrun, or a bus slower than the
  // rate): lost, but the carriers kept turning and the stream clock ran on.
  function skip(samples) {
    const rate = sampleRate();
    if (samples <= 0 || !rate) return;
    const { tones, fms, digis } = visibleCarriers(rate);
    for (const c of tones) turnTone(c, samples);
    for (const c of fms) turnFm(c, samples);
    for (const c of digis) {
      turnTone(c, samples);
      c.m.skip(samples, rate, streamMs / 1000);
    }
    streamMs += (samples / rate) * 1000;
  }

  // Samples from..to of a tone added into the mix buffer.
  function renderTone(c, mix, from, to) {
    const { amp, cr, ci } = c;
    let re = c.p.re;
    let im = c.p.im;
    for (let i = from; i < to; i++) {
      mix[2 * i] += amp * re;
      mix[2 * i + 1] += amp * im;
      const nr = re * cr - im * ci;
      im = re * ci + im * cr;
      re = nr;
    }
    c.p.re = re;
    c.p.im = im;
  }

  // Samples from..to of an FM carrier added into the mix buffer (a tight
  // loop on locals).
  function renderFm(c, mix, from, to) {
    const quarter = SINE_SIZE / 4;
    const mask = SINE_SIZE - 1;
    const { table, length } = c.s;
    const { amp, offStep, devStep, tableStep } = c;
    let at = c.s.at;
    let phase = c.s.phase;
    for (let i = from; i < to; i++) {
      const i0 = at | 0;
      const a = table[i0];
      const x = a + (at - i0) * (table[i0 + 1] - a);
      at += tableStep;
      if (at >= length) at -= length;
      phase += offStep + devStep * x;
      if (phase >= SINE_SIZE) phase -= SINE_SIZE;
      else if (phase < 0) phase += SINE_SIZE;
      const p = phase | 0;
      mix[2 * i] += amp * SINE[(p + quarter) & mask];
      mix[2 * i + 1] += amp * SINE[p & mask];
    }
    c.s.at = at;
    c.s.phase = phase;
  }

  // n samples of a digital carrier's baseband (in digitalRe / digitalIm),
  // turned to its offset and added into the mix buffer.
  function renderDigital(c, mix, n) {
    const { amp, cr, ci, dir } = c;
    let re = c.p.re;
    let im = c.p.im;
    for (let i = 0; i < n; i++) {
      const br = digitalRe[i];
      const bi = dir * digitalIm[i];
      mix[2 * i] += amp * (br * re - bi * im);
      mix[2 * i + 1] += amp * (br * im + bi * re);
      const nr = re * cr - im * ci;
      im = re * ci + im * cr;
      re = nr;
    }
    const mag = Math.hypot(re, im) || 1;
    c.p.re = re / mag;
    c.p.im = im / mag;
  }

  // FM carriers, and keyed tones in a transfer that crosses an edge, are
  // rendered into this reused float buffer first; steady tones (keyed ones
  // on for the whole transfer among them) go straight into the output loop,
  // so an antenna without FM or edges costs what it did before keying.
  let mixBuffer = new Float32Array(0);

  function generate(length) {
    const n = length >> 1;
    const rate = sampleRate();
    // No programmed rate, no stream time (as skip() does): the clock stays
    // finite and the transmitters stand, should a read ever get here at 0.
    const msPerSample = rate > 0 ? 1000 / rate : 0;
    // Clamped: the ADC saturates at 0 and 255 instead of wrapping.
    const out = new Uint8ClampedArray(n * 2);
    const { tones, fms, digis } = visibleCarriers(rate);
    const t0s = streamMs / 1000;
    // A keyed carrier is decided once per transfer: on throughout, it is an
    // ordinary carrier; off throughout, it is turned on in one step; run by
    // run only when an edge falls inside.
    const active = [];
    const edged = [];
    for (const c of tones) {
      const runs = c.key ? keyRuns(c.key, streamMs, n, msPerSample) : null;
      if (!runs || (runs.length === 1 && runs[0][2])) active.push(c);
      else if (runs.length === 1) turnTone(c, n);
      else edged.push([c, runs]);
    }
    const fmRuns = [];
    for (const c of fms) {
      const runs = c.key ? keyRuns(c.key, streamMs, n, msPerSample) : [[0, n, true]];
      if (runs.length === 1 && !runs[0][2]) turnFm(c, n);
      else fmRuns.push([c, runs]);
    }
    let mix = null;
    if (edged.length > 0 || fmRuns.length > 0) {
      if (mixBuffer.length < 2 * n) mixBuffer = new Float32Array(2 * n);
      mix = mixBuffer;
      mix.fill(0, 0, 2 * n);
      for (const [c, runs] of edged) {
        for (const [from, to, on] of runs) {
          if (on) renderTone(c, mix, from, to);
          else turnTone(c, to - from);
        }
      }
      for (const [c, runs] of fmRuns) {
        for (const [from, to, on] of runs) {
          if (on) renderFm(c, mix, from, to);
          else turnFm(c, to - from);
        }
      }
    }
    for (const c of digis) {
      if (digitalRe.length < n) {
        digitalRe = new Float32Array(n);
        digitalIm = new Float32Array(n);
      }
      if (!c.m.render(digitalRe, digitalIm, n, rate, t0s)) {
        turnTone(c, n);
        continue;
      }
      if (!mix) {
        if (mixBuffer.length < 2 * n) mixBuffer = new Float32Array(2 * n);
        mix = mixBuffer;
        mix.fill(0, 0, 2 * n);
      }
      renderDigital(c, mix, n);
    }
    const count = active.length;
    const noise = noiseTable;
    let at = (uniform() * NOISE_SIZE) | 0;
    for (let i = 0; i < n; i++) {
      let re = 127.5 + noise[at];
      let im = 127.5 + noise[(at + 1) & (NOISE_SIZE - 1)];
      at = (at + 2) & (NOISE_SIZE - 1);
      if (mix) {
        re += mix[2 * i];
        im += mix[2 * i + 1];
      }
      for (let a = 0; a < count; a++) {
        const c = active[a];
        const p = c.p;
        re += c.amp * p.re;
        im += c.amp * p.im;
        const nr = p.re * c.cr - p.im * c.ci;
        p.im = p.re * c.ci + p.im * c.cr;
        p.re = nr;
      }
      out[2 * i] = re;
      out[2 * i + 1] = im;
    }
    for (const c of tones) {
      const mag = Math.hypot(c.p.re, c.p.im) || 1;
      c.p.re /= mag;
      c.p.im /= mag;
    }
    streamMs += n * msPerSample;
    return out;
  }

  // ── The bulk stream: a FIFO of outstanding transferIn calls ────────
  //
  // The stick fills the transfers the host has submitted back to back, at
  // its own pace (device time, `streamClock`); a host that is late to
  // collect them gets the backlog at once, one transfer per timer task. Only
  // while NO transfer is outstanding do samples pile up in the chip's small
  // FIFO, and past FIFO_MS of them they are lost (an overrun).
  const FIFO_MS = 2;
  const pending = []; // { length, submittedAt, resolve, reject, due }
  let streamClock = 0;
  let pumpTimer = null;
  let lostTimer = null;
  // The 'lost' unplug fires once: a stick plugged back in stays (set({ lostAfterMs }) arms it again).
  let lostArmed = cfg.lostAfterMs > 0;

  // `port` is the bus's (below): unplugged, or not on a bus yet, nothing streams.
  const streamReady = () => port !== null && port.plugged && !chip.fifoHeld && !chip.bulkHalted && sampleRate() > 0;

  function schedule() {
    if (pumpTimer !== null || pending.length === 0 || !streamReady()) return;
    const head = pending[0];
    if (head.due === undefined) {
      const rate = sampleRate();
      const samples = head.length / 2;
      let start = streamClock;
      const fifoFrom = head.submittedAt - FIFO_MS;
      if (fifoFrom > start) {
        head.skip = Math.round(((fifoFrom - start) / 1000) * rate);
        counters.bulk.overrunSamples += head.skip;
        start = fifoFrom;
      }
      // A bus slower than the rate delivers a transfer late, and the chip
      // drops what it could not send meanwhile.
      const lost = Math.round(samples * (1 / cfg.throughput - 1));
      head.skip = (head.skip || 0) + lost;
      counters.bulk.overrunSamples += lost;
      head.due = start + ((samples + lost) / rate) * 1000;
      streamClock = head.due;
    }
    pumpTimer = setTimeout(pump, Math.max(0, head.due - now()));
  }

  // One transfer per timer task: the page gets its event loop between them.
  function pump() {
    pumpTimer = null;
    if (!streamReady() || pending.length === 0) return;
    const head = pending[0];
    if (head.due > now() + 0.5) {
      schedule();
      return;
    }
    pending.shift();
    if (head.length % BULK_PACKET !== 0) {
      // The stick sends whole 512-byte packets: the last one overflows a
      // misaligned buffer, the transfer fails and the endpoint halts. What
      // was queued behind it comes back stalled.
      counters.bulk.transferErrors++;
      chip.bulkHalted = true;
      head.reject(fail('NetworkError', 'A transfer error has occurred.'));
      for (const t of pending.splice(0)) {
        counters.bulk.stalled++;
        t.resolve(stalled());
      }
      return;
    }
    skip(head.skip || 0);
    const data = generate(head.length);
    counters.bulk.transfers++;
    counters.bulk.bytes += data.byteLength;
    head.resolve({ status: 'ok', data: new DataView(data.buffer) });
    schedule();
  }

  function stalled() {
    return { status: 'stall', data: new DataView(new ArrayBuffer(0)) };
  }

  function clearBulkHalt() {
    if (!chip.bulkHalted) return;
    chip.bulkHalted = false;
    streamClock = now();
    schedule();
  }

  function rejectPending(error) {
    clearTimeout(pumpTimer);
    pumpTimer = null;
    for (const t of pending.splice(0)) {
      counters.bulk.rejected++;
      t.reject(error);
    }
  }

  function setFifoHeld(held) {
    if (chip.fifoHeld === held) return;
    chip.fifoHeld = held;
    if (held) {
      clearTimeout(pumpTimer);
      pumpTimer = null;
      for (const t of pending) {
        t.due = undefined;
        t.skip = 0;
      }
    } else {
      // A flushed FIFO starts filling now; transfers queued while it was
      // held count from here, not from when they were submitted.
      streamClock = now();
      for (const t of pending) t.submittedAt = Math.max(t.submittedAt, streamClock);
      schedule();
    }
  }

  // ── Control requests ───────────────────────────────────────────────
  function stall(kind) {
    counters.control[kind === 'i2c' ? 'i2cNack' : 'stall']++;
    return { status: 'stall' };
  }

  function writeLE(map, addr, bytes) {
    for (let i = 0; i < bytes.length; i++) map.set(addr + i, bytes[i]);
  }

  function readLE(map, addr, length) {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) out[i] = map.get(addr + i) ?? 0;
    return out;
  }

  // Laid out like the real dump in RTLSDR_SCENARIOS.r820t: signature, the
  // USB ids little-endian, three config bytes, the strings, zeros to 0x7f
  // and 0xff from 0x80. A scenario's `eeprom` (256 bytes) replaces it.
  function eepromImage() {
    if (Array.isArray(cfg.eeprom) && cfg.eeprom.length === 256) return Uint8Array.from(cfg.eeprom);
    const image = new Uint8Array(256);
    image.fill(0xff, 0x80);
    image.set([0x28, 0x32, cfg.vendorId & 0xff, cfg.vendorId >> 8, cfg.productId & 0xff, cfg.productId >> 8, 0xa5, 0x16, 0x12]);
    // The three strings as USB string descriptors (bLength, 0x03, UTF-16LE).
    let at = 9;
    for (const text of [cfg.manufacturerName, cfg.productName, cfg.serialNumber]) {
      const s = String(text ?? '').slice(0, 35);
      image[at] = 2 + 2 * s.length;
      image[at + 1] = 0x03;
      for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        image[at + 2 + 2 * i] = code & 0xff;
        image[at + 3 + 2 * i] = code >> 8;
      }
      at += image[at];
    }
    return image;
  }
  const EEPROM = eepromImage();

  function i2cWrite(addr, bytes) {
    if (addr === EEPROM_ADDR) {
      // A pointer write is how a read starts; data bytes would be a write.
      if (bytes.length !== 1) return stall('i2c');
      note('eepromWrite', `ptr=0x${bytes[0].toString(16)}`);
      chip.eepromPointer = bytes[0];
      return { status: 'ok' };
    }
    if (!tunerPresent() || addr !== TUNER_ADDR[cfg.tuner] || !repeaterOpen()) return stall('i2c');
    const reg = bytes[0];
    note('tunerWrite', `0x${reg.toString(16)}+${bytes.length - 1}`);
    for (let i = 1; i < bytes.length; i++) {
      const at = reg + i - 1;
      if (at >= 0x05 && at < 0x20) chip.tunerRegs[at] = bytes[i];
    }
    return { status: 'ok' };
  }

  function tunerStatus() {
    const r = chip.tunerRegs;
    r[0x02] = cfg.pllLocks ? 0x40 : 0x00;
    r[0x04] = ((VCO_FINE_TUNE[cfg.tuner] ?? 2) << 4) | (cfg.filterCap & 0x0f);
  }

  function i2cRead(addr, length) {
    if (addr === EEPROM_ADDR) {
      note('eepromRead', `0x${chip.eepromPointer.toString(16)}`);
      const out = new Uint8Array(length);
      for (let i = 0; i < length; i++) out[i] = EEPROM[(chip.eepromPointer + i) & 0xff];
      chip.eepromPointer = (chip.eepromPointer + length) & 0xff;
      return out;
    }
    if (!tunerPresent() || addr !== TUNER_ADDR[cfg.tuner] || !repeaterOpen()) return null;
    note('tunerRead', `0x00+${length}`);
    tunerStatus();
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) out[i] = reverse8(chip.tunerRegs[i & 0x1f]);
    return out;
  }

  function control(direction, setup, payload, length) {
    if (!setup || setup.requestType !== 'vendor' || setup.recipient !== 'device' || setup.request !== 0) return stall();
    const value = setup.value & 0xffff;
    const index = setup.index & 0xffff;
    const isWrite = (index & 0x10) !== 0;
    if (isWrite !== (direction === 'out')) return stall();
    const block = index & 0xff00;

    if (block === 0x0000) {
      const page = index & 0x0f;
      if ((value & 0xff) !== 0x20) return stall();
      const addr = value >> 8;
      const regs = chip.demod[page];
      if (isWrite) {
        note('demodWrite', `${page}:0x${addr.toString(16)}`);
        for (let i = 0; i < payload.length && addr + i < 256; i++) regs[addr + i] = payload[i];
        schedule(); // a new sample rate can start a held stream
        return { status: 'ok', bytesWritten: payload.length };
      }
      note('demodRead', `${page}:0x${addr.toString(16)}`);
      const out = new Uint8Array(length);
      for (let i = 0; i < length && addr + i < 256; i++) out[i] = regs[addr + i];
      return { status: 'ok', data: out };
    }

    if (block === 0x0100 || block === 0x0200) {
      const map = block === 0x0100 ? chip.usb : chip.sys;
      const kind = block === 0x0100 ? 'usb' : 'sys';
      if (isWrite) {
        note(`${kind}Write`, `0x${value.toString(16)}`);
        writeLE(map, value, payload);
        if (kind === 'usb' && value === 0x2148) setFifoHeld(((map.get(0x2148) ?? 0) | ((map.get(0x2149) ?? 0) << 8)) !== 0);
        return { status: 'ok', bytesWritten: payload.length };
      }
      note(`${kind}Read`, `0x${value.toString(16)}`);
      if (kind === 'sys' && value === 0x3002) {
        // GPI reads back the level of every pin driven as an output.
        const outputs = readSys(0x3003) & ~readSys(0x3004) & 0xff;
        const data = readLE(map, value, length);
        data[0] = readSys(0x3001) & outputs;
        return { status: 'ok', data };
      }
      return { status: 'ok', data: readLE(map, value, length) };
    }

    if (block === 0x0600) {
      const addr = value & 0xff;
      if (isWrite) {
        const result = i2cWrite(addr, payload);
        return result.status === 'ok' ? { status: 'ok', bytesWritten: payload.length } : result;
      }
      if (length > I2C_READ_MAX) {
        counters.control.i2cTooLong++;
        return { status: 'stall' };
      }
      const data = i2cRead(addr, length);
      return data ? { status: 'ok', data } : stall('i2c');
    }

    // TUN / ROM / IR blocks: nothing the app drives today.
    return stall();
  }

  // ── On the bus ─────────────────────────────────────────────────────
  // What installFakeUsbBus shows of the stick (its descriptors and its one
  // configuration) and the calls it hands on. The plug state is the bus's
  // (`port`, set by attach); a replug powers the chip up afresh.

  const CONFIGURATION = {
    configurationValue: 1,
    configurationName: null,
    interfaces: [0, 1].map(interfaceNumber => ({
      interfaceNumber,
      claimed: false,
      alternate: {
        alternateSetting: 0,
        interfaceClass: 0xff,
        interfaceSubclass: 0xff,
        interfaceProtocol: 0xff,
        interfaceName: null,
        endpoints: interfaceNumber === 0 ? [{ endpointNumber: BULK_ENDPOINT, direction: 'in', type: 'bulk', packetSize: 512 }] : [],
      },
      alternates: [],
    })),
  };

  // Pull the stick out: the 'lost' timer and the specs' disconnect().
  function disconnect() {
    clearTimeout(lostTimer);
    if (port) port.unplug();
  }

  const model = {
    config: cfg,
    // Read when the bus makes a USBDevice (at the start and on every replug).
    get identity() {
      return {
        vendorId: cfg.vendorId,
        productId: cfg.productId,
        manufacturerName: cfg.manufacturerName,
        productName: cfg.productName,
        serialNumber: cfg.serialNumber,
      };
    },
    configuration: CONFIGURATION,
    attach(p) {
      port = p;
    },
    open() {
      if (cfg.open === 'fail') throw fail('NetworkError', 'Unable to open device: the device is busy.');
      counters.opens++;
    },
    close() {
      rejectPending(fail('AbortError', 'The transfer was cancelled.'));
    },
    reset() {
      counters.resets++;
      rejectPending(fail('AbortError', 'The transfer was cancelled.'));
      // A USB reset re-arms the endpoint state machine (a halt included);
      // the demod and tuner keep their registers until the driver rewrites
      // them.
      chip.bulkHalted = false;
      setFifoHeld(true);
    },
    control,
    clearHalt() {
      clearBulkHalt();
    },
    transferIn(endpoint, length) {
      if (lostArmed && lostTimer === null) {
        lostArmed = false;
        lostTimer = setTimeout(disconnect, cfg.lostAfterMs);
      }
      if (chip.bulkHalted) {
        counters.bulk.stalled++;
        return stalled();
      }
      return new Promise((resolve, reject) => {
        pending.push({ length, submittedAt: now(), resolve, reject, due: undefined, skip: 0 });
        schedule();
      });
    },
    unplugged() {
      rejectPending(fail('NotFoundError', 'The device was disconnected.'));
    },
    pluggedIn() {
      chip = freshChip();
      lostTimer = null;
    },

    // ── Test API (the wrapper adds the bus's part) ───────────────────
    /** The stick as the hardware stands now, decoded from its registers. */
    snapshot() {
      const fe = frontEnd();
      const r = chip.tunerRegs;
      return {
        streaming: streamReady(),
        bulkHalted: chip.bulkHalted,
        sampleRate: Math.round(sampleRate()),
        mode: fe.mode,
        centreHz: Math.round(fe.rfCentreHz),
        hfPath: fe.hfPath,
        tuner: tunerPresent()
          ? {
            chip: cfg.tuner,
            powered: tunerPowered(),
            loHz: Math.round(loHz()),
            input: input(),
            lnaAuto: (r[0x05] & 0x10) === 0,
            lna: r[0x05] & 0x0f,
            mixerAuto: (r[0x07] & 0x10) !== 0,
            mixer: r[0x07] & 0x0f,
            vga: r[0x0c] & 0x0f,
          }
          : null,
        demod: {
          ifHz: Math.round(ifHz()),
          inverted: inverted(),
          rtlAgc: chip.demod[0][0x19] === 0x25,
          i2cRepeater: repeaterOpen(),
        },
        gpio: { 0: gpio(0), 5: gpio(5) },
        biasTee: gpio(0).output && gpio(0).value === 1,
        upconverter: upconverterOn(),
        visibleCarriers: fe.offsets
          .map((off, k) => ({ hz: cfg.carriers[k].hz, offsetHz: off }))
          .filter(c => c.offsetHz !== null && Math.abs(c.offsetHz) <= sampleRate() * 0.45)
          .map(c => ({ hz: c.hz, offsetHz: Math.round(c.offsetHz) })),
        // The stream clock keying runs on (ms of samples generated or skipped).
        streamMs,
        // Every antenna carrier, seen or not; `on`: transmitting now (a keyed one on its clock).
        carriers: cfg.carriers.map((c, k) => ({ hz: c.hz, dbfs: c.dbfs, on: keyedOn(keyings[k], streamMs) })),
      };
    },
    counters: () => JSON.parse(JSON.stringify(counters)),
    /** Every distinct control request the app made, "kind address" → count. */
    requests: () => Object.fromEntries([...seen.entries()].sort(([a], [b]) => (a < b ? -1 : 1))),
    eeprom: () => [...EEPROM],
    /** n samples of a digital carrier's unit baseband from stream time 0 (the copy tests/unit/sdrDecoderSignals.test.js compares). */
    /** A sample-loop carrier's whole content: the DAB loop's I/Q ({ re, im }) or the DTMF transmitter's 48 kHz audio ({ audio }), with its modulator's render(re, im, n, rate, t0). */
    async sampleLoop(carrier) {
      const m = createSampleLoopModulator(carrier);
      return m.kind === 'dabLoop' || m.kind === 'lrptLoop' ? { ...(await m.ready), render: m.render } : { audio: m.audio, render: m.render };
    },
    /** A `beacon` carrier's modulator (VOR / sarsat / ELT / G3RUH / selcall / NCDXF) with its render(re, im, n, rate, t0) and the tables tests/unit/sdrFakeBeaconLoops.test.js compares. */
    beaconLoop: carrier => createBeaconModulator(carrier),
    /** A `dmrModeAc` carrier's modulator (DMR / Mode A/C) with its render(re, im, n, rate, t0). */
    dmrModeAcLoop: carrier => createDmrModeAcModulator(carrier),
    /** A `tetra` carrier's modulator (TETRA) with its render(re, im, n, rate, t0). */
    tetraLoop: carrier => createTetraModulator(carrier),
    /** A `dpmrDstar` carrier's modulator (DMR Tier I / dPMR / D-STAR) with its render(re, im, n, rate, t0). */
    dpmrDstarLoop: carrier => createDpmrDstarModulator(carrier),
    digitalBaseband(carrier, rate, n) {
      const re = new Float32Array(n);
      const im = new Float32Array(n);
      createDigitalModulator(carrier).render(re, im, n, rate, 0);
      return { re, im };
    },
    disconnect,
    /**
     * Change the antenna (carriers, FM stations and keyed ones included:
     * phases start afresh, the stream clock runs on; noise), the bus
     * (throughput), or arm the unplug again (lostAfterMs: that long after
     * the next bulk transfer, once; 0 disarms it).
     */
    set(values = {}) {
      if (values.carriers) {
        cfg.carriers = values.carriers;
        buildCarriers();
      }
      if ('lostAfterMs' in values) {
        clearTimeout(lostTimer);
        lostTimer = null;
        cfg.lostAfterMs = values.lostAfterMs;
        lostArmed = values.lostAfterMs > 0;
      }
      if ('noiseLsb' in values) {
        cfg.noiseLsb = values.noiseLsb;
        buildNoise();
      }
      if ('throughput' in values) cfg.throughput = values.throughput;
    },
  };
  return model;
}

// One stick on one bus, with the test API the specs drive through
// `window.__fakeRtlsdr` (e2e/support/test.mjs). Self-contained like the
// other two: it gets them as arguments, so its source text can carry them.
function composeFakeRtlsdr(target, userConfig, installBus, createDevice) {
  const stick = createDevice(userConfig, target);
  const cfg = stick.config;
  const bus = installBus(target, { requireGesture: cfg.requireGesture, picker: cfg.picker });
  const port = bus.add(stick, { granted: cfg.granted, plugged: cfg.plugged });
  const api = {
    config: cfg,
    get device() { return port.device; },
    /** The stick as the hardware stands now, decoded from its registers, and its place on the bus. */
    snapshot() {
      return { plugged: port.plugged, granted: port.granted, opened: port.opened, claimed: port.claimed, ...stick.snapshot() };
    },
    /** Control requests by kind, bulk transfers and bytes, opens, resets, picker calls. */
    counters: () => ({ ...stick.counters(), pickerCalls: bus.counters.pickerCalls }),
    requests: stick.requests,
    eeprom: stick.eeprom,
    /** Pull the stick out (pending transfers reject, 'disconnect' fires). */
    disconnect: stick.disconnect,
    /** Plug it back in (a fresh chip, 'connect' fires; a paired stick stays granted). */
    plugIn: () => port.plugIn(),
    set: stick.set,
  };
  target.__fakeRtlsdr = api;
  return api;
}

/**
 * The fake stick behind `target.navigator.usb` (the `rtlsdr` fixture's and
 * tests/contract/fakeRtlsdr.test.js's entry): createFakeRtlsdrDevice on an
 * installFakeUsbBus, configured by one scenario object as before the split.
 * Returns the test API, also left at `target.__fakeRtlsdr`.
 */
export function installFakeRtlsdr(target, userConfig = {}) {
  return composeFakeRtlsdr(target, userConfig, installFakeUsbBus, createFakeRtlsdrDevice);
}

// The init script e2e/support/test.mjs builds is
// `(${installFakeRtlsdr.toString()})(window, config)`: a function's own
// source text would call the two parts by names the page does not have, so
// its text is the composition with both parts written inside it.
Object.defineProperty(installFakeRtlsdr, 'toString', {
  value: () => `function installFakeRtlsdr(target, userConfig = {}) {\n  return (${composeFakeRtlsdr.toString()})(target, userConfig, ${installFakeUsbBus.toString()}, ${createFakeRtlsdrDevice.toString()});\n}`,
});


// The config EEPROM of a real 0bda:2838 Realtek RTL2838UHIDIR (R820T),
// dumped at 0xA0: 0x00-0x4f as read, 0x50-0x7f zeros, 0x80-0xff 0xff.
const REAL_R820T_EEPROM_HEAD = '28 32 da 0b 38 28 a5 16 12 10 03 52 00 65 00 61 00 6c 00 74 00 65 00 6b 00 1c 03 52 00 54 00 4c 00 32 00 38 00 33 00 38 00 55 00 48 00 49 00 44 00 49 00 52 00 12 03 30 00 30 00 30 00 30 00 30 00 30 00 30 00 31 00 00 00 00 00 00 00 02 00 00';

export function realR820tEeprom() {
  const image = new Array(256).fill(0);
  REAL_R820T_EEPROM_HEAD.split(' ').forEach((hex, i) => { image[i] = parseInt(hex, 16); });
  for (let i = 0x80; i < 0x100; i++) image[i] = 0xff;
  return image;
}

// The scanner scenario's antenna, shared with the decoders' (below).
const SCANNER_CARRIERS = Object.freeze([
  { hz: 144_800_000, dbfs: -30 },
  { hz: 145_625_000, dbfs: -28, fm: { deviationHz: 3_000, toneHz: 1_000 }, keying: { onMs: 2_000, offMs: 4_000 } },
  { hz: 145_350_000, dbfs: -32, keying: { onMs: 1_000, offMs: 5_000, offsetMs: 3_000 } },
  { hz: 147_000_000, dbfs: -26, keying: { onMs: 3_000, offMs: 3_000 } },
  { hz: 99_600_000, dbfs: -26 },
]);

// The decoders scenario's frames, each WITH its FCS: the hex
// tests/unit/helpers/decoderFrames.js builds from these inputs (the fake
// never imports a test helper; tests/unit/sdrDecoderSignals.test.js holds
// each constant equal to the builder's output):
// aprsPosition = ax25Ui({ src 'SP0ATS-9', dst 'APRS', path ['WIDE1-1'],
//   info aprsPosition({ lat 52.2297, lon 21.0122, symbol '>', comment '=HYPERLINK("x") test' }) });
// aprsMicE = aprsMicE({ lat 54.352, lon 18.6466, speedKn 20, courseDeg 251,
//   symbol '>', symbolTable '/', message 'enRoute', comment 'Mic-E' }) as
//   ax25Ui({ src 'SP0MIC-7', path ['WIDE2-1'] });
// aprsMessage = ax25Ui({ src 'SP0ATS-9', dst 'APRS', info aprsMessage({ to 'SP0MSG', text 'Hello from the fake', id '1' }) });
// ais1 = aisPayload(1, { mmsi 211234560, navStatus 0, sog 12.3, lat 54.37, lon 18.65, cog 90, heading 88, second 30 });
// ais5 = aisPayload(5, { mmsi 211234560, callsign 'DABC', name 'FAKE VESSEL', shipType 70, destination 'GDANSK' });
// ais18 = aisPayload(18, { mmsi 261000123, sog 5, lat 54.4, lon 18.7, cog 180, heading 181 });
// ais14 = aisPayload(14, { mmsi 970123456, text 'SART TEST' }).
// Mode S, POCSAG and ACARS (the same builders' sections, from the
// clean-room specifications; nothing here comes from the web): two aircraft, A =
// 0x48A1B2 (a Polish address) "LOT123" at 52.25 N 21.05 E, FL350, 450 kn
// track 90, squawk 2345 (DF5), a DF20 BDS 6,0 (heading 92, IAS 280 kn, Mach
// 0.78) and a DF11; B = 0x3C6DD4 (a German address) "DLH7EM" at 52.10 N
// 20.90 E, 12 000 ft, 250 kn track 270 descending 1500 ft/min, squawk 7700
// (DF5 and the TC 28 emergency, state 1) and a DF11:
// adsbIdentA = adsbIdent({ icao A, call 'LOT123' }); adsbEvenA / adsbOddA =
//   adsbAirbornePosition({ icao A, lat 52.25, lon 21.05, altFt 35000, odd false / true });
// adsbVelA = adsbVelocity({ icao A, gsKn 450, trackDeg 90, vrFpm 0 });
// adsbSquawkA = df5({ icao A, squawk '2345' }); adsbAllCallA = df11({ icao A });
// adsbCommBA = commB(0x60, { headingDeg 92, iasKn 280, mach 0.78, baroRateFpm 0 }, { icao A, df 20, altFt 35000 });
// adsbIdentB = adsbIdent({ icao B, call 'DLH7EM' }); adsbEvenB / adsbOddB =
//   adsbAirbornePosition({ icao B, lat 52.1, lon 20.9, altFt 12000, odd false / true });
// adsbVelB = adsbVelocity({ icao B, gsKn 250, trackDeg 270, vrFpm -1500 });
// adsbSquawkB = df5({ icao B, squawk '7700' }); adsbEmergencyB = adsbEmergency({ icao B, state 1, squawk '7700' });
// adsbAllCallB = df11({ icao B }).
// pocsag1200 = pocsagTransmission({ messages: [{ ric 200001, func 0, digits '0123456789' },
//   { ric 200002, func 3, text 'DAPNET TEST 1200' }] }).bits as hex (MSB first);
// pocsag512 = pocsagMessage({ ric 200011, func 3, text 'SLOW 512', baud 512 }).bits as hex.
// acarsSingle = acarsBlock({ reg '.SP-LRA', label 'H1', blockId '1', msn 'M01A', flight 'LO0123', text 'FUEL 12.4 ETA 1432' }).hex;
// acars1 = acarsBlock({ reg '.SP-LRB', label '5Z', blockId '2', more true, msn 'M02A', flight 'LO0456', text 'FIRST PART OF A TWO BLOCK MESSAGE ' }).hex;
// acars2 = acarsBlock({ reg '.SP-LRB', label '5Z', blockId '3', msn 'M02B', flight 'LO0456', text 'AND ITS SECOND PART' }).hex.
export const DECODER_FRAMES = Object.freeze({
  aprsPosition: '82A0A4A64040E0A6A06082A8A672AE92888A62406303F021353231332E37384E2F30323130302E3733453E3D48595045524C494E4B2822782229207465737487BD',
  aprsMicE: 'AAA864A26264E0A6A0609A92866EAE92888A64406303F0602E426C6E224F3E2F4D69632D450C46',
  aprsMessage: '82A0A4A64040E0A6A06082A8A67303F03A5350304D53472020203A48656C6C6F2066726F6D207468652066616B657B310433',
  ais1: '204C3A3D0004E00DAAFA1EF838DAC021343C0000003D2C',
  ais5: '284C3A3D000000000002423000001848A38186CA32CA00000000000000620000000000180F008E809C4C030000000000000000000068EA',
  ais18: '127C5C7437004CA09A85804F30000EA1F521000000E538',
  ais14: '1CE7D2C5003228298182CA0AEE2A',
  adsbIdentA: '8D48A1B22030F531CB382099A7DC',
  adsbEvenA: '8D48A1B258B502D55635C373EFE5',
  adsbOddA: '8D48A1B258B50640B617D2BD4B80',
  adsbVelA: '8D48A1B29901C30030040075637E',
  adsbSquawkA: '28000339846AF1',
  adsbCommBA: 'A0001690A0BA3130E000007D6F20',
  adsbAllCallA: '5D48A1B24FDF56',
  adsbIdentB: '8D3C6DD42010C23714D8201F011B',
  adsbEvenB: '8D3C6DD4584182BBBC2E14C84271',
  adsbOddB: '8D3C6DD4584186278A105BB7F146',
  adsbVelB: '8D3C6DD49904FB003860003D3BD4',
  adsbSquawkB: '28000AAA76C91D',
  adsbEmergencyB: '8D3C6DD4E12AAA00000000FFAC36',
  adsbAllCallB: '5D3C6DD4A5EAF2',
  pocsag1200: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA7CD215D87A89C1977A89C1970C3504FB842613B7D370CFDE0C35195E91821074DCD12F2DA08AD6309CA5473A9464C473983107A47A89C1977A89C1977A89C1977A89C197',
  pocsag512: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA7CD215D87A89C1977A89C1977A89C1977A89C1977A89C1977A89C1970C353FB2E533E0A0FA82AE62D19316A4800007697A89C1977A89C1977A89C1977A89C1977A89C197',
  acarsSingle: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFAB2A16160132AED3D0AD4C52C115C8313102CDB031C14C4FB03132B346D5454C203132AE34204554C1203134B33283B5F77F',
  acars1: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFAB2A16160132AED3D0AD4C52C215B5DA3202CDB032C14C4FB034B5B6464952D35420D0C15254204F4620C12054574F20C24C4F43CB20CD45D3D3C1C74520978C267F',
  acars2: 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFAB2A16160132AED3D0AD4C52C215B5DAB302CDB032C24C4FB034B5B6C1CEC4204954D320D345434FCEC420D0C15254831FD77F',
});

// NAVTEX and DSC bit streams from the same builders
// (tests/unit/helpers/decoderFrames.js; pinned equal by
// tests/unit/sdrDecoderSignals.test.js), as hex MSB first plus the bit count:
// navtexGale = sitorB('GALE WARNING SW 8 FAKE SEA', { station 'O', subject 'A', serial '42' }).bits;
// dscDistress = dscCall({ format 112, selfMmsi '211234560', nature 101 (flooding), lat 54°30′N, lon 18°39′E, utc '1234' }).bits;
// dscRoutine = dscCall({ format 120, category 100, selfMmsi '244123450', addressMmsi '211999990', tc1 100, message [90, 0, 72], eos 117 }).bits
//   (a routine individual call: shown).
export const NAVTEX_DSC_BITS = Object.freeze({
  navtexGale: Object.freeze(['981E607981E607981E607981E607981E607981E607981E607981E607A41F807C948E704790E1C468F11C708C76292E150E1B2782AC836970539075258A650EC4B06CA1D8950D643932A64C94A6C4C8B291B8B1169235362C5269262788752864E50EC50CB4A9588716E12B20E65C196464C9932E0CB2320FC03E40E1C3870E1C3870E1C3870E1C3870E1C3870E1C3870E1C', 1162]),
  dscDistress: Object.freeze(['55555BE7D9BE5DABE6DABE4DBBE75ABE55B0F25B0F05CA903C3143C456A41D0C501D15A6C74A1407D4E9B01E8549753E4C073152545793270C5FE1151D09CFE3F8FE074', 540]),
  dscRoutine: Object.freeze(['55555BE7D9BE5DABE6DABE4DBBE75ABE55B1EE5B1EC5CA907BC907BC6EA4C6F2401F1B2731B194079509CE8C65B4E5401FA3272D37E4075AC9C01DF91356BAE80736C4DAEABAAE8DB', 580]),
});

// VDL Mode 2 bursts and Oregon Scientific packets from the
// clean-room builders (pinned by tests/unit/sdrDecoderSignals.test.js, and
// decoded there through the real vdl2 and ism decoders):
// vdl2Uplink = vdl2BurstSymbols([avlcFrame({ dst { type 1, addr 0x48AE21 },
//   src { type 4, addr 0x10A5C3 }, ag 1, cr 0, control 0x03, info 'FAKE VDL2 UPLINK' })])
//   (tests/unit/helpers/vdl2Signal.js), the phase changes n as digits;
// vdl2Rr = vdl2BurstSymbols([avlcFrame({ dst { type 4, addr 0x10A5C3 },
//   src { type 1, addr 0x48AE21 }, ag 0, cr 1, control 0x01 })]) (an RR);
// vdl2Second = vdl2BurstSymbols([avlcFrame({ dst { type 4, addr 0x10A5C7 },
//   src { type 1, addr 0x3C6DD4 }, ag 0, cr 0, control 0x03, info 'SECOND CHANNEL' })]).
// oregonMine / oregonNeighbour = message(model, rolling, tenths, hum) of
// sdrDecoderIsmProtocol.test.js (checksum included):
// ('1D20', 0x3C, 215, 45) sent as v2.1, ('F824', 0x7E, 180, 60) as v3.0.
export const VDL2_ISM_SIGNALS = Object.freeze({
  vdl2Uplink: '0000003240164172565730725651074736326145256263357765072711061077204746611572217256170346361722530505036136505126',
  vdl2Rr: '0000003240164172565730726650304715466170051602457121162770074310622407',
  vdl2Second: '00000032401641725657300056503747154661700411147770642027720510471742677104172056277172164104232247330560740156',
  oregonMine: '1D2013C0512054013',
  oregonNeighbour: 'F82417E0081006024',
});

/** A message's on-air bits (v3.0: 24 ones, 0101, nibbles LSB first, a '00' post-amble; v2.1: 16 ones, then every bit doubled as its complement and itself). */
export function oregonOnAir(hex, version = 3) {
  const HEXD = '0123456789ABCDEF';
  const nibbles = h => [...h].flatMap(c => {
    const v = HEXD.indexOf(c);
    return [v & 1, (v >> 1) & 1, (v >> 2) & 1, (v >> 3) & 1];
  });
  const data = [...nibbles(hex), ...nibbles('00')];
  const bits = version === 3 ? [...Array(24).fill(1), 0, 1, 0, 1, ...data] : [...Array(16).fill(1), 0, 1, 0, 1, ...data].flatMap(d => [1 - d, d]);
  return bits.join('');
}

// A hex string's bits, MSB first ('0'/'1'): the POCSAG constants as `fsk2.bits`.
const bitsOfHex = hex => [...hex].map(d => parseInt(d, 16).toString(2).padStart(4, '0')).join('');
// The 1090 MHz cycle: identity, both positions, velocity, squawk, Comm-B and
// the all-call reply of each aircraft (B's emergency in place of a Comm-B).
const ADSB_TRAFFIC = Object.freeze(['IdentA', 'EvenA', 'IdentB', 'EvenB', 'VelA', 'OddA', 'VelB', 'OddB', 'SquawkA', 'AllCallA', 'SquawkB', 'AllCallB', 'CommBA', 'EmergencyB'].map(k => DECODER_FRAMES[`adsb${k}`]));

const navtexDscBits = key => bitsOfHex(NAVTEX_DSC_BITS[key][0]).slice(0, NAVTEX_DSC_BITS[key][1]);

/** Named setups for the scenarios the specs use. */
export const RTLSDR_SCENARIOS = {
  blogV4: {},
  r820t: {
    tuner: 'r820t',
    board: 'generic',
    manufacturerName: 'Realtek',
    productName: 'RTL2838UHIDIR',
    serialNumber: '00000001',
    // HF-capable R820T sticks (the Blog V3 among them) wire the antenna to
    // the Q branch for direct sampling.
    directSamplingInput: 'q',
    eeprom: realR820tEeprom(),
  },
  // An RTL-SDR Blog V4L (basic support in the app): its R828S answers like
  // an R820T at 0x34, so the fake is an R820T stick with the V4L's USB
  // strings. Nothing of its own HF input is emulated (unknown without the
  // hardware; the app never drives it).
  blogV4L: {
    tuner: 'r820t',
    board: 'generic',
    manufacturerName: 'RTLSDRBlog',
    productName: 'Blog V4L',
    serialNumber: '00000004',
  },
  unknownTuner: {
    tuner: 'none',
    board: 'generic',
    manufacturerName: 'Realtek',
    productName: 'RTL2838UHIDIR',
    serialNumber: '00000002',
  },
  pickerCancel: { picker: 'cancel' },
  openFail: { open: 'fail' },
  lost: { lostAfterMs: 3000 },
  slowUsb: { throughput: 0.5 },
  // An FM broadcast with RDS next to the default antenna (the RDS tab's
  // fixture: PI 3201 is a Polish code, PTY 10 is Pop Music in RDS and
  // Country in RBDS).
  rds: {
    extraCarriers: [{
      hz: 98_800_000,
      dbfs: -20,
      fm: { deviationHz: 75_000, rds: { pi: 0x3201, ps: 'RADIO 98', pty: 10, rt: 'Now playing: The Artist' } },
    }],
  },
  // The scanner's antenna, in place of the default one: on 2 m a channel
  // that never goes quiet (the lockout case), an NFM transmission (a 1 kHz
  // tone at 3 kHz deviation, 2 s on in every 6), a short one (1 s in 6,
  // from 3 s on), and 147.000 MHz, outside a 144-146 MHz capture (the hop
  // case); 99.6 MHz stays, so the default 98-100 MHz specs still see a
  // carrier. Keying runs on the stream clock, so `snapshot().carriers` says
  // which of them is on air now.
  scanner: {
    carriers: SCANNER_CARRIERS,
  },
  // The decoders' antenna: the scanner's (the keyed
  // NFM tone on 145.625 MHz is what the probe decoder hears, the keyed
  // carrier on 145.350 MHz what its worker twin sees at DC), with real
  // traffic in place of its 144.800 MHz carrier: APRS (Bell 202 AFSK, 1200
  // baud, HDLC) on 144.800 MHz cycling a position (its comment starts with
  // "=", the CSV formula guard's case), a Mic-E and a message; the probe's
  // opaque AFSK frame on 144.525 MHz; an NFM carrier with CTCSS 88.5 Hz on
  // 145.500 MHz and one with DCS 023 (normal) on 145.525 MHz, all inside the
  // capture pairing leaves (centre 144.9 MHz at 2.4 MS/s); AIS (GMSK, 9600
  // bit/s, BT 0.4) on channel A, 161.975 MHz (types 1 and 5 of one vessel,
  // a type 14 "SART TEST" from a SART), and channel B, 162.025 MHz (a type
  // 18), Morse on 14.060 MHz ("CQ TEST DE SP0ATS", 20 wpm: 8.64 s keyed,
  // then quiet to the 12 s period's end), RTTY (45.45 Bd,
  // 170 Hz, mark the higher RF) on 14.083 MHz, and real Mode S
  // / ADS-B on 1090 MHz (two aircraft, one squawking 7700), DAPNET POCSAG on
  // 439.9875 MHz (1200 and 512 bit/s) and VHF ACARS on 131.725 MHz (a
  // single-block and a two-block message), where a retune finds them. The frame hex is
  // tests/unit/helpers/decoderFrames.js's output (DECODER_FRAMES below,
  // pinned equal by tests/unit/sdrDecoderSignals.test.js).
  decoders: {
    carriers: [
      ...SCANNER_CARRIERS.filter(c => c.hz !== 144_800_000),
      { hz: 144_800_000, dbfs: -30, afsk: { frames: [DECODER_FRAMES.aprsPosition, DECODER_FRAMES.aprsMicE, DECODER_FRAMES.aprsMessage], deviationHz: 3_000, preambleFlags: 24, periodMs: 2_000, offsetMs: 250 } },
      { hz: 144_525_000, dbfs: -30, afsk: { frames: ['82A0A4A6406060' + '9C6C8A9840A061' + '03F03A54455354'], deviationHz: 3_000, preambleFlags: 8, periodMs: 3_000, offsetMs: 500 } },
      { hz: 145_500_000, dbfs: -30, ctcss: { hz: 88.5, deviationHz: 500 } },
      { hz: 145_525_000, dbfs: -30, dcs: { code: '023', inverted: false, deviationHz: 500 } },
      { hz: 161_975_000, dbfs: -28, gmsk: { frames: [DECODER_FRAMES.ais1, DECODER_FRAMES.ais5, DECODER_FRAMES.ais14], baud: 9600, bt: 0.4, periodMs: 700 } },
      { hz: 162_025_000, dbfs: -28, gmsk: { frames: [DECODER_FRAMES.ais18], baud: 9600, bt: 0.4, periodMs: 1_000, offsetMs: 350 } },
      { hz: 14_060_000, dbfs: -30, morse: { text: 'CQ TEST DE SP0ATS', wpm: 20, pitchless: true, periodMs: 12_000 } },
      { hz: 14_083_000, dbfs: -30, fsk2: { text: 'RYRYRY CQ CQ DE SP0ATS SP0ATS K', baud: 45.45, shiftHz: 170, ita2: true } },
      // The two aircraft's 14 replies taking turns, 20 a second.
      { hz: 1_090_000_000, dbfs: -24, ppm: { frames: ADSB_TRAFFIC, periodMs: 50 } },
      // DAPNET (POCSAG, ±4.5 kHz, binary 1 on the lower frequency): the
      // 1200 bit/s transmission (numeric, then alpha) from 0 s and the 512
      // bit/s one from 2 s of every 5 s, two transmitters on one channel
      // that never overlap (0.93 s and 2.19 s on air).
      { hz: 439_987_500, dbfs: -30, fsk2: { bits: bitsOfHex(DECODER_FRAMES.pocsag1200), baud: 1200, shiftHz: 9_000, leadMs: 0, markLow: true, periodMs: 5_000 } },
      { hz: 439_987_500, dbfs: -30, fsk2: { bits: bitsOfHex(DECODER_FRAMES.pocsag512), baud: 512, shiftHz: 9_000, leadMs: 0, markLow: true, periodMs: 5_000, offsetMs: 2_000 } },
      // VHF ACARS (AM-MSK, 2400 bit/s): a single block, then a two-block
      // message, one block a second.
      { hz: 131_725_000, dbfs: -26, amMsk: { hex: [DECODER_FRAMES.acarsSingle, DECODER_FRAMES.acars1, DECODER_FRAMES.acars2], baud: 2400, depth: 0.8, periodMs: 1_000, offsetMs: 100 } },
    ],
  },
  // The decoders' antenna plus NAVTEX on 518 kHz (SITOR-B,
  // 100 Bd, 170 Hz shift, B = the higher tone; a Blog V4 reaches it through
  // its upconverter), VHF DSC on channel 70, 156.525 MHz (1200 Bd AFSK
  // 1300/2100 Hz on FM: a distress alert, then a routine call, both
  // shown), and two more ACARS channels, 131.550 and 131.850 MHz,
  // for a three-channel ACARS run (400 kHz span).
  decodersNavtexDsc: {
    carriers: null, // filled below from `decoders`
  },
  // The `decodersNavtexDsc` antenna plus VDL Mode 2 on 136.975 MHz (an
  // uplink UI frame and an RR, taking turns every 0.5 s) and 136.725 MHz (a
  // second ground station, once a second), and two Oregon Scientific
  // sensors 20 kHz either side of 433.920 MHz: 1D20 (v2.1, 21.5 °C, 45 %,
  // the one the specs mark "mine") on 433.940 MHz and a neighbour's F824
  // (v3.0, 18.0 °C, 60 %) on 433.900 MHz, a packet every 3 s each, 1.5 s
  // apart. No WSPR signal: a slot is two minutes long (unit tests only).
  decodersVdl2Ism: {
    carriers: null, // filled below from `decodersNavtexDsc`
  },
  // DAB+ and DTMF. The dabLoop ensemble ("ATS TEST":
  // ATS ONE, 96 kbit/s DAB+ with a 987.5 Hz AAC-LC tone and the dynamic
  // label "Tone 987.5 Hz"; ATS TWO, 48 kbit/s, silent; ATS LOCK, 48 kbit/s,
  // conditional access) on block 5A, 174.928 MHz, the first of the `dab`
  // entry's hintHz, about 22 dB over the noise in its 1.536 MHz, played
  // ONLY while the stick runs at exactly 2.048 MS/s (see
  // createSampleLoopModulator; at any other rate the block is empty); and
  // an NFM transmitter on 145.500 MHz keyed 2 s on / 6 s off, each on-time
  // starting with all 16 DTMF digits "123A456B789C*0#D" (60 ms tones, 50
  // ms gaps, after 100 ms of carrier). Nothing else on the antenna.
  decodersDab: {
    carriers: [
      { hz: FAKE_DAB_SPEC.blockHz, dbfs: -15, dabLoop: { data: FAKE_DAB_DATA, rateHz: 2_048_000 } },
      { hz: 145_500_000, dbfs: -30, dtmfFm: { digits: '123A456B789C*0#D', toneMs: 60, gapMs: 50, leadMs: 100, amp: 0.25, seed: 1, deviationHz: 3_000, onMs: 2_000, offMs: 6_000, offsetMs: 0 } },
    ],
  },
  // Meteor-M LRPT. The lrptLoop (QPSK 72k, APIDs 64, 65
  // and 66, 8 MCU rows, one packet count shared by all APIDs) on
  // 137.900 MHz, the first of the `meteor` entry's hintHz, about 20 dB over
  // the noise in its 140 kHz, played ONLY at 1.8 and 2.4 MS/s (upsampled
  // from 150 kS/s, see createSampleLoopModulator). The loop is 3.4 s; at
  // each wrap the shared count jumps back (16 040 counts), which the
  // decoder reads as ~373 lost lines (the port's rule), so the planes gain
  // a black band per wrap and reach the 32 MiB cap (truncated) about 12 s
  // after lock: specs look at the pictures early. Nothing else on the antenna.
  decodersMeteor: {
    carriers: [
      { hz: FAKE_LRPT_SPEC.hz, dbfs: -20, lrptLoop: { ...FAKE_LRPT_SPEC.loop, data: FAKE_LRPT_DATA } },
    ],
  },
  // navaids, distress beacons, 9600 baud packet, selcall and
  // the NCDXF beacons, from COPIES of the generators (createBeaconModulator;
  // the data in fakeBeaconLoops.mjs). A VOR on 113.400 MHz, the real Okecie
  // (OKE) VOR-DME of the shipped aviation tiles, its radial set for the
  // fixture locator KO02md; an ILS localizer ident "IWAR" on 110.300 MHz;
  // two 406 MHz beacons (an EPIRB with a position on 406.028 MHz and a PLB,
  // exported like the EPIRB, on 406.037 MHz) each every 5 s (FAKE-ONLY cadence: a real
  // beacon repeats about every 50 s); the 121.5 MHz ELT sweep (AM); two
  // G3RUH frames every 2 s on 435.000 MHz (NFM); a ZVEI1 selcall 12345
  // every 4 s on 145.500 MHz (NFM; the selcall decoder); and the NCDXF
  // beacon of 14.100 MHz on the UTC schedule (the HF path; specs install a
  // Playwright clock). All at -30 dBFS, the 406 MHz pair 10 dB stronger
  // (the ncdxf decoder hears the beacon at -30 dBFS too, through
  // the real CW chain).
  decodersBeacons: {
    carriers: [
      { hz: FAKE_BEACONS.vor.hz, dbfs: -30, beacon: { kind: 'vor', vorKind: 'cvor', radialDeg: FAKE_BEACONS.vor.radialDeg, ident: FAKE_BEACONS.vor.ident, wpm: FAKE_BEACONS.vor.wpm, identPeriodS: FAKE_BEACONS.vor.identPeriodS, leadS: FAKE_BEACONS.vor.leadS } },
      { hz: FAKE_BEACONS.localizer.hz, dbfs: -30, beacon: { kind: 'vor', vorKind: 'localizer', radialDeg: 0, ident: FAKE_BEACONS.localizer.ident, wpm: FAKE_BEACONS.localizer.wpm, identPeriodS: FAKE_BEACONS.localizer.identPeriodS, leadS: FAKE_BEACONS.localizer.leadS } },
      ...FAKE_BEACONS.sarsat.map(b => ({ hz: b.hz, dbfs: -20, beacon: { kind: 'sarsat', bitsHex: b.bitsHex, bitCount: b.bitCount, periodMs: FAKE_BEACONS.sarsatPeriodMs, offsetMs: b.offsetMs } })),
      { hz: FAKE_BEACONS.elt.hz, dbfs: -30, beacon: { kind: 'elt', hiHz: FAKE_BEACONS.elt.hiHz, loHz: FAKE_BEACONS.elt.loHz, sweepRateHz: FAKE_BEACONS.elt.sweepRateHz, duty: FAKE_BEACONS.elt.duty, amp: FAKE_BEACONS.elt.amp, seed: 1 } },
      { hz: FAKE_BEACONS.g3ruh.hz, dbfs: -30, beacon: { kind: 'g3ruh', airHex: FAKE_BEACONS.g3ruh.airHex, airCount: FAKE_BEACONS.g3ruh.airCount, deviationHz: FAKE_BEACONS.g3ruh.deviationHz, periodMs: FAKE_BEACONS.g3ruh.periodMs } },
      { hz: FAKE_BEACONS.selcall.hz, dbfs: -30, beacon: { kind: 'selcall', tones: FAKE_BEACONS.selcall.tones, amp: FAKE_BEACONS.selcall.amp, seed: 1, deviationHz: FAKE_BEACONS.selcall.deviationHz, periodMs: FAKE_BEACONS.selcall.periodMs } },
      { hz: FAKE_BEACONS.ncdxf.hz, dbfs: -30, beacon: { kind: 'ncdxf', freqHz: FAKE_BEACONS.ncdxf.hz, wpm: FAKE_BEACONS.ncdxf.wpm } },
    ],
  },
  // A DMR Tier II repeater and SSR Mode A/C replies, from
  // COPIES of the generators (createDmrModeAcModulator; the data in
  // fakeDmrModeAcLoops.mjs). A group voice call (colour code 1, group 9 from
  // 1234567) in an 840 ms loop on 438.500 MHz (NFM-adjacent 4FSK at
  // 4800 sym/s; decoders-signalling.spec.mjs); and Mode A/C
  // reply trains on 1090 MHz (the adsb capture, `modeAC` on) in a 1 s loop.
  // Nothing else on the antenna.
  decodersDmrModeAc: {
    carriers: [
      { hz: FAKE_DMR_MODEAC.dmr.hz, dbfs: -20, dmrModeAc: { kind: 'dmr', symbolsHex: FAKE_DMR_MODEAC.dmr.symbolsHex, periodMs: FAKE_DMR_MODEAC.dmr.periodMs } },
      { hz: FAKE_DMR_MODEAC.modeac.hz, dbfs: -24, dmrModeAc: { kind: 'modeac', replies: FAKE_DMR_MODEAC.modeac.replies, periodMs: FAKE_DMR_MODEAC.modeac.periodMs } },
    ],
  },
  // A TETRA V+D cell, from a COPY of the generators
  // (createTetraModulator; the data in fakeTetraLoops.mjs). A made-up cell
  // (MCC 144, MNC 1, LA 6699) in a 2.040 s loop on 391.500 MHz (π/4-DQPSK
  // at 18 000 sym/s over the 25 kHz CA; decoders-signalling.spec.mjs): synchronisation bursts, cell info on FN18, a
  // group call and two neighbour cells on the MCCH. Nothing else on the
  // antenna.
  decodersTetra: {
    carriers: [
      { hz: FAKE_TETRA.tetra.hz, dbfs: -20, tetra: { kind: 'tetra', slotsHex: FAKE_TETRA.tetra.slotsHex, periodMs: FAKE_TETRA.tetra.periodMs } },
    ],
  },
  // A DMR Tier I direct-mode channel, a dPMR group call and
  // a D-STAR DV packet, from COPIES of the generators (createDpmrDstarModulator;
  // the data in fakeDpmrDstarLoops.mjs). A Tier I channel (colour code 3, group
  // call 610 from 3120007) in a 480 ms loop on 439.000 MHz (4FSK at
  // 4800 sym/s); a dPMR group call (called
  // 3120101 from 3120202) in a loop on 446.100 MHz (4FSK at 2400 sym/s);
  // and a D-STAR packet (SP0ABC calling CQCQCQ, direct) in a loop on
  // 439.525 MHz (GMSK at 4800 bit/s). Every ID and callsign is made up.
  // Nothing else on the antenna.
  decodersDpmrDstar: {
    carriers: [
      { hz: FAKE_DPMR_DSTAR.dmrTier1.hz, dbfs: -20, dpmrDstar: { kind: 'dmrTier1', symbolsHex: FAKE_DPMR_DSTAR.dmrTier1.symbolsHex, periodMs: FAKE_DPMR_DSTAR.dmrTier1.periodMs } },
      { hz: FAKE_DPMR_DSTAR.dpmr.hz, dbfs: -20, dpmrDstar: { kind: 'dpmr', bitsHex: FAKE_DPMR_DSTAR.dpmr.bitsHex, periodMs: FAKE_DPMR_DSTAR.dpmr.periodMs } },
      { hz: FAKE_DPMR_DSTAR.dstar.hz, dbfs: -20, dpmrDstar: { kind: 'dstar', bitsHex: FAKE_DPMR_DSTAR.dstar.bitsHex, periodMs: FAKE_DPMR_DSTAR.dstar.periodMs } },
    ],
  },
  // A transmitter next door (the overload indicator's fixture): on
  // 2 m, inside the capture the app opens with (centre 144.9 MHz, 1.8 MS/s),
  // a carrier at +3 dBFS at the default manual gain, so the converter clips
  // on every cycle's peaks (about a third of the samples); the gain the app
  // programs moves it (`gainModel`): about 10 dB less and nothing clips.
  hot: {
    gainModel: true,
    extraCarriers: [{ hz: 145_050_000, dbfs: 3 }],
  },
  // The default antenna plus two shortwave broadcasters the EiBi fixture
  // (e2e/fixtures/eibi.mjs) lists around the clock: CFRX Toronto on 6070 kHz
  // and ERT on 9420 kHz. Plain carriers: what an AM broadcast shows on a
  // spectrum, without its audio.
  stations: {
    extraCarriers: [
      { hz: 6_070_000, dbfs: -30 },
      { hz: 9_420_000, dbfs: -34 },
    ],
  },
};

RTLSDR_SCENARIOS.decodersNavtexDsc.carriers = [
  ...RTLSDR_SCENARIOS.decoders.carriers,
  { hz: 518_000, dbfs: -30, fsk2: { bits: navtexDscBits('navtexGale'), baud: 100, shiftHz: 170, leadMs: 0, markLow: true, periodMs: 14_000 } },
  { hz: 156_525_000, dbfs: -30, afsk: { bits: navtexDscBits('dscDistress'), baud: 1200, markHz: 1300, spaceHz: 2100, deviationHz: 3_000, periodMs: 3_000 } },
  { hz: 156_525_000, dbfs: -30, afsk: { bits: navtexDscBits('dscRoutine'), baud: 1200, markHz: 1300, spaceHz: 2100, deviationHz: 3_000, periodMs: 3_000, offsetMs: 1_500 } },
  { hz: 131_550_000, dbfs: -26, amMsk: { hex: [DECODER_FRAMES.acarsSingle], baud: 2400, depth: 0.8, periodMs: 1_000, offsetMs: 400 } },
  { hz: 131_850_000, dbfs: -26, amMsk: { hex: [DECODER_FRAMES.acars1, DECODER_FRAMES.acars2], baud: 2400, depth: 0.8, periodMs: 1_000, offsetMs: 700 } },
];

RTLSDR_SCENARIOS.decodersVdl2Ism.carriers = [
  ...RTLSDR_SCENARIOS.decodersNavtexDsc.carriers,
  { hz: 136_975_000, dbfs: -28, d8psk: { symbols: [VDL2_ISM_SIGNALS.vdl2Uplink, VDL2_ISM_SIGNALS.vdl2Rr], baud: 10_500, periodMs: 500, offsetMs: 100 } },
  { hz: 136_725_000, dbfs: -28, d8psk: { symbols: [VDL2_ISM_SIGNALS.vdl2Second], baud: 10_500, periodMs: 1_000, offsetMs: 350 } },
  { hz: 433_940_000, dbfs: -30, ook: { bits: [oregonOnAir(VDL2_ISM_SIGNALS.oregonMine, 2)], shortenUs: 94, periodMs: 3_000, offsetMs: 200 } },
  { hz: 433_900_000, dbfs: -30, ook: { bits: [oregonOnAir(VDL2_ISM_SIGNALS.oregonNeighbour, 3)], shortenUs: 138.7, periodMs: 3_000, offsetMs: 1_700 } },
];
