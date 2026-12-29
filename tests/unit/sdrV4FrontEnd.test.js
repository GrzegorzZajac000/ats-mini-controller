import { afterEach, describe, expect, it, vi } from 'vitest';
import { R828D, isBlogV4Strings } from '@/sdr/tuner/r820t';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import { Radio } from '@/sdr/radio/radio.js';
import { DirectSampling } from '@/sdr/usb/constants.js';
import { RtlCom } from '@/sdr/usb/rtl-com.js';

// Status bytes the R8xx reads back, as the chip sends them (bit-reversed):
// raw 0x02 in byte 2 reads as 0x40 = "PLL locked", raw 0x08 in byte 4 reads
// as 0x10 = VCO fine-tune 1, the R828D's reference, so setPll keeps divNum.
const STATUS = [0x00, 0x00, 0x02, 0x00, 0x08];

function fakeCom({ manufacturerName = 'RTLSDRBlog', productName = 'Blog V4' } = {}) {
  const calls = [];
  const regs = new Uint8Array(32);
  return {
    calls,
    regs,
    getDeviceStrings: () => ({ manufacturerName, productName }),
    async setI2CReg(addr, reg, value) { calls.push(['i2c', addr, reg, value]); regs[reg] = value; },
    async setI2CRegBuffer(addr, reg, bytes) { calls.push(['i2cbuf', addr, reg, [...bytes]]); },
    async getI2CReg() { return 0; },
    async getI2CRegBuffer(addr, reg, len) {
      calls.push(['i2cread', addr, reg, len]);
      const out = new Uint8Array(len);
      out.set(STATUS.slice(0, len));
      return out;
    },
    async setGpioOutput(gpio) { calls.push(['gpioOut', gpio]); },
    async setGpioBit(gpio, value) { calls.push(['gpio', gpio, Number(value)]); },
    // What R8xxBase.open() and the device layer add on top of the basic fake.
    async setDemodReg(page, addr, value, len) { calls.push(['demod', page, addr, value, len]); },
    async openI2C() { calls.push(['i2c-open']); },
    async closeI2C() { calls.push(['i2c-close']); },
    async setUsbReg() {},
    async beginControlTransfer() { calls.push(['lock']); },
    endControlTransfer() { calls.push(['unlock']); },
  };
}

// The last value written to an R8xx register (the fake records every write).
const lastReg = (com, reg) => com.calls.filter(c => c[0] === 'i2c' && c[2] === reg).at(-1)?.[3];

describe('isBlogV4Strings', () => {
  it('matches only the exact Blog V4 strings', () => {
    expect(isBlogV4Strings({ manufacturerName: 'RTLSDRBlog', productName: 'Blog V4' })).toBe(true);
    expect(isBlogV4Strings({ manufacturerName: 'Nooelec', productName: 'NESDR SMArt v4' })).toBe(false);
    expect(isBlogV4Strings({ manufacturerName: 'RTLSDRBlog', productName: 'Blog V3' })).toBe(false);
  });

  it('trims surrounding whitespace and tolerates missing strings', () => {
    expect(isBlogV4Strings({ manufacturerName: ' RTLSDRBlog ', productName: 'Blog V4\n' })).toBe(true);
    expect(isBlogV4Strings({ manufacturerName: 'rtlsdrblog', productName: 'blog v4' })).toBe(false);
    expect(isBlogV4Strings({})).toBe(false);
    expect(isBlogV4Strings({ manufacturerName: null, productName: undefined })).toBe(false);
  });
});

