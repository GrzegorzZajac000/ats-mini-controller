// A fake ATS Mini behind navigator.serial and navigator.bluetooth.
//
// It stands in for the RADIO, not the app: the app's own transports,
// WireDecoder, FirmwareDetector and hooks run unmodified against it. Wire
// formats, the band table and the command set follow the radio's remote
// protocol as the official firmware speaks it (2.42; the 2.43+ differences
// up to 2.48; the 2.49 dial function) and the
// captures quoted in scripts/test-devices.mjs, never the app's parsers,
// so a parser regression shows up as a failing test instead of being mirrored.
//
// installFakeRadio is SELF-CONTAINED on purpose: e2e/support/test.mjs ships
// its source text into the page with addInitScript, and
// tests/contract/fakeRadio.test.js runs the same function in Node against the
// real UsbSerialTransport + WireDecoder, which is what keeps this fake honest.
// Do not reference anything outside the function body.
//
// Timers are the page's own (setTimeout/setInterval), so page.clock drives
// the radio and the app on one clock.

export function installFakeRadio(target, userConfig = {}) {
  const cfg = {
    firmware: 'official', // official | monster | berndt | unidentified | silent
    // Official 2.47+: the port's protocol. 'cat' = Settings → USB Port (or
    // Bluetooth) → CAT TS-2000: Kenwood framing, no status stream.
    // 'off' = Settings → USB Port → Off (the default since 2.34): no status
    // stream, no input read. What is sent meanwhile waits in the USB buffer;
    // set({ port: 'adhoc' }) then runs it on 2.34–2.46 and discards it on
    // 2.47+ (input is drained on a mode change). The queueing below
    // 2.47 is a hypothesis about HWCDC buffering, not a capture.
    port: 'adhoc', // adhoc | cat | off
    // Official 2.49+: Volume held in the menu → "Dial: Volume". The main-screen
    // dial, and with it `R` / `r`, then change the volume. Older firmware
    // has no such setting.
    dialVolume: false,
    version: 238,
    streaming: true, // status stream already on (the firmware boots with it off)
    deviceBaud: 115200,
    picker: 'ok', // ok | cancel | error
    // picker 'error': the chooser fails with this DOMException instead (a
    // browser message, e.g. Chrome's 'Bluetooth adapter not available.').
    pickerError: { name: 'NotFoundError', message: 'Bluetooth adapter not available.' },
    // 'fail': every open() fails as Chrome does when another program holds
    // the port; 'failOnce': only the first one.
    open: 'ok', // ok | fail | failOnce
    serial: true,
    bluetooth: true,
    frameMs: 500,
    usbIds: { usbVendorId: 0x303a, usbProductId: 0x1001 },
    bleName: 'ATS-Mini',
    bleId: 'fake-ble-device',
    volume: 35,
    voltage: 4.05,
    bandName: 'VHF',
    memory: [
      { slot: 1, band: 'VHF', hz: 145500000, mode: 'FM' },
      { slot: 2, band: 'MW1', hz: 999000, mode: 'AM' },
      { slot: 7, band: '31M', hz: 9500000, mode: 'AM' },
    ],
    stations: [
      { hz: 103900000, rssi: 42, snr: 24 },
      { hz: 101100000, rssi: 35, snr: 18 },
      { hz: 9580000, rssi: 45, snr: 20 },
      { hz: 9420000, rssi: 38, snr: 15 },
      { hz: 6070000, rssi: 30, snr: 11 },
      { hz: 999000, rssi: 50, snr: 26 },
    ],
    noise: { rssi: 6, snr: 0 },
    ...userConfig,
  };

  // ── Firmware tables ────────────────────────────────────────────────
  // [name, mode, min, max, default, stepIdx]; FM in 10 kHz units, else kHz.
  const BANDS = [
    ['VHF', 'FM', 6400, 10800, 10390, 2], ['ALL', 'AM', 150, 30000, 15000, 1],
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
    // Bands a fork adds after the official ones, in the same shape.
    ...(cfg.extraBands ?? []),
  ];
  // [label, size]: FM in 10 kHz units, AM in kHz, SSB in Hz.
  const STEPS = {
    FM: [['10k', 1], ['50k', 5], ['100k', 10], ['200k', 20], ['1M', 100]],
    AM: [['1k', 1], ['5k', 5], ['9k', 9], ['10k', 10], ['50k', 50], ['100k', 100], ['1M', 1000]],
    SSB: [['10', 10], ['25', 25], ['50', 50], ['100', 100], ['500', 500], ['1k', 1000], ['5k', 5000], ['9k', 9000], ['10k', 10000]],
    CW: [['10', 10], ['25', 25], ['50', 50], ['100', 100], ['500', 500], ['1k', 1000]],
  };
  const BANDWIDTHS = {
    FM: ['Auto', '110k', '84k', '60k', '40k'],
    AM: ['1.0k', '1.8k', '2.0k', '2.5k', '3.0k', '4.0k', '6.0k'],
    SSB: ['0.5k', '1.0k', '1.2k', '2.2k', '3.0k', '4.0k'],
  };
  const AGC_MAX = { FM: 27, AM: 37, SSB: 1 };
  const THEME_COLORS = 44;
  const SCREEN = { width: 320, height: 170 };

  const NUS = {
    service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    rx: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
    tx: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
  };
  const BLE_NOTIFY_MAX = 40;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const group = mode => (mode === 'FM' ? 'FM' : mode === 'AM' ? 'AM' : 'SSB');
  // RESONIK (`cw: true`): a fourth mode after AM, with its own step table and
  // the tone (set by the filter) taken off the frequency in the status frame.
  const stepsFor = m => (m === 'CW' ? STEPS.CW : STEPS[group(m)]);
  const RING = cfg.cw ? ['LSB', 'USB', 'AM', 'CW'] : ['LSB', 'USB', 'AM'];
  const CW_PITCH_HZ = { '0.5k': 500, '1.0k': 1000 };
  const wrap = (i, n) => ((i % n) + n) % n;

  // ── Radio state ────────────────────────────────────────────────────
  const bands = BANDS.map(([name, mode, min, max, freq, stepIdx]) => ({
    name, min, max, mode, freq, bfo: 0,
    step: { FM: stepIdx, AM: mode === 'AM' ? stepIdx : 1, SSB: mode === 'AM' ? 5 : stepIdx },
  }));
  const startBand = bands.findIndex(b => b.name === cfg.bandName);
  const state = {
    bandIdx: startBand === -1 ? 0 : startBand,
    bw: { FM: 0, AM: 4, SSB: 4 },
    agc: 0,
    volume: cfg.volume,
    logOn: cfg.streaming,
    dialVolume: cfg.dialVolume,
    seq: 0,
    cal: 0,
    brightness: 180,
    asleep: false,
    themeEditor: false,
    theme: Array.from({ length: THEME_COLORS }, (_, i) => ((i * 1499) & 0xffff).toString(16).toUpperCase().padStart(4, '0')),
    berndtOutput: true,
    memory: new Map(cfg.memory.map(m => [m.slot, { band: m.band, hz: m.hz, mode: m.mode, name: m.name ?? '' }])),
  };
  const band = () => bands[state.bandIdx];
  const mode = () => band().mode;

  // 2.43+ (official): SSB sits on a fixed 28 kHz grid, the new frame parser
  // words its errors differently, and a mode change keeps
  // the tuned Hz instead of zeroing the BFO.
  const ssbGrid = () => cfg.firmware === 'official' && cfg.version >= 243;
  const SSB_GRID_HZ = 28000;

  function currentHz() {
    const b = band();
    if (b.mode === 'FM') return b.freq * 10000;
    return b.freq * 1000 + (group(b.mode) === 'SSB' ? b.bfo : 0);
  }

  function signal() {
    const hz = currentHz();
    const tolerance = mode() === 'FM' ? 50000 : group(mode()) === 'SSB' ? 1000 : 2000;
    const hit = cfg.stations.find(s => Math.abs(s.hz - hz) <= tolerance);
    return hit ? { rssi: hit.rssi, snr: hit.snr } : cfg.noise;
  }

  // ── Link to the app (whichever transport is connected) ─────────────
  const log = { writes: [], sent: 0, dumps: 0, opens: 0 };
  let link = null; // { kind, sendBytes(Uint8Array), close() }
  let frameTimer = null;
  let berndtTimer = null;
  let noiseTimer = null;

  function sendText(text) {
    if (!link || !text) return; // a radio with no slots answers `$` with nothing
    link.sendBytes(encoder.encode(text));
  }

  function statusFrame() {
    const b = band();
    const g = group(b.mode);
    const { rssi, snr } = signal();
    let freqField = b.freq;
    let bfoField = g === 'SSB' ? b.bfo : 0;
    if (g === 'SSB' && ssbGrid()) {
      // The grid point the chip is tuned to (clamped to the band), and the
      // rest as BFO.
      const hz = currentHz() - (b.mode === 'CW' ? CW_PITCH_HZ[BANDWIDTHS.SSB[state.bw.SSB]] ?? 700 : 0);
      const point = Math.floor((hz + SSB_GRID_HZ / 2) / SSB_GRID_HZ) * SSB_GRID_HZ;
      const clamped = Math.min(b.max * 1000, Math.max(b.min * 1000, point));
      freqField = clamped / 1000;
      bfoField = hz - clamped;
    }
    const fields = [
      cfg.firmware === 'monster' ? `${cfg.version}M` : cfg.version,
      freqField, bfoField, state.cal, b.name, b.mode,
      stepsFor(b.mode)[b.step[g]][0], BANDWIDTHS[g][state.bw[g]],
      state.agc, state.volume, rssi, snr, b.mode === 'FM' ? 1 : 0, cfg.voltage.toFixed(2), state.seq,
    ];
    if (cfg.firmware === 'monster') fields.push(state.brightness, 0, 'Volume');
    state.seq = (state.seq + 1) & 0xff;
    return `${fields.join(',')}\r\n`;
  }

  function emitFrame() {
    if (link && state.logOn && !link.busy && cfg.port !== 'cat' && cfg.port !== 'off' && (cfg.firmware === 'official' || cfg.firmware === 'monster')) {
      sendText(statusFrame());
    }
  }

  function startTimers() {
    stopTimers();
    frameTimer = setInterval(emitFrame, cfg.frameMs);
    if (cfg.firmware === 'berndt') {
      berndtTimer = setInterval(() => {
        if (link && !link.busy && state.berndtOutput) {
          const { rssi, snr } = signal();
          sendText(`${rssi}\t${snr}\r\n`);
        }
      }, 1000);
    }
    if (cfg.firmware === 'unidentified') {
      const lines = ['ESP-ROM:esp32s3-20210327', 'rst:0x1 (POWERON),boot:0x8 (SPI_FAST_FLASH_BOOT)', 'hello from another firmware', 'mode:DIO, clock div:1'];
      let i = 0;
      noiseTimer = setInterval(() => sendText(`${lines[i++ % lines.length]}\r\n`), 700);
    }
  }

  function stopTimers() {
    clearInterval(frameTimer);
    clearInterval(berndtTimer);
    clearInterval(noiseTimer);
    frameTimer = berndtTimer = noiseTimer = null;
  }

  function attach(newLink) {
    link = newLink;
    input.reset();
    startTimers();
  }

  function detach() {
    stopTimers();
    link = null;
    held.length = 0;
    offQueue.length = 0;
  }

  // Stream a long text reply in chunks so it looks like a transfer, not one
  // giant read. Status frames are held back while it runs (they would corrupt
  // a screenshot's hex stream, exactly as on the real radio's single UART).
  function stream(text, { chunk = 8192, gapMs = 2 } = {}) {
    if (!link) return;
    const own = link;
    own.busy = true;
    let offset = 0;
    const next = () => {
      if (link !== own) return;
      if (offset >= text.length) { own.busy = false; drainHeld(); return; }
      sendText(text.slice(offset, offset + chunk));
      offset += chunk;
      setTimeout(next, gapMs);
    };
    next();
  }

  // Raw bytes in chunks, like stream() above: Berndt's '1' and official 'c'.
  function streamBytes(bytes, { chunk = 4096, gapMs = 2 } = {}) {
    if (!link) return;
    const own = link;
    own.busy = true;
    let offset = 0;
    const next = () => {
      if (link !== own) return;
      if (offset >= bytes.length) { own.busy = false; drainHeld(); return; }
      own.sendBytes(bytes.subarray(offset, offset + chunk));
      offset += chunk;
      setTimeout(next, gapMs);
    };
    next();
  }

  // ── Screenshot ─────────────────────────────────────────────────────
  // One RGB565 BMP (66-byte header with bitfield masks, rows bottom-up,
  // pixels little-endian). 'c' (2.41+) sends it as is; 'C' sends it as hex:
  // CRLF, the header, CRLF, then one line per row.
  const BMP_HEADER_BYTES = 66;
  function screenshotBmp() {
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
    let o = BMP_HEADER_BYTES;
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++) {
        const r = Math.round((x / (width - 1)) * 31);
        const g = Math.round((y / (height - 1)) * 63);
        view.setUint16(o, (r << 11) | (g << 5) | 8, true);
        o += 2;
      }
    }
    return bytes;
  }

  function screenshotHex() {
    const bytes = screenshotBmp();
    const hex = (from, to) => Array.from(bytes.subarray(from, to), b => b.toString(16).padStart(2, '0')).join('');
    const rowBytes = SCREEN.width * 2;
    let out = `\r\n${hex(0, BMP_HEADER_BYTES)}\r\n`;
    for (let o = BMP_HEADER_BYTES; o < bytes.length; o += rowBytes) out += `${hex(o, o + rowBytes)}\r\n`;
    return out;
  }

  function berndtBmp() {
    const { width, height } = SCREEN;
    const rowBytes = width * 3;
    const size = 54 + rowBytes * height;
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    bytes[0] = 0x42; bytes[1] = 0x4d;
    view.setUint32(2, size, true);
    view.setUint32(10, 54, true);
    view.setUint32(14, 40, true);
    view.setInt32(18, width, true);
    view.setInt32(22, height, true);
    view.setUint16(26, 1, true);
    view.setUint16(28, 24, true);
    view.setUint32(34, rowBytes * height, true);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = 54 + y * rowBytes + x * 3;
        bytes[o] = (x * 255 / width) | 0; bytes[o + 1] = (y * 255 / height) | 0; bytes[o + 2] = 90;
      }
    }
    return bytes;
  }

  // ── Commands ───────────────────────────────────────────────────────
  function moveFrequency(direction) {
    // Tuning: a press first aligns to the step grid (a step
    // from 64.76 MHz with 200 kHz goes to 64.90, not 64.96), and on FM the
    // 200 kHz step sits on the odd grid (x.10, x.30 ...: +10 before the modulo).
    const b = band();
    const g = group(b.mode);
    const size = stepsFor(b.mode)[b.step[g]][1];
    const align = (value, dir) => {
      let adjust = value % size;
      if (g === 'FM' && size === 20) adjust = (adjust + 10) % size;
      return !adjust ? size : dir > 0 ? size - adjust : adjust;
    };
    if (g === 'SSB') {
      const step = align(b.freq * 1000 + b.bfo, direction);
      let hz = b.freq * 1000 + b.bfo + direction * step;
      if (hz > b.max * 1000) hz = b.min * 1000;
      if (hz < b.min * 1000) hz = b.max * 1000;
      b.freq = Math.floor(hz / 1000);
      b.bfo = hz - b.freq * 1000;
    } else {
      let f = b.freq + direction * align(b.freq, direction);
      if (f > b.max) f = b.min;
      if (f < b.min) f = b.max;
      b.freq = f;
    }
  }

  function cycleMode(direction) {
    const b = band();
    if (b.mode === 'FM') return;
    b.mode = RING[wrap(RING.indexOf(b.mode) + direction, RING.length)];
    // RESONIK's defaults on a mode change: 10 Hz in CW, 1 kHz in SSB.
    if (cfg.cw && b.mode !== 'AM') b.step.SSB = b.mode === 'CW' ? 0 : 5;
    // 2.43+ setMode reselects the band at the same Hz: LSB <-> USB keeps the
    // sub-kHz part, only AM drops it. 2.42 and older reset the BFO.
    if (!ssbGrid() || b.mode === 'AM') b.bfo = 0;
  }

  function rotate(direction) {
    if (state.dialVolume && cfg.firmware === 'official' && cfg.version >= 249) {
      state.volume = Math.min(63, Math.max(0, state.volume + direction));
    } else moveFrequency(direction);
  }

  function single(ch) {
    const g = group(mode());
    switch (ch) {
      case 'R': rotate(1); break;
      case 'r': rotate(-1); break;
      case 'B': state.bandIdx = wrap(state.bandIdx + 1, bands.length); break;
      case 'b': state.bandIdx = wrap(state.bandIdx - 1, bands.length); break;
      case 'M': cycleMode(1); break;
      case 'm': cycleMode(-1); break;
      case 'S': band().step[g] = wrap(band().step[g] + 1, stepsFor(mode()).length); break;
      case 's': band().step[g] = wrap(band().step[g] - 1, stepsFor(mode()).length); break;
      case 'W': state.bw[g] = wrap(state.bw[g] + 1, BANDWIDTHS[g].length); break;
      case 'w': state.bw[g] = wrap(state.bw[g] - 1, BANDWIDTHS[g].length); break;
      case 'A': state.agc = state.agc >= AGC_MAX[g] ? 0 : state.agc + 1; break;
      case 'a': state.agc = state.agc <= 0 ? AGC_MAX[g] : state.agc - 1; break;
      case 'V': state.volume = Math.min(63, state.volume + 1); break;
      case 'v': state.volume = Math.max(0, state.volume - 1); break;
      case 'L': state.brightness = Math.min(255, state.brightness + 16); break;
      case 'l': state.brightness = Math.max(16, state.brightness - 16); break;
      case 'I': state.cal += 10; break;
      case 'i': state.cal -= 10; break;
      case 'O': state.asleep = true; break;
      case 'o': state.asleep = false; break;
      case 't': state.logOn = !state.logOn; break;
      case 'C': state.logOn = false; stream(screenshotHex()); break;
      case 'c':
        // 2.40 and older (and Monster): "Command not recognized", no reply.
        if (cfg.firmware !== 'official' || cfg.version < 241) break;
        // serialLoop runs remoteTickTime before remoteDoCommand, so a status
        // frame due in that pass goes out right before the image. Always
        // here: the worst case, which the app must survive.
        if (state.logOn && !link?.busy) sendText(statusFrame());
        state.logOn = false;
        streamBytes(screenshotBmp());
        break;
      case '$': dumpMemory(); break;
      case 'T':
        state.themeEditor = !state.themeEditor;
        sendText(`${state.themeEditor ? 'Theme editor enabled' : 'Theme editor disabled'}\r\n`);
        break;
      case '@':
        if (state.themeEditor) sendText(`Color theme Default: ${state.theme.map(c => `x${c}`).join('')}\r\n`);
        break;
      case '?':
        if (cfg.firmware === 'monster') monsterOptions();
        break;
      default: break; // "Command not recognized"
    }
  }

  // Slot names: official 2.42+.
  const memoryNames = () => cfg.firmware === 'official' && cfg.version >= 242;

  function dumpMemory() {
    const lines = [...state.memory.entries()]
      .filter(([, m]) => m.hz)
      .sort(([a], [b]) => a - b)
      .map(([slot, m]) => `#${String(slot).padStart(2, '0')},${m.band},${m.hz},${m.mode}${memoryNames() && m.name ? `,${m.name}` : ''}\r\n`);
    sendText(lines.join(''));
    log.dumps += 1;
  }

  function monsterOptions() {
    const g = group(mode());
    sendText([
      'Available options:',
      `Bands: ${bands.map(b => b.name).join(' ')}`,
      `Modes: FM AM LSB USB [current: ${mode()}]`,
      `Steps: ${STEPS[g].map(s => s[0]).join(' ')} [current: ${STEPS[g][band().step[g]][0]}]`,
      `BW: ${BANDWIDTHS[g].join(' ')} [current: ${BANDWIDTHS[g][state.bw[g]]}]`,
      `AGC: 0-${AGC_MAX[g]} [current: ${state.agc}]`,
      '',
    ].join('\r\n'));
  }

  const showError = message => sendText(`\r\nError: ${message}\r\n`);

  function setFrequency(digits) {
    // Set frequency: F<hz>\r, current band only. 2.43+
    // reads the whole line first: "F\r" is a syntax error,
    // anything but digits or a zero is a bad argument.
    if (ssbGrid()) {
      if (digits === '') return showError('Invalid command syntax');
      if (!/^\d+$/.test(digits) || !Number(digits)) return showError('Invalid command argument');
    }
    const hz = Number(digits);
    if (!hz) return showError('Invalid frequency');
    const b = band();
    if (b.mode === 'FM') {
      const f = Math.round(hz / 10000);
      if (f < b.min || f > b.max) return showError('Frequency is out of range for the current band');
      b.freq = f;
    } else {
      const f = Math.floor(hz / 1000);
      const bfo = group(b.mode) === 'SSB' ? hz - f * 1000 : 0;
      // 2.43+ compares Hz with the band's Hz limits; 2.42 refused any BFO on
      // the band's top kHz.
      const outside = ssbGrid() ? hz < b.min * 1000 || hz > b.max * 1000 : f < b.min || f > b.max || (bfo && f === b.max);
      if (outside) return showError('Frequency is out of range for the current band');
      b.freq = f;
      b.bfo = bfo;
    }
  }

  function monsterSetFrequency(digits) {
    // Monster takes the band's own display units (10 kHz on FM, else kHz).
    const n = Number(digits);
    const b = band();
    if (!n || n < b.min || n > b.max) return sendText('Error: Out of range\r\n');
    b.freq = n;
    b.bfo = 0;
  }

  // 2.43+ (the line is parsed first, then the slot is set):
  // shape and field checks answer "Invalid command syntax|argument", the
  // radio's own checks keep their words, mode before band.
  function setMemory243(body) {
    const fields = body.split(',');
    if (fields.length < 4) return showError('Invalid command syntax');
    const [slotText, bandName, freqText, modeName, ...rest] = fields;
    const nameField = rest.length ? rest.join(',') : undefined;
    if (!/^\d+$/.test(slotText) || !Number(slotText) || !/^\d+$/.test(freqText)) return showError('Invalid command argument');
    if (!bandName || !modeName) return showError('Invalid command syntax');
    if (bandName.length > 7 || modeName.length > 3) return showError('Invalid command argument');
    if (nameField !== undefined && (!/^[\x20-\x7e]*$/.test(nameField) || nameField.length > 9)) return showError('Invalid command argument');
    const slot = Number(slotText);
    if (slot > 99) return showError('Invalid memory slot number');
    if (!['FM', ...RING].includes(modeName)) return showError('No such mode');
    const hz = Number(freqText);
    if (!bands.some(b => b.name === bandName)) return showError('No such band');
    const fits = !hz || bands.some(b => b.name === bandName && (b.name === 'VHF' ? hz / 10000 : hz / 1000) >= b.min && (b.name === 'VHF' ? hz / 10000 : hz / 1000) <= b.max);
    if (!fits) return showError('Invalid frequency or mode');
    const name = nameField ?? state.memory.get(slot)?.name ?? '';
    state.memory.set(slot, { band: bandName, hz, mode: modeName, name });
    return null;
  }

  function setMemory(body) {
    if (ssbGrid()) return setMemory243(body);
    // Set memory: #NN,BAND,FREQ,MODE[,NAME]\r; echoed as read.
    // Before 2.42 anything after MODE is "Expected newline". From 2.42 an
    // omitted name keeps the stored one, a bare comma clears it, and a
    // cleared slot (FREQ 0) keeps its name hidden, as on the real radio.
    const m = /^(\d+),([^,]*),(\d*),([A-Z]*)(?:,(.*))?$/.exec(body);
    if (!m) return showError("Expected ','");
    const slot = Number(m[1]);
    if (slot < 1 || slot > 99) return showError('Invalid memory slot number');
    const nameField = m[5];
    if (nameField !== undefined) {
      if (!memoryNames()) return showError('Expected newline');
      if (!/^[\x20-\x7e]*$/.test(nameField)) return showError('Name must contain printable ASCII characters');
      if (nameField.length > 9) return showError('Name is too long (maximum 9 characters)');
    }
    const name = nameField ?? state.memory.get(slot)?.name ?? '';
    if (!bands.some(b => b.name === m[2])) return showError('No such band');
    if (!['FM', 'LSB', 'USB', 'AM'].includes(m[4])) return showError('No such mode');
    const hz = Number(m[3]);
    if (hz) {
      const fits = bands.some(b => b.name === m[2] && (b.name === 'VHF' ? hz / 10000 : hz / 1000) >= b.min && (b.name === 'VHF' ? hz / 10000 : hz / 1000) <= b.max);
      if (!fits) return showError('Invalid frequency or mode');
    }
    state.memory.set(slot, { band: m[2], hz, mode: m[4], name });
    return null;
  }

  function setTheme(body) {
    const colors = body.match(/x([0-9a-fA-F]{4})/g) || [];
    if (colors.length !== THEME_COLORS || body.length !== THEME_COLORS * 5) return ' Err';
    state.theme = colors.map(c => c.slice(1).toUpperCase());
    return ' Ok';
  }

  function berndtCommand(cmd) {
    const now = Date.now();
    // Berndt reads a command only after >5 s of quiet on its input.
    if (input.berndtLast && now - input.berndtLast <= 5000) { input.berndtLast = now; return; }
    input.berndtLast = now;
    switch (cmd) {
      case '1':
        streamBytes(berndtBmp());
        break;
      case '3':
        state.berndtOutput = !state.berndtOutput;
        sendText(`${state.berndtOutput ? 'on' : 'off'}\r\n`);
        break;
      case '4': {
        const rows = ['9999'];
        for (let slot = 1; slot <= 30; slot++) {
          const m = state.memory.get(slot);
          const khz = m && m.hz ? Math.round(m.hz / 1000) : 9999;
          rows.push(`${String(slot).padStart(2, '0')},${String(khz).padStart(5, '0')},${m ? 1 : 0},${m && m.mode === 'AM' ? 2 : 0},0`);
        }
        sendText(`${rows.join('\r\n')}\r\n`);
        break;
      }
      case '?':
        sendText('\r\nETM at 01.01.1970 - 00:34 Local\r\n01 0000           8730  28\r\n');
        break;
      default: break;
    }
  }

  // Byte-level parser. Multi-character commands wait for their terminator;
  // Monster's unterminated ones (F<n>, *<n>, =X,<v>) end at the next
  // non-matching character or after a short quiet period, as its integer
  // reader does.
  const input = {
    pending: null, // { kind, body }
    idle: null,
    berndtLast: 0,
    berndtLine: '',
    kenwood: '',
    reset() { this.pending = null; this.berndtLine = ''; this.kenwood = ''; clearTimeout(this.idle); },
  };

  function finishPending() {
    const p = input.pending;
    input.pending = null;
    clearTimeout(input.idle);
    if (!p) return;
    if (p.kind === 'F') {
      if (cfg.firmware === 'monster') monsterSetFrequency(p.body);
      else { sendText(`F${p.body}\r\n`); setFrequency(p.body); }
    } else if (p.kind === '#') {
      const err = setMemory(p.body);
      if (err === null) sendText(`#${p.body}\r\n`);
    } else if (p.kind === 'theme') {
      sendText(`${p.body}${setTheme(p.body)}\r\n`);
    } else if (p.kind === '*') {
      const m = state.memory.get(Number(p.body));
      if (m && m.hz) {
        const idx = bands.findIndex(b => b.name === m.band);
        if (idx !== -1) { state.bandIdx = idx; band().mode = m.mode; setFrequency(String(m.hz)); }
      }
    } else if (p.kind === '=') {
      const [param, value] = p.body.split(',');
      if (param === 'B') { const idx = bands.findIndex(b => b.name === value); if (idx !== -1) state.bandIdx = idx; }
      if (param === 'M' && band().mode !== 'FM' && ['AM', 'LSB', 'USB'].includes(value)) band().mode = value;
      if (param === 'A') state.agc = Math.max(0, Math.min(AGC_MAX[group(mode())], Number(value) || 0));
    }
  }

  function armIdle(ms) {
    clearTimeout(input.idle);
    input.idle = setTimeout(finishPending, ms);
  }

  // Bytes that arrived while the port was off (see cfg.port).
  const offQueue = [];
  function setPort(next) {
    const wasOff = cfg.port === 'off';
    cfg.port = next;
    if (!wasOff || next === 'off') return;
    const queued = offQueue.splice(0);
    if (cfg.version < 247) for (const ch of queued) feed(ch);
  }

  // 2.47+ CAT mode: bytes gather up
  // to `;`; a lone `;` or line ending between commands is ignored; a frame
  // shorter than three bytes, with a control byte, or with an unknown name
  // is answered with the error reply `?;`. Replies carry no line ending.
  // Only ID is modelled beyond that: nothing the app sends ever reaches it.
  function kenwoodFeed(ch) {
    if (!input.kenwood && (ch === ';' || ch === '\r' || ch === '\n')) return;
    input.kenwood = (input.kenwood || '') + ch;
    if (ch !== ';') return;
    const frame = input.kenwood;
    input.kenwood = '';
    if (frame.length < 3 || /[^\x21-\x7e]/.test(frame)) return sendText('?;');
    if (frame === 'ID;') return sendText('ID019;');
    return sendText('?;');
  }

  function feed(ch) {
    if (cfg.firmware === 'silent' || cfg.firmware === 'unidentified') return;
    if (cfg.firmware === 'official' && cfg.port === 'cat') return kenwoodFeed(ch);
    if (cfg.firmware === 'official' && cfg.port === 'off') { offQueue.push(ch); return; }
    if (cfg.firmware === 'berndt') {
      if (ch === '\n' || ch === '\r') {
        const cmd = input.berndtLine.trim();
        input.berndtLine = '';
        if (cmd) berndtCommand(cmd);
      } else input.berndtLine += ch;
      return;
    }
    const p = input.pending;
    if (p) {
      if (p.kind === 'F' && ssbGrid()) {
        // 2.43+ frames every 'F' and '#' line up to CR or LF, then judges it.
        if (ch === '\r' || ch === '\n') return finishPending();
        p.body += ch;
        return;
      }
      if (p.kind === 'F' && cfg.firmware !== 'monster') {
        if (ch === '\r') return finishPending();
        if (/\d/.test(ch)) { p.body += ch; return; }
        input.pending = null;
        return showError('Expected newline');
      }
      if (p.kind === '#') {
        if (ch === '\r' || (ch === '\n' && ssbGrid())) return finishPending();
        p.body += ch;
        return;
      }
      if (p.kind === 'theme') {
        p.body += ch;
        if (p.body.length >= THEME_COLORS * 5) return finishPending();
        return armIdle(300);
      }
      if ((p.kind === 'F' || p.kind === '*') && /\d/.test(ch)) { p.body += ch; return armIdle(60); }
      if (p.kind === '=' && ch !== '\r' && ch !== '\n' && (p.body.length < 2 || /[\w.,-]/.test(ch))) { p.body += ch; return armIdle(60); }
      finishPending();
    }
    const themeChar = cfg.firmware === 'monster' || cfg.version < 234 ? '!' : '^';
    if (ch === 'F' && (cfg.firmware === 'monster' || cfg.version >= 234)) {
      input.pending = { kind: 'F', body: '' };
      if (cfg.firmware === 'monster') armIdle(60);
    } else if (ch === '#') input.pending = { kind: '#', body: '' };
    else if (ch === themeChar) {
      if (state.themeEditor) {
        sendText('Enter a string of hex colors (x0001x0002...): ');
        input.pending = { kind: 'theme', body: '' };
        armIdle(300);
      }
    } else if (cfg.firmware === 'monster' && (ch === '*' || ch === '=')) {
      input.pending = { kind: ch, body: '' };
      armIdle(60);
    } else single(ch);
  }

  // While the official firmware (and Monster, its fork) sends a screenshot it
  // reads nothing: serialLoop is inside remoteCaptureScreen. What the app
  // writes meanwhile waits in the USB buffer and is carried out after the
  // image, as seen on a real 2.41/2.42 radio.
  const held = [];
  function receive(bytes, via) {
    const text = decoder.decode(bytes);
    log.writes.push({ at: Date.now(), via, text });
    if (link?.busy && cfg.firmware !== 'berndt') {
      held.push(text);
      return;
    }
    for (const ch of text) feed(ch);
  }
  function drainHeld() {
    while (held.length && !link?.busy) for (const ch of held.shift()) feed(ch);
  }

  // ── Web Serial ─────────────────────────────────────────────────────
  class FakeSerialPort extends EventTarget {
    constructor() {
      super();
      this._open = false;
      this._readable = null;
      this._writable = null;
      this._controller = null;
      this.baudRate = null;
    }

    getInfo() { return { ...cfg.usbIds }; }

    async open(options) {
      log.opens += 1;
      if (this._open) throw new DOMException('The port is already open.', 'InvalidStateError');
      if (cfg.open === 'fail' || (cfg.open === 'failOnce' && log.opens === 1)) {
        throw new DOMException('Failed to open serial port.', 'NetworkError');
      }
      if (!options || !options.baudRate) throw new TypeError('baudRate is required');
      this._open = true;
      this.baudRate = options.baudRate;
      const port = this;
      const misclocked = options.baudRate !== cfg.deviceBaud;
      attach({
        kind: 'usb',
        busy: false,
        sendBytes(bytes) {
          const readable = port.readable; // re-created after a cancel, like Chromium
          void readable;
          if (!port._controller) return;
          let out = bytes;
          if (misclocked) {
            // A wrong line rate: bytes arrive, but never a line break.
            out = bytes.map(b => ((b * 73 + 41) & 0xff) | 0x80);
          }
          port._controller.enqueue(new Uint8Array(out));
        },
      });
    }

    get readable() {
      if (!this._open) return null;
      if (!this._readable) {
        this._readable = new ReadableStream({
          type: 'bytes',
          start: controller => { this._controller = controller; },
          cancel: () => { this._controller = null; this._readable = null; },
        });
      }
      return this._readable;
    }

    get writable() {
      if (!this._open) return null;
      if (!this._writable) {
        this._writable = new WritableStream({
          write: chunk => receive(chunk, 'usb'),
          abort: () => { this._writable = null; },
        });
      }
      return this._writable;
    }

    async close() {
      if (!this._open) throw new DOMException('The port is already closed.', 'InvalidStateError');
      if ((this._readable && this._readable.locked) || (this._writable && this._writable.locked)) {
        throw new TypeError('Cannot close a port with a locked stream.');
      }
      this._open = false;
      this._readable = null;
      this._writable = null;
      this._controller = null;
      detach();
    }

    // Test hook: the cable is pulled mid-session.
    _unplug() {
      if (!this._open) return;
      const controller = this._controller;
      this._open = false;
      this._controller = null;
      this._readable = null;
      this._writable = null;
      detach();
      if (controller) controller.error(new DOMException('The device has been lost.', 'NetworkError'));
      serial.dispatchEvent(new Event('disconnect'));
    }
  }

  const port = new FakeSerialPort();
  const serial = new EventTarget();
  serial.requestPort = async () => {
    if (cfg.picker === 'cancel') throw new DOMException('No port selected by the user.', 'NotFoundError');
    if (cfg.picker === 'error') throw new DOMException(cfg.pickerError.message, cfg.pickerError.name);
    return port;
  };
  serial.getPorts = async () => [port];

  // ── Web Bluetooth (Nordic UART Service) ────────────────────────────
  const tx = new EventTarget();
  tx.uuid = NUS.tx;
  tx.value = null;
  tx.notifying = false;
  tx.startNotifications = async () => { tx.notifying = true; return tx; };
  tx.stopNotifications = async () => { tx.notifying = false; return tx; };

  const rx = { uuid: NUS.rx };
  rx.writeValueWithoutResponse = async data => {
    if (!device.gatt.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
    receive(new Uint8Array(data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data), 'ble');
  };
  rx.writeValue = rx.writeValueWithoutResponse;

  const service = {
    uuid: NUS.service,
    getCharacteristic: async uuid => {
      if (uuid === NUS.rx) return rx;
      if (uuid === NUS.tx) return tx;
      throw new DOMException(`No Characteristics matching UUID ${uuid} found in Service.`, 'NotFoundError');
    },
  };

  const device = new EventTarget();
  device.id = cfg.bleId;
  device.name = cfg.bleName;
  device.gatt = {
    connected: false,
    device,
    connect: async () => {
      if (cfg.open === 'fail') throw new DOMException('Connection attempt failed.', 'NetworkError');
      device.gatt.connected = true;
      attach({
        kind: 'ble',
        busy: false,
        sendBytes(bytes) {
          if (!tx.notifying) return;
          for (let o = 0; o < bytes.length; o += BLE_NOTIFY_MAX) {
            const chunk = bytes.slice(o, o + BLE_NOTIFY_MAX);
            tx.value = new DataView(chunk.buffer);
            tx.dispatchEvent(new Event('characteristicvaluechanged'));
          }
        },
      });
      return device.gatt;
    },
    disconnect: () => {
      if (!device.gatt.connected) return;
      device.gatt.connected = false;
      detach();
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
    getPrimaryService: async uuid => {
      if (!device.gatt.connected) throw new DOMException('GATT Server is disconnected.', 'NetworkError');
      if (uuid !== NUS.service) throw new DOMException(`No Services matching UUID ${uuid} found in Device.`, 'NotFoundError');
      return service;
    },
  };

  const bluetooth = {
    getAvailability: async () => true,
    requestDevice: async options => {
      if (cfg.picker === 'cancel') throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError');
      if (cfg.picker === 'error') throw new DOMException(cfg.pickerError.message, cfg.pickerError.name);
      const wanted = (options && options.filters || []).some(f => (f.services || []).includes(NUS.service));
      if (!wanted) throw new DOMException('No device matches the filters.', 'NotFoundError');
      return device;
    },
  };

  const define = (name, value) => Object.defineProperty(target.navigator, name, { value, configurable: true });
  define('serial', cfg.serial ? serial : undefined);
  define('bluetooth', cfg.bluetooth ? bluetooth : undefined);

  // ── Test API ───────────────────────────────────────────────────────
  const api = {
    config: cfg,
    snapshot() {
      const b = band();
      return {
        connectedVia: link ? link.kind : null,
        band: b.name, mode: b.mode, frequencyHz: currentHz(),
        volume: state.volume, agc: state.agc, logOn: state.logOn, asleep: state.asleep, dialVolume: state.dialVolume,
        themeEditor: state.themeEditor, theme: [...state.theme],
        memory: [...state.memory.entries()].filter(([, m]) => m.hz).sort(([a], [c]) => a - c).map(([slot, m]) => ({ slot, ...m })),
        baudRate: port.baudRate,
      };
    },
    writes: () => log.writes.map(w => ({ ...w })),
    written: () => log.writes.map(w => w.text).join(''),
    clearWrites() { log.writes.length = 0; },
    /** How many `$` the radio has carried out (a `$` written during a screenshot waits until the image is out). */
    dumps: () => log.dumps,
    /** How many times the app called open() on the serial port. */
    opens: () => log.opens,
    /** Put raw text on the wire as if the radio had printed it (a stale or odd frame). */
    push(text) { sendText(text); },
    /** Change what the radio reports (signal, battery, stations) and send a frame now. */
    set(values = {}) {
      if ('voltage' in values) cfg.voltage = values.voltage;
      if ('stations' in values) cfg.stations = values.stations;
      if ('noise' in values) cfg.noise = values.noise;
      if ('volume' in values) state.volume = values.volume;
      if ('dialVolume' in values) state.dialVolume = values.dialVolume;
      if ('streaming' in values) state.logOn = values.streaming;
      if ('port' in values) setPort(values.port);
      emitFrame();
    },
    frame: emitFrame,
    /** A slot stored with the radio's own Memory menu: nothing goes on the wire, the app learns it only from `$`. */
    storeOnRadio(m) { state.memory.set(m.slot, { band: m.band, hz: m.hz, mode: m.mode, name: m.name ?? '' }); },
    push: text => sendText(text),
    unplug() {
      if (link && link.kind === 'usb') port._unplug();
      else if (link && link.kind === 'ble') device.gatt.disconnect();
    },
  };
  target.__fakeRadio = api;
  return api;
}

/** Named setups for the scenarios the specs use. */
export const RADIO_SCENARIOS = {
  official238: {},
  official241: { version: 241 },
  official242: { version: 242 },
  official248: { version: 248 },
  official250: { version: 250 },
  // RESONIK v2.48-r9: the official protocol plus a CW mode; reports a bare 248.
  resonik248: { version: 248, cw: true },
  // RESONIK PL+ (v2.45): the same, with seven bands after CB.
  resonikPl: {
    version: 245, cw: true,
    extraBands: [
      ['CB-PL', 'AM', 26960, 27400, 27180, 3], ['CB-DX', 'USB', 27405, 27995, 27555, 5],
      ['60MH', 'USB', 5352, 5366, 5357, 5], ['LW-PL', 'AM', 148, 285, 225, 2],
      ['NVTX', 'USB', 485, 525, 518, 5], ['VOLM', 'USB', 5400, 11400, 5450, 5], ['TIME', 'AM', 2495, 15005, 4996, 5],
    ],
  },
  officialDialVolume: { version: 250, dialVolume: true },
  officialCat: { version: 248, port: 'cat', streaming: false },
  officialPortOff: { version: 248, port: 'off', streaming: false },
  official238PortOff: { port: 'off', streaming: false },
  officialSilent: { streaming: false },
  official233: { version: 233 },
  monster: { firmware: 'monster', version: 233 },
  berndt: { firmware: 'berndt', streaming: false },
  unidentified: { firmware: 'unidentified' },
  silent: { firmware: 'silent' },
  baudMismatch: { deviceBaud: 9600 },
  pickerCancel: { picker: 'cancel' },
  bleNoAdapter: { picker: 'error', pickerError: { name: 'NotFoundError', message: 'Bluetooth adapter not available.' } },
  openFails: { open: 'fail' },
  openFailsOnce: { open: 'failOnce' },
  unsupported: { serial: false, bluetooth: false },
  bleOnly: { serial: false },
};
