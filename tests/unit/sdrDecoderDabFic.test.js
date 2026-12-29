// App code (not a port).
// The DAB FIC (fic.js on
// fec/viterbi.js), the FIGs (fig.js, FIG 0/17 in ensemble.js), the
// ensemble table (ensemble.js), the decoder (decoder.js), its Worker
// wrapper (worker.js) and load.js, against helpers/dabTestSignal.js (a
// second transcription of ETSI EN 300 401, importing nothing from
// src/sdr/decoders). The FIC budget (≤ 0.1×) and the FIC rows.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crc16 as crcApp, crc16Ok } from '@/sdr/decoders/dab/crc.js';
import { createFic } from '@/sdr/decoders/dab/fic.js';
import { parseFib } from '@/sdr/decoders/dab/fig.js';
import { COLUMNS, createEnsemble, parseFig0_17 } from '@/sdr/decoders/dab/ensemble.js';
import { BAND_III_BLOCKS, createDecoder, snapToBlock } from '@/sdr/decoders/dab/decoder.js';
import { installDabWorker } from '@/sdr/decoders/dab/worker.js';
import * as load from '@/sdr/decoders/dab/load.js';
import { decodeCharset } from '@/sdr/decoders/dab/tables.js';
import {
  FRAME, TEST_SERVICES, dabSignal, encodeFicGroup, ensembleFigs, fib, fig0_1, fig0_10, fig0_17, fig0_2, fig0_9, fig1_1, packFibs, rng,
} from './helpers/dabTestSignal.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const BLOCK_10B = 211_648_000;

/** A FIC group's bits as the OFDM's soft values (±100), with `flips` of them inverted. */
function softOf(bits, { flips = 0, seed = 3 } = {}) {
  const r = rng(seed);
  const out = new Int8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = bits[i] ? 100 : -100;
  for (let f = 0; f < flips; f++) {
    const i = Math.floor(r.uni() * bits.length);
    out[i] = -out[i];
  }
  return out;
}

/** Runs a decoder over a signal in 131 072-sample blocks. */
function feed(decoder, sig, { from = 0, atMs = 1_000_000 } = {}) {
  for (let at = from; at < sig.I.length; at += 131_072) {
    decoder.process({ I: sig.I.subarray(at, at + 131_072), Q: sig.Q.subarray(at, at + 131_072) }, 2_048_000, atMs + (at * 1000) / 2_048_000);
  }
}

function decoderOn(sig, { centreHz = BLOCK_10B, freqHz = BLOCK_10B } = {}) {
  const d = createDecoder({ rateHz: 2_048_000, settings: { freqHz, service: 0 } });
  d.control({ type: 'capture', rateHz: 2_048_000, centreHz });
  feed(d, sig);
  return d;
}

const fibRate = s => s.fibOk / Math.max(1, s.fibOk + s.fibBad);

describe('dab CRC-16 (EN 300 401 §5.2.1)', () => {
  it('is CRC-16/GENIBUS (0x1021, init FFFF, out FFFF): "123456789" → 0xD64E', () => {
    expect(crcApp(new TextEncoder().encode('123456789'))).toBe(0xd64e);
  });

  it('accepts the transcription\'s FIBs and refuses a flipped bit', () => {
    const f = fib([fig0_9({ ecc: 0xe2 })]);
    expect(crc16Ok(f, 0, 32)).toBe(true);
    f[3] ^= 0x10;
    expect(crc16Ok(f, 0, 32)).toBe(false);
  });
});

