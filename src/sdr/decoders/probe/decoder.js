// App code (not a port).
// The probe decoder: tests and e2e
// only, never in a production build. It detects a keyed tone and reports
// through every view the framework has, so each path runs without a real
// protocol: one list row per key-down, a table of tones, one image line
// per second of stream, fixed map points round the receiver, spots for the
// ADIF export. Audio (a Float32Array): a Goertzel filter at the tone. IQ
// ({ I, Q }, the target at DC): the same test at 0 Hz, i.e. a carrier.

const WINDOW_MS = 10;
const ON_RATIO = 0.4;
const OFF_RATIO = 0.2;
const HOLD_WINDOWS = 3;
const MAX_ROWS = 500;
const MAX_SPOTS = 50;
const IMAGE_W = 64;
const IMAGE_H = 32;
const DEFAULT_CENTRE = Object.freeze({ lat: 52.0, lon: 21.0 });
// Fixed points round the receiver: [north km, east km, heading].
const POINTS = Object.freeze([[50, 0, 0], [0, 100, 90], [-106, -106, 225]]);

/** A 4- or 6-character Maidenhead locator's centre (the probe's own: it imports nothing). */
export function probeGridCentre(grid) {
  if (typeof grid !== 'string' || !/^[A-R]{2}[0-9]{2}([a-x]{2})?$/i.test(grid)) return null;
  const g = grid.toUpperCase();
  let lon = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2;
  let lat = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]);
  if (g.length === 6) {
    lon += (g.charCodeAt(4) - 65) * (2 / 24) + 1 / 24;
    lat += (g.charCodeAt(5) - 65) * (1 / 24) + 0.5 / 24;
  } else {
    lon += 1;
    lat += 0.5;
  }
  return { lat, lon };
}

