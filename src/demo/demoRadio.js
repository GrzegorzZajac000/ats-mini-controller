// The simulated ATS Mini behind "Try it without a radio": official firmware
// 2.50 as far as this app talks to it (status frames, single-character
// commands, F, #, $, c). It speaks the wire format, so the real transport
// decoder, tuning engine, memory code and scanner run on it unchanged.
//
// e2e/support/fakeRadio.mjs is a second model of the same firmware, for tests;
// it ships into a page as text and cannot be imported.
// tests/contract/demoRadio.test.js sends both the same commands and compares
// what comes back.
import { demoSignal } from './demoSignal.js';

export const DEMO_FIRMWARE = 250;
export const SCREEN = Object.freeze({ width: 320, height: 170 });

// [name, mode, min, max, start, step index]; FM in 10 kHz units, else kHz.
const BANDS = [
  ['VHF', 'FM', 6400, 10800, 10060, 2], ['ALL', 'AM', 150, 30000, 15000, 1],
  ['11M', 'AM', 25600, 26100, 25850, 1], ['13M', 'AM', 21500, 21900, 21650, 1],
  ['15M', 'AM', 18900, 19100, 18950, 1], ['16M', 'AM', 17400, 18100, 17650, 1],
  ['19M', 'AM', 15100, 15900, 15450, 1], ['22M', 'AM', 13500, 13900, 13650, 1],
  ['25M', 'AM', 11000, 13000, 11850, 1], ['31M', 'AM', 9000, 11000, 9650, 1],
  ['41M', 'AM', 7000, 9000, 7300, 1], ['49M', 'AM', 5000, 7000, 6000, 1],
  ['60M', 'AM', 4000, 5100, 4950, 1], ['75M', 'AM', 3500, 4000, 3950, 1],
  ['90M', 'AM', 3000, 3500, 3300, 1], ['MW3', 'AM', 1700, 3500, 2500, 1],
  ['MW2', 'AM', 495, 1701, 783, 2], ['MW1', 'AM', 150, 1800, 810, 3],
  ['160M', 'LSB', 1800, 2000, 1900, 5], ['80M', 'LSB', 3500, 4000, 3800, 5],
  ['40M', 'LSB', 7000, 7300, 7150, 5], ['30M', 'LSB', 10000, 10200, 10125, 5],
  ['20M', 'USB', 14000, 14400, 14100, 5], ['17M', 'USB', 18000, 18200, 18115, 5],
  ['15M', 'USB', 21000, 21500, 21225, 5], ['12M', 'USB', 24800, 25000, 24940, 5],
  ['10M', 'USB', 28000, 29700, 28500, 5], ['CB', 'AM', 25000, 28000, 27135, 0],
];
// [label, size]: FM in 10 kHz units, AM in kHz, SSB in Hz.
const STEPS = {
  FM: [['10k', 1], ['50k', 5], ['100k', 10], ['200k', 20], ['1M', 100]],
  AM: [['1k', 1], ['5k', 5], ['9k', 9], ['10k', 10], ['50k', 50], ['100k', 100], ['1M', 1000]],
  SSB: [['10', 10], ['25', 25], ['50', 50], ['100', 100], ['500', 500], ['1k', 1000], ['5k', 5000], ['9k', 9000], ['10k', 10000]],
};
const BANDWIDTHS = {
  FM: ['Auto', '110k', '84k', '60k', '40k'],
  AM: ['1.0k', '1.8k', '2.0k', '2.5k', '3.0k', '4.0k', '6.0k'],
  SSB: ['0.5k', '1.0k', '1.2k', '2.2k', '3.0k', '4.0k'],
};
const AGC_MAX = { FM: 27, AM: 37, SSB: 1 };
const MODES = ['FM', 'LSB', 'USB', 'AM'];
const SSB_GRID_HZ = 28000;
const VOLTAGE = '4.02';

const DEFAULT_MEMORY = [
  { slot: 1, band: 'VHF', hz: 100600000, mode: 'FM', name: 'Demo FM 1' },
  { slot: 2, band: 'VHF', hz: 94200000, mode: 'FM', name: 'Demo FM 2' },
  { slot: 3, band: 'MW1', hz: 999000, mode: 'AM', name: 'Demo MW' },
  { slot: 4, band: '49M', hz: 6070000, mode: 'AM', name: 'Demo 49 m' },
  { slot: 5, band: '31M', hz: 9580000, mode: 'AM', name: 'Demo 31 m' },
  { slot: 6, band: '19M', hz: 15300000, mode: 'AM', name: 'Demo 19 m' },
];

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const groupOf = mode => (mode === 'FM' || mode === 'AM' ? mode : 'SSB');
const wrap = (i, n) => ((i % n) + n) % n;