describe('dab FIC: depuncture, Viterbi, energy dispersal, CRC (EN 300 401 §11.2, §10)', () => {
  it('a clean group gives back its three FIBs byte for byte', () => {
    const { fibs } = packFibs(ensembleFigs(), 12);
    const got = [];
    const fic = createFic({ onFib: (bytes, i) => got.push([i, Array.from(bytes)]) });
    const soft = new Int8Array(9216);
    for (let g = 0; g < 4; g++) soft.set(softOf(encodeFicGroup(fibs.slice(g * 3, g * 3 + 3))), g * 2304);
    fic.decodeFrame(soft);
    expect(got.map(([i]) => i)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    got.forEach(([i, bytes]) => expect(bytes).toEqual(Array.from(fibs[i].subarray(0, 30))));
    expect(fic.stats()).toEqual({ fibOk: 12, fibBad: 0 });
  });

  it('corrects scattered errors (3 % of the coded bits flipped) and counts what it cannot', () => {
    const { fibs } = packFibs(ensembleFigs(), 3);
    const bits = encodeFicGroup(fibs);
    const soft = new Int8Array(9216);
    soft.set(softOf(bits, { flips: 69, seed: 9 }), 0);
    // Group 2: pure garbage: no CRC passes.
    const r = rng(4);
    for (let i = 2304; i < 4608; i++) soft[i] = r.uni() < 0.5 ? 90 : -90;
    const fic = createFic({ onFib: () => {} });
    fic.decodeFrame(soft);
    expect(fic.stats().fibOk).toBeGreaterThanOrEqual(3);
    expect(fic.stats().fibBad).toBeGreaterThanOrEqual(3);
  });
});

describe('dab FIGs and the ensemble table', () => {
  it('FIG 0/17 (own parser, v2.1.1 layout and the v1 language / complementary bytes)', () => {
    expect(parseFig0_17(Uint8Array.from([0x31, 0x01, 0x00, 0x0a, 0x31, 0x02, 0x80, 0x01]))).toEqual([
      { sid: 0x3101, sd: 0, pty: 10 },
      { sid: 0x3102, sd: 1, pty: 1 },
    ]);
    // v1: the language flag adds a language byte before the code, the CC flag a byte after it.
    expect(parseFig0_17(Uint8Array.from([0x31, 0x03, 0x30, 0x20, 0x04, 0x05]))).toEqual([{ sid: 0x3103, sd: 0, pty: 4 }]);
    // A cut entry stops the parse.
    expect(parseFig0_17(Uint8Array.from([0x31, 0x01, 0x00]))).toEqual([]);
  });

  it('EBU Latin labels (TS 101 756 Annex C) and the abbreviation flags', () => {
    expect(decodeCharset(Uint8Array.from([0x5e, 0x10, 0x60, 0x24]), 0)).toBe('ŁąĄł');
    const seen = [];
    parseFib(fib([fig1_1({ sid: 0x3101, label: 'RADIO ONE', flags: 0xf800 })]).subarray(0, 30), { label: l => seen.push(l) });
    expect(seen).toEqual([{ kind: 'service', id: 0x3101, label: 'RADIO ONE', shortLabel: 'RADIO', charset: 0 }]);
  });

  it('FIG 0/1, 0/2 (with CA), 0/9 and 0/10 fields', () => {
    const got = [];
    const h = new Proxy({}, { get: (_t, name) => fields => got.push([name, fields]) });
    parseFib(fib([fig0_1([{ id: 1, start: 0, eep: { option: 0, level: 2, size: 72 } }, { id: 2, start: 72, uep: 24 }])]).subarray(0, 30), h);
    parseFib(fib([fig0_2([{ sid: 0x3103, caId: 2, components: [{ type: 63, subch: 3, ca: true }] }])]).subarray(0, 30), h);
    parseFib(fib([fig0_9({ ltoHalfHours: -3, ecc: 0xe2, interTable: 1 }), fig0_10(Date.UTC(2026, 9, 29, 21, 5, 7, 250))]).subarray(0, 30), h);
    expect(got).toEqual([
      ['subchannel', { id: 1, start: 0, long: true, option: 0, level: 2, size: 72 }],
      ['subchannel', { id: 2, start: 72, long: false, tableSwitch: 0, uepIndex: 24 }],
      ['component', { sid: 0x3103, pd: 0, caId: 2, tmid: 0, type: 63, subch: 3, primary: true, ca: true }],
      ['country', { ltoMin: -90, ecc: 0xe2, interTable: 1 }],
      ['dateTime', { mjd: 61_342, hours: 21, minutes: 5, seconds: 7, ms: 250, lsi: 0, long: true }],
    ]);
    expect(fig0_17).toBeTypeOf('function');
  });

  it('fuzz: random, bit-flipped and cut FIBs never throw, in fig.js or ensemble.js', () => {
    const r = rng(77);
    const e = createEnsemble();
    const base = packFibs(ensembleFigs(), 24).fibs;
    for (let t = 0; t < 20_000; t++) {
      let bytes;
      if (t % 3 === 0) bytes = Uint8Array.from({ length: Math.floor(r.uni() * 31) }, () => Math.floor(r.uni() * 256));
      else {
        bytes = Uint8Array.from(base[t % base.length].subarray(0, 30));
        for (let f = 0; f < 1 + Math.floor(r.uni() * 6); f++) bytes[Math.floor(r.uni() * 30)] ^= 1 << Math.floor(r.uni() * 8);
        if (t % 3 === 2) bytes = bytes.subarray(0, Math.floor(r.uni() * 30));
      }
      expect(() => parseFib(bytes, e.handler)).not.toThrow();
    }
    expect(() => e.build()).not.toThrow();
    expect(e.build().rows.length).toBeLessThanOrEqual(64);
  });

  it('the columns are the step-1 freeze', () => {
    expect(COLUMNS.map(c => [c.key, c.kind])).toEqual([
      ['label', 'text'], ['serviceId', 'text'], ['block', 'text'], ['pty', 'text'], ['language', 'text'], ['bitrateKbps', 'int'],
      ['protection', 'text'], ['codec', 'text'], ['status', 'text'], ['dls', 'text'], ['atMs', 'time'],
    ]);
    for (const c of COLUMNS) expect(c.labelKey).toBe(`SdrDecoderDab.columns.${c.key}`);
  });
});

describe('dab decoder (the table)', () => {
  it('a clean ensemble: the table, the ensemble line, the CA service encrypted without an action', () => {
    const d = decoderOn(dabSignal({ frames: 6, snrDb: 35 }));
    const view = d.snapshot();
    expect(view.nowPlaying).toBe(null);
    expect(view.ensemble).toMatchObject({ ensembleId: '3001', ensembleLabel: 'TEST MUX', country: 'PL', ecc: 0xe2, ltoMin: 60, block: '10B', freqHz: BLOCK_10B });
    expect(view.ensemble.timeUtc).toBe(Date.UTC(2026, 9, 29, 12, 0, 0));
    const byLabel = Object.fromEntries(view.table.rows.map(r => [r.cells.label, r]));
    expect(Object.keys(byLabel).sort()).toEqual(['DATA', 'RADIO ONE', 'RADIO TWO', 'SECRET']);
    expect(byLabel['RADIO ONE'].cells).toMatchObject({
      serviceId: '3101', block: '10B', freqHz: BLOCK_10B, ensembleLabel: 'TEST MUX', pty: 'Pop Music', language: 'Polish',
      subchannel: 1, bitrateKbps: 96, protection: 'EEP 3-A', codec: 'aac', status: 'playable', encrypted: false, dls: null,
    });
    expect(byLabel['RADIO ONE'].action).toEqual({ key: 'service', value: 0x3101, labelKey: 'SdrDecoderDab.listen' });
    expect(byLabel['RADIO TWO'].cells).toMatchObject({ codec: 'mp2', status: 'notPlayable', protection: 'UEP 5', bitrateKbps: 96, pty: 'News' });
    expect(byLabel['RADIO TWO'].action).toBeUndefined();
    expect(byLabel.SECRET.cells).toMatchObject({ encrypted: true, status: 'encrypted', codec: 'aac', protection: 'EEP 2-B', bitrateKbps: 32 });
    expect(byLabel.SECRET.action).toBeUndefined();
    expect(byLabel.DATA.cells).toMatchObject({ codec: 'data', status: 'data', bitrateKbps: 8 });
    expect(byLabel.DATA.action).toBeUndefined();
    expect(d.stats()).toMatchObject({ encrypted: 1, fibBad: 0 });
    expect(d.stats().fibOk).toBeGreaterThan(30);
    expect(d.stats().messages).toBe(d.stats().fibOk);
    // The view keeps its identity while nothing changes.
    expect(d.snapshot()).toBe(d.snapshot());
  });

  it('the target block sits off the capture centre: the decoder shifts it to 0 Hz itself', () => {
    const offset = 150_000;
    const sig = dabSignal({ frames: 5, snrDb: 30, offsetHz: offset });
    const d = decoderOn(sig, { centreHz: BLOCK_10B - offset, freqHz: BLOCK_10B + 30_000 });
    expect(d.snapshot().table.rows.length).toBe(TEST_SERVICES.length);
    expect(d.snapshot().ensemble.block).toBe('10B');
  });

  it('snaps a target within ±100 kHz of a Band III block, else keeps it as given', () => {
    expect(snapToBlock(211_700_000)).toEqual({ block: '10B', freqHz: 211_648_000 });
    expect(snapToBlock(210_000_000)).toEqual({ block: '10A', freqHz: 209_936_000 });
    expect(snapToBlock(210_080_000)).toEqual({ block: '10N', freqHz: 210_096_000 });
    expect(snapToBlock(205_000_000)).toEqual({ block: null, freqHz: 205_000_000 });
    expect(BAND_III_BLOCKS.length).toBe(41);
  });

  it('blocks at another rate are refused (counted), nothing is decoded', () => {
    const sig = dabSignal({ frames: 3, snrDb: 30 });
    const d = createDecoder({ settings: { freqHz: BLOCK_10B } });
    d.process({ I: sig.I.subarray(0, 131_072), Q: sig.Q.subarray(0, 131_072) }, 2_400_000, 0);
    expect(d.stats()).toMatchObject({ frames: 0, rateRefused: 1 });
  });

  it('a new capture centre or target restarts the table', () => {
    const d = decoderOn(dabSignal({ frames: 4, snrDb: 30 }));
    expect(d.snapshot().table.rows.length).toBe(4);
    d.control({ type: 'capture', rateHz: 2_048_000, centreHz: BLOCK_10B + 1 });
    expect(d.snapshot().table.rows.length).toBe(0);
    d.setSettings({ freqHz: 202_928_000, service: 0x3101 });
    expect(d.snapshot().ensemble).toBe(null);
    expect(d.service).toBe(0x3101);
  });
});

describe('FIC rows: decode under impairment', () => {
  it.each([
    ['10 dB, +25 kHz, +20 ppm', { snrDb: 10, offsetHz: 25_000, ppm: 20 }],
    ['10 dB, −25 kHz, −20 ppm', { snrDb: 10, offsetHz: -25_000, ppm: -20, seed: 23 }],
    ['15 dB through a 2-tap channel (0 / −6 dB, 100 µs)', { snrDb: 15, echo: { delay: 205, gainDb: -6 }, seed: 31 }],
    // One more row: the null search must still find the null under noise (with the port's 0.35 threshold sync was lost below 9 dB).
    ['6 dB, +25 kHz, +20 ppm (null-dip regression)', { snrDb: 6, offsetHz: 25_000, ppm: 20, seed: 56 }],
  ])('FIB CRC-good ≥ 95 %%: %s', (_name, impair) => {
    const frames = 12;
    const d = decoderOn(dabSignal({ frames, ...impair }));
    const s = d.stats();
    console.info(`${_name}: ${s.frames} frames, FIB good ${(100 * fibRate(s)).toFixed(2)} % (${s.fibOk}/${s.fibOk + s.fibBad}), sync lost ${s.syncLost}`);
    expect(s.frames).toBeGreaterThanOrEqual(frames - 2);
    expect(fibRate(s)).toBeGreaterThanOrEqual(0.95);
    expect(d.snapshot().table.rows.map(r => r.cells.label).sort()).toEqual(['DATA', 'RADIO ONE', 'RADIO TWO', 'SECRET']);
  }, 120_000);

  it('60 s of noise: no ensemble and no row', () => {
    const d = createDecoder({ settings: { freqHz: BLOCK_10B } });
    d.control({ type: 'capture', rateHz: 2_048_000, centreHz: BLOCK_10B });
    const r = rng(1234);
    const I = new Float32Array(131_072);
    const Q = new Float32Array(131_072);
    const blocks = Math.ceil((60 * 2_048_000) / 131_072);
    for (let b = 0; b < blocks; b++) {
      for (let k = 0; k < I.length; k++) {
        I[k] = 0.1 * r.gauss();
        Q[k] = 0.1 * r.gauss();
      }
      d.process({ I, Q }, 2_048_000, b * 64);
    }
    expect(d.snapshot().ensemble).toBe(null);
    expect(d.snapshot().table.rows).toEqual([]);
    expect(d.stats().messages).toBe(0);
  }, 120_000);

  it('the CA-flagged service is listed as encrypted and never offered (no action)', () => {
    const d = decoderOn(dabSignal({ frames: 5, snrDb: 20 }));
    const secret = d.snapshot().table.rows.find(r => r.cells.serviceId === '3103');
    expect(secret.cells.encrypted).toBe(true);
    expect(secret.action).toBeUndefined();
    expect(d.snapshot().table.rows.filter(r => r.action).map(r => r.action.value)).toEqual([0x3101]);
  });
});

describe('dab worker wrapper and load.js', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('worker.js hands each block\'s ctl to the decoder before the block, through the shared runtime', () => {
    const listeners = [];
    const posted = [];
    const self = { addEventListener: (_t, fn) => listeners.push(fn), postMessage: m => posted.push(m), close() {} };
    const calls = [];
    installDabWorker(self, options => {
      const d = createDecoder(options);
      return {
        ...d,
        control: msg => { calls.push(['control', msg.centreHz]); d.control(msg); },
        process: (b, rate, at) => { calls.push(['process', b.I.length]); d.process(b, rate, at); },
        snapshot: () => d.snapshot(),
        stats: () => d.stats(),
      };
    });
    const send = data => listeners.forEach(fn => fn({ data }));
    send({ type: 'init', rateHz: 2_048_000, settings: { freqHz: BLOCK_10B, service: 0 } });
    const sig = dabSignal({ frames: 4, snrDb: 30 });
    for (let at = 0, first = true; at < sig.I.length; at += 131_072, first = false) {
      const I = sig.I.slice(at, at + 131_072);
      const Q = sig.Q.slice(at, at + 131_072);
      send({ type: 'block', I, Q, length: I.length, rateHz: 2_048_000, atMs: at / 2048, ctl: first ? [{ type: 'capture', rateHz: 2_048_000, centreHz: BLOCK_10B }] : [] });
    }
    send({ type: 'snapshot' });
    expect(calls[0]).toEqual(['control', BLOCK_10B]);
    expect(calls[1][0]).toBe('process');
    const snap = posted.filter(m => m.type === 'snapshot').at(-1);
    expect(snap.changed).toBe(true);
    expect(snap.view.table.rows.length).toBe(4);
    expect(posted.some(m => m.type === 'error')).toBe(false);
  });

  it('load.js: the frozen worker contract, a module Worker on ./worker.js, no main-thread decoder', () => {
    expect(load.workerTransport).toEqual({ ring: 4, minSamples: 131_072 });
    const made = [];
    vi.stubGlobal('Worker', class { constructor(url, opts) { made.push([String(url), opts]); } });
    load.createWorker();
    expect(made).toHaveLength(1);
    expect(made[0][0]).toMatch(/\/dab\/worker\.js/);
    expect(made[0][1]).toEqual({ type: 'module' });
    expect(load.createDecoder).toBeUndefined();
    expect(load.loadDecoder).toBeUndefined();
  });
});

describe('FIC cost: FIC → FIG tables ≤ 0.1× an NFM VFO', () => {
  it('one second of frames (10.4) through depuncture, Viterbi, descramble, CRC, FIGs and the table', () => {
    const groups = [];
    let next = 0;
    for (let f = 0; f < 11; f++) {
      const packed = packFibs(ensembleFigs(), 12, next);
      next = packed.next;
      const soft = new Int8Array(9216);
      for (let g = 0; g < 4; g++) soft.set(softOf(encodeFicGroup(packed.fibs.slice(g * 3, g * 3 + 3)), { flips: 40, seed: f * 4 + g }), g * 2304);
      groups.push(soft);
    }
    const e = createEnsemble();
    const fic = createFic({ onFib: bytes => parseFib(bytes, e.handler) });
    const perSecond = 2_048_000 / FRAME;
    const fn = () => {
      for (let f = 0; f < perSecond; f++) fic.decodeFrame(groups[f % groups.length]);
      e.build();
    };
    const ratio = bestRatio(fn, nfmBaseline());
    console.info(`dab FIC: ${ratio.toFixed(3)}× NFM`);
    expect(fic.stats().fibBad).toBe(0);
    expect(ratio).toBeLessThanOrEqual(0.1);
  }, 60_000);
});