describe('R828D on a Blog V4', () => {
  it('switches to cable2 and turns the upconverter on below 28.8 MHz', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open?.();
    com.calls.length = 0;
    const actual = await tuner.setFrequency(7_100_000);
    expect(com.calls).toContainEqual(['gpio', 5, 0]);
    expect(Math.abs(actual - 7_100_000)).toBeLessThan(1000);
    expect(tuner.getMinimumFrequency()).toBe(0);
  });

  it('uses cable1 below 250 MHz and air above, upconverter off', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open?.();
    await tuner.setFrequency(7_100_000);
    com.calls.length = 0;
    await tuner.setFrequency(145_500_000);
    expect(com.calls).toContainEqual(['gpio', 5, 1]);
    com.calls.length = 0;
    await tuner.setFrequency(433_920_000);
    // cable1 → air is an input change, so GPIO5 is written again — but
    // never 0 (the upconverter stays off above 28.8 MHz).
    expect(com.calls).not.toContainEqual(['gpio', 5, 0]);
    com.calls.length = 0;
    await tuner.setFrequency(440_000_000);
    expect(com.calls.some(c => c[0] === 'gpio')).toBe(false); // same input, nothing written
  });

  it('never touches GPIO5 on a classic R828D', async () => {
    const com = fakeCom({ manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' });
    const tuner = new R828D(com);
    await tuner.open?.();
    await tuner.setFrequency(100_000_000);
    await tuner.setFrequency(400_000_000);
    expect(com.calls.some(c => c[0] === 'gpio' && c[1] === 5)).toBe(false);
  });

  it('programs the PLL at RF + 28.8 MHz below 28.8 MHz and reports RF everywhere', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open();
    const ifHz = tuner.getIntermediateFrequency();
    const loHz = vi.spyOn(tuner, 'setPll');
    const hf = await tuner.setFrequency(7_100_000);
    expect(loHz).toHaveBeenLastCalledWith(7_100_000 + 28_800_000 + ifHz);
    expect(Math.abs(hf - 7_100_000)).toBeLessThan(1000);
    expect(tuner.getFrequency()).toBe(hf);
    // 28.8 MHz itself is the first frequency the tuner takes directly.
    await tuner.setFrequency(28_800_000);
    expect(loHz).toHaveBeenLastCalledWith(28_800_000 + ifHz);
    await tuner.setFrequency(145_500_000);
    expect(loHz).toHaveBeenLastCalledWith(145_500_000 + ifHz);
  });

  it('selects each input with the register bits jtarrio/webrtlsdr documents', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open();
    await tuner.setFrequency(7_100_000); // cable2: 0x06 bit 3 set, 0x05 [6:5] = 01
    expect(lastReg(com, 0x06) & 0x08).toBe(0x08);
    expect(lastReg(com, 0x05) & 0x60).toBe(0x20);
    await tuner.setFrequency(145_500_000); // cable1: 0x06 bit 3 clear, 0x05 [6:5] = 11
    expect(lastReg(com, 0x06) & 0x08).toBe(0x00);
    expect(lastReg(com, 0x05) & 0x60).toBe(0x60);
    await tuner.setFrequency(433_920_000); // air: 0x06 bit 3 clear, 0x05 [6:5] = 00
    expect(lastReg(com, 0x06) & 0x08).toBe(0x00);
    expect(lastReg(com, 0x05) & 0x60).toBe(0x00);
    // GPIO5 is made an output before every write of it.
    const gpio = com.calls.filter(c => c[0] === 'gpioOut' || c[0] === 'gpio');
    for (let i = 0; i < gpio.length; i += 2) {
      expect(gpio[i]).toEqual(['gpioOut', 5]);
      expect(gpio[i + 1][0]).toBe('gpio');
    }
  });

  it('re-writes the input after open() resets the shadow registers', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open();
    await tuner.setFrequency(145_500_000);
    await tuner.open();
    com.calls.length = 0;
    await tuner.setFrequency(145_500_000);
    expect(com.calls).toContainEqual(['gpio', 5, 1]);
    expect(lastReg(com, 0x05) & 0x60).toBe(0x60);
  });

  it('with the upconverter disabled tunes HF directly: no offset, cable1, GPIO5 high', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open();
    tuner.setUpconverterEnabled(false);
    expect(tuner.getMinimumFrequency()).toBe(24_000_000);
    const loHz = vi.spyOn(tuner, 'setPll');
    await tuner.setFrequency(25_000_000);
    expect(loHz).toHaveBeenLastCalledWith(25_000_000 + tuner.getIntermediateFrequency());
    expect(com.calls).toContainEqual(['gpio', 5, 1]);
    expect(com.calls).not.toContainEqual(['gpio', 5, 0]);
    expect(lastReg(com, 0x05) & 0x60).toBe(0x60);
    tuner.setUpconverterEnabled(true);
    expect(tuner.getMinimumFrequency()).toBe(0);
  });

  it('uses its own mux table: the 75-85 MHz row keeps the low-Z drain set', async () => {
    const v4 = fakeCom();
    const classic = fakeCom({ manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' });
    const v4Tuner = new R828D(v4);
    const classicTuner = new R828D(classic);
    await v4Tuner.open();
    await classicTuner.open();
    // LO = RF + 3.57 MHz IF lands in the 75 MHz row for an RF of 72 MHz.
    await v4Tuner.setFrequency(72_000_000);
    await classicTuner.setFrequency(72_000_000);
    expect(lastReg(v4, 0x17) & 0x08).toBe(0x08);
    expect(lastReg(classic, 0x17) & 0x08).toBe(0x00);
  });
});

