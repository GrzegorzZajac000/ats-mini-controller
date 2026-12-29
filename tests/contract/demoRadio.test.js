import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemoRadio, SCREEN } from '@/demo/demoRadio';
import { demoSignal } from '@/demo/demoSignal';
import { installFakeRadio } from '../../e2e/support/fakeRadio.mjs';

// Two models of the same firmware: e2e/support/fakeRadio.mjs (pinned to the
// real protocol by fakeRadio.test.js) and the simulator people see in the
// demo. The same bytes go to both, and what comes back must match, except the
// signal, which each invents.

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MEMORY = [
  { slot: 1, band: 'VHF', hz: 100600000, mode: 'FM', name: 'One' },
  { slot: 7, band: '31M', hz: 9500000, mode: 'AM' },
];

async function pair() {
  let fakeOut = '';
  const fake = installFakeRadio(window, { version: 250, frameMs: 500, memory: MEMORY, voltage: 4.02 });
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate: 115200 });
  const reader = port.readable.getReader();
  (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      fakeOut += decoder.decode(value);
    }
  })().catch(() => {});
  const writer = port.writable.getWriter();

  let demoOut = '';
  const demo = createDemoRadio({ send: bytes => { demoOut += decoder.decode(bytes); }, memory: MEMORY });
  demo.start();
  return {
    fake, demo,
    // The fake starts on 103.90; the demo on 100.60: put both on one frequency.
    async send(text) {
      await writer.write(encoder.encode(text));
      demo.receive(encoder.encode(text));
      await vi.advanceTimersByTimeAsync(1100);
    },
    take() {
      const out = [fakeOut, demoOut];
      fakeOut = ''; demoOut = '';
      return out;
    },
  };
}

// Status frames without RSSI, SNR and the sequence number; every other line as it is.
const lines = text => text.split('\r\n').filter(Boolean);
const frame = text => lines(text).filter(l => /^\d+,/.test(l)).map(l => {
  const f = l.split(',');
  return [...f.slice(0, 10), ...f.slice(12, 14)].join(',');
}).at(-1);
const replies = text => lines(text).filter(l => !/^\d+,/.test(l));

let radios;
beforeEach(async () => {
  vi.useFakeTimers();
  radios = await pair();
  await radios.send('F100600000\r');
  radios.take();
});
afterEach(() => {
  radios.demo.stop();
  vi.useRealTimers();
  delete navigator.serial;
  delete navigator.bluetooth;
});

async function same(text) {
  await radios.send(text);
  const [fake, demo] = radios.take();
  expect(frame(demo), `frame after ${JSON.stringify(text)}`).toBe(frame(fake));
  expect(replies(demo), `reply to ${JSON.stringify(text)}`).toEqual(replies(fake));
  return { frame: frame(demo), replies: replies(demo) };
}

describe('the demo radio answers like the firmware', () => {
  it('every band, up and down, with a turn each way', async () => {
    const seen = new Set();
    for (let i = 0; i < 28; i++) {
      const { frame: f } = await same('BRRrSR');
      seen.add(f.split(',')[4]);
    }
    expect(seen.size).toBe(27); // '15M' is there twice
    for (let i = 0; i < 5; i++) await same('bRr');
  });

  it('steps, bandwidths, AGC, volume, calibration and modes', async () => {
    for (const text of ['S', 'RRR', 'ss', 'r', 'W', 'ww', 'A', 'aa', 'VVV', 'vvvvv', 'Ii', 'I', 'M']) await same(text);
    // 31M, AM: through the modes and back, turning in each.
    for (const text of ['BBBBBBBBB', 'M', 'RRR', 'M', 'rr', 'S', 'R', 'm', 'mm', 'W', 'AAA', 'aaaa']) await same(text);
  });

  it('band edges wrap', async () => {
    await same('F108000000\r');
    await same('R');
    await same('r');
    await same('F64000000\r');
    await same('r');
  });

  it('F: in range, out of range, malformed; SSB keeps the Hz', async () => {
    for (const text of ['F94200000\r', 'F9580000\r', 'F\r', 'Fabc\r', 'F0\r']) await same(text);
    await same('b'); // CB
    await same('b'); // 10M, USB
    const { frame: f } = await same('F28513123\r');
    const [, khz, bfo] = f.split(',').map(Number);
    expect(khz * 1000 + bfo).toBe(28513123);
    await same('RRr');
  });

  it('memory: dump, write, names kept and cleared, every refusal', async () => {
    expect((await same('$')).replies).toEqual(['#01,VHF,100600000,FM,One', '#07,31M,9500000,AM']);
    for (const text of [
      '#05,31M,9580000,AM,A,B c\r', '#05,31M,9580000,AM\r', '#05,31M,9580000,AM,\r', '#01,VHF,0,FM\r', '#01,VHF,94200000,FM\r',
      '#00,31M,9580000,AM\r', '#100,31M,9580000,AM\r', '#05,31M\r', '#05,XX,9580000,AM\r', '#05,31M,9580000,CW\r',
      '#05,31M,100600000,AM\r', '#05,31M,9580000,AM,0123456789\r', '#05,31M,x,AM\r',
    ]) await same(text);
    await same('$');
  });

  it('t stops and starts the status stream', async () => {
    await radios.send('t');
    radios.take();
    await radios.send('');
    expect(radios.take().map(frame)).toEqual([undefined, undefined]);
    await same('t');
  });
});

describe('the demo screenshot', () => {
  it('is a complete RGB565 BMP; input waits until it is out; the log stays off', async () => {
    const chunks = [];
    const pixels = new Uint16Array(SCREEN.width * SCREEN.height);
    pixels[0] = 0xf800; // top left
    const demo = createDemoRadio({ send: b => chunks.push(b), drawScreen: () => pixels });
    demo.start();
    demo.receive(encoder.encode('t')); // no frame before the image
    chunks.length = 0;
    demo.receive(encoder.encode('cV'));
    expect(demo.snapshot().volume).toBe(35);
    await vi.advanceTimersByTimeAsync(1000);
    expect(demo.snapshot()).toMatchObject({ volume: 36, logOn: false });
    const bytes = new Uint8Array(chunks.flatMap(c => [...c]));
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(bytes[0], bytes[1])).toBe('BM');
    expect(view.getUint32(2, true)).toBe(bytes.length);
    // Rows are stored bottom-up: the top row is the last one.
    expect(view.getUint16(bytes.length - SCREEN.width * 2, true)).toBe(0xf800);
    demo.stop();
  });
});

describe('the invented signals', () => {
  const heard = (from, to, step, group) => {
    let n = 0;
    for (let hz = from; hz <= to; hz += step) if (demoSignal(hz, group, 0).snr > 0) n++;
    return n / ((to - from) / step + 1);
  };
  it('leave both stations and gaps on every band a scan covers', () => {
    for (const share of [heard(88e6, 108e6, 1e5, 'FM'), heard(531000, 1701000, 9000, 'AM'), heard(9.4e6, 9.9e6, 5000, 'AM'), heard(5.9e6, 6.2e6, 5000, 'AM')]) {
      expect(share).toBeGreaterThan(0.03);
      expect(share).toBeLessThan(0.6);
    }
  });
  it('fade within the range the meters show, and are repeatable', () => {
    for (let s = 0; s < 120; s++) {
      const { rssi, snr } = demoSignal(9580000, 'AM', s);
      expect(rssi).toBeGreaterThan(20);
      expect(rssi).toBeLessThan(64);
      expect(snr).toBeGreaterThan(0);
      expect(demoSignal(9580000, 'AM', s)).toEqual({ rssi, snr });
    }
  });
});
