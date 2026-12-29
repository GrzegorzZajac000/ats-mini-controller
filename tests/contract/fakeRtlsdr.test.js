import { afterEach, describe, expect, it } from 'vitest';
import { installFakeRtlsdr, realR820tEeprom, RTLSDR_SCENARIOS } from '../../e2e/support/fakeRtlsdr.mjs';
import { RTL2832U } from '@/sdr/device/rtl2832u.js';
import { Radio } from '@/sdr/radio/radio.js';
import { FFT } from '@/sdr/dsp/fft.js';
import { blackmanHarris } from '@/sdr/dsp/window-functions.js';
import { IQConverter } from '@/sdr/dsp/converters.js';
import { USB_DEVICE_FILTERS } from '@/sdr/usb/constants.js';
import { VfoChannel } from '@/sdr/vfo/vfo-channel.js';
import { RdsDecoder } from '@/sdr/rds/rdsDecoder.js';

// The SDR Playwright specs drive the app against e2e/support/fakeRtlsdr.mjs.
// A fake that drifts from the hardware makes every browser test pass against
// a stick that does not exist, so this runs the SAME fake through the app's
// real RtlCom, RTL2832U, tuner drivers and Radio, and checks what comes out
// of the IQ stream with the app's own FFT: a carrier at its absolute
// frequency has to land at the offset the programmed registers put it at.

let fake;
let rtl;
let radio;

const RATE = 2_400_000;
const FFT_SIZE = 8192;

function install(scenario, extra = {}) {
  fake = installFakeRtlsdr(window, { ...RTLSDR_SCENARIOS[scenario], ...extra });
  return fake;
}

async function openStick(scenario, extra, options) {
  install(scenario, extra);
  const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
  rtl = await RTL2832U.open(device, options);
  return rtl;
}

/** One FFT frame of the newest samples: bin offsets in Hz and dBFS, DC centred. */
async function spectrum(device, { blocks = 3 } = {}) {
  let data;
  // The first block after a retune can still straddle the FIFO flush.
  for (let i = 0; i < blocks; i++) ({ data } = await device.readSamples(FFT_SIZE));
  return analyse([data], device.getSampleRate());
}

/**
 * The spectrum of one block, or the average (in linear power) of several:
 * bin offsets in Hz and dBFS, DC centred. Averaging steadies the noise, so
 * "at the floor" can be held to a few dB.
 */
function analyse(blocks, rate) {
  const fft = FFT.ofLength(FFT_SIZE);
  fft.setWindow(blackmanHarris);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const db = new Float32Array(FFT_SIZE);
  const power = new Float64Array(FFT_SIZE);
  for (const data of blocks) {
    const { I, Q } = IQConverter.convertOnce(data);
    fft.transform(I, Q, re, im);
    fft.getMagnitudeDb(re, im, db);
    if (blocks.length === 1) break;
    for (let b = 0; b < FFT_SIZE; b++) power[b] += 10 ** (db[b] / 10) / blocks.length;
  }
  if (blocks.length > 1) for (let b = 0; b < FFT_SIZE; b++) db[b] = 10 * Math.log10(power[b]);
  fft.shiftToCenter(db);
  const binHz = rate / FFT_SIZE;
  const binOf = hz => Math.round(hz / binHz) + FFT_SIZE / 2;
  const levelAt = hz => {
    const bin = binOf(hz);
    return Math.max(db[bin - 1], db[bin], db[bin + 1]);
  };
  /** Mean power (dB) of the bins from `fromHz` to `toHz`. */
  const bandDb = (fromHz, toHz) => {
    let sum = 0;
    let count = 0;
    for (let b = binOf(fromHz); b <= binOf(toHz); b++, count++) sum += 10 ** (db[b] / 10);
    return 10 * Math.log10(sum / count);
  };
  /** Offsets (Hz) of the bins from `fromHz` to `toHz` standing more than `overDb` above the floor. */
  const binsOver = (fromHz, toHz, overDb) => {
    const out = [];
    for (let b = binOf(fromHz); b <= binOf(toHz); b++) if (db[b] - floor > overDb) out.push((b - FFT_SIZE / 2) * binHz);
    return out;
  };
  const sorted = [...db].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length / 2)];
  let peak = 0;
  for (let b = 1; b < FFT_SIZE; b++) if (db[b] > db[peak]) peak = b;
  return { levelAt, bandDb, binsOver, floor, peakHz: (peak - FFT_SIZE / 2) * binHz, peakDb: db[peak], binHz };
}

/** The keyed state the fake reports now for the carrier at `hz`. */
const keyedOn = hz => fake.snapshot().carriers.find(c => c.hz === hz).on;