const BMP_HEADER_BYTES = 66;
/** RGB565 pixels (top row first) as the BMP firmware 2.41+ sends for `c`. */
function screenBmp(pixels) {
  const { width, height } = SCREEN;
  const size = BMP_HEADER_BYTES + width * height * 2;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x42; bytes[1] = 0x4d;
  view.setUint32(2, size, true);
  view.setUint32(10, BMP_HEADER_BYTES, true);
  view.setUint32(14, 40, true);
  view.setUint32(18, width, true);
  view.setUint32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 16, true);
  view.setUint32(30, 3, true);
  view.setUint32(54, 0xf800, true);
  view.setUint32(58, 0x07e0, true);
  view.setUint32(62, 0x001f, true);
  if (pixels) {
    let o = BMP_HEADER_BYTES;
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++, o += 2) view.setUint16(o, pixels[y * width + x], true);
    }
  }
  return bytes;
}

/**
 * @param {object} options
 * @param {(bytes: Uint8Array) => void} options.send bytes from the radio
 * @param {(view: object) => Uint16Array|null} [options.drawScreen] the screen as RGB565 pixels
 * @param {number} [options.frameMs] status frame period (the firmware's is 500)
 * @param {object[]} [options.memory]
 * @param {number} [options.heardHz] a frequency certain to have a (made-up) station
 */
