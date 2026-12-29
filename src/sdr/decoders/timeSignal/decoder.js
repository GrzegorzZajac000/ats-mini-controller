// App code (not a port).
// Standard time and frequency broadcasts on the `iq` tap at about 2 kS/s:
// DCF77, MSF, WWVB, JJY, WWV/WWVH and e-CzasPL (formats.js, eczas.js). One
// feature per 5 ms: the carrier's envelope, or for WWV the strength of the
// 100 Hz subcarrier over one cycle. A per-bin average over the second finds
// where the second's edge falls; each second is then read at fixed offsets
// from that edge, which holds up in noise better than timing single pulses. A
// minute is shown only once the next minute agrees with it, so a noisy frame
// that passes a parity check never reaches the list. Rows are exported like
// any decoder's.
import { createEczas } from './eczas.js';
import { TIME_FORMATS, TIME_STATIONS, stationsAt } from './formats.js';

const DECIM = 10; // 2 kS/s to 200 features/s
const SEC = 200; // features a second
const MS_PER_FEATURE = 5;
const RING = 512;
const RING_MASK = RING - 1;
const LEVEL_DECAY = 1 / 2000;
const FOLD_GAIN = 0.12;
const LOCK_AFTER_FEATURES = 10 * SEC;
const EDGE_REACH = 4; // features each side of the edge
const MIN_EDGE_SCORE = 1.2;
const ANCHOR_REACH = 4;
const ANCHOR_STRIKES = 3;
const MAX_HISTORY = 240;
const KEEP_HISTORY = 180;
const SUBCARRIER_HZ = 100;
const CYCLE = 20; // samples of one 100 Hz cycle at 2 kS/s
const MAX_ROWS = 200;

