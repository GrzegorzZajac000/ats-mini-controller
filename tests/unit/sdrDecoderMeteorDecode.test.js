// App code (not a port).
// The meteor frame decoder
// (correlator, Viterbi, derandomiser, CCSDS RS, VCDU / M_PDU, packets, MCU
// JPEG, channel assembly) and the whole Worker decoder (the demodulator in
// front, the pass table behind), on the generators (tests/unit/helpers/
// lrptGen.js, lrptJpeg.js), which read the standards independently.
//
// Facts the port and the generators read differently are marked where a test meets them
// ("from the port"); the decoder follows the port.

import { appendFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LRPT, cadu, contentBlocks, convEncode, imagePacket, lrptLoop, lrptPass, modulate, packZones, qpskSymbols, rng, vcduData,
} from './helpers/lrptGen.js';
import { encodeMcus, mcuAcPattern, mcuDcGradient, referencePixels } from './helpers/lrptJpeg.js';
import { OBSERVER, TLES } from './helpers/sgp4Fixtures.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { CORR_THR, HYPOTHESES, createCorrelator } from '@/sdr/decoders/meteor/correlator.js';
import { MCU_PER_LINE, MPDU_PER_PERIOD, createChannel } from '@/sdr/decoders/meteor/channel.js';
import { avhrrDecode } from '@/sdr/decoders/meteor/packet.js';
import { createDecoder, createFrameDecoder, IMAGE_APIDS, IMAGE_WIDTH } from '@/sdr/decoders/meteor/decoder.js';
import { installMeteorWorker } from '@/sdr/decoders/meteor/worker.js';
import { createPassTable } from '@/sdr/decoders/meteor/passes.js';

const REPORT = process.env.SDR_L2_REPORT; // a file path: measured numbers are appended there
const report = line => { if (REPORT) appendFileSync(REPORT, `${line}\n`); };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// --- test-side helpers --------------------------------------------------------

