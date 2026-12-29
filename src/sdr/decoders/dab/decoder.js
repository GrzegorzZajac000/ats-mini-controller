// App code (not a port).
// ETSI EN 300 401 (DAB): the `dab` decoder inside its Worker.
// It takes the complex capture at
// exactly 2.048 MS/s, moves the run's target block to 0 Hz with its own
// phase accumulator (no dsp/filters.js), and runs the OFDM
// (ofdm.js), the FIC (fic.js), the FIGs (fig.js) into the ensemble table
// (ensemble.js). With the hidden `service` setting on a playable
// service (DAB+, no conditional access), only the FIC's and that
// sub-channel's symbols are demodulated (ofdm.setSymbols), its CIFs go
// through the MSC (msc.js), the super frame (superframe.js), the PAD's
// dynamic label (pad.js) and WebCodecs (aac.js), whose 48 kHz PCM is
// posted out (`postAudio`). A CA service is never decoded: no MSC, no
// AU reaches the AudioDecoder. snapshot().nowPlaying says what plays;
// the label also fills that service row's `dls` cell.
//
// The run's target: settings.freqHz snapped to the nearest Band III block
// centre (EN 300 401 Annex B: 5A–13F with 10N, 11N, 12N) within ±100 kHz;
// the capture's centre comes in `control({ type: 'capture', rateHz,
// centreHz })` messages (worker.js reads them off the block messages).

import { createOfdm } from './ofdm.js';
import { createFic } from './fic.js';
import { parseFib } from './fig.js';
import { COLUMNS, createEnsemble } from './ensemble.js';
import { DAB_MODE_I } from './tables.js';
import { createMsc, subchannelPlan, symbolRanges } from './msc.js';
import { createSuperframe } from './superframe.js';
import { createAacOutput, extractPad } from './aac.js';
import { createPadProcessor } from './pad.js';

const DAB_FIC_SYMBOLS = DAB_MODE_I.ficSymbols;
const isF32 = x => Object.prototype.toString.call(x) === '[object Float32Array]';
const { ficBits: FIC_BITS, cifBits: CIF_BITS, cifs: CIFS } = DAB_MODE_I;

export { COLUMNS };

export const DAB_RATE_HZ = 2_048_000;
const SNAP_HZ = 100_000;

/** Band III blocks, EN 300 401 Annex B (name, centre Hz). */
export const BAND_III_BLOCKS = Object.freeze([
  ['5A', 174_928_000], ['5B', 176_640_000], ['5C', 178_352_000], ['5D', 180_064_000],
  ['6A', 181_936_000], ['6B', 183_648_000], ['6C', 185_360_000], ['6D', 187_072_000],
  ['7A', 188_928_000], ['7B', 190_640_000], ['7C', 192_352_000], ['7D', 194_064_000],
  ['8A', 195_936_000], ['8B', 197_648_000], ['8C', 199_360_000], ['8D', 201_072_000],
  ['9A', 202_928_000], ['9B', 204_640_000], ['9C', 206_352_000], ['9D', 208_064_000],
  ['10A', 209_936_000], ['10N', 210_096_000], ['10B', 211_648_000], ['10C', 213_360_000], ['10D', 215_072_000],
  ['11A', 216_928_000], ['11N', 217_088_000], ['11B', 218_640_000], ['11C', 220_352_000], ['11D', 222_064_000],
  ['12A', 223_936_000], ['12N', 224_096_000], ['12B', 225_648_000], ['12C', 227_360_000], ['12D', 229_072_000],
  ['13A', 230_784_000], ['13B', 232_496_000], ['13C', 234_208_000], ['13D', 235_776_000], ['13E', 237_488_000], ['13F', 239_200_000],
].map(Object.freeze));

/** The block whose centre is nearest `freqHz` within ±100 kHz: { block, freqHz }, else { block: null, freqHz }. */
export function snapToBlock(freqHz) {
  if (!Number.isFinite(freqHz)) return { block: null, freqHz: null };
  let best = null;
  for (const [name, hz] of BAND_III_BLOCKS) {
    const d = Math.abs(hz - freqHz);
    if (d <= SNAP_HZ && (!best || d < best.d)) best = { d, name, hz };
  }
  return best ? { block: best.name, freqHz: best.hz } : { block: null, freqHz };
}

/**
 * @param {{ rateHz?: number, settings?: object, now?: () => number,
 *   postAudio?: (msg: object, transfer: Transferable[]) => void,
 *   audio?: { AudioDecoder?: Function, EncodedAudioChunk?: Function } }} options
 * `audio` is WebCodecs (globalThis's by default; a test passes a double).
 */