describe('RTL2832U with a Blog V4 tuner', () => {
  function v4Device(strings) {
    const com = fakeCom(strings);
    const device = new RTL2832U(com);
    device.tuner = new R828D(com);
    return { com, device };
  }

  it('never engages direct sampling for HF while the upconverter is on, and reports RF', async () => {
    const { com, device } = v4Device();
    await device.tuner.open();
    await device.setDirectSamplingMethod(DirectSampling.Q);
    com.calls.length = 0;
    const actual = await device.setCenterFrequency(7_100_000);
    expect(device.directSampling).toBe(DirectSampling.Off);
    // Direct sampling would write 0x80 / 0x90 to demod page 0, 0x06.
    expect(com.calls.some(c => c[0] === 'demod' && c[1] === 0 && c[2] === 0x06)).toBe(false);
    expect(Math.abs(actual - 7_100_000)).toBeLessThan(1000);
    expect(com.calls).toContainEqual(['gpio', 5, 0]);
  });

  it('setHfUpconverter(false) retunes: below 24 MHz direct sampling takes over', async () => {
    const { com, device } = v4Device();
    await device.tuner.open();
    await device.setDirectSamplingMethod(DirectSampling.Q);
    await device.setCenterFrequency(7_100_000);
    com.calls.length = 0;
    await device.setHfUpconverter(false);
    expect(device.tuner.getMinimumFrequency()).toBe(24_000_000);
    expect(device.directSampling).toBe(DirectSampling.Q);
    expect(com.calls).toContainEqual(['demod', 0, 0x06, 0x90, 1]);
    // Back on: the tuner reopens and the upconverter path returns.
    com.calls.length = 0;
    await device.setHfUpconverter(true);
    expect(device.directSampling).toBe(DirectSampling.Off);
    expect(com.calls).toContainEqual(['gpio', 5, 0]);
  });

  it('setHfUpconverter is a quiet no-op without a tuner or with an R820T', async () => {
    const com = fakeCom();
    const device = new RTL2832U(com);
    await expect(device.setHfUpconverter(false)).resolves.toEqual({ retuned: false, reason: 'unchanged' });
    device.tuner = { setFrequency: async hz => hz, getMinimumFrequency: () => 24_000_000 };
    device.centerFrequency = 100_000_000;
    com.calls.length = 0;
    await expect(device.setHfUpconverter(true)).resolves.toEqual({ retuned: false, reason: 'unchanged' });
    expect(com.calls).toEqual([]);
  });
});

describe('RTL2832U.readEeprom', () => {
  it('reads 256 bytes at the EEPROM 8-bit I2C address 0xA0 under the control lock, never writing', async () => {
    const com = fakeCom();
    const device = new RTL2832U(com);
    const locked = vi.spyOn(device, 'runLockedI2C');
    const reads = [];
    com.getI2CRegBuffer = async (addr, offset, length) => {
      // Every read happens while the lock is held and the repeater is open.
      const lockAt = com.calls.findLastIndex(c => c[0] === 'lock');
      const unlockAt = com.calls.findLastIndex(c => c[0] === 'unlock');
      expect(lockAt).toBeGreaterThan(unlockAt);
      expect(com.calls.at(-1)).toEqual(['i2c-open']);
      // The RTL2832U's I2C master returns at most 16 bytes a read.
      if (length > 16) throw new Error('I2C read longer than 16 bytes');
      reads.push([addr, offset, length]);
      return new Uint8Array(length).fill(offset).buffer;
    };
    const writes = vi.spyOn(com, 'setI2CReg');
    const bytes = await device.readEeprom();
    expect(locked).toHaveBeenCalledTimes(1);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes).toHaveLength(256);
    expect(reads).toHaveLength(16);
    expect(reads.every(([addr, , length]) => addr === 0xa0 && length <= 16)).toBe(true);
    expect(reads[0]).toEqual([0xa0, 0, 16]);
    expect(reads[15]).toEqual([0xa0, 240, 16]);
    expect(bytes[0]).toBe(0);
    expect(bytes[255]).toBe(240);
    expect(writes).not.toHaveBeenCalled();
    expect(com.calls.at(-1)).toEqual(['unlock']);
  });
});