const concat = arrays => {
  const out = new Uint8Array(arrays.reduce((s, a) => s + a.length, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.length; }
  return out;
};

/**
 * Coded bits → the soft pairs a demodulator hands over: I = 1 − 2·c1,
 * Q = 1 − 2·c2 (the mapping), scaled to ±64, Gaussian noise for Es/N0
 * `snrDb` per symbol. `turn` applies one of the eight QPSK ambiguities
 * (0–3: a quarter turn each; 4–7 the same after an I/Q swap).
 */
function softPairs(bits, { snrDb = Infinity, seed = 1, turn = 0, skip = 0 } = {}) {
  const n = bits.length >> 1;
  const out = new Int8Array(2 * n + skip);
  const g = rng(seed);
  const sigma = Number.isFinite(snrDb) ? Math.sqrt(1 / 10 ** (snrDb / 10)) : 0;
  for (let k = 0; k < n; k++) {
    let x = 1 - 2 * bits[2 * k];
    let y = 1 - 2 * bits[2 * k + 1];
    if (turn >= 4) [x, y] = [y, x];
    for (let r = 0; r < (turn & 3); r++) [x, y] = [-y, x];
    const clamp = v => Math.max(-127, Math.min(127, Math.round(v)));
    out[skip + 2 * k] = clamp(64 * (x + sigma * g.gauss()));
    out[skip + 2 * k + 1] = clamp(64 * (y + sigma * g.gauss()));
  }
  return out;
}

/** Plane assembly as the main side does it: deltas overwrite, gaps stay black. */
function assemble(deltas, planes = {}) {
  for (const d of deltas) {
    const p = planes[d.plane] ?? (planes[d.plane] = { width: d.width, lines: 0, data: new Uint8Array(0) });
    expect(d.width).toBe(p.width);
    const need = (d.from + d.rows) * d.width;
    if (need > p.data.length) {
      const next = new Uint8Array(need);
      next.set(p.data);
      p.data = next;
    }
    p.data.set(d.data, d.from * d.width);
    p.lines = Math.max(p.lines, d.from + d.rows);
  }
  return planes;
}

function maxDiff(a, b, length = b.length) {
  let m = 0;
  for (let i = 0; i < length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

/**
 * A pass whose packets share ONE sequence count, 3 · 14 image packets and
 * one APID 70 packet per line period: the port's reading (channel.c's
 * MPDU_PER_PERIOD = 3 · MPDU_PER_LINE + 1, from the port).
 * The lrptPass counts per APID (CCSDS 133.0-B, the reading); the two only
 * differ once a channel has more than one line. Built from the blocks.
 */
function portPass({ channels = [64, 65, 66], mcuRows = 3, qf = 80, drop = () => false } = {}) {
  const reference = {};
  for (const apid of channels) reference[`apid${apid}`] = { width: LRPT.imageWidth, lines: mcuRows * 8, data: new Uint8Array(LRPT.imageWidth * mcuRows * 8) };
  const packets = [];
  let seq = 0;
  let lost = 0;
  for (let row = 0; row < mcuRows; row++) {
    channels.forEach((apid, ci) => {
      for (let p = 0; p < LRPT.packetsPerLine; p++) {
        const s = seq;
        seq = (seq + 1) & 0x3fff;
        if (drop(apid, row, p)) { lost++; continue; }
        const blocks = contentBlocks(ci, row, p);
        const px = referencePixels(blocks, qf);
        const w = blocks.length * 8;
        const ref = reference[`apid${apid}`];
        for (let y = 0; y < 8; y++) ref.data.set(px.subarray(y * w, y * w + w), (row * 8 + y) * LRPT.imageWidth + p * w);
        packets.push(imagePacket({ apid, seq: s, mcuId: p * LRPT.mcusPerPacket, qf, mcuBytes: encodeMcus(blocks), timeMs: row * 1000 }));
      }
    });
    packets.push(imagePacket({ apid: 70, seq, mcuId: 0, qf, mcuBytes: new Uint8Array(40), timeMs: row * 1000 }));
    seq = (seq + 1) & 0x3fff;
  }
  const zones = packZones(packets);
  const cadus = zones.map((z, k) => cadu(vcduData({ counter: k, fhp: z.fhp, data: z.data })));
  const { bits } = convEncode(concat(cadus));
  return { bits, cadus, reference, lost };
}

/** A portPass modulated as the lrptPass does (qpskSymbols + modulate). */
function iqOf(bits, { mode = 'qpsk72', snrDb = Infinity, seed = 1, rateHz = 150_000 } = {}) {
  return modulate({ ...qpskSymbols(bits), rateHz, oqpsk: mode === 'oqpsk72', snrDb, seed });
}

/** Feeds a pass's IQ to a whole decoder in 16 384-sample blocks, then `tailSec` of weak noise. */
function feedIq(d, pass, { tailSec = 0.4, atMs = 1_800_000_000_000, block = 16_384 } = {}) {
  const rate = pass.rateHz;
  let at = atMs;
  const step = n => { at += (n * 1000) / rate; };
  for (let i = 0; i < pass.i.length; i += block) {
    const I = pass.i.subarray(i, i + block);
    d.process({ I, Q: pass.q.subarray(i, i + block) }, rate, at);
    step(I.length);
  }
  const g = rng(99);
  const tail = Math.round(tailSec * rate);
  const level = Math.sqrt(pass.signalPower ?? 1) * 0.05;
  for (let i = 0; i < tail; i += block) {
    const n = Math.min(block, tail - i);
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    for (let k = 0; k < n; k++) { I[k] = level * g.gauss(); Q[k] = level * g.gauss(); }
    d.process({ I, Q }, rate, at);
    step(n);
  }
  return at;
}

// --- correlator -------------------------------------------------------------

describe('meteor correlator (port of correlator/correlator.c)', () => {
  const stream = concat([cadu(new Uint8Array(892)), cadu(new Uint8Array(892).fill(7))]);
  const { bits } = convEncode(stream);
  // Derotated, the stream is the code's own parity bits: G2 not inverted,
  // whatever the transmitter did (an inverted G2 is one of the ambiguities).
  const { bits: parityBits } = convEncode(stream, { invertG2: false });

  it('finds the coded ASM under each of the eight QPSK ambiguities, at even and odd offsets', () => {
    const c = createCorrelator();
    expect(HYPOTHESES).toBe(8);
    for (let turn = 0; turn < 8; turn++) {
      for (const skip of [0, 1, 6, 333]) {
        const soft = softPairs(bits, { turn, skip, seed: turn + 1 });
        const found = c.search(soft, 0, soft.length - 64);
        expect(found.offset).toBe(skip);
        expect(found.corr).toBe(64);
        // Derotated with the hypothesis found, the stream is the coded bits again.
        const out = new Int8Array(64);
        c.derotate(soft, skip, 64, found.hypothesis, out);
        for (let k = 0; k < 64; k++) expect(out[k] > 0 ? 1 : 0).toBe(parityBits[k]);
      }
    }
  });

  it('takes offset 0 first when it correlates above the threshold (the port\'s priority)', () => {
    const c = createCorrelator();
    const soft = softPairs(bits, { snrDb: 3, seed: 5 });
    const at0 = c.at(soft, 0);
    expect(at0.corr).toBeGreaterThan(CORR_THR);
    expect(CORR_THR).toBe(42); // from the port
  });

  it('noise never correlates near a full match', () => {
    const c = createCorrelator();
    const g = rng(3);
    const soft = new Int8Array(40_000).map(() => Math.round(40 * g.gauss()));
    expect(c.search(soft, 0, soft.length - 64).corr).toBeLessThan(56);
  });
});

// --- packets and JPEG ---------------------------------------------------

describe('meteor MCU decoding (port of jpeg/*, parser/mcu_parser.c)', () => {
  /** A packet's AVHRR part: MCU id, scan header 00 00, segment header FF F0 QF, then the Huffman bytes. */
  const avhrr = (bytes, qf, mcuId = 0) => concat([new Uint8Array([mcuId, 0, 0, 0xff, 0xf0, qf]), bytes]);

  const cases = [
    ['DC-only gradient', mcuDcGradient({ qf: 80 })],
    ['DC-only gradient, QF 50, wide steps', mcuDcGradient({ qf: 50, from: -60, step: 9 })],
    ['AC at zig-zag 1', mcuAcPattern({ qf: 80, dc: 10, index: 1, value: 6 })],
    ['AC at zig-zag 5 with extras', mcuAcPattern({ qf: 70, dc: -12, index: 5, value: 8, extra: [2, 9] })],
    ['AC past a ZRL (zig-zag 40)', mcuAcPattern({ qf: 80, dc: 3, index: 40, value: 4 })],
    ['AC at zig-zag 63 (no EOB)', mcuAcPattern({ qf: 90, dc: -5, index: 63, value: 3 })],
  ];
  for (const [name, mcu] of cases) {
    it(`${name}: within ±2 grey levels of the generator's reference pixels`, () => {
      const strip = new Uint8Array(14 * 64);
      const bytes = avhrr(mcu.bytes, mcu.qf);
      expect(avhrrDecode(strip, bytes, 0, bytes.length)).toBe(0);
      // strip: block b, row y, col x at b·64 + y·8 + x; reference: 8 rows × 112 px.
      let worst = 0;
      for (let b = 0; b < 14; b++) {
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) worst = Math.max(worst, Math.abs(strip[b * 64 + y * 8 + x] - mcu.pixels[y * mcu.width + b * 8 + x]));
        }
      }
      report(`${name}: max |Δ| ${worst}`);
      expect(worst).toBeLessThanOrEqual(2);
    });
  }

  it('a zero quality factor is refused (the port: no strip)', () => {
    const mcu = mcuDcGradient({ qf: 80 });
    const bytes = avhrr(mcu.bytes, 0);
    expect(avhrrDecode(new Uint8Array(14 * 64), bytes, 0, bytes.length)).toBe(1);
  });
});

// --- channel assembly ---------------------------------------------------------

describe('meteor channel assembly (port of channel.c)', () => {
  const strip = v => new Uint8Array(14 * 64).fill(v);

  it('places strips by MCU id, black for lost ones, one 8-row line of 1568 px per 196 MCUs', () => {
    expect(MCU_PER_LINE).toBe(196);
    expect(IMAGE_WIDTH).toBe(1568);
    const ch = createChannel(64);
    for (let p = 0; p < 14; p++) if (p !== 4) ch.appendStrip(strip(10 + p), p * 14, p);
    expect(ch.lostStrips).toBe(1);
    const planes = assemble(ch.takeRows());
    const px = planes.apid64;
    expect(px.lines).toBe(8);
    expect(px.data[3 * 112]).toBe(13);
    expect(px.data[4 * 112]).toBe(0); // the lost strip is black
    expect(px.data[7 * 1568 + 5 * 112 + 111]).toBe(15);
  });

  it('a lost line follows the port\'s period of 43 packets (MPDU_PER_PERIOD, from the port)', () => {
    expect(MPDU_PER_PERIOD).toBe(43);
    const ch = createChannel(65);
    for (let p = 0; p < 14; p++) ch.appendStrip(strip(50), p * 14, p);
    // The next line of this channel is 43 counts later; one more period on: one line lost.
    for (let p = 0; p < 14; p++) ch.appendStrip(strip(90), p * 14, 2 * 43 + p);
    const planes = assemble(ch.takeRows());
    expect(planes.apid65.lines).toBe(24);
    expect(planes.apid65.data[0]).toBe(50);
    expect(planes.apid65.data[8 * 1568 + 100]).toBe(0);
    expect(planes.apid65.data[16 * 1568 + 100]).toBe(90);
    expect(ch.lostStrips).toBe(14);
  });

  it('hands rows over once each, the line in progress again only when it changed, each delta its own buffer', () => {
    const ch = createChannel(66);
    ch.appendStrip(strip(1), 0, 0);
    const a = ch.takeRows();
    expect(a).toHaveLength(1);
    expect(ch.takeRows()).toEqual([]);
    ch.appendStrip(strip(2), 14, 1);
    const b = ch.takeRows();
    expect(b).toHaveLength(1);
    expect(b[0].data.buffer).not.toBe(a[0].data.buffer);
    expect(b[0].from).toBe(0);
  });
});

// --- the frame decoder on soft symbols ---------------------------------------

describe('meteor frame decoder on soft symbols (correlator → Viterbi → derandomise → RS → VCDU → planes)', () => {
  it('decodes every CADU of the generated pass, whatever the QPSK ambiguity, and its three planes match the reference', () => {
    const pass = lrptPass({ mcuRows: 1, rateHz: 150_000 });
    for (const turn of [0, 3, 5]) {
      const fd = createFrameDecoder();
      const soft = softPairs(pass.coded, { turn, skip: 77, seed: 2 });
      fd.push(soft);
      fd.push(new Int8Array(40_000)); // the next CADU's wait: an empty tail
      const s = fd.stats();
      expect(s.framesOk).toBe(pass.cadus.length);
      expect(s.framesBad).toBeLessThanOrEqual(1); // the empty tail
      const planes = assemble(fd.takeRows());
      expect(Object.keys(planes).sort()).toEqual(['apid64', 'apid65', 'apid66']);
      for (const [name, ref] of Object.entries(pass.reference)) {
        expect(planes[name].width).toBe(1568);
        expect(planes[name].lines).toBe(8);
        expect(maxDiff(planes[name].data, ref.data)).toBeLessThanOrEqual(2);
      }
      expect(s.lostPackets).toBe(0);
      expect(s.mcus).toBe(3 * 14 * 14);
    }
  });

  it('a dropped packet gives black MCUs in its own place, the line kept aligned, lostPackets counted', () => {
    const pass = lrptPass({ mcuRows: 1, dropPackets: [{ apid: 65, row: 0, packet: 3 }, { apid: 66, row: 0, packet: 12 }] });
    const fd = createFrameDecoder();
    fd.push(softPairs(pass.coded, { seed: 4 }));
    fd.push(new Int8Array(40_000));
    const planes = assemble(fd.takeRows());
    for (const [name, ref] of Object.entries(pass.reference)) expect(maxDiff(planes[name].data, ref.data)).toBeLessThanOrEqual(2);
    expect(planes.apid65.data[2 * 1568 + 3 * 112 + 50]).toBe(0);
    expect(planes.apid66.data[5 * 1568 + 12 * 112 + 50]).toBe(0);
    expect(fd.stats().lostPackets).toBe(2);
  });

  it('several lines on the port\'s shared sequence count, one line of one channel lost: rows stay aligned', () => {
    const pass = portPass({ mcuRows: 3, drop: (apid, row) => apid === 64 && row === 1 });
    const fd = createFrameDecoder();
    fd.push(softPairs(pass.bits, { seed: 6 }));
    fd.push(new Int8Array(40_000));
    const planes = assemble(fd.takeRows());
    for (const name of ['apid64', 'apid65', 'apid66']) {
      expect(planes[name].lines).toBe(24);
      expect(maxDiff(planes[name].data, pass.reference[name].data)).toBeLessThanOrEqual(2);
    }
    expect(fd.stats().lostPackets).toBe(14);
  });

  it('at Es/N0 6 dB on soft symbols, RS corrects what the Viterbi leaves', () => {
    const pass = portPass({ mcuRows: 4 });
    const fd = createFrameDecoder();
    fd.push(softPairs(pass.bits, { snrDb: 6, seed: 8 }));
    fd.push(new Int8Array(40_000));
    expect(fd.stats().framesOk).toBe(pass.cadus.length);
  });

  it('only APIDs 64–69 become planes', () => {
    expect([...IMAGE_APIDS]).toEqual([64, 65, 66, 67, 68, 69]);
    const pass = portPass({ mcuRows: 1, channels: [64, 68, 69] });
    const fd = createFrameDecoder();
    fd.push(softPairs(pass.bits));
    fd.push(new Int8Array(40_000));
    expect(Object.keys(assemble(fd.takeRows())).sort()).toEqual(['apid64', 'apid68', 'apid69']);
  });

  it('reset drops what was not handed over and starts the search again', () => {
    const pass = lrptPass({ mcuRows: 1 });
    const fd = createFrameDecoder();
    fd.push(softPairs(pass.coded));
    fd.reset();
    expect(fd.takeRows()).toEqual([]);
    expect(fd.channels()).toEqual([]);
  });
});

// --- the whole Worker decoder -------------------------------------------

describe('meteor whole decoder: the demodulator + the frame decoder', () => {
  const cases = [
    { mode: 'qpsk72', dopplerHz: 3_500, dopplerRateHzS: -40, ppm: 50 },
    { mode: 'oqpsk72', dopplerHz: -3_500, dopplerRateHzS: 40, ppm: -50 },
  ];
  for (const c of cases) {
    it(`${c.mode} at Es/N0 6 dB with ±3.5 kHz at 40 Hz/s and ±50 ppm: ≥ 95 % of CADUs RS-good`, () => {
      const pass = lrptPass({ ...c, mcuRows: 24, snrDb: 6, seed: 11, rateHz: 150_000 });
      const d = createDecoder({ rateHz: 150_000, settings: { mode: c.mode } });
      feedIq(d, pass);
      const s = d.stats();
      const share = s.framesOk / pass.cadus.length;
      report(`${c.mode} 6 dB: ${s.framesOk}/${pass.cadus.length} RS-good (${(100 * share).toFixed(1)} %), rsFixed ${s.rsFixed}, cycleSlips ${s.cycleSlips}, lostPackets ${s.lostPackets}`);
      expect(pass.cadus.length).toBeGreaterThanOrEqual(60);
      expect(share).toBeGreaterThanOrEqual(0.95);
      expect(s.messages).toBe(s.framesOk);
      const view = d.snapshot();
      expect(view.lrpt.mode).toBe(c.mode);
      expect(view.lrpt.channels.map(ch => ch.plane)).toEqual(['apid64', 'apid65', 'apid66']);
    }, 60_000);
  }

  it('auto keeps the first mode that locks the correlator: QPSK first, OQPSK when QPSK brings no CADU', () => {
    // At 6 dB the QPSK loops bring few CADUs from an OQPSK pass (the
    // control) and never four in a row (AUTO_LOCK_CADUS, what auto calls a
    // lock); at high SNR they do, and auto then keeps QPSK, as the rule says.
    const pass = lrptPass({ mode: 'oqpsk72', mcuRows: 16, snrDb: 6, seed: 13 });
    const control = createDecoder({ rateHz: 150_000, settings: { mode: 'qpsk72' } });
    feedIq(control, pass);
    expect(control.stats().framesOk).toBeLessThan(pass.cadus.length / 4);
    const d = createDecoder({ rateHz: 150_000, settings: { mode: 'auto' } });
    feedIq(d, pass);
    expect(d.stats().mode).toBe('oqpsk72');
    expect(d.stats().framesOk).toBeGreaterThan(pass.cadus.length / 2);
    expect(d.snapshot().lrpt.mode).toBe('oqpsk72');
    const qpsk = createDecoder({ rateHz: 150_000, settings: { mode: 'auto' } });
    feedIq(qpsk, lrptPass({ mode: 'qpsk72', mcuRows: 8, snrDb: 8, seed: 14 }));
    expect(qpsk.stats().mode).toBe('qpsk72');
    expect(qpsk.stats().framesOk).toBeGreaterThan(0);
  }, 60_000);

  it('60 s of noise gives no CADU, no plane and no row', () => {
    const d = createDecoder({ rateHz: 150_000, settings: { mode: 'auto' } });
    const g = rng(21);
    const n = 16_384;
    let rows = 0;
    for (let at = 0; at < 60 * 150_000; at += n) {
      const I = new Float32Array(n);
      const Q = new Float32Array(n);
      for (let k = 0; k < n; k++) { I[k] = 0.01 * g.gauss(); Q[k] = 0.01 * g.gauss(); }
      d.process({ I, Q }, 150_000, 1_800_000_000_000 + (at * 1000) / 150_000);
      rows += d.takeRows().length;
    }
    const s = d.stats();
    expect(s.framesOk).toBe(0);
    expect(s.messages).toBe(0);
    expect(s.packets).toBe(0);
    expect(rows).toBe(0);
    expect(d.snapshot().lrpt.channels).toEqual([]);
    expect(d.snapshot().lrpt.status).not.toBe('decoding');
  }, 60_000);

  it('the snapshot has the LRPT view shape, small, without pixels; a mode change and reset start over', () => {
    const pass = iqOf(portPass({ mcuRows: 3 }).bits, { snrDb: 12, seed: 3 });
    const d = createDecoder({ rateHz: 150_000, settings: { mode: 'qpsk72', receiverGrid: null, tle: null } });
    feedIq(d, pass);
    const v = d.snapshot();
    expect(Object.keys(v).sort()).toEqual(['lrpt', 'receiver', 'table', 'tle']);
    expect(Object.keys(v.lrpt).sort()).toEqual(['channels', 'framesBad', 'framesOk', 'freqOffsetHz', 'mode', 'status', 'truncated'].sort());
    expect(['locked', 'decoding']).toContain(v.lrpt.status);
    // The first CADU may go by while the loops lock; every channel still has whole lines.
    expect(v.lrpt.channels.map(c => [c.apid, c.plane])).toEqual([[64, 'apid64'], [65, 'apid65'], [66, 'apid66']]);
    for (const c of v.lrpt.channels) {
      expect(c.lines % 8).toBe(0);
      expect(c.lines).toBeGreaterThanOrEqual(16);
    }
    expect(d.snapshot()).toBe(v);
    expect(JSON.stringify(v).length).toBeLessThan(4_000);
    expect(Object.keys(d.stats()).sort()).toEqual(['cycleSlips', 'framesBad', 'framesOk', 'lockLost', 'lostPackets', 'mcus', 'messages', 'mode', 'packets', 'rsFail', 'rsFixed'].sort());
    expect(d.takeRows().length).toBeGreaterThan(0);
    // A mode change searches again; the picture so far stays (the page keeps its planes).
    d.setSettings({ mode: 'oqpsk72' });
    expect(d.snapshot().lrpt.status).toBe('searching');
    expect(d.snapshot().lrpt.mode).toBe('oqpsk72');
    expect(d.snapshot().lrpt.channels).toHaveLength(3);
    feedIq(d, lrptPass({ mcuRows: 1, snrDb: 12, seed: 4 }));
    d.reset();
    expect(d.takeRows()).toEqual([]);
    expect(d.snapshot().lrpt.framesOk).toBe(0);
    expect(d.snapshot().lrpt.channels).toEqual([]);
  }, 60_000);
});

// --- the pass table -----------------------------------------

describe('meteor decoder: the pass table from stream time (meteor/passes.js)', () => {
  const tle = `${TLES.meteorLike.name}\n${TLES.meteorLike.line1}\n${TLES.meteorLike.line2}\n${TLES.issLike.name}\n${TLES.issLike.line1}\n${TLES.issLike.line2}`;

  it('without a grid or a TLE the table is empty and says why through receiver / tle', () => {
    const d = createDecoder({ rateHz: 150_000, settings: { mode: 'auto' }, now: () => TLES.meteorLike.epochMs });
    const v = d.snapshot();
    expect(v.table.rows).toEqual([]);
    expect(v.receiver).toBeNull();
    expect(v.tle).toBeNull();
    d.setSettings({ tle });
    expect(d.snapshot().tle.count).toBe(2);
    expect(d.snapshot().table.rows).toEqual([]);
  });

  it('computes the next 24 h of passes at stream time, as createPassTable does, and follows the stream', () => {
    const start = TLES.meteorLike.epochMs;
    const d = createDecoder({ rateHz: 150_000, settings: { mode: 'auto', tle, receiverGrid: OBSERVER.grid }, now: () => 0 });
    d.process({ I: new Float32Array(16_384), Q: new Float32Array(16_384) }, 150_000, start);
    const v = d.snapshot();
    const expected = createPassTable({ tleText: tle, receiverGrid: OBSERVER.grid, nowMs: start + (16_384 * 1000) / 150_000 });
    expect(v.table.rows.length).toBeGreaterThan(0);
    expect(v.table.rows.map(r => r.key)).toEqual(expected.rows.map(r => r.key));
    expect(v.table.columns.map(c => c.key)).toEqual(['aos_utc', 'satellite', 'max_el_deg', 'aos_az_deg', 'los_az_deg', 'duration_s', 'los_utc', 'state']);
    expect(v.receiver).toEqual({ grid: OBSERVER.grid });
    expect(v.tle).toEqual(expected.tle);
    // Into the first pass: it is `now`, and the lrpt view names its satellite.
    const first = v.table.rows[0];
    d.process({ I: new Float32Array(16_384), Q: new Float32Array(16_384) }, 150_000, first.cells.aos_utc + 1_000);
    const w = d.snapshot();
    expect(w.table.rows[0].cells.state).toBe('now');
    expect(w.lrpt.satellite).toBe(first.cells.satellite);
    // Past it: the row is gone.
    d.process({ I: new Float32Array(16_384), Q: new Float32Array(16_384) }, 150_000, first.cells.los_utc + 1_000);
    expect(d.snapshot().table.rows.some(r => r.key === first.key)).toBe(false);
  }, 30_000);
});

// --- privacy (the meteor part) ---------------------------------------------

describe('meteor decoder privacy', () => {
  it('makes no network call while it runs, keeps the grid in the Worker and pixels out of the snapshot', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const XHR = vi.fn();
    vi.stubGlobal('XMLHttpRequest', XHR);
    const posted = [];
    const listeners = [];
    const target = { addEventListener: (_t, fn) => listeners.push(fn), postMessage: (m, transfer) => posted.push({ m, transfer }), close() {} };
    installMeteorWorker(target);
    const send = data => listeners.forEach(fn => fn({ data }));
    const pass = lrptPass({ mcuRows: 1, snrDb: 15, seed: 7 });
    send({ type: 'init', rateHz: 150_000, settings: { mode: 'qpsk72', receiverGrid: OBSERVER.grid, tle: null } });
    for (let i = 0; i < pass.i.length; i += 16_384) {
      send({ type: 'block', I: pass.i.slice(i, i + 16_384), Q: pass.q.slice(i, i + 16_384), length: Math.min(16_384, pass.i.length - i), rateHz: 150_000, atMs: 1_800_000_000_000 + i / 150 });
    }
    for (let k = 0; k < 4; k++) send({ type: 'block', I: new Float32Array(16_384), Q: new Float32Array(16_384), length: 16_384, rateHz: 150_000, atMs: 1_800_000_010_000 + k });
    send({ type: 'snapshot' });
    expect(posted.find(p => p.m.type === 'error')).toBeUndefined();
    const rows = posted.filter(p => p.m.type === 'rows');
    expect(rows.length).toBeGreaterThan(0);
    // Every delta's buffer is transferred, never cloned.
    for (const r of rows) for (const delta of r.m.deltas) expect(r.transfer).toContain(delta.data.buffer);
    const snap = posted.filter(p => p.m.type === 'snapshot').at(-1).m;
    expect(snap.view.lrpt).toBeTruthy();
    expect(JSON.stringify(snap.view)).not.toMatch(/"data"/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(XHR).not.toHaveBeenCalled();
  });
});

// --- CPU ------------------------------------------------------------------

describe('meteor CPU budget', () => {
  it('decode ≤ 0.15× and the whole Worker decoder ≤ 0.45× (0.6× tripwire) of one NFM VFO at 2.4 MS/s', () => {
    const loop = lrptLoop({ mcuRows: 8, rateHz: 150_000 });
    const stream = concat(loop.cadus);
    const { state } = convEncode(stream);
    const { bits } = convEncode(stream, { state });
    const soft = softPairs(bits, { snrDb: 6, seed: 9 });
    const second = 2 * 72_000;
    const fd = createFrameDecoder();
    let at = 0;
    const decodeSecond = () => {
      let left = second;
      while (left > 0) {
        const n = Math.min(left, soft.length - at, 16_384);
        fd.push(soft.subarray(at, at + n));
        at = (at + n) % soft.length;
        left -= n;
      }
    };
    const d = createDecoder({ rateHz: 150_000, settings: { mode: 'qpsk72' } });
    let iat = 0;
    const blk = 16_384;
    const workerSecond = () => {
      let left = 150_000;
      while (left > 0) {
        const n = Math.min(left, loop.periodSamples - iat, blk);
        d.process({ I: loop.i.subarray(iat, iat + n), Q: loop.q.subarray(iat, iat + n) }, 150_000, 0);
        iat = (iat + n) % loop.periodSamples;
        left -= n;
      }
    };
    // Warm both into lock first.
    for (let k = 0; k < 4; k++) { decodeSecond(); workerSecond(); }
    expect(fd.stats().framesOk).toBeGreaterThan(20);
    expect(d.stats().framesOk).toBeGreaterThan(20);
    const baseline = nfmBaseline();
    const decode = bestRatio(decodeSecond, baseline);
    const whole = bestRatio(workerSecond, baseline);
    report(`decode ${decode.toFixed(3)}×, whole worker ${whole.toFixed(3)}×`);
    expect(decode).toBeLessThanOrEqual(0.15);
    expect(whole).toBeLessThanOrEqual(0.45);
  }, 120_000);
});