const pad = (v, n = 2) => String(v).padStart(n, '0');
function utcLabel(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function createPipeline(id, onFrame) {
  const format = TIME_FORMATS[id];
  const fold = new Float32Array(SEC);
  const ring = new Float32Array(RING);
  let high = null;
  let low = null;
  let n = 0;
  let edge = null; // the feature index of the next edge to read
  let strikes = 0;
  const vals = [];
  const edges = [];

  function findEdge() {
    let best = -1;
    let bestScore = 0;
    const sign = format.edge === 'fall' ? 1 : -1;
    for (let b = 0; b < SEC; b++) {
      let score = 0;
      for (let k = 1; k <= EDGE_REACH; k++) score += sign * (fold[(b - k + SEC) % SEC] - fold[(b + k - 1) % SEC]);
      if (score > bestScore) { bestScore = score; best = b; }
    }
    return bestScore >= MIN_EDGE_SCORE ? best : -1;
  }

  function reanchor() {
    const bin = findEdge();
    if (bin < 0) return;
    const shift = Math.round(format.edgeShiftMs / MS_PER_FEATURE);
    const target = (bin - shift + SEC) % SEC;
    if (edge === null) {
      edge = n - (n % SEC) + target;
      if (edge <= n - SEC) edge += SEC;
      return;
    }
    let delta = target - (edge % SEC);
    if (delta > SEC / 2) delta -= SEC;
    if (delta < -SEC / 2) delta += SEC;
    if (Math.abs(delta) <= ANCHOR_REACH) {
      edge += Math.sign(delta);
      strikes = 0;
    } else if (++strikes >= ANCHOR_STRIKES) {
      edge += delta;
      strikes = 0;
      vals.length = 0;
      edges.length = 0;
    }
  }

  function readSecond(nowMs) {
    const at = edge;
    const edgeMs = nowMs - (n - 1 - at) * MS_PER_FEATURE;
    const mean = (fromMs, toMs) => {
      const a = at + Math.round(fromMs / MS_PER_FEATURE);
      const b = at + Math.round(toMs / MS_PER_FEATURE);
      let sum = 0;
      for (let s = a; s < b; s++) sum += ring[s & RING_MASK];
      return sum / (b - a);
    };
    vals.push(format.classify(mean));
    edges.push(edgeMs);
    if (vals.length > MAX_HISTORY) {
      vals.splice(0, vals.length - KEEP_HISTORY);
      edges.splice(0, edges.length - KEEP_HISTORY);
    }
    const r = format.frame(vals, edges, new Date(edgeMs).getUTCFullYear());
    if (r) onFrame(id, format.label, r);
    edge += SEC;
  }

  return {
    subcarrier: format.subcarrier === true,
    step(x, nowMs) {
      if (high === null) { high = x; low = x; }
      const span = high - low;
      high = Math.max(x, high - span * LEVEL_DECAY);
      low = Math.min(x, low + span * LEVEL_DECAY);
      const width = high - low;
      const v = width > 1e-12 ? (x - low) / width : 0;
      ring[n & RING_MASK] = v;
      fold[n % SEC] += (v - fold[n % SEC]) * FOLD_GAIN;
      n += 1;
      if (n >= LOCK_AFTER_FEATURES && n % SEC === 0) reanchor();
      while (edge !== null && n - 1 >= edge + SEC - 1) {
        if (n - 1 - edge >= RING - 1) { edge += SEC; continue; } // fell behind the ring
        readSecond(nowMs);
      }
    },
  };
}

export function createDecoder({ rateHz = 2_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let station = TIME_STATIONS.includes(settings.station) ? settings.station : 'auto';
  const rows = [];
  let serial = 0;
  let dropped = 0;
  let messages = 0;
  let dirty = false;
  const makeView = () => Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
  let view = makeView();

  let confirms = new Map(); // format id -> { utcMs }
  let lastShown = null;

  function emit(label, r) {
    if (lastShown === r.utcMs) return;
    lastShown = r.utcMs;
    serial += 1;
    messages += 1;
    const utc = utcLabel(r.utcMs);
    const clockMs = Math.round(r.refAtMs - r.utcMs);
    const labels = [['SdrDecoderTimeSignal.rows.fix', { station: label, utc, clockMs }]];
    const texts = [`${label}: ${utc} UTC, receiver clock ${clockMs} ms`];
    if (r.leapSoon) { labels.push(['SdrDecoderTimeSignal.rows.leapSoon', {}]); texts.push('leap second announced'); }
    if (r.dstSoon) { labels.push(['SdrDecoderTimeSignal.rows.dstSoon', {}]); texts.push('clock change announced'); }
    rows.push(Object.freeze({
      key: `s${serial}`,
      atMs: Math.round(r.refAtMs),
      freqHz,
      station: label,
      utcMs: r.utcMs,
      utc,
      zoneH: r.zoneH,
      clockMs,
      text: texts.join(' · '),
      labels,
    }));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    dirty = true;
  }

  function onFrame(id, label, r) {
    const prev = confirms.get(id);
    confirms.set(id, { utcMs: r.utcMs });
    if (prev && r.utcMs === prev.utcMs + 60_000) emit(label, r);
  }

  const wanted = () => (station === 'auto' ? stationsAt(freqHz) : [station]);
  let active = null;
  let pipelines = [];
  let eczas = null;
  let phase = 0;
  const step = (2 * Math.PI * SUBCARRIER_HZ) / rateHz;
  const cycleRe = new Float32Array(CYCLE);
  const cycleIm = new Float32Array(CYCLE);
  let cycleAt = 0;
  let runRe = 0;
  let runIm = 0;
  let envSum = 0;
  let subSum = 0;
  let count = 0;

  function rebuild() {
    const ids = wanted();
    const key = ids.join(',');
    if (key === active) return;
    active = key;
    confirms = new Map();
    pipelines = ids.filter(id => id !== 'eczas').map(id => createPipeline(id, onFrame));
    eczas = ids.includes('eczas') ? createEczas({ onTime: r => emit('e-CzasPL', r) }) : null;
  }
  rebuild();

  return {
    process(block, blockRate, atMs) {
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const rate = blockRate > 0 && Number.isFinite(blockRate) ? blockRate : rateHz;
      const msPer = 1000 / rate;
      const { I, Q } = block;
      if (eczas) eczas.process(I, Q, t0, msPer);
      if (pipelines.length === 0) return;
      for (let i = 0; i < I.length; i++) {
        const e = Math.hypot(I[i], Q[i]);
        const re = e * Math.cos(phase);
        const im = -e * Math.sin(phase);
        phase = (phase + step) % (2 * Math.PI);
        runRe += re - cycleRe[cycleAt];
        runIm += im - cycleIm[cycleAt];
        cycleRe[cycleAt] = re;
        cycleIm[cycleAt] = im;
        cycleAt = cycleAt + 1 === CYCLE ? 0 : cycleAt + 1;
        envSum += e;
        subSum += Math.hypot(runRe, runIm);
        if (++count < DECIM) continue;
        const nowMs = t0 + (i + 1) * msPer;
        for (const p of pipelines) p.step((p.subcarrier ? subSum : envSum) / DECIM, nowMs);
        envSum = 0;
        subSum = 0;
        count = 0;
      }
    },
    snapshot() {
      if (dirty) {
        dirty = false;
        view = makeView();
      }
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      if (next.station !== undefined) station = TIME_STATIONS.includes(next.station) ? next.station : 'auto';
      rebuild();
    },
    reset() {
      active = null;
      rebuild();
      lastShown = null;
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      pipelines = [];
      eczas = null;
      view = makeView();
    },
  };
}