describe('Radio#setHfUpconverter', () => {
  afterEach(() => vi.restoreAllMocks());

  function fakeDevice() {
    const calls = [];
    const device = {
      calls,
      setSampleRate: async rate => { calls.push(['rate', rate]); },
      getSampleRate: () => 2_048_000,
      setCenterFrequency: async hz => { calls.push(['tune', hz]); return hz; },
      setGain: async () => {},
      setAgcMode: async () => {},
      setFrequencyCorrection: async () => {},
      setDirectSamplingMethod: async () => {},
      enableBiasTee: async () => {},
      setTunerBandwidth: async () => {},
      resetBuffer: async () => {},
      getTuner: () => null,
      setHfUpconverter: async enabled => { calls.push(['hf', enabled]); },
      readSamples: () => new Promise(resolve => setTimeout(() => resolve({
        data: new Uint8Array(64), frequency: 100_000_000, sampleRate: 2_048_000,
      }), 0)),
      close: async () => { calls.push(['close']); },
    };
    return device;
  }

  it('is stored before the stick opens and applied before the first tune', async () => {
    const device = fakeDevice();
    vi.spyOn(RTL2832U, 'open').mockResolvedValue(device);
    const radio = new Radio();
    await expect(radio.setHfUpconverter(false)).resolves.toEqual({ retuned: false, reason: 'notRunning' });
    expect(radio.isHfUpconverterEnabled()).toBe(false);
    await radio.start({ vendorId: 0x0bda, productId: 0x2838 });
    const hfAt = device.calls.findIndex(c => c[0] === 'hf');
    const tuneAt = device.calls.findIndex(c => c[0] === 'tune');
    expect(device.calls[hfAt]).toEqual(['hf', false]);
    expect(hfAt).toBeLessThan(tuneAt);
    // While running it goes straight to the device.
    await radio.setHfUpconverter(true);
    expect(device.calls.at(-1)).toEqual(['hf', true]);
    await radio.stop();
  });

  it('defaults to on', () => {
    expect(new Radio().isHfUpconverterEnabled()).toBe(true);
  });
});

// ---------------------------------------------------------------------------

// The GPIO helpers and the control lock are RtlCom's own, run on top of a
// fake SYS register file whose every read and write takes a macrotask (as a
// USB control transfer does), so two unlocked read-modify-write sequences
// really interleave.

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function yieldingCom(strings) {
  const base = fakeCom(strings);
  const sys = new Map([[0x3001, 0x00], [0x3003, 0x00], [0x3004, 0xff]]);
  const com = {
    ...base,
    sys,
    onSysRead: null,
    controlLock: Promise.resolve(),
    currentRelease: null,
    controlDepth: 0,
    transferQueue: [],
    async getSysReg(addr) {
      this.onSysRead?.(addr);
      await tick();
      return sys.get(addr) ?? 0;
    },
    async setSysReg(addr, value) { await tick(); sys.set(addr, value); },
    onI2CWrite: null,
    async setI2CReg(addr, reg, value) { this.onI2CWrite?.(); await tick(); return base.setI2CReg(addr, reg, value); },
    async getI2CRegBuffer(addr, reg, len) { await tick(); return base.getI2CRegBuffer(addr, reg, len); },
  };
  com.setGpioOutput = RtlCom.prototype.setGpioOutput.bind(com);
  com.setGpioBit = RtlCom.prototype.setGpioBit.bind(com);
  com.beginControlTransfer = RtlCom.prototype.beginControlTransfer.bind(com);
  com.endControlTransfer = RtlCom.prototype.endControlTransfer.bind(com);
  return com;
}