export function createDemoRadio({ send, drawScreen = () => null, frameMs = 500, memory = DEFAULT_MEMORY, heardHz = 0 }) {
  const bands = BANDS.map(([name, mode, min, max, freq, step]) => ({
    name, min, max, mode, freq, bfo: 0,
    step: { FM: step, AM: mode === 'AM' ? step : 1, SSB: mode === 'AM' ? 5 : step },
  }));
  const slots = new Map(memory.map(({ slot, ...rest }) => [slot, { name: '', ...rest }]));
  const state = { band: 0, bw: { FM: 0, AM: 4, SSB: 4 }, agc: 0, volume: 35, cal: 0, seq: 0, logOn: true };
  const startedAt = Date.now();
  let running = false;
  let busy = false;
  let timer = null;
  let pending = null; // an F or # line being received
  const held = [];

  const band = () => bands[state.band];
  const group = () => groupOf(band().mode);
  const say = text => { if (running && text) send(encoder.encode(text)); };
  const fail = message => say(`\r\nError: ${message}\r\n`);

  function currentHz() {
    const b = band();
    return b.mode === 'FM' ? b.freq * 10000 : b.freq * 1000 + (group() === 'SSB' ? b.bfo : 0);
  }
  const signal = () => demoSignal(currentHz(), group(), (Date.now() - startedAt) / 1000, heardHz);

  function statusFrame() {
    const b = band();
    const g = group();
    const { rssi, snr } = signal();
    let freq = b.freq;
    let bfo = 0;
    if (g === 'SSB') {
      // 2.43+: the 28 kHz grid point the chip sits on, the rest as BFO.
      const hz = currentHz();
      const point = Math.floor((hz + SSB_GRID_HZ / 2) / SSB_GRID_HZ) * SSB_GRID_HZ;
      const clamped = Math.min(b.max * 1000, Math.max(b.min * 1000, point));
      freq = clamped / 1000;
      bfo = hz - clamped;
    }
    const fields = [
      DEMO_FIRMWARE, freq, bfo, state.cal, b.name, b.mode, STEPS[g][b.step[g]][0], BANDWIDTHS[g][state.bw[g]],
      state.agc, state.volume, rssi, snr, b.mode === 'FM' ? 1 : 0, VOLTAGE, state.seq,
    ];
    state.seq = (state.seq + 1) & 0xff;
    return `${fields.join(',')}\r\n`;
  }

  function rotate(direction) {
    // A turn first aligns to the step grid; FM's 200 kHz step sits on odd hundreds.
    const b = band();
    const g = group();
    const size = STEPS[g][b.step[g]][1];
    const align = value => {
      const off = g === 'FM' && size === 20 ? (value + 10) % size : value % size;
      return !off ? size : direction > 0 ? size - off : off;
    };
    const unit = g === 'SSB' ? 1000 : 1;
    const from = b.freq * unit + (g === 'SSB' ? b.bfo : 0);
    let to = from + direction * align(from);
    if (to > b.max * unit) to = b.min * unit;
    if (to < b.min * unit) to = b.max * unit;
    b.freq = Math.floor(to / unit);
    if (g === 'SSB') b.bfo = to - b.freq * unit;
  }

  function cycleMode(direction) {
    const b = band();
    if (b.mode === 'FM') return;
    const ring = ['LSB', 'USB', 'AM'];
    b.mode = ring[wrap(ring.indexOf(b.mode) + direction, ring.length)];
    if (b.mode === 'AM') b.bfo = 0;
  }

  function capture() {
    // As on the radio: a due status frame, then the image; the log stays off
    // after it and nothing is read until it is out.
    if (state.logOn) say(statusFrame());
    state.logOn = false;
    const b = band();
    const g = group();
    const bytes = screenBmp(drawScreen({
      hz: currentHz(), mode: b.mode, band: b.name, step: STEPS[g][b.step[g]][0], bandwidth: BANDWIDTHS[g][state.bw[g]],
      agc: state.agc, volume: state.volume, voltage: VOLTAGE, ...signal(),
    }));
    busy = true;
    let offset = 0;
    const next = () => {
      if (!running) return;
      if (offset < bytes.length) {
        send(bytes.slice(offset, offset + 8192));
        offset += 8192;
        setTimeout(next, 4);
        return;
      }
      busy = false;
      while (held.length && !busy) feed(held.shift());
    };
    next();
  }

  function dumpMemory() {
    say([...slots.entries()].filter(([, m]) => m.hz).sort(([a], [b]) => a - b)
      .map(([slot, m]) => `#${String(slot).padStart(2, '0')},${m.band},${m.hz},${m.mode}${m.name ? `,${m.name}` : ''}\r\n`).join(''));
  }

  function setFrequency(digits) {
    if (digits === '') return fail('Invalid command syntax');
    const hz = Number(digits);
    if (!/^\d+$/.test(digits) || !hz) return fail('Invalid command argument');
    const b = band();
    const fm = b.mode === 'FM';
    const unit = fm ? 10000 : 1000;
    const inBand = fm ? Math.round(hz / unit) >= b.min && Math.round(hz / unit) <= b.max : hz >= b.min * unit && hz <= b.max * unit;
    if (!inBand) return fail('Frequency is out of range for the current band');
    b.freq = fm ? Math.round(hz / unit) : Math.floor(hz / unit);
    b.bfo = group() === 'SSB' ? hz - b.freq * unit : 0;
    return undefined;
  }

  function setMemory(body) {
    const [slotText, bandName, freqText, mode, ...rest] = body.split(',');
    if (mode === undefined) return fail('Invalid command syntax');
    const name = rest.length ? rest.join(',') : undefined;
    if (!/^\d+$/.test(slotText) || !Number(slotText) || !/^\d+$/.test(freqText)) return fail('Invalid command argument');
    if (!bandName || !mode) return fail('Invalid command syntax');
    if (bandName.length > 7 || mode.length > 3) return fail('Invalid command argument');
    if (name !== undefined && (!/^[\x20-\x7e]*$/.test(name) || name.length > 9)) return fail('Invalid command argument');
    const slot = Number(slotText);
    if (slot > 99) return fail('Invalid memory slot number');
    if (!MODES.includes(mode)) return fail('No such mode');
    const target = bands.filter(b => b.name === bandName);
    if (!target.length) return fail('No such band');
    const hz = Number(freqText);
    const value = hz / (bandName === 'VHF' ? 10000 : 1000);
    if (hz && !target.some(b => value >= b.min && value <= b.max)) return fail('Invalid frequency or mode');
    // An omitted name keeps the stored one.
    slots.set(slot, { band: bandName, hz, mode, name: name ?? slots.get(slot)?.name ?? '' });
    return say(`#${body}\r\n`);
  }

  function command(ch) {
    const g = group();
    const b = band();
    switch (ch) {
      case 'R': rotate(1); break;
      case 'r': rotate(-1); break;
      case 'B': state.band = wrap(state.band + 1, bands.length); break;
      case 'b': state.band = wrap(state.band - 1, bands.length); break;
      case 'M': cycleMode(1); break;
      case 'm': cycleMode(-1); break;
      case 'S': b.step[g] = wrap(b.step[g] + 1, STEPS[g].length); break;
      case 's': b.step[g] = wrap(b.step[g] - 1, STEPS[g].length); break;
      case 'W': state.bw[g] = wrap(state.bw[g] + 1, BANDWIDTHS[g].length); break;
      case 'w': state.bw[g] = wrap(state.bw[g] - 1, BANDWIDTHS[g].length); break;
      case 'A': state.agc = state.agc >= AGC_MAX[g] ? 0 : state.agc + 1; break;
      case 'a': state.agc = state.agc <= 0 ? AGC_MAX[g] : state.agc - 1; break;
      case 'V': state.volume = Math.min(63, state.volume + 1); break;
      case 'v': state.volume = Math.max(0, state.volume - 1); break;
      case 'I': state.cal += 10; break;
      case 'i': state.cal -= 10; break;
      case 't': state.logOn = !state.logOn; break;
      case 'c': capture(); break;
      case '$': dumpMemory(); break;
      default: break; // backlight, sleep, menu: nothing to show here
    }
  }

  function feed(ch) {
    if (busy) { held.push(ch); return; }
    if (!pending) {
      if (ch === 'F' || ch === '#') pending = { kind: ch, body: '' };
      else command(ch);
      return;
    }
    if (ch !== '\r' && ch !== '\n') { pending.body += ch; return; }
    const { kind, body } = pending;
    pending = null;
    if (kind === '#') setMemory(body);
    else { say(`F${body}\r\n`); setFrequency(body); }
  }

  return {
    start() {
      running = true;
      timer = setInterval(() => { if (state.logOn && !busy) say(statusFrame()); }, frameMs);
      say(statusFrame());
    },
    stop() {
      running = false;
      clearInterval(timer);
      held.length = 0;
    },
    receive(bytes) {
      for (const ch of decoder.decode(bytes)) feed(ch);
    },
    snapshot: () => ({ band: band().name, mode: band().mode, frequencyHz: currentHz(), volume: state.volume, agc: state.agc, logOn: state.logOn }),
  };
}