export function createDecoder({ rateHz = DAB_RATE_HZ, settings = {}, now = Date.now, postAudio = null, audio = globalThis } = {}) {
  let captureRate = rateHz;
  let centreHz = null;
  let target = snapToBlock(settings.freqHz);
  let service = Number.isFinite(settings.service) ? settings.service : 0;
  // The shift: phase in cycles (float64, wrapped) and the step per sample.
  let shiftStep = 0;
  let shiftPhase = 0;
  let sI = new Float32Array(0);
  let sQ = new Float32Array(0);

  const counters = { messages: 0, frames: 0, syncLost: 0, rateRefused: 0 };
  const ensemble = createEnsemble();
  let blockAtMs = 0;
  const fic = createFic({
    onFib(bytes) {
      counters.messages += 1;
      ensemble.stamp(blockAtMs);
      parseFib(bytes, ensemble.handler);
    },
  });
  // The chosen service's audio path, built when the table knows its sub-channel.
  let play = null; // { sid, subKey, msc, superframe, pad, offset, bits } or null
  let dls = null;
  let dlsFor = 0;
  const audioCounts = { superframesOk: 0, rsFixed: 0, rsFail: 0, fireFail: 0, ausOk: 0, ausBad: 0 };
  const aac = createAacOutput({ codec: audio, post: (msg, transfer) => postAudio?.(msg, transfer) });
  let lastSyncLost = 0;

  const ofdm = createOfdm({
    onFrame(soft) {
      counters.frames += 1;
      fic.decodeFrame(soft);
      choose();
      const lost = ofdm.stats().syncLost;
      if (lost !== lastSyncLost) {
        // A lost frame breaks the CIF sequence: the de-interleaver and super frame start over.
        lastSyncLost = lost;
        if (play) {
          play.msc.reset();
          play.superframe.reset();
        }
      }
      if (!play) return;
      for (let c = 0; c < CIFS; c++) {
        const from = FIC_BITS + c * CIF_BITS + play.offset;
        const frame = play.msc.pushCif(soft.subarray(from, from + play.bits));
        if (frame) play.superframe.push(frame);
      }
    },
  });
  // The table needs the FIC's three symbols only; a chosen service adds its sub-channel's.
  ofdm.setSymbols([[0, DAB_FIC_SYMBOLS]]);
  let symbolCount = DAB_FIC_SYMBOLS;

  function setSymbols(ranges) {
    ofdm.setSymbols(ranges);
    const wanted = new Set();
    for (const [a, b] of ranges) for (let l = a; l < b; l++) wanted.add(l);
    symbolCount = wanted.size;
  }

  function stopPlay() {
    if (play) {
      foldCounts(play.superframe.stats());
      play = null;
    }
    setSymbols([[0, DAB_FIC_SYMBOLS]]);
  }

  function foldCounts(st) {
    for (const k of Object.keys(audioCounts)) audioCounts[k] += st[k] ?? 0;
  }

  /** The row of the chosen service, if the table has it. */
  function chosenRow() {
    if (!service) return null;
    return ensemble.build().rows.find(r => r.serviceId === service) ?? null;
  }

  /** Builds, keeps or drops the audio path for the `service` setting (after each frame's FIC). */
  function choose() {
    const row = chosenRow();
    const sc = row ? ensemble.subchannelOf(service) : null;
    const playable = row && !row.cells.encrypted && row.cells.codec === 'aac';
    if (!playable || !sc || !subchannelPlan(sc)) {
      if (play) {
        stopPlay();
        aac.close();
      }
      return;
    }
    const subKey = `${sc.id}/${sc.start}/${sc.long}/${sc.uepIndex}/${sc.option}/${sc.level}/${sc.size}`;
    if (play && play.sid === service && play.subKey === subKey) return;
    if (play) {
      stopPlay();
      aac.close();
    }
    const msc = createMsc(sc);
    const sid = service;
    const pad = createPadProcessor({
      onLabel: text => setDls(sid, text),
      onCommand: () => setDls(sid, ''),
    });
    const superframe = createSuperframe({
      onHeader: h => aac.configure(h),
      onAu: au => {
        // Guard: an AU of a service the FIC marks encrypted never reaches the codec.
        if (play?.sid !== sid) return;
        const p = extractPad(au);
        if (p) pad.process(p.fpad, p.xpad);
        aac.decode(au, blockAtMs);
      },
    });
    play = { sid, subKey, msc, superframe, pad, offset: msc.plan.startBit, bits: msc.plan.bits };
    setSymbols(symbolRanges(sc));
  }

  function setDls(sid, text) {
    if (dlsFor === sid && dls === text) return;
    dlsFor = sid;
    dls = text;
    view = null;
  }

  let view = null;
  let viewFor = null;
  let viewKey = '';

  function retarget() {
    ensemble.setTarget(target.freqHz, target.block);
    const offset = centreHz === null || target.freqHz === null ? 0 : target.freqHz - centreHz;
    shiftStep = -offset / DAB_RATE_HZ;
  }
  retarget();

  function restart() {
    ofdm.reset();
    ensemble.clear();
    shiftPhase = 0;
    view = null;
    if (play) {
      stopPlay();
      aac.close();
    }
    dls = null;
    dlsFor = 0;
  }

  /** x · e^{j2π(phase + n·step)} into the scratch buffers. */
  function shift(I, Q) {
    const n = I.length;
    if (sI.length < n) {
      sI = new Float32Array(n);
      sQ = new Float32Array(n);
    }
    const w = 2 * Math.PI * shiftStep;
    const cs = Math.cos(w);
    const sn = Math.sin(w);
    let c = Math.cos(2 * Math.PI * shiftPhase);
    let s = Math.sin(2 * Math.PI * shiftPhase);
    for (let k = 0; k < n; k++) {
      const r = I[k];
      const q = Q[k];
      sI[k] = r * c - q * s;
      sQ[k] = r * s + q * c;
      const c2 = c * cs - s * sn;
      s = c * sn + s * cs;
      c = c2;
    }
    shiftPhase = (shiftPhase + n * shiftStep) % 1;
    return [sI.subarray(0, n), sQ.subarray(0, n)];
  }

  return {
    /** The capture's rate and centre (sent on the first block and on any change). */
    control(msg) {
      if (!msg || msg.type !== 'capture') return;
      const rate = Number(msg.rateHz);
      const centre = Number(msg.centreHz);
      if (Number.isFinite(rate) && rate !== captureRate) {
        captureRate = rate;
        restart();
      }
      if (Number.isFinite(centre) && centre !== centreHz) {
        const moved = centreHz !== null;
        centreHz = centre;
        retarget();
        if (moved) restart();
      }
    },
    process(block, blockRate, atMs) {
      // By tag, not instanceof: a block that crossed a realm (a structured clone) is another Float32Array.
      if (!block || !isF32(block.I) || !isF32(block.Q)) return;
      const rate = blockRate ?? captureRate;
      if (Math.abs(rate - DAB_RATE_HZ) >= 1) {
        counters.rateRefused += 1;
        return;
      }
      blockAtMs = Number.isFinite(atMs) ? atMs : now();
      const n = Math.min(block.I.length, block.Q.length);
      let I = block.I.subarray(0, n);
      let Q = block.Q.subarray(0, n);
      if (shiftStep !== 0) [I, Q] = shift(I, Q);
      ofdm.process(I, Q);
    },
    snapshot() {
      const built = ensemble.build();
      const row = service ? built.rows.find(r => r.serviceId === service) ?? null : null;
      const header = aac.header;
      const status = row ? (row.cells.encrypted ? 'encrypted' : row.cells.codec !== 'aac' ? 'idle' : aac.status) : 'idle';
      const text = row && dlsFor === service ? dls : null;
      const key = row ? `${service}|${status}|${text}|${header ? `${header.dacRate}/${header.sbr}/${header.ps}` : ''}` : '';
      if (view && viewFor === built && viewKey === key) return view;
      viewFor = built;
      viewKey = key;
      const rows = text === null || !row
        ? built.rows
        : Object.freeze(built.rows.map(r => (r === row ? Object.freeze({ ...r, cells: Object.freeze({ ...r.cells, dls: text }) }) : r)));
      const nowPlaying = row
        ? Object.freeze({
          serviceId: service,
          label: row.cells.label,
          dls: text,
          codec: row.cells.codec,
          sampleRateHz: header?.dacRate ?? null,
          sbr: header?.sbr ?? false,
          ps: header?.ps ?? false,
          status,
        })
        : null;
      view = Object.freeze({
        table: Object.freeze({ columns: COLUMNS, rows }),
        ensemble: built.ensemble,
        nowPlaying,
      });
      return view;
    },
    stats() {
      const o = ofdm.stats();
      const f = fic.stats();
      return {
        messages: counters.messages,
        fibOk: f.fibOk,
        fibBad: f.fibBad,
        frames: o.frames,
        syncLost: o.syncLost,
        rateRefused: counters.rateRefused,
        encrypted: ensemble.encryptedCount(),
        ...superframeCounts(),
        // The queue's pads and drops are counted by the host, not in the worker.
        audioUnderruns: 0,
        audioOverruns: 0,
      };
    },
    setSettings(next = {}) {
      if (Number.isFinite(next.service) && next.service !== service) {
        service = next.service;
        view = null;
        choose();
      }
      if (next.freqHz !== undefined) {
        const t = snapToBlock(next.freqHz);
        if (t.freqHz !== target.freqHz) {
          target = t;
          retarget();
          restart();
        }
      }
    },
    /** The `service` setting (the one whose audio is decoded; 0 = none). */
    get service() {
      return service;
    },
    reset() {
      restart();
    },
    dispose() {
      restart();
      aac.close();
      sI = new Float32Array(0);
      sQ = new Float32Array(0);
    },
    /** How many of the 75 data symbols are demodulated now (the FIC's 3, plus a chosen service's). */
    symbols() {
      return symbolCount;
    },
  };

  function superframeCounts() {
    const out = { ...audioCounts };
    if (play) {
      const st = play.superframe.stats();
      for (const k of Object.keys(out)) out[k] += st[k] ?? 0;
    }
    return out;
  }
}