describe('shared GPIO registers and the control lock', () => {
  it('a Bias-T toggle racing a V4 HF retune leaves both GPIO bits right', async () => {
    const com = yieldingCom();
    const device = new RTL2832U(com);
    device.tuner = new R828D(com);
    await device.tuner.open();
    await device.setCenterFrequency(145_500_000); // cable1: GPIO5 output, high
    expect(com.sys.get(0x3001) & 0x20).toBe(0x20);

    // Start the Bias-T switch exactly when the retune begins its GPIO5
    // sequence (its first read of 0x3004), the worst moment.
    let biasTee = null;
    com.onSysRead = addr => {
      if (addr !== 0x3004) return;
      // Disarm first: enableBiasTee reads 0x3004 itself, synchronously.
      com.onSysRead = null;
      biasTee = device.enableBiasTee(true);
    };
    await device.setCenterFrequency(7_100_000); // cable2: GPIO5 low
    await biasTee;

    expect(biasTee).not.toBe(null);
    expect(com.sys.get(0x3001) & 0x21).toBe(0x01); // GPIO0 (Bias-T) high, GPIO5 low
    expect(com.sys.get(0x3003) & 0x21).toBe(0x21); // both outputs enabled
    expect(com.sys.get(0x3004) & 0x21).toBe(0x00);
  });

  it('a mid-tune upconverter flip cannot split the PLL offset from the input', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open();
    const loHz = vi.spyOn(tuner, 'setPll');
    const write = com.setI2CReg.bind(com);
    let flipped = false;
    com.setI2CReg = async (...args) => {
      if (!flipped) { flipped = true; tuner.setUpconverterEnabled(false); }
      return write(...args);
    };
    const actual = await tuner.setFrequency(7_100_000);
    // Decided once at the start: PLL at RF + 28.8 MHz AND the HF input.
    expect(loHz).toHaveBeenLastCalledWith(7_100_000 + 28_800_000 + tuner.getIntermediateFrequency());
    expect(Math.abs(actual - 7_100_000)).toBeLessThan(1000);
    expect(com.calls).toContainEqual(['gpio', 5, 0]);
    expect(lastReg(com, 0x06) & 0x08).toBe(0x08);
  });

  it('setHfUpconverter waits for a tune in flight and then retunes the centre it set', async () => {
    const com = yieldingCom();
    const device = new RTL2832U(com);
    device.tuner = new R828D(com);
    await device.tuner.open();
    await device.setDirectSamplingMethod(DirectSampling.Q);
    // The flip arrives while the tune is already programming the tuner on
    // the HF path; centerFrequency is still 0 at that moment.
    let flip = null;
    com.onI2CWrite = () => {
      com.onI2CWrite = null;
      flip = device.setHfUpconverter(false);
    };
    await device.setCenterFrequency(7_100_000);
    await flip;
    expect(flip).not.toBe(null);
    expect(device.tuner.isUpconverterEnabled()).toBe(false);
    // The retune after the flip moved 7.1 MHz to direct sampling.
    expect(device.directSampling).toBe(DirectSampling.Q);
  });

  it('setHfUpconverter does nothing on a classic R828D or when the value is unchanged', async () => {
    for (const strings of [{ manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' }, undefined]) {
      const com = fakeCom(strings);
      const device = new RTL2832U(com);
      device.tuner = new R828D(com);
      await device.tuner.open();
      await device.setCenterFrequency(145_500_000);
      com.calls.length = 0;
      // Classic: never a retune. V4: already on, so nothing changes.
      await device.setHfUpconverter(true);
      if (strings) await device.setHfUpconverter(false);
      expect(com.calls).toEqual([]);
    }
  });
});

describe('V4 input switching back and forth', () => {
  it('433.92 → 7.1 → 145.5 → 7.1 MHz: 0x05, 0x06 and GPIO5 follow every step', async () => {
    const com = fakeCom();
    const tuner = new R828D(com);
    await tuner.open();
    const gpio5 = () => com.calls.filter(c => c[0] === 'gpio' && c[1] === 5).at(-1)?.[2];
    const steps = [
      [433_920_000, { r05: 0x00, r06: 0x00, gpio: 1 }], // air
      [7_100_000, { r05: 0x20, r06: 0x08, gpio: 0 }], // cable2 + upconverter
      [145_500_000, { r05: 0x60, r06: 0x00, gpio: 1 }], // cable1
      [7_100_000, { r05: 0x20, r06: 0x08, gpio: 0 }], // cable2 again
    ];
    for (const [hz, want] of steps) {
      await tuner.setFrequency(hz);
      expect({ r05: lastReg(com, 0x05) & 0x60, r06: lastReg(com, 0x06) & 0x08, gpio: gpio5() }, `${hz} Hz`).toEqual(want);
    }
  });
});

describe('Radio.start', () => {
  afterEach(() => vi.restoreAllMocks());

  // A device whose writes can be held open, to make a setter land while
  // start() is awaiting the hardware.
  function slowDevice() {
    const gates = {};
    const calls = [];
    let rate = 0;
    const hold = name => (gates[name] ? gates[name].promise : Promise.resolve());
    const device = {
      calls,
      gate(name) {
        let release;
        const promise = new Promise(resolve => { release = resolve; });
        const entered = new Promise(resolve => { gates[name] = { promise, release, enter: resolve }; });
        return { entered, release: () => release() };
      },
      async step(name, value) {
        calls.push([name, value]);
        gates[name]?.enter?.();
        await hold(name);
        delete gates[name];
      },
      setHfUpconverter(v) { return device.step('hf', v); },
      setDirectSamplingMethod(v) { return device.step('ds', v); },
      async setSampleRate(v) { await device.step('rate', v); rate = v; return v; },
      getSampleRate: () => rate,
      async setCenterFrequency(v) { await device.step('tune', v); return v; },
      setGain(v) { return device.step('gain', v); },
      setAgcMode: async () => {},
      setFrequencyCorrection: async () => {},
      enableBiasTee: async () => {},
      setTunerBandwidth: async () => {},
      resetBuffer: async () => {},
      getTuner: () => null,
      readSamples: () => new Promise(resolve => setTimeout(() => resolve({
        data: new Uint8Array(64), frequency: 100_000_000, sampleRate: 2_048_000,
      }), 0)),
      close: async () => {},
    };
    return device;
  }

  for (const [name, change, sent] of [
    ['tune', radio => radio.setFrequency(145_500_000), 145_500_000],
    ['rate', radio => radio.setSampleRate(2_400_000), 2_400_000],
    ['gain', radio => radio.setGain(20), 20],
    ['hf', radio => radio.setHfUpconverter(false), false],
  ]) {
    it(`a ${name} change made while start() awaits that write is still sent`, async () => {
      const device = slowDevice();
      vi.spyOn(RTL2832U, 'open').mockResolvedValue(device);
      const radio = new Radio();
      const gate = device.gate(name);
      const started = radio.start({ vendorId: 0x0bda, productId: 0x2838 });
      await gate.entered;
      await change(radio);
      gate.release();
      await started;
      expect(device.calls.filter(([n]) => n === name).at(-1)).toEqual([name, sent]);
      await radio.stop();
    });
  }

  it('sets the direct-sampling method before the first tune: an R820T connects at 7.1 MHz', async () => {
    const { R820T } = await import('@/sdr/tuner/r820t');
    const com = {
      ...fakeCom({ manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' }),
      adjustForSampleRate: () => {},
      getSamplesQueued: len => new Promise(resolve => setTimeout(() => resolve(new Uint8Array(len)), 0)),
      getSamples: len => new Promise(resolve => setTimeout(() => resolve(new Uint8Array(len)), 0)),
      drainTransferQueue: () => {},
      close: async () => {},
    };
    const device = new RTL2832U(com);
    device.tuner = new R820T(com);
    await device.tuner.open();
    vi.spyOn(RTL2832U, 'open').mockResolvedValue(device);

    // What SdrService does for hfMode 'auto' on a non-V4 stick at 7.1 MHz.
    const radio = new Radio();
    await radio.setFrequency(7_100_000);
    await radio.setDirectSamplingMethod(DirectSampling.Q);
    await expect(radio.start({ vendorId: 0x0bda, productId: 0x2838 })).resolves.toBeUndefined();
    expect(device.directSampling).toBe(DirectSampling.Q);
    expect(device.getCenterFrequency()).toBe(7_100_000);
    await radio.stop();
  });
});

// ---------------------------------------------------------------------------
// Follow-up A3c.

describe('setHfUpconverter', () => {
  function v4(strings) {
    const com = yieldingCom(strings);
    const device = new RTL2832U(com);
    device.tuner = new R828D(com);
    return { com, device };
  }

  it('false then true, both issued while a tune holds the lock, ends true', async () => {
    const { com, device } = v4();
    await device.tuner.open();
    let calls = null;
    com.onI2CWrite = () => {
      com.onI2CWrite = null;
      calls = [device.setHfUpconverter(false), device.setHfUpconverter(true)];
    };
    await device.setCenterFrequency(145_500_000);
    await Promise.all(calls);
    expect(device.isHfUpconverterEnabled()).toBe(true);
    expect(device.tuner.isUpconverterEnabled()).toBe(true);
  });

  it('true then false while a tune holds the lock ends false (latest request wins)', async () => {
    const { com, device } = v4();
    await device.tuner.open();
    await device.setCenterFrequency(145_500_000);
    let calls = null;
    com.onI2CWrite = () => {
      com.onI2CWrite = null;
      calls = [device.setHfUpconverter(false), device.setHfUpconverter(true), device.setHfUpconverter(false)];
    };
    await device.setCenterFrequency(146_000_000);
    await Promise.all(calls);
    expect(device.tuner.isUpconverterEnabled()).toBe(false);
  });

  it('flips but does not retune a centre the new path cannot reach, and says so', async () => {
    const com = fakeCom();
    const device = new RTL2832U(com);
    device.tuner = new R828D(com);
    await device.tuner.open();
    // What SdrService leaves on a V4: direct sampling Off.
    await device.setCenterFrequency(7_100_000);
    com.calls.length = 0;
    await expect(device.setHfUpconverter(false)).resolves.toEqual({ retuned: false, reason: 'outOfRange' });
    expect(device.tuner.isUpconverterEnabled()).toBe(false);
    expect(device.isHfUpconverterEnabled()).toBe(false);
    // Nothing was programmed: no PLL write, no FIFO flush.
    expect(com.calls.some(c => c[0] === 'i2c')).toBe(false);
    // Back on, the same centre is reachable again and is retuned. The input
    // never left cable2 (nothing was programmed meanwhile), so it is not
    // rewritten, and GPIO5 is still the low the first tune left.
    await expect(device.setHfUpconverter(true)).resolves.toEqual({ retuned: true });
    expect(com.calls.some(c => c[0] === 'i2c')).toBe(true);
    expect(com.calls.filter(c => c[0] === 'gpio' && c[1] === 5)).toEqual([]);
  });

  it('reports retuned: true when the centre is reachable on the new path', async () => {
    const com = fakeCom();
    const device = new RTL2832U(com);
    device.tuner = new R828D(com);
    await device.tuner.open();
    await device.setCenterFrequency(145_500_000);
    await expect(device.setHfUpconverter(false)).resolves.toEqual({ retuned: true });
    // Below the floor but with a direct-sampling method set: reachable.
    await device.setHfUpconverter(true);
    await device.setDirectSamplingMethod(DirectSampling.Q);
    await device.setCenterFrequency(7_100_000);
    await expect(device.setHfUpconverter(false)).resolves.toEqual({ retuned: true });
    expect(device.directSampling).toBe(DirectSampling.Q);
  });

  it('nothing tuned yet: the flag flips, nothing to retune', async () => {
    const com = fakeCom();
    const device = new RTL2832U(com);
    device.tuner = new R828D(com);
    await device.tuner.open();
    await expect(device.setHfUpconverter(false)).resolves.toEqual({ retuned: false, reason: 'notTuned' });
    expect(device.tuner.isUpconverterEnabled()).toBe(false);
  });

  it('Radio forwards the device result while running', async () => {
    const device = {
      setSampleRate: async () => {},
      getSampleRate: () => 2_048_000,
      setCenterFrequency: async hz => hz,
      setGain: async () => {},
      setAgcMode: async () => {},
      setFrequencyCorrection: async () => {},
      setDirectSamplingMethod: async () => {},
      enableBiasTee: async () => {},
      setTunerBandwidth: async () => {},
      resetBuffer: async () => {},
      getTuner: () => null,
      setHfUpconverter: async enabled => (enabled ? { retuned: true } : { retuned: false, reason: 'outOfRange' }),
      readSamples: () => new Promise(resolve => setTimeout(() => resolve({
        data: new Uint8Array(64), frequency: 100_000_000, sampleRate: 2_048_000,
      }), 0)),
      close: async () => {},
    };
    vi.spyOn(RTL2832U, 'open').mockResolvedValue(device);
    const radio = new Radio();
    await radio.start({ vendorId: 0x0bda, productId: 0x2838 });
    await expect(radio.setHfUpconverter(false)).resolves.toEqual({ retuned: false, reason: 'outOfRange' });
    await expect(radio.setHfUpconverter(true)).resolves.toEqual({ retuned: true });
    await radio.stop();
    vi.restoreAllMocks();
  });
});