/** `((streamMs + offsetMs) mod period) < onMs`: the keying rule, restated. */
function expectedOn(keying, streamMs) {
  if (!keying) return true;
  const period = keying.onMs + keying.offMs;
  const phase = (((streamMs + (keying.offsetMs ?? 0)) % period) + period) % period;
  return phase < keying.onMs;
}

/**
 * Blocks of FFT_SIZE samples sorted into keyed runs of the carrier at `hz`
 * ([{ on, blocks }], in stream order): a block whose read crossed an edge
 * belongs to neither run and is dropped; each run keeps its first `per`
 * blocks. Reads one transfer at a time (no queue), so the state after a
 * read is the state at the end of that block. Stops at the first on, off,
 * on triple with `per` blocks in each.
 */
async function keyedRuns(device, hz, { per = 6, maxBlocks = 1200 } = {}) {
  const runs = [];
  const triple = () => {
    for (let r = 0; r + 2 < runs.length; r++) {
      const [a, b, c] = runs.slice(r, r + 3);
      if (a.on && !b.on && c.on && [a, b, c].every(run => run.blocks.length >= per)) return [a, b, c];
    }
    return null;
  };
  for (let i = 0; i < maxBlocks && !triple(); i++) {
    const before = keyedOn(hz);
    const { data } = await device.readSamples(FFT_SIZE);
    const after = keyedOn(hz);
    const last = runs.at(-1);
    if (before !== after) {
      // An edge inside this block: whatever follows is a new run.
      if (last) last.closed = true;
      continue;
    }
    if (last && !last.closed && last.on === before) {
      if (last.blocks.length < per) last.blocks.push(data);
    } else {
      runs.push({ on: before, blocks: [data] });
    }
  }
  return triple();
}

afterEach(async () => {
  if (radio) await radio.stop().catch(() => {});
  if (rtl && !rtl.closed) await rtl.close().catch(() => {});
  radio = null;
  rtl = null;
  delete navigator.usb;
  delete window.__fakeRtlsdr;
});