export function createDecoder({ rateHz, settings = {}, now = () => Date.now() } = {}) {
  let toneHz = settings.toneHz ?? 1000;
  let freqHz = settings.freqHz ?? null;
  let grid = settings.receiverGrid ?? null;
  let rate = rateHz;
  let windowLen = 0;
  let coeff = 0;
  let cosW = 1;
  let sinW = 0;
  // Goertzel state (audio) or running sums (IQ) of the current window.
  let s1 = 0;
  let s2 = 0;
  let sumI = 0;
  let sumQ = 0;
  let energy = 0;
  let filled = 0;
  let on = false;
  let pending = 0;
  let lineSamples = 0;
  let onWindows = 0;
  let windows = 0;
  const rows = [];
  let dropped = 0;
  let messages = 0;
  // Key-downs since the last reset (the table); `messages` never goes down.
  let count = 0;
  let lastAt = null;
  const spots = [];
  const rgba = new Uint8ClampedArray(IMAGE_W * IMAGE_H * 4);
  let lines = 0;
  let imageStart = null;
  let dirty = true;
  let view = null;

  function configure(r) {
    rate = r;
    windowLen = Math.max(16, Math.round((r * WINDOW_MS) / 1000));
    const w = (2 * Math.PI * toneHz) / r;
    coeff = 2 * Math.cos(w);
    cosW = Math.cos(w);
    sinW = Math.sin(w);
  }
  configure(rateHz);

  function clearWindow() {
    s1 = 0;
    s2 = 0;
    sumI = 0;
    sumQ = 0;
    energy = 0;
    filled = 0;
  }

  function keyDown() {
    messages += 1;
    count += 1;
    lastAt = now();
    rows.push({ key: `p${messages}`, atMs: lastAt, freqHz, text: `key down ${toneHz} Hz` });
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    spots.push({ call: 'PROBE1', freqHz: freqHz ?? 0, mode: 'CW', atMs: lastAt, grid: grid ?? undefined });
    if (spots.length > MAX_SPOTS) spots.shift();
    dirty = true;
  }

  function endWindow(ratio) {
    windows += 1;
    const want = on ? ratio > OFF_RATIO : ratio > ON_RATIO;
    if (want !== on) {
      pending += 1;
      if (pending >= HOLD_WINDOWS) {
        on = want;
        pending = 0;
        if (on) keyDown();
      }
    } else {
      pending = 0;
    }
    if (on) onWindows += 1;
  }

  function addLine() {
    if (imageStart === null) imageStart = now();
    const level = windows > 0 ? Math.round((255 * onWindows) / windows) : 0;
    const y = lines < IMAGE_H ? lines : IMAGE_H - 1;
    if (lines >= IMAGE_H) rgba.copyWithin(0, IMAGE_W * 4);
    for (let x = 0; x < IMAGE_W; x++) {
      const i = (y * IMAGE_W + x) * 4;
      rgba[i] = level;
      rgba[i + 1] = (x * 4) & 255;
      rgba[i + 2] = 255 - level;
      rgba[i + 3] = 255;
    }
    if (lines < IMAGE_H) lines += 1;
    onWindows = 0;
    windows = 0;
    dirty = true;
  }

  function tickStream(n) {
    lineSamples += n;
    if (lineSamples >= rate) {
      lineSamples -= rate;
      addLine();
    }
  }

  function processAudio(x) {
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      const s0 = v + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
      energy += v * v;
      if (++filled === windowLen) {
        const re = s1 - s2 * cosW;
        const im = s2 * sinW;
        const power = re * re + im * im;
        endWindow(energy > 0 ? power / ((energy * windowLen) / 2) : 0);
        clearWindow();
      }
    }
    tickStream(x.length);
  }

  function processIq(I, Q) {
    for (let i = 0; i < I.length; i++) {
      sumI += I[i];
      sumQ += Q[i];
      energy += I[i] * I[i] + Q[i] * Q[i];
      if (++filled === windowLen) {
        endWindow(energy > 0 ? (sumI * sumI + sumQ * sumQ) / (energy * windowLen) : 0);
        clearWindow();
      }
    }
    tickStream(I.length);
  }

  function mapView() {
    const centre = probeGridCentre(grid) ?? DEFAULT_CENTRE;
    const kmLat = 1 / 110.574;
    const kmLon = 1 / (111.32 * Math.cos((centre.lat * Math.PI) / 180));
    const at = lastAt ?? 0;
    const points = POINTS.map(([n, e, heading], i) => ({
      key: `pt${i + 1}`,
      lat: centre.lat + n * kmLat,
      lon: centre.lon + e * kmLon,
      label: `P${i + 1}`,
      headingDeg: heading,
      atMs: at,
    }));
    return { points, tracks: [{ key: 'tr1', coords: points.map(p => [p.lat, p.lon, p.atMs]) }] };
  }

  return {
    process(block, blockRate) {
      if (blockRate && blockRate !== rate) {
        configure(blockRate);
        clearWindow();
      }
      if (block instanceof Float32Array) processAudio(block);
      else processIq(block.I, block.Q);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({
        list: { rows: rows.slice(), dropped },
        table: {
          columns: [
            { key: 'tone', labelKey: 'probe.tone', kind: 'hz' },
            { key: 'count', labelKey: 'probe.count', kind: 'int' },
            { key: 'last', labelKey: 'probe.last', kind: 'time' },
          ],
          rows: count > 0 ? [{ key: String(toneHz), cells: { tone: toneHz, count, last: lastAt } }] : [],
        },
        image: { width: IMAGE_W, height: IMAGE_H, lines, rgba: rgba.slice(), meta: { mode: 'probe', startedAt: imageStart, freqHz } },
        map: mapView(),
        spots: spots.slice(),
      });
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.toneHz !== undefined && next.toneHz !== toneHz) {
        toneHz = next.toneHz;
        configure(rate);
        clearWindow();
      }
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      if (next.receiverGrid !== undefined) grid = next.receiverGrid;
      dirty = true;
    },
    reset() {
      clearWindow();
      on = false;
      pending = 0;
      rows.length = 0;
      dropped = 0;
      spots.length = 0;
      rgba.fill(0);
      lines = 0;
      imageStart = null;
      lineSamples = 0;
      onWindows = 0;
      windows = 0;
      lastAt = null;
      count = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      spots.length = 0;
      view = null;
    },
  };
}