describe('fake RTL-SDR against the real engine', () => {
  it('Blog V4: the R828D is found at 0x74, and 100 MHz shows its carriers at their offsets', async () => {
    await openStick('blogV4');
    expect(rtl.getTuner().constructor.getInfo().name).toBe('R828D');
    expect(rtl.getTuner().isBlogV4).toBe(true);
    const real = await rtl.setSampleRate(RATE);
    expect(Math.abs(real - RATE)).toBeLessThan(5);
    await rtl.setCenterFrequency(100_000_000);
    await rtl.resetBuffer();

    const snap = fake.snapshot();
    expect(snap.sampleRate).toBeGreaterThan(RATE - 5);
    expect(snap.sampleRate).toBeLessThan(RATE + 5);
    expect(Math.abs(snap.centreHz - 100_000_000)).toBeLessThan(100);
    expect(snap.tuner).toMatchObject({ chip: 'r828d', powered: true, input: 'cable1' });
    expect(snap.demod).toMatchObject({ inverted: true, i2cRepeater: false });
    expect(snap.gpio[5]).toEqual({ output: true, value: 1 });
    expect(snap.upconverter).toBe(false);

    const s = await spectrum(rtl);
    expect(Math.abs(s.peakHz - 300_000)).toBeLessThanOrEqual(s.binHz);
    expect(s.levelAt(300_000)).toBeGreaterThan(-24);
    expect(s.levelAt(300_000)).toBeLessThan(-17);
    expect(s.levelAt(-400_000) - s.levelAt(300_000)).toBeGreaterThan(-9);
    expect(s.levelAt(-400_000) - s.levelAt(300_000)).toBeLessThan(-3);
    // Nothing at the mirror image: the spectrum comes out upright.
    expect(s.levelAt(-300_000)).toBeLessThan(s.floor + 15);
    expect(s.levelAt(300_000) - s.floor).toBeGreaterThan(40);
  });

  it('a retune moves the carriers by the tuned distance (absolute Hz on the antenna)', async () => {
    await openStick('blogV4');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(100_100_000);
    await rtl.resetBuffer();
    const s = await spectrum(rtl);
    expect(Math.abs(s.peakHz - 200_000)).toBeLessThanOrEqual(s.binHz);
    expect(s.levelAt(-500_000) - s.floor).toBeGreaterThan(30);
  });

  it('Blog V4 HF: 7.1 MHz goes through cable2 with the upconverter on (GPIO5 low), carriers at RF offsets', async () => {
    await openStick('blogV4');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(7_100_000);
    await rtl.resetBuffer();

    const snap = fake.snapshot();
    expect(snap.gpio[5]).toEqual({ output: true, value: 0 });
    expect(snap.tuner.input).toBe('cable2');
    expect(snap.hfPath).toBe(true);
    expect(snap.upconverter).toBe(true);
    expect(Math.abs(snap.tuner.loHz - (7_100_000 + 28_800_000 + 3_570_000))).toBeLessThan(100);
    expect(Math.abs(snap.centreHz - 7_100_000)).toBeLessThan(100);

    const s = await spectrum(rtl);
    expect(Math.abs(s.peakHz - -26_000)).toBeLessThanOrEqual(s.binHz);
    expect(s.levelAt(100_000) - s.floor).toBeGreaterThan(30);

    // Back on VHF the upconverter goes off and cable1 is selected again.
    await rtl.setCenterFrequency(145_500_000);
    expect(fake.snapshot()).toMatchObject({ hfPath: false, upconverter: false, gpio: { 5: { output: true, value: 1 } } });
    expect(fake.snapshot().tuner.input).toBe('cable1');
  });

  it('Blog V4 HF tuned as RF + 28.8 MHz by the caller lands on cable1 and hears no HF', async () => {
    // What the R828D driver does with a frequency that is already
    // translated: it is VHF to the tuner, so the HF antenna path stays off.
    await openStick('blogV4');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(7_100_000 + 28_800_000);
    await rtl.resetBuffer();
    expect(fake.snapshot()).toMatchObject({ hfPath: false, upconverter: false });
    expect(fake.snapshot().tuner.input).toBe('cable1');
    const s = await spectrum(rtl);
    expect(s.peakDb - s.floor).toBeLessThan(15);
  });

  it('reads the 256-byte EEPROM at 0xA0 with the USB descriptor strings, and never writes it', async () => {
    await openStick('blogV4');
    const bytes = await rtl.readEeprom();
    expect(bytes).toHaveLength(256);
    expect([...bytes]).toEqual(fake.eeprom());
    const strings = [];
    let at = 9;
    for (let i = 0; i < 3; i++) {
      const len = bytes[at];
      expect(bytes[at + 1]).toBe(0x03);
      let s = '';
      for (let o = 2; o < len; o += 2) s += String.fromCharCode(bytes[at + o] | (bytes[at + o + 1] << 8));
      strings.push(s);
      at += len;
    }
    expect(strings).toEqual(['RTLSDRBlog', 'Blog V4', '00000001']);
    const c = fake.counters().control;
    // Chunks within the RTL2832U's 16-byte I2C read limit, each after a
    // pointer write; a data write would stall.
    expect(c.i2cTooLong).toBe(0);
    expect(c.eepromRead).toBeGreaterThanOrEqual(16);
    expect(c.eepromWrite).toBe(c.eepromRead);
    expect(c.i2cNack).toBe(1); // the R820T probe at 0x34 on a stick that has none
  });

  it('r820t carries the EEPROM dumped from a real RTL2838UHIDIR, readable in 16-byte I2C reads', async () => {
    await openStick('r820t');
    expect(fake.eeprom()).toEqual(realR820tEeprom());
    const bytes = new Uint8Array(256);
    for (let offset = 0; offset < 256; offset += 16) {
      bytes.set(await rtl.com.getI2CRegBuffer(0xa0, offset, 16), offset);
    }
    expect([...bytes]).toEqual(realR820tEeprom());
    const strings = [];
    let at = 9;
    for (let i = 0; i < 3; i++) {
      let s = '';
      for (let o = 2; o < bytes[at]; o += 2) s += String.fromCharCode(bytes[at + o] | (bytes[at + o + 1] << 8));
      strings.push(s);
      at += bytes[at];
    }
    expect(strings).toEqual(['Realtek', 'RTL2838UHIDIR', '00000001']);
  });

  it('an I2C read longer than 16 bytes stalls (measured on a real RTL2832U), and the engine never sends one', async () => {
    await openStick('blogV4');
    // The engine refuses before the wire (or the stick stalls it): either way a RadioError.
    await expect(rtl.com.getI2CRegBuffer(0xa0, 0x00, 32)).rejects.toMatchObject({ name: expect.stringMatching(/^RadioError\./) });
    expect(fake.counters().control.i2cTooLong).toBe(0);
    const raw = await fake.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request: 0, value: 0xa0, index: 0x600 }, 17);
    expect(raw.status).toBe('stall');
    expect(fake.counters().control.i2cTooLong).toBe(1);
    // A control stall clears with the next request: 16 bytes still read.
    expect([...await rtl.com.getI2CRegBuffer(0xa0, 0x00, 16)]).toEqual(fake.eeprom().slice(0, 16));
  });

  it('a bulk read that is not whole 512-byte packets fails and halts the endpoint until clearHalt', async () => {
    await openStick('blogV4');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(100_000_000);
    await rtl.resetBuffer();
    rtl.setUseQueuedTransfers(false);
    const device = fake.device;
    const halt = async () => {
      await expect(device.transferIn(1, 1000)).rejects.toMatchObject({ name: 'NetworkError', message: 'A transfer error has occurred.' });
      expect(fake.snapshot().bulkHalted).toBe(true);
    };

    // The browser's view: a transfer error, then 'stall' on every read
    // until the halt is cleared.
    await halt();
    expect(await device.transferIn(1, 16_384)).toMatchObject({ status: 'stall' });
    expect(await device.transferIn(1, 16_384)).toMatchObject({ status: 'stall' });
    await device.clearHalt('in', 1);
    const ok = await device.transferIn(1, 16_384);
    expect(ok.status).toBe('ok');
    expect(ok.data.byteLength).toBe(16_384);

    // The engine never asks for a partial packet: an odd sample count is
    // read as whole packets.
    const odd = await rtl.readSamples(500);
    expect(odd.data).toHaveLength(1000);
    expect(fake.counters().bulk.transferErrors).toBe(1);

    // Its recovery paths clear a halt: a single read (clearHalt, FIFO
    // reset, one retry), a queued read (silence for that block, then a
    // working pipe), and recoverStream.
    await halt();
    expect((await rtl.readSamples(8192)).data).toHaveLength(16_384);
    expect(fake.snapshot().bulkHalted).toBe(false);

    rtl.setUseQueuedTransfers(true);
    await halt();
    const silence = await rtl.readSamples(8192);
    expect(silence.data.every(b => b === 0x80)).toBe(true);
    expect(fake.snapshot().bulkHalted).toBe(false);
    const s = await spectrum(rtl);
    expect(Math.abs(s.peakHz - 300_000)).toBeLessThanOrEqual(s.binHz);

    rtl.setUseQueuedTransfers(false);
    await halt();
    await rtl.recoverStream();
    expect(fake.snapshot().bulkHalted).toBe(false);
    expect(fake.counters().bulk.transferErrors).toBe(4);
  });

  it('generic R820T: found at 0x34, 145.5 MHz shows the +300 kHz carrier', async () => {
    await openStick('r820t');
    expect(rtl.getTuner().constructor.getInfo().name).toBe('R820T');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(145_500_000);
    await rtl.resetBuffer();
    expect(fake.snapshot().tuner).toMatchObject({ chip: 'r820t', input: 'air' });
    const s = await spectrum(rtl);
    expect(Math.abs(s.peakHz - 300_000)).toBeLessThanOrEqual(s.binHz);
    expect(s.levelAt(-300_000) - s.floor).toBeGreaterThan(30);
  });

  it('Blog V4L: the R820T driver answers at 0x34 behind the V4L strings (no V4 front end), 145.5 MHz on air', async () => {
    await openStick('blogV4L');
    expect(rtl.getTuner().constructor.getInfo().name).toBe('R820T');
    expect(rtl.getTuner().isBlogV4).toBeFalsy();
    const device = (await navigator.usb.getDevices())[0];
    expect({ manufacturerName: device.manufacturerName, productName: device.productName }).toEqual({ manufacturerName: 'RTLSDRBlog', productName: 'Blog V4L' });
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(145_500_000);
    await rtl.resetBuffer();
    expect(fake.snapshot().tuner).toMatchObject({ chip: 'r820t', input: 'air' });
  });

  it('R820T direct sampling (Q branch): 7.1 MHz with the tuner in standby', async () => {
    await openStick('r820t');
    await rtl.setSampleRate(RATE);
    await rtl.setDirectSamplingMethod(2); // DirectSampling.Q
    await rtl.setCenterFrequency(7_100_000);
    await rtl.resetBuffer();
    const snap = fake.snapshot();
    expect(snap.mode).toBe('direct-q');
    expect(snap.tuner.powered).toBe(false);
    expect(Math.abs(snap.centreHz - 7_100_000)).toBeLessThan(100);
    const s = await spectrum(rtl);
    expect(Math.abs(s.peakHz - -26_000)).toBeLessThanOrEqual(s.binHz);
  });

  it('gain and bias-T land in the tuner and GPIO registers', async () => {
    await openStick('blogV4');
    expect(fake.snapshot().tuner.lnaAuto).toBe(true);
    await rtl.setGain(30);
    expect(fake.snapshot().tuner).toMatchObject({ lnaAuto: false, mixerAuto: false, lna: 8, mixer: 8 });
    await rtl.enableBiasTee(true);
    expect(fake.snapshot()).toMatchObject({ biasTee: true, gpio: { 0: { output: true, value: 1 } } });
    await rtl.enableBiasTee(false);
    expect(fake.snapshot().biasTee).toBe(false);
  });

  it('carriers are phase-continuous across transfers', async () => {
    await openStick('blogV4', { carriers: [{ hz: 100_250_000, dbfs: -6 }], noiseLsb: 0 });
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(100_000_000);
    await rtl.resetBuffer();
    await rtl.readSamples(4096);
    const a = IQConverter.convertOnce((await rtl.readSamples(4096)).data);
    const b = IQConverter.convertOnce((await rtl.readSamples(4096)).data);
    const I = [...a.I, ...b.I];
    const Q = [...a.Q, ...b.Q];
    const step = k => Math.atan2(Q[k + 1] * I[k] - I[k + 1] * Q[k], I[k + 1] * I[k] + Q[k + 1] * Q[k]);
    const expected = (2 * Math.PI * 250_000) / rtl.getSampleRate();
    const boundary = a.I.length - 1;
    expect(Math.abs(step(boundary) - expected)).toBeLessThan(0.05);
    expect(Math.abs(step(100) - expected)).toBeLessThan(0.05);
  });

  it('paces the stream in real time, and a slow bus delivers below the rate', async () => {
    const seconds = async () => {
      const start = performance.now();
      for (let i = 0; i < 10; i++) await rtl.readSamples(24_576); // 10 x 10.24 ms at 2.4 MS/s, whole 512-byte packets
      return (performance.now() - start) / 1000;
    };
    await openStick('blogV4');
    await rtl.setSampleRate(RATE);
    await rtl.resetBuffer();
    rtl.setUseQueuedTransfers(false);
    const fast = await seconds();
    expect(fast).toBeGreaterThan(0.08);
    expect(fast).toBeLessThan(0.3);
    await rtl.close();

    await openStick('slowUsb');
    await rtl.setSampleRate(RATE);
    await rtl.resetBuffer();
    rtl.setUseQueuedTransfers(false);
    expect(await seconds()).toBeGreaterThan(0.18);
  });

  it('the tuner answers only through the I2C repeater', async () => {
    await openStick('blogV4');
    await expect(rtl.com.getI2CReg(0x74, 0x00)).rejects.toMatchObject({ type: 'UsbTransferError' });
    await rtl.com.openI2C();
    await expect(rtl.com.getI2CReg(0x74, 0x00)).resolves.toBe(0x69);
    await rtl.com.closeI2C();
  });

  it('unknown tuner: refused, or opened in basic mode with a sample flow', async () => {
    install('unknownTuner');
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    await expect(RTL2832U.open(device)).rejects.toMatchObject({ type: 'UnsupportedDevice' });
    expect(device.opened).toBe(false);
    rtl = await RTL2832U.open(device, { allowNoTuner: true });
    expect(rtl.getTuner()).toBeNull();
    await rtl.setSampleRate(RATE);
    await rtl.resetBuffer();
    const { data } = await rtl.readSamples(4096);
    expect(data).toHaveLength(8192);
  });

  it('picker cancel, open failure and the gesture rule surface as the browser raises them', async () => {
    install('pickerCancel');
    await expect(navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS })).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(RTL2832U.requestDevice()).rejects.toMatchObject({ type: 'NoDeviceSelected' });

    install('openFail');
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    await expect(RTL2832U.open(device)).rejects.toMatchObject({ type: 'UsbTransferError' });

    install('blogV4');
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true });
    try {
      await expect(navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS })).rejects.toMatchObject({ name: 'SecurityError' });
    } finally {
      delete navigator.userActivation;
    }
    expect(await navigator.usb.getDevices()).toEqual([]);
  });

  it('lost: the stick disappears mid-stream, transfers reject and the disconnect event fires', async () => {
    await openStick('lost', { lostAfterMs: 150 });
    const events = [];
    navigator.usb.addEventListener('disconnect', event => events.push(event.device));
    await rtl.setSampleRate(RATE);
    await rtl.resetBuffer();
    let error = null;
    for (let i = 0; i < 100 && !error; i++) {
      try {
        await rtl.readSamples(16_384);
      } catch (e) {
        error = e;
      }
    }
    // The browser's NotFoundError, as is or wrapped in a RadioError.
    expect(error.cause?.name ?? error.name).toBe('NotFoundError');
    expect(events).toHaveLength(1);
    expect(await navigator.usb.getDevices()).toEqual([]);
    expect(fake.snapshot().plugged).toBe(false);
    fake.plugIn();
    expect(await navigator.usb.getDevices()).toHaveLength(1);
  });

  it('lost unplugs once: a stick plugged back in stays, until set({ lostAfterMs }) arms it again', async () => {
    const readUntilGone = async () => {
      for (let i = 0; i < 100; i++) {
        try {
          await rtl.readSamples(16_384);
        } catch {
          return true;
        }
      }
      return false;
    };
    await openStick('lost', { lostAfterMs: 150 });
    await rtl.setSampleRate(RATE);
    await rtl.resetBuffer();
    expect(await readUntilGone()).toBe(true);
    fake.plugIn();
    const [again] = await navigator.usb.getDevices();
    rtl = await RTL2832U.open(again);
    await rtl.setSampleRate(RATE);
    await rtl.resetBuffer();
    // Well past 150 ms of stream (100 × 6.8 ms): still plugged.
    for (let i = 0; i < 100; i++) await rtl.readSamples(8192);
    expect(fake.snapshot().plugged).toBe(true);
    fake.set({ lostAfterMs: 50 });
    expect(await readUntilGone()).toBe(true);
    expect(fake.snapshot().plugged).toBe(false);
  }, 20_000);

  it('rds: the FM station joins the default antenna, and its RDS decodes through Radio, a WFM VFO and the decoder', async () => {
    const defaults = installFakeRtlsdr({ navigator: {} }).config.carriers.map(c => c.hz);
    install('rds');
    expect(fake.config.carriers.map(c => c.hz)).toEqual([...defaults, 98_800_000]);
    const rate = 1_024_000;
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    // Centred 300 kHz above the station: off DC, where the app's DC remover sits.
    radio = new Radio({ sampleRate: rate, frequency: 98_800_000 + 300_000, fftSize: 2048 });
    radio.setSpectrumEnabled(false);
    const channel = new VfoChannel({ sampleRate: rate, offsetHz: -300_000, mode: 'wfm', bandwidth: 200_000 });
    let samples = 0;
    const decoder = new RdsDecoder({ now: () => (samples / rate) * 1000 });
    const decoded = new Promise(resolve => {
      radio.addEventListener('radio', event => {
        if (event.detail.type !== 'samples' || samples > rate * 3) return;
        channel.process(event.detail.I, event.detail.Q);
        const composite = channel.getComposite();
        decoder.process(composite.samples, composite.rate);
        samples += event.detail.I.length;
        const snapshot = decoder.snapshot();
        if (snapshot?.ps === 'RADIO 98' || samples > rate * 3) resolve({ snapshot, seconds: samples / rate });
      });
    });
    await radio.start(device);
    const { snapshot, seconds } = await decoded;
    expect(snapshot).toMatchObject({ pi: '3201', ps: 'RADIO 98', ptyCode: 10 });
    expect(seconds).toBeLessThanOrEqual(3);
    expect(fake.counters().bulk.transferErrors).toBe(0);
  }, 30_000);

  it('rds: the station is a wideband FM carrier where the registers put it, not a bare tone', async () => {
    await openStick('rds');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(99_000_000);
    await rtl.resetBuffer();
    const s = await spectrum(rtl, { blocks: 4 });
    // 98.8 MHz is 200 kHz below the centre. The 19 kHz pilot frequency-
    // modulates it (6 kHz of deviation, index 0.32), so lines stand 19 kHz
    // either side of the carrier, about 16 dB under it: a bare tone has none.
    const carrier = s.levelAt(-200_000);
    expect(carrier - s.floor).toBeGreaterThan(30);
    for (const side of [-19_000, 19_000]) {
      expect(s.levelAt(-200_000 + side) - s.floor).toBeGreaterThan(15);
      expect(carrier - s.levelAt(-200_000 + side)).toBeGreaterThan(8);
      expect(carrier - s.levelAt(-200_000 + side)).toBeLessThan(24);
    }
    // Upright, not mirrored: nothing at +200 kHz.
    expect(s.levelAt(200_000) - s.floor).toBeLessThan(10);
  });

  it('scanner: its own antenna (the default one replaced), each carrier with its keyed state, on a clock that stands while nothing streams', async () => {
    install('scanner');
    expect(fake.config.carriers.map(c => c.hz)).toEqual([144_800_000, 145_625_000, 145_350_000, 147_000_000, 99_600_000]);
    expect(fake.config.carriers.find(c => c.hz === 145_625_000)).toMatchObject({
      dbfs: -28,
      fm: { deviationHz: 3_000, toneHz: 1_000 },
      keying: { onMs: 2_000, offMs: 4_000 },
    });
    // Stream time 0: 145.350 is keyed 1 s in 6 from 3 s on, the others are up.
    expect(fake.snapshot().streamMs).toBe(0);
    expect(fake.snapshot().carriers).toEqual([
      { hz: 144_800_000, dbfs: -30, on: true },
      { hz: 145_625_000, dbfs: -28, on: true },
      { hz: 145_350_000, dbfs: -32, on: false },
      { hz: 147_000_000, dbfs: -26, on: true },
      { hz: 99_600_000, dbfs: -26, on: true },
    ]);

    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    rtl = await RTL2832U.open(device);
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(145_000_000);
    // The FIFO is held until resetBuffer: wall time passes, stream time does not.
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(fake.snapshot().streamMs).toBe(0);
    await rtl.resetBuffer();
    rtl.setUseQueuedTransfers(false);

    const rate = () => fake.snapshot().sampleRate;
    const streamedMs = () => {
      const { bulk } = fake.counters();
      return ((bulk.bytes / 2 + bulk.overrunSamples) / rate()) * 1000;
    };
    const expectStates = () => {
      const { streamMs, carriers } = fake.snapshot();
      carriers.forEach((c, k) => expect(c.on, `${c.hz} at ${streamMs} ms`).toBe(expectedOn(fake.config.carriers[k].keying, streamMs)));
    };
    for (let i = 0; i < 10; i++) await rtl.readSamples(FFT_SIZE);
    // Every sample generated or skipped, at the rate it ran.
    expect(Math.abs(fake.snapshot().streamMs - streamedMs())).toBeLessThan(0.05);
    expectStates();
    // A host that stops collecting: the stick's FIFO overruns, and the
    // skipped samples move the keying on as a transmitter's clock would.
    const before = fake.snapshot().streamMs;
    await new Promise(resolve => setTimeout(resolve, 250));
    await rtl.readSamples(FFT_SIZE);
    expect(fake.snapshot().streamMs - before).toBeGreaterThan(245);
    expect(Math.abs(fake.snapshot().streamMs - streamedMs())).toBeLessThan(0.05);
    expectStates();
    expect(fake.counters().bulk.transferErrors).toBe(0);
  });

  it('scanner: with no sample rate programmed nothing streams and the stream clock stays at 0, finite', async () => {
    await openStick('scanner');
    // The resampler ratio (demod page 1, 0x9f-0xa2) written as zero: no rate.
    const zero = await fake.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request: 0, value: (0x9f << 8) | 0x20, index: 0x11 }, new Uint8Array(4));
    expect(zero.status).toBe('ok');
    await rtl.resetBuffer();
    expect(fake.snapshot()).toMatchObject({ sampleRate: 0, streaming: false });
    const read = fake.device.transferIn(1, 16_384);
    const outcome = await Promise.race([read.then(() => 'delivered'), new Promise(resolve => setTimeout(() => resolve('waiting'), 150))]);
    expect(outcome).toBe('waiting');
    expect(fake.snapshot().streamMs).toBe(0);
    expect(fake.snapshot().carriers.map(c => c.on)).toEqual([true, true, false, true, true]);
    // A rate programmed later serves the transfer that waited, on a finite clock.
    await rtl.setSampleRate(RATE);
    expect((await read).status).toBe('ok');
    expect(Number.isFinite(fake.snapshot().streamMs)).toBe(true);
    expect(fake.snapshot().streamMs).toBeGreaterThan(0);
  });

  it('scanner at 145.0 MHz: 144.800 is up in every frame, the keyed 145.625 is up while on and at the floor while off', async () => {
    await openStick('scanner');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(145_000_000);
    await rtl.resetBuffer();
    rtl.setUseQueuedTransfers(false);
    // 300 ms on, 300 ms off: both sides of two edges in under a second of stream.
    fake.set({
      carriers: fake.config.carriers.map(c => (c.hz === 145_625_000 ? { ...c, keying: { onMs: 300, offMs: 300 } } : c)),
    });
    const runs = await keyedRuns(rtl, 145_625_000);
    expect(runs, 'no on, off, on runs of 145.625 MHz within the read budget').not.toBeNull();
    const rate = rtl.getSampleRate();
    const near = s => s.bandDb(625_000 - 5_000, 625_000 + 5_000) - s.floor;

    for (const run of runs) {
      for (const data of run.blocks) {
        const frame = analyse([data], rate);
        expect(frame.levelAt(-200_000) - frame.floor, '144.800 MHz').toBeGreaterThan(30);
        if (run.on) expect(frame.levelAt(625_000) - frame.floor, '145.625 MHz keyed on').toBeGreaterThan(20);
      }
    }
    const [on, off, again] = runs.map(run => analyse(run.blocks, rate));
    expect(near(on)).toBeGreaterThan(20);
    expect(near(again)).toBeGreaterThan(20);
    // Hard keying: nothing of the transmitter is left while it is off.
    expect(near(off)).toBeLessThanOrEqual(3);
    expect(off.levelAt(-200_000) - off.floor).toBeGreaterThan(30);
    expect(fake.counters().bulk.transferErrors).toBe(0);
  });

  it('scanner: the NFM tone carrier is a line spectrum 1 kHz apart out to about ±5 kHz (β = 3), not one bin', async () => {
    await openStick('scanner');
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(145_000_000);
    await rtl.resetBuffer();
    rtl.setUseQueuedTransfers(false);
    // Keyed on for the first 2 s of stream.
    const blocks = [];
    for (let i = 0; i < 8; i++) blocks.push((await rtl.readSamples(FFT_SIZE)).data);
    expect(keyedOn(145_625_000)).toBe(true);
    const s = analyse(blocks.slice(2), rtl.getSampleRate());

    // Carson: 2 × (3 + 1) kHz; J4(3) is 17.6 dB under the carrier and J5(3) 27 dB.
    const lines = s.binsOver(625_000 - 8_000, 625_000 + 8_000, 20);
    expect(lines.length).toBeGreaterThanOrEqual(7);
    const span = lines.at(-1) - lines[0];
    expect(span).toBeGreaterThanOrEqual(8_000);
    expect(span).toBeLessThanOrEqual(12_000);
    for (let n = -3; n <= 3; n++) expect(s.levelAt(625_000 + n * 1_000) - s.floor, `line ${n} kHz`).toBeGreaterThan(20);
    // The steady 144.800 is one tone: the same measure finds a single main lobe.
    const tone = s.binsOver(-200_000 - 8_000, -200_000 + 8_000, 20);
    expect(tone.at(-1) - tone[0]).toBeLessThan(3_000);
  });

  it('stations: the default antenna plus two AM carriers, and 6.070 MHz shows at its RF offset through the V4 upconverter', async () => {
    const defaults = installFakeRtlsdr({ navigator: {} }).config.carriers;
    install('stations');
    expect(fake.config.carriers).toEqual([...defaults, { hz: 6_070_000, dbfs: -30 }, { hz: 9_420_000, dbfs: -34 }]);
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    rtl = await RTL2832U.open(device);
    await rtl.setSampleRate(RATE);
    await rtl.setCenterFrequency(7_100_000);
    await rtl.resetBuffer();
    expect(fake.snapshot()).toMatchObject({ hfPath: true, upconverter: true });
    expect(fake.snapshot().visibleCarriers.map(c => c.hz)).toContain(6_070_000);
    // 9.420 MHz is 2.3 MHz up: outside a 2.4 MS/s capture.
    expect(fake.snapshot().visibleCarriers.map(c => c.hz)).not.toContain(9_420_000);
    const s = await spectrum(rtl, { blocks: 4 });
    expect(s.levelAt(6_070_000 - 7_100_000) - s.floor).toBeGreaterThan(30);
    expect(s.levelAt(6_070_000 - 7_100_000)).toBeGreaterThan(-36);
    expect(s.levelAt(6_070_000 - 7_100_000)).toBeLessThan(-27);
    // Upright: nothing at the mirror image.
    expect(s.levelAt(7_100_000 - 6_070_000) - s.floor).toBeLessThan(10);
  });

  it('through Radio: start, a spectrum frame with the carrier, stop releases the stick', async () => {
    install('blogV4');
    const device = await navigator.usb.requestDevice({ filters: USB_DEVICE_FILTERS });
    radio = new Radio({ sampleRate: RATE, frequency: 145_500_000, fftSize: 2048 });
    const frame = new Promise(resolve => {
      radio.addEventListener('radio', event => {
        if (event.detail.type === 'spectrum') resolve(event.detail.data);
      });
    });
    await radio.start(device);
    const data = await frame;
    let peak = 0;
    for (let b = 0; b < data.magnitudes.length; b++) if (data.magnitudes[b] > data.magnitudes[peak]) peak = b;
    expect(Math.abs(data.frequencies[peak] - 145_800_000)).toBeLessThanOrEqual(RATE / 2048);
    expect(fake.counters().bulk.transfers).toBeGreaterThan(0);
    // A whole session within the stick's limits: no partial packet, no long I2C read.
    expect(fake.counters().bulk.transferErrors).toBe(0);
    expect(fake.counters().control.i2cTooLong).toBe(0);
    await radio.stop();
    expect(fake.snapshot()).toMatchObject({ opened: false, claimed: [] });
  });
});
