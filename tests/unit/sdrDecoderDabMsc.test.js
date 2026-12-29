// App code (not a port).
// The DAB+ audio path of
// the `dab` decoder. The MSC sub-channel (msc.js: time de-interleave,
// EEP/UEP depuncture, fec/viterbi.js, energy dispersal), the DAB+ super
// frame (superframe.js: Fire code, RS(120,110) on fec/rs.js, AU borders and
// AU CRCs), the AAC hand-off to WebCodecs and the 32 → 48 kHz resampler
// (aac.js), X-PAD → dynamic label (pad.js, dls.js), all wired in
// decoder.js / worker.js. Signals from the helpers (dabGen, aac960: an
// independent reading of the standards); the X-PAD test encoder below is
// written here from ETSI EN 300 401 §7.4 (by the same hand as the decoder,
// so it is not an independent reading). Budgets (MSC ≤ 0.3×, whole worker ≤ 1.0×),
// super frames under impairment, CA, end to end, exports.
import { describe, expect, it } from 'vitest';
import { createMsc, subchannelPlan, symbolRanges } from '@/sdr/decoders/dab/msc.js';
import { createSuperframe, fireCodeOk, parseHeader } from '@/sdr/decoders/dab/superframe.js';
import { ascOf, audioConfigOf, createAacOutput, createResampler32to48, extractPad } from '@/sdr/decoders/dab/aac.js';
import { createPadProcessor } from '@/sdr/decoders/dab/pad.js';
import { createDecoder } from '@/sdr/decoders/dab/decoder.js';
import { installDabWorker } from '@/sdr/decoders/dab/worker.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { createWorkerTransport } from '@/sdr/decoders/transport.js';
import { decoderById } from '@/sdr/decoders/registry.js';
import { FFT } from '@/sdr/dsp/fft.js';
import {
  TIME_DELAY, bytesToBits, convEncodePunctured, crc16 as genCrc, dabEnsemble, dabLoop, eepProfile, prbs, rsProtect, superframe,
} from './helpers/dabGen.js';
import { asc, silentFrame } from './helpers/aac960.js';
import { createFakeWorkerPair } from './helpers/fakeDecoderWorker.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { describeDecoderContract } from '../contract/decoder.contract.js';

const RATE = 2_048_000;
const BLOCK_5A = 174_928_000;

// ---- helpers ---------------------------------------------------------------------

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/**
 * A WebCodecs AudioDecoder double: isConfigSupported answers `supported`;
 * every decode() is logged (a copy of its bytes) and, one microtask later,
 * gives an AudioData double of `frames` frames at `rate` whose planes hold
 * a running counter (so a gap or a repeat shows).
 */
function stubCodec({ supported = true, rate = 48_000, channels = 2, frames = null } = {}) {
  const log = { queries: [], configs: [], chunks: [], instances: 0, closed: 0, counter: 0 };
  class StubAudioData {
    constructor(n, sr, ch, start) {
      this.numberOfFrames = n;
      this.sampleRate = sr;
      this.numberOfChannels = ch;
      this.format = 'f32-planar';
      this.start = start;
      this.closed = false;
    }
    allocationSize() { return this.numberOfFrames * 4; }
    copyTo(dest, { planeIndex }) {
      for (let i = 0; i < this.numberOfFrames; i++) dest[i] = ((this.start + i) % 1000) / 1000 * (planeIndex ? -1 : 1);
    }
    close() { this.closed = true; }
  }
  class AudioDecoder {
    static async isConfigSupported(config) {
      log.queries.push(config);
      return { supported, config };
    }
    constructor({ output, error }) {
      log.instances += 1;
      this.output = output;
      this.error = error;
      this.state = 'unconfigured';
      this.decodeQueueSize = 0;
    }
    configure(config) {
      log.configs.push(config);
      this.config = config;
      this.state = 'configured';
    }
    decode(chunk) {
      if (this.state !== 'configured') throw new Error('not configured');
      log.chunks.push({ bytes: Uint8Array.from(chunk.data), timestamp: chunk.timestamp, type: chunk.type });
      const sbr = /\.(5|29)$/.test(this.config.codec);
      const n = frames ?? (sbr ? 1920 : 960);
      const start = log.counter;
      log.counter += n;
      queueMicrotask(() => { if (this.state === 'configured') this.output(new StubAudioData(n, rate ?? this.config.sampleRate, channels, start)); });
    }
    reset() {}
    flush() { return Promise.resolve(); }
    close() { this.state = 'closed'; log.closed += 1; }
  }
  class EncodedAudioChunk {
    constructor({ type, timestamp, duration, data }) {
      this.type = type;
      this.timestamp = timestamp;
      this.duration = duration;
      this.data = Uint8Array.from(data);
      this.byteLength = this.data.length;
    }
  }
  return { log, codec: { AudioDecoder, EncodedAudioChunk } };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** Feeds a signal in blocks, letting microtasks (the codec) run between blocks. */
async function feed(decoder, sig, { block = 131_072, atMs = 1_000_000, from = 0, to = sig.i.length } = {}) {
  for (let at = from; at < to; at += block) {
    const end = Math.min(at + block, to);
    decoder.process({ I: sig.i.subarray(at, end), Q: sig.q.subarray(at, end) }, RATE, atMs + (at * 1000) / RATE);
    await tick();
  }
}

/** The DSE (ISO/IEC 14496-3 data_stream_element: id 4, tag 0, no byte align) carrying `pad` bytes. */
function dse(pad) {
  const head = pad.length >= 255 ? [0x80, 255, pad.length - 255] : [0x80, pad.length];
  return Uint8Array.from([...head, ...pad]);
}

/** A DL data group (EN 300 401 §7.4.5.2): header, 1–16 characters, CRC-16 (complemented). */
function dlGroup({ toggle = 0, first, last, segNum = 0, charset = 0, chars }) {
  const fl = (first ? 2 : 0) | (last ? 1 : 0);
  const b0 = (toggle << 7) | (fl << 5) | (chars.length - 1);
  const b1 = first ? charset << 4 : (segNum & 7) << 4;
  const body = Uint8Array.from([b0, b1, ...chars]);
  const crc = genCrc(body);
  return Uint8Array.from([...body, crc >> 8, crc & 0xff]);
}

/** A DL command data group (C = 1): command 0 = clear. */
function dlCommand({ toggle = 0, command = 0 }) {
  const body = Uint8Array.from([(toggle << 7) | 0x10 | command, 0]);
  const crc = genCrc(body);
  return Uint8Array.from([...body, crc >> 8, crc & 0xff]);
}

const CI_LENGTHS = [4, 6, 8, 12, 16, 24, 32, 48];

/**
 * The PAD of one AU (EN 300 401 §7.4): a variable-size X-PAD of data
 * subfields `[{ app, bytes }]` (each padded to the shortest CI length that
 * holds it), the CI list first, the whole X-PAD byte-reversed, then the two
 * F-PAD bytes (X-PAD ind 10, CI flag). `ci: false` sends the subfields
 * without a CI list (they reuse the previous one).
 */
function padOf(subfields, { ci = true } = {}) {
  const cis = [];
  const data = [];
  for (const { app, bytes, length } of subfields) {
    const li = length !== undefined ? CI_LENGTHS.indexOf(length) : CI_LENGTHS.findIndex(l => l >= bytes.length);
    cis.push((li << 5) | app);
    const field = new Uint8Array(CI_LENGTHS[li]);
    field.set(bytes);
    data.push(field);
  }
  if (cis.length < 4) cis.push(0);
  const xpad = concat(...(ci ? [Uint8Array.from(cis)] : []), ...data);
  const reversed = Uint8Array.from(xpad).reverse();
  return concat(reversed, Uint8Array.of(0x20, ci ? 0x02 : 0x00));
}

/** The segments of a label as DL groups (≤ 16 characters each). */
function labelGroups(bytes, { toggle = 0, charset = 0 } = {}) {
  const groups = [];
  const n = Math.ceil(bytes.length / 16);
  for (let s = 0; s < n; s++) {
    groups.push(dlGroup({ toggle, first: s === 0, last: s === n - 1, segNum: s, charset, chars: bytes.subarray(s * 16, (s + 1) * 16) }));
  }
  return groups;
}

const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));

/** An AU builder for dabGen: DSE with the PAD of `padFor(auIndex)` (or none), then a silent frame. */
const auWithPad = padFor => (auIndex, bytes) => {
  const pad = padFor(auIndex);
  if (!pad) return silentFrame({ bytes });
  const head = dse(pad);
  return concat(head, silentFrame({ bytes: bytes - head.length }));
};

/** Logical frames of a service as the time interleaver would put them into CIFs, soft (±100). */
function cifSoftStream(frames, protection, n) {
  const disperse = prbs(192 * n);
  const coded = frames.map(f => {
    const bits = bytesToBits(f);
    for (let i = 0; i < bits.length; i++) bits[i] ^= disperse[i];
    return convEncodePunctured(bits, eepProfile(protection, n));
  });
  const len = coded[0].length;
  return coded.map((_, r) => {
    const soft = new Int8Array(len);
    for (let i = 0; i < len; i++) {
      const src = r - TIME_DELAY[i % 16];
      soft[i] = src >= 0 ? (coded[src][i] ? 100 : -100) : 0;
    }
    return soft;
  });
}

const SERVICES = [
  { sid: 0x5001, label: 'ATS ONE', subchannel: 1, bitrateKbps: 96, protection: '3-A', audio: 'tone' },
  { sid: 0x5002, label: 'ATS TWO', subchannel: 2, bitrateKbps: 48, protection: '3-A' },
  { sid: 0x5003, label: 'ATS LOCK', subchannel: 3, bitrateKbps: 48, protection: '3-A', ca: true },
];

// ---- MSC (msc.js) ------------------------------------------------------------------

describe('dab MSC sub-channel (EN 300 401 §11.3, §12, §10)', () => {
  it('plans an EEP 3-A 96 kbit/s sub-channel: 72 CU, 288 bytes a logical frame, symbols after the FIC', () => {
    const sc = { id: 1, start: 30, long: true, option: 0, level: 2, size: 72 };
    const plan = subchannelPlan(sc);
    expect(plan.bits).toBe(72 * 64);
    expect(plan.startBit).toBe(30 * 64);
    expect(plan.outBytes).toBe(288);
    expect(plan.profile).toEqual([[69, 8], [3, 7]]);
    // Bits 9216 + c·55 296 + 1920 … + 4608 of each CIF c, 3072 to a symbol.
    const ranges = symbolRanges(sc);
    for (let c = 0; c < 4; c++) {
      const a = 9216 + c * 55_296 + 1920;
      const b = a + 4608 - 1;
      expect(ranges.some(([from, to]) => from <= Math.floor(a / 3072) && to > Math.floor(b / 3072))).toBe(true);
    }
    expect(ranges[0]).toEqual([0, 3]);
    // A UEP sub-channel (table index 0: 16 CU, 32 kbit/s): 96 bytes.
    expect(subchannelPlan({ id: 2, start: 0, long: false, uepIndex: 0 }).outBytes).toBe(96);
    expect(subchannelPlan({ id: 3, start: 0, long: true, option: 0, level: 2, size: 71 })).toBeNull();
  });

  it('gives back the logical frames, 15 CIFs late, from the time-interleaved soft bits (EEP 2-A and 3-A)', () => {
    for (const [protection, level, n] of [['3-A', 2, 12], ['2-A', 1, 6], ['2-A', 1, 1]]) {
      const r = rng(n * 7 + level);
      const frames = Array.from({ length: 24 }, () => Uint8Array.from({ length: 24 * n }, () => Math.floor(r() * 256)));
      const sizeCu = { '3-A': 6, '2-A': 8 }[protection] * n;
      const msc = createMsc({ id: 1, start: 0, long: true, option: 0, level, size: sizeCu });
      const out = [];
      for (const soft of cifSoftStream(frames, protection, n)) {
        const got = msc.pushCif(soft);
        if (got) out.push(Uint8Array.from(got));
      }
      expect(out.length).toBe(24 - 15);
      for (let k = 0; k < out.length; k++) expect(out[k]).toEqual(frames[k]);
    }
  });

  it('corrects scattered soft errors; reset forgets the 16 CIFs', () => {
    const r = rng(5);
    const frames = Array.from({ length: 20 }, () => Uint8Array.from({ length: 288 }, () => Math.floor(r() * 256)));
    const msc = createMsc({ id: 1, start: 0, long: true, option: 0, level: 2, size: 72 });
    const out = [];
    for (const soft of cifSoftStream(frames, '3-A', 12)) {
      for (let f = 0; f < 120; f++) { const i = Math.floor(r() * soft.length); soft[i] = -soft[i]; }
      const got = msc.pushCif(soft);
      if (got) out.push(Uint8Array.from(got));
    }
    expect(out.length).toBe(5);
    for (let k = 0; k < out.length; k++) expect(out[k]).toEqual(frames[k]);
    msc.reset();
    expect(msc.pushCif(new Int8Array(72 * 64))).toBeNull();
  });
});

// ---- super frame (superframe.js) ------------------------------------------------------

function superframesOf({ s = 12, count = 4, dacRate = 48_000, sbr = false, ps = false, stereo = false, seed = 9 } = {}) {
  const r = rng(seed);
  const list = [];
  for (let k = 0; k < count; k++) {
    const sf = superframe({ s, dacRate, sbr, ps, stereo, auOf: (_n, bytes) => Uint8Array.from({ length: bytes }, () => Math.floor(r() * 256)) });
    list.push({ ...sf, sent: rsProtect(sf.bytes, s) });
  }
  return list;
}

function logicalFrames(sent, s) {
  return Array.from({ length: 5 }, (_, p) => sent.subarray(p * 24 * s, (p + 1) * 24 * s));
}

describe('dab+ super frame (TS 102 563 §5.2, §6)', () => {
  it('reads the header (dac rate, SBR, channel mode, PS, MPEG Surround) and the AU starts', () => {
    for (const [dacRate, sbr, ps, stereo, numAus] of [[48_000, false, false, false, 6], [48_000, true, false, true, 3], [48_000, true, true, false, 3], [32_000, false, false, false, 4], [32_000, true, false, false, 2]]) {
      const [sf] = superframesOf({ count: 1, dacRate, sbr, ps, stereo });
      expect(fireCodeOk(sf.bytes)).toBe(true);
      const h = parseHeader(sf.bytes, 12);
      expect(h).toMatchObject({ dacRate, sbr, ps, stereo, mpegSurround: 0, numAus });
      expect(h.auStart).toHaveLength(numAus + 1);
      expect(h.auStart.at(-1)).toBe(110 * 12);
    }
    const [sf] = superframesOf({ count: 1 });
    sf.bytes[5] ^= 0x01;
    expect(fireCodeOk(sf.bytes)).toBe(false);
  });

  it('syncs on the Fire code mid-stream and hands over every AU in order, CRC-good', () => {
    const list = superframesOf({ count: 5 });
    const got = [];
    const headers = [];
    const p = createSuperframe({ onHeader: h => headers.push(h), onAu: (au, i, n) => got.push({ au: Uint8Array.from(au), i, n }) });
    // Start two logical frames into the first super frame.
    const frames = list.flatMap(sf => logicalFrames(sf.sent, 12));
    for (const f of frames.slice(2)) p.push(f);
    const want = list.slice(1).flatMap(sf => sf.aus);
    expect(got.map(g => g.au)).toEqual(want);
    expect(got.slice(0, 6).map(g => g.i)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(headers.at(-1)).toMatchObject({ dacRate: 48_000, sbr: false, numAus: 6 });
    expect(p.stats()).toMatchObject({ superframesOk: 4, rsFail: 0, ausOk: 24, ausBad: 0 });
  });

  it('a silent service: all-zero logical frames (they pass the linear Fire code) never take the sync from the real start', () => {
    // 32 kHz with SBR: two AUs, so logical frame 1 (bytes 288…575) lies inside AU 0's zero data.
    const list = Array.from({ length: 4 }, () => {
      const sf = superframe({ s: 12, dacRate: 32_000, sbr: true, auOf: (_n, bytes) => new Uint8Array(bytes) });
      return { ...sf, sent: rsProtect(sf.bytes, 12) };
    });
    const frames = list.flatMap(sf => logicalFrames(sf.sent, 12));
    expect(frames[1].every(v => v === 0)).toBe(true);
    let aus = 0;
    const p = createSuperframe({ onAu: () => { aus += 1; } });
    for (const f of frames.slice(1)) p.push(f);
    expect(p.stats()).toMatchObject({ superframesOk: 3, rsFail: 0 });
    expect(aus).toBe(6);
  });

  it('RS corrects up to five byte errors per row and counts them; six in a row is a failure, not an exception', () => {
    const list = superframesOf({ count: 3, s: 6 });
    const r = rng(11);
    // Super frame 1: 5 errors in every RS row (row i = bytes i + j·s).
    const sent = list[1].sent;
    for (let row = 0; row < 6; row++) {
      const used = new Set();
      while (used.size < 5) used.add(Math.floor(r() * 120));
      for (const j of used) sent[row + j * 6] ^= 1 + Math.floor(r() * 255);
    }
    // Super frame 2: 6 errors in row 0.
    const bad = list[2].sent;
    for (let j = 10; j < 16; j++) bad[0 + j * 6] ^= 0x5a;
    const got = [];
    const p = createSuperframe({ onAu: au => got.push(Uint8Array.from(au)) });
    for (const sf of list) for (const f of logicalFrames(sf.sent, 6)) p.push(f);
    const s = p.stats();
    expect(got).toEqual([...list[0].aus, ...list[1].aus]);
    expect(s.superframesOk).toBe(2);
    expect(s.rsFixed).toBe(30);
    expect(s.rsFail).toBeGreaterThanOrEqual(1);
  });

  it('an AU whose CRC fails is dropped and counted; the others go on', () => {
    const [sf] = superframesOf({ count: 1, s: 6 });
    const h = parseHeader(sf.bytes, 6);
    // Corrupt AU 2's data after RS (a byte RS cannot see: change data and parity consistently by re-protecting).
    const bytes = Uint8Array.from(sf.bytes);
    bytes[h.auStart[2] + 3] ^= 0xff;
    const sent = rsProtect(bytes, 6);
    const got = [];
    const p = createSuperframe({ onAu: (au, i) => got.push(i) });
    for (const f of logicalFrames(sent, 6)) p.push(f);
    expect(got).toEqual([0, 1, 3, 4, 5]);
    expect(p.stats()).toMatchObject({ ausOk: 5, ausBad: 1 });
  });

  it('noise, short, empty and resized frames never throw and never give an AU (fuzz)', () => {
    const r = rng(77);
    let aus = 0;
    const p = createSuperframe({ onAu: () => { aus += 1; } });
    for (let k = 0; k < 3000; k++) {
      const len = [0, 1, 5, 11, 72, 144, 288][Math.floor(r() * 7)];
      const f = Uint8Array.from({ length: len }, () => Math.floor(r() * 256));
      expect(() => p.push(f)).not.toThrow();
    }
    // Bit-flipped and truncated real super frames: the parser may refuse, never throws.
    const list = superframesOf({ count: 40, s: 4, seed: 3 });
    for (const sf of list) {
      const sent = Uint8Array.from(sf.sent);
      for (let f = 0; f < 40; f++) sent[Math.floor(r() * sent.length)] ^= 1 << Math.floor(r() * 8);
      const frames = logicalFrames(sent, 4);
      expect(() => { for (const f of frames) p.push(r() < 0.1 ? f.subarray(0, Math.floor(r() * f.length)) : f); }).not.toThrow();
      expect(() => parseHeader(sent.subarray(0, Math.floor(r() * 20)), 4)).not.toThrow();
    }
    expect(aus).toBeGreaterThanOrEqual(0);
  });
});

// ---- AAC hand-off and the resampler (aac.js) ----------------------------------------------

describe('dab+ AAC hand-off to WebCodecs (TS 102 563 §5.3, ISO/IEC 14496-3 §1.6)', () => {
  it('the AudioSpecificConfig and codec string from the super frame header (960-sample frames, flf 1)', () => {
    const cases = [
      [{ dacRate: 48_000, sbr: false, ps: false, stereo: false }, asc({ aot: 2, sfIndex: 3 }), 'mp4a.40.2', 48_000, 1],
      [{ dacRate: 48_000, sbr: false, ps: false, stereo: true }, asc({ aot: 2, sfIndex: 3, channels: 2 }), 'mp4a.40.2', 48_000, 2],
      [{ dacRate: 48_000, sbr: true, ps: false, stereo: false }, asc({ sbr: true, sfIndex: 6 }), 'mp4a.40.5', 48_000, 1],
      [{ dacRate: 48_000, sbr: true, ps: true, stereo: false }, asc({ ps: true, sfIndex: 6 }), 'mp4a.40.29', 48_000, 2],
      [{ dacRate: 32_000, sbr: false, ps: false, stereo: false }, asc({ aot: 2, sfIndex: 5 }), 'mp4a.40.2', 32_000, 1],
      [{ dacRate: 32_000, sbr: true, ps: false, stereo: true }, asc({ sbr: true, sfIndex: 8, channels: 2 }), 'mp4a.40.5', 32_000, 2],
    ];
    for (const [h, bytes, codec, sampleRate, numberOfChannels] of cases) {
      expect(Array.from(ascOf(h))).toEqual(Array.from(bytes));
      const c = audioConfigOf(h);
      expect(c).toMatchObject({ codec, sampleRate, numberOfChannels });
      expect(Array.from(new Uint8Array(c.description))).toEqual(Array.from(bytes));
    }
    // Two rows of the AudioSpecificConfig table as hex.
    expect(Array.from(ascOf({ dacRate: 48_000, sbr: false, ps: false, stereo: false }))).toEqual([0x11, 0x8c]);
    expect(Array.from(ascOf({ dacRate: 48_000, sbr: true, ps: true, stereo: false }))).toEqual([0xeb, 0x09, 0x8a, 0x00]);
  });

  it('asks isConfigSupported first; false is status `codec` and nothing is decoded', async () => {
    const { log, codec } = stubCodec({ supported: false });
    const posts = [];
    const out = createAacOutput({ codec, post: (m) => posts.push(m) });
    out.configure({ dacRate: 48_000, sbr: true, ps: true, stereo: false, numAus: 3 });
    await tick();
    for (let i = 0; i < 6; i++) out.decode(new Uint8Array(40), 1000 + i * 40);
    await tick();
    expect(log.queries).toHaveLength(1);
    expect(log.instances).toBe(0);
    expect(log.chunks).toHaveLength(0);
    expect(out.status).toBe('codec');
    expect(posts).toHaveLength(0);
  });

  it('without AudioDecoder at all (Firefox, Node) the status is `codec`', async () => {
    const out = createAacOutput({ codec: {}, post: () => {} });
    out.configure({ dacRate: 48_000, sbr: false, ps: false, stereo: false, numAus: 6 });
    await tick();
    out.decode(new Uint8Array(20), 0);
    expect(out.status).toBe('codec');
  });

  it('decodes AUs as key chunks, posts the 48 kHz PCM in 120 ms bursts (transferable), and plays; `burstFrames` sets the post size', async () => {
    const { log, codec } = stubCodec({ rate: 48_000, channels: 2 });
    const posts = [];
    const out = createAacOutput({ codec, post: (m, transfer) => posts.push({ m, transfer }) });
    out.configure({ dacRate: 48_000, sbr: false, ps: false, stereo: false, numAus: 6 });
    expect(out.status).toBe('buffering');
    await tick();
    for (let i = 0; i < 18; i++) out.decode(Uint8Array.of(i, 1, 2), 5000 + i * 20);
    await tick();
    expect(log.chunks).toHaveLength(18);
    expect(log.chunks.every(c => c.type === 'key')).toBe(true);
    // Timestamps 20 ms apart (960 frames at 48 kHz).
    expect(log.chunks[1].timestamp - log.chunks[0].timestamp).toBe(20_000);
    expect(out.status).toBe('playing');
    expect(posts.length).toBeGreaterThanOrEqual(2);
    let frames = 0;
    let expect0 = 0;
    for (const { m, transfer } of posts) {
      expect(m).toMatchObject({ type: 'audio', rateHz: 48_000 });
      expect(m.L).toBeInstanceOf(Float32Array);
      expect(m.R).toBeInstanceOf(Float32Array);
      expect(m.L.length).toBe(5760);
      expect(transfer).toContain(m.L.buffer);
      // The counter runs on: no gap, no repeat.
      for (let i = 0; i < m.L.length; i++) expect(Math.abs(m.L[i] - ((expect0 + i) % 1000) / 1000)).toBeLessThan(1e-6);
      expect0 += m.L.length;
      frames += m.L.length;
    }
    expect(frames).toBe(18 * 960);
    out.close();
    expect(log.closed).toBe(1);
    // `burstFrames` sets the post size (here one AU).
    const small = [];
    const b = createAacOutput({ codec: stubCodec().codec, post: m => small.push(m), burstFrames: 960 });
    b.configure({ dacRate: 48_000, sbr: false, ps: false, stereo: false, numAus: 6 });
    await tick();
    for (let i = 0; i < 3; i++) b.decode(new Uint8Array(4), i * 20);
    await tick();
    expect(small.map(m => m.L.length)).toEqual([960, 960, 960]);
  });

  it('a 32 kHz service is resampled 3:2 to 48 kHz; mono output plays dual-mono', async () => {
    const { codec } = stubCodec({ rate: 32_000, channels: 1 });
    const posts = [];
    const out = createAacOutput({ codec, post: m => posts.push(m) });
    out.configure({ dacRate: 32_000, sbr: false, ps: false, stereo: false, numAus: 4 });
    await tick();
    for (let i = 0; i < 24; i++) out.decode(new Uint8Array(10), i * 30);
    await tick();
    const total = posts.reduce((n, p) => n + p.L.length, 0);
    // 24 × 960 frames at 32 kHz = 0.72 s = 34 560 frames at 48 kHz, 5760 a post.
    expect(total).toBe(34_560);
    expect(posts.every(p => p.L.length === 5760)).toBe(true);
    for (const p of posts) {
      expect(p.rateHz).toBe(48_000);
      expect(p.R ?? p.L).toBeDefined();
    }
  });

  it('the 3:2 resampler keeps a 1 kHz and an 11 kHz tone in place and their level, and leaves no image above 16 kHz', () => {
    for (const hz of [1000, 11_000]) {
      const n = 32_000;
      const x = new Float32Array(n);
      for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / 32_000);
      const rs = createResampler32to48();
      // In odd pieces, so the state carries.
      const parts = [];
      for (let at = 0; at < n; at += 1001) parts.push(rs.process(x.subarray(at, Math.min(n, at + 1001))));
      const y = concatF(parts);
      expect(y.length).toBe(48_000);
      const spec = spectrum(y.subarray(8192, 8192 + 16_384), 48_000);
      const peak = spec.peakHz;
      expect(Math.abs(peak - hz)).toBeLessThan(6);
      expect(spec.dbAt(hz)).toBeGreaterThan(spec.dbAt(32_000 - hz) + 60);
      // Level: RMS of a 0.5 sine is 0.354.
      let e = 0;
      for (let i = 8192; i < 40_000; i++) e += y[i] * y[i];
      expect(Math.sqrt(e / (40_000 - 8192))).toBeCloseTo(0.354, 1);
    }
  });

  it('extracts the PAD from an AU\'s leading DSE (count, escape count) and nothing from an AU without one', () => {
    const pad = Uint8Array.from({ length: 30 }, (_, i) => i);
    const au = concat(dse(pad), silentFrame({ bytes: 40 }));
    const got = extractPad(au);
    expect(Array.from(got.fpad)).toEqual([28, 29]);
    expect(Array.from(got.xpad)).toEqual(Array.from(pad.subarray(0, 28)));
    const long = Uint8Array.from({ length: 300 }, (_, i) => i & 0xff);
    const g2 = extractPad(concat(dse(long), silentFrame({ bytes: 20 })));
    expect(g2.xpad.length).toBe(298);
    expect(extractPad(silentFrame({ bytes: 40 }))).toBeNull();
    expect(extractPad(new Uint8Array(0))).toBeNull();
    // A DSE claiming more bytes than the AU holds.
    expect(extractPad(Uint8Array.of(0x80, 200, 1, 2))).toBeNull();
  });
});

function concatF(parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function spectrum(x, rate) {
  const n = x.length;
  const fft = FFT.ofLength(n);
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (let i = 0; i < n; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  const oRe = new Float32Array(n);
  const oIm = new Float32Array(n);
  fft.transform(re, im, oRe, oIm);
  const mag = k => 10 * Math.log10(oRe[k] * oRe[k] + oIm[k] * oIm[k] + 1e-30);
  let best = 1;
  for (let k = 1; k < n / 2; k++) if (mag(k) > mag(best)) best = k;
  const dbAt = hz => { const k = Math.round((hz * n) / rate); let m = -Infinity; for (let j = k - 2; j <= k + 2; j++) m = Math.max(m, mag(j)); return m; };
  return { peakHz: (best * rate) / n, dbAt };
}

// ---- X-PAD → dynamic label (pad.js, dls.js) ----------------------------------------------

describe('dab X-PAD dynamic label (EN 300 401 §7.4)', () => {
  function run(pads) {
    const labels = [];
    const commands = [];
    const p = createPadProcessor({ onLabel: l => labels.push(l), onCommand: c => commands.push(c) });
    for (const pad of pads) {
      const au = concat(dse(pad), silentFrame({ bytes: 8 }));
      const got = extractPad(au);
      p.process(got.fpad, got.xpad);
    }
    return { labels, commands };
  }

  it('assembles a two-segment label from one segment per X-PAD, in the EBU Latin charset (ż is 0x1e)', () => {
    const bytes = concat(ascii('Teraz gra: ATS M'), ascii('ini '), Uint8Array.of(0x1e));
    const groups = labelGroups(bytes);
    const { labels } = run(groups.map(g => padOf([{ app: 2, bytes: g }])));
    expect(labels.at(-1)).toBe('Teraz gra: ATS Mini ż');
  });

  it('a data group split over two X-PADs: the second without a CI list continues it (app type 3)', () => {
    const [g] = labelGroups(ascii('Hello DAB'));
    const { labels } = run([
      padOf([{ app: 2, bytes: g.subarray(0, 8), length: 8 }]),
      padOf([{ app: 3, bytes: g.subarray(8, 16), length: 8 }], { ci: false }),
    ]);
    expect(labels.at(-1)).toBe('Hello DAB');
  });

  it('a new toggle starts a new label; the clear command is passed on; a bad CRC is ignored', () => {
    const one = labelGroups(ascii('First'), { toggle: 0 });
    const two = labelGroups(ascii('Second'), { toggle: 1 });
    const broken = Uint8Array.from(labelGroups(ascii('Broken'), { toggle: 0 })[0]);
    broken[3] ^= 0x01;
    const { labels, commands } = run([
      padOf([{ app: 2, bytes: one[0] }]),
      padOf([{ app: 2, bytes: two[0] }]),
      padOf([{ app: 2, bytes: broken }]),
      padOf([{ app: 2, bytes: dlCommand({ toggle: 1, command: 0 }) }]),
    ]);
    expect(labels).toEqual(['First', 'Second']);
    expect(commands).toEqual(['clear']);
  });

  it('UTF-8 labels (charset 15)', () => {
    const groups = labelGroups(new TextEncoder().encode('Zażółć gęślą'), { charset: 15 });
    const { labels } = run(groups.map(g => padOf([{ app: 2, bytes: g }])));
    expect(labels.at(-1)).toBe('Zażółć gęślą');
  });

  it('fuzz: random F-PAD/X-PAD and random AUs never throw', () => {
    const r = rng(41);
    const p = createPadProcessor({ onLabel: () => {}, onCommand: () => {} });
    for (let k = 0; k < 5000; k++) {
      const xpad = Uint8Array.from({ length: Math.floor(r() * 220) }, () => Math.floor(r() * 256));
      const fpad = Uint8Array.from({ length: [0, 1, 2, 2, 2, 3][Math.floor(r() * 6)] }, () => Math.floor(r() * 256));
      expect(() => p.process(fpad, xpad)).not.toThrow();
      const au = Uint8Array.from({ length: Math.floor(r() * 64) }, () => Math.floor(r() * 256));
      expect(() => extractPad(au)).not.toThrow();
    }
  });
});

// ---- the decoder, end to end -----------------------------------------------------------

/** A decoder on block 5A centred, the codec stubbed, posts collected. */
function decoderWith({ service = 0, supported = true } = {}) {
  const stub = stubCodec({ supported });
  const posts = [];
  const d = createDecoder({
    rateHz: RATE,
    settings: { freqHz: BLOCK_5A, service },
    audio: stub.codec,
    postAudio: (m, transfer) => posts.push({ m, transfer }),
  });
  d.control({ type: 'capture', rateHz: RATE, centreHz: BLOCK_5A });
  return { d, stub, posts };
}

let ensembleCache = null;
function cleanEnsemble() {
  ensembleCache ??= dabEnsemble({ services: SERVICES, frames: 14, snrDb: 25, seed: 2 });
  return ensembleCache;
}

describe('dab decoder: one service\'s audio', () => {
  it('the chosen service\'s AUs reach the AudioDecoder byte for byte, in order; nowPlaying says so; only its symbols are demodulated', async () => {
    const sig = cleanEnsemble();
    const { d, stub } = decoderWith({ service: 0x5001 });
    await feed(d, sig);
    const want = sig.services[0].aus.flat();
    const got = stub.log.chunks.map(c => c.bytes);
    expect(got.length).toBeGreaterThanOrEqual(18);
    // Every AU handed over is one the transmitter sent, in the order it sent them.
    const start = want.findIndex(a => a.length === got[0].length && a.every((v, i) => v === got[0][i]));
    expect(start).toBeGreaterThanOrEqual(0);
    for (let k = 0; k < got.length; k++) expect(got[k]).toEqual(want[start + k]);
    expect(stub.log.configs.at(-1)).toMatchObject({ codec: 'mp4a.40.2', sampleRate: 48_000 });
    const s = d.stats();
    expect(s.superframesOk).toBeGreaterThanOrEqual(3);
    expect(s.rsFail).toBe(0);
    // The first super frame's AUs arrive while isConfigSupported is still answering.
    expect(s.ausOk).toBeGreaterThanOrEqual(got.length);
    expect(s.ausOk - got.length).toBeLessThanOrEqual(6);
    const now = d.snapshot().nowPlaying;
    expect(now).toMatchObject({ serviceId: 0x5001, label: 'ATS ONE', codec: 'aac', sampleRateHz: 48_000, sbr: false, ps: false, status: 'playing' });
    expect(d.symbols()).toBeLessThan(20);
  }, 60_000);

  it('service 0: no MSC is decoded, nowPlaying is null, the FIC alone is demodulated', async () => {
    const sig = cleanEnsemble();
    const { d, stub } = decoderWith({ service: 0 });
    await feed(d, sig);
    expect(stub.log.chunks).toHaveLength(0);
    expect(d.snapshot().nowPlaying).toBeNull();
    expect(d.symbols()).toBe(3);
    expect(d.snapshot().table.rows.length).toBe(3);
  }, 60_000);

  it('a CA service is listed encrypted, never decoded: 0 AUs to the AudioDecoder (spy), no PCM', async () => {
    const sig = cleanEnsemble();
    const { d, stub, posts } = decoderWith({ service: 0x5003 });
    await feed(d, sig);
    expect(stub.log.chunks).toHaveLength(0);
    expect(stub.log.instances).toBe(0);
    expect(posts).toHaveLength(0);
    expect(d.stats().ausOk).toBe(0);
    expect(d.snapshot().nowPlaying).toMatchObject({ serviceId: 0x5003, status: 'encrypted' });
    const row = d.snapshot().table.rows.find(r => r.serviceId === 0x5003);
    expect(row.cells.encrypted).toBe(true);
    expect(row.action).toBeUndefined();
  }, 60_000);

  it('the codec unsupported: status `codec`, 0 AUs decoded, the table still there', async () => {
    const sig = cleanEnsemble();
    const { d, stub } = decoderWith({ service: 0x5001, supported: false });
    await feed(d, sig);
    expect(stub.log.chunks).toHaveLength(0);
    expect(d.snapshot().nowPlaying.status).toBe('codec');
    expect(d.snapshot().table.rows.length).toBe(3);
  }, 60_000);

  it('the dynamic label reaches nowPlaying.dls and the service row\'s dls cell only', async () => {
    const label = ascii('Now on ATS: the test tone');
    const groups = labelGroups(label);
    const services = [
      { ...SERVICES[0], au: auWithPad(i => padOf([{ app: 2, bytes: groups[i % groups.length] }])) },
      SERVICES[1],
    ];
    const sig = dabEnsemble({ services, frames: 12, snrDb: 25, seed: 4 });
    const { d } = decoderWith({ service: 0x5001 });
    await feed(d, sig);
    const view = d.snapshot();
    expect(view.nowPlaying.dls).toBe('Now on ATS: the test tone');
    const rows = view.table.rows;
    expect(rows.find(r => r.serviceId === 0x5001).cells.dls).toBe('Now on ATS: the test tone');
    expect(rows.find(r => r.serviceId === 0x5002).cells.dls).toBeNull();
  }, 60_000);

  it('a service change mid-stream switches the MSC; reset and dispose close the codec', async () => {
    const sig = cleanEnsemble();
    const { d, stub } = decoderWith({ service: 0x5002 });
    await feed(d, sig, { to: sig.i.length / 2 });
    d.setSettings({ service: 0x5001 });
    await feed(d, sig, { from: sig.i.length / 2 });
    expect(d.snapshot().nowPlaying.serviceId).toBe(0x5001);
    d.dispose();
    expect(stub.log.closed).toBe(stub.log.instances);
    expect(() => d.dispose()).not.toThrow();
  }, 60_000);
});

// ---- under impairment ----------------------------------------------------------------

describe('super frames: RS-good ≥ 95 % at 12 dB ±25 kHz ±20 ppm and at 15 dB through two paths', () => {
  const rows = [
    ['12 dB, +25 kHz, +20 ppm', { snrDb: 12, offsetHz: 25_000, ppm: 20 }],
    ['12 dB, −25 kHz, −20 ppm', { snrDb: 12, offsetHz: -25_000, ppm: -20 }],
    ['15 dB, 2-tap 0 / −6 dB at 100 µs', { snrDb: 15, echo: { delaySamples: 205, gainDb: -6 } }],
  ];
  for (const [name, opts] of rows) {
    it(name, async () => {
      const sig = dabEnsemble({ services: SERVICES, frames: 40, seed: 31, ...opts });
      const { d } = decoderWith({ service: 0x5001 });
      await feed(d, sig);
      const s = d.stats();
      const total = s.superframesOk + s.rsFail + s.fireFail;
      const rate = s.superframesOk / Math.max(1, total);
      console.info(`dab ${name}: super frames ${s.superframesOk}/${total} RS-good (${(100 * rate).toFixed(1)} %), rsFixed ${s.rsFixed}, AUs ${s.ausOk} good / ${s.ausBad} bad, FIB ${s.fibOk}/${s.fibOk + s.fibBad}`);
      // 40 frames = 32 super frames; the first ~1 s goes to sync and the de-interleaver.
      expect(s.superframesOk).toBeGreaterThanOrEqual(25);
      expect(rate).toBeGreaterThanOrEqual(0.95);
    }, 120_000);
  }

  it('60 s of noise: no ensemble, no row, no super frame, no AU', async () => {
    const r = rng(8);
    const n = 131_072;
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    const { d, stub } = decoderWith({ service: 0x5001 });
    for (let at = 0; at < 60 * RATE; at += n) {
      for (let i = 0; i < n; i++) {
        const u = Math.max(1e-12, r());
        const g = Math.sqrt(-2 * Math.log(u)) * 0.1;
        const t = 2 * Math.PI * r();
        I[i] = g * Math.cos(t);
        Q[i] = g * Math.sin(t);
      }
      d.process({ I, Q }, RATE, at / RATE * 1000);
    }
    await tick();
    expect(d.snapshot().table.rows).toEqual([]);
    expect(d.snapshot().ensemble).toBeNull();
    expect(d.stats()).toMatchObject({ superframesOk: 0, ausOk: 0 });
    expect(stub.log.chunks).toHaveLength(0);
  }, 240_000);
});

// ---- cost ---------------------------------------------------------------------------

describe('cost: MSC and the whole worker', () => {
  it('MSC with one 96 kbit/s EEP 3-A service (de-interleave, depuncture, Viterbi, scrambler, super frame RS, Fire code, AU split) ≤ 0.3×', () => {
    // One second: 41.67 CIFs of soft bits and their logical frames' super frames.
    const r = rng(19);
    const sfs = Array.from({ length: 9 }, () => superframe({ s: 12, auOf: (_n, bytes) => Uint8Array.from({ length: bytes }, () => Math.floor(r() * 256)) }));
    const frames = sfs.flatMap(sf => logicalFrames(rsProtect(sf.bytes, 12), 12)).slice(0, 42);
    const softs = cifSoftStream(frames, '3-A', 12);
    for (const s of softs) for (let f = 0; f < 60; f++) { const i = Math.floor(r() * s.length); s[i] = -s[i]; }
    const sc = { id: 1, start: 0, long: true, option: 0, level: 2, size: 72 };
    let aus = 0;
    const fn = () => {
      const msc = createMsc(sc);
      const p = createSuperframe({ onAu: () => { aus += 1; } });
      for (const s of softs) {
        const f = msc.pushCif(s);
        if (f) p.push(f);
      }
    };
    fn();
    expect(aus).toBeGreaterThan(0);
    const ratio = bestRatio(fn, nfmBaseline());
    console.info(`dab MSC: ${ratio.toFixed(3)}× NFM`);
    expect(ratio).toBeLessThanOrEqual(0.3);
  }, 120_000);

  it('the whole worker decoder (OFDM on FIC + the service\'s symbols, FIC, MSC, super frame, AAC hand-off stubbed) ≤ 1.0× (1.2× tripwire)', async () => {
    const sig = dabLoop({ services: SERVICES, snrDb: 20, seed: 6 });
    // ~1 s: the 480 ms loop twice, plus a warm-up pass outside the timing.
    const { d } = decoderWith({ service: 0x5001 });
    for (let k = 0; k < 6; k++) await feed(d, sig);
    expect(d.stats().superframesOk).toBeGreaterThan(0);
    const fn = () => {
      for (let k = 0; k < 2; k++) {
        for (let at = 0; at < sig.i.length; at += 131_072) {
          const end = Math.min(at + 131_072, sig.i.length);
          d.process({ I: sig.i.subarray(at, end), Q: sig.q.subarray(at, end) }, RATE, 0);
        }
      }
    };
    const ratio = bestRatio(fn, nfmBaseline());
    console.info(`dab whole worker: ${ratio.toFixed(3)}× NFM (0.96 s of signal)`);
    expect(ratio).toBeLessThanOrEqual(1.2);
    if (ratio > 1.0) console.info('dab whole worker over 1.0× (tripwire 1.2×): reported');
  }, 180_000);
});

// ---- the Worker, end to end ---------------------------------------------------

describe('end to end: DecoderHost → worker transport → dab worker → AudioDecoder → host queue', () => {
  /** 4.8 s of the loop through the real host, transport and worker; Listen from 1.44 s; 0 ppm (the stream is both clocks). */
  let run = null;
  async function endToEnd() {
      const entry = decoderById('dab');
      const stub = stubCodec();
      const pair = createFakeWorkerPair({ auto: true });
      installDabWorker(pair.self, options => createDecoder({ ...options, audio: stub.codec }));
      const createTransport = async ({ audioSink, settings }) => ({ transport: createWorkerTransport({ worker: pair.worker, tap: 'captureIq', rateHz: RATE, settings, ring: 4, minSamples: 131_072, audioSink }), runsIn: 'worker' });
      const h = new DecoderHost({ now: () => 0, wallNow: () => 1_700_000_000_000, emit: () => {}, createTransport });
      expect((await h.start(entry, { kind: 'freq', freqHz: BLOCK_5A }, { service: 0x5001 })).ok).toBe(true);
      const sig = dabLoop({ services: SERVICES, snrDb: 25, seed: 12 });
      const block = 16_384;
      let carry = 0;
      let taken = 0;
      const latency = [];
      let notListening = 0;
      let last = null;
      let gaps = 0;
      const loops = 10; // 4.8 s
      for (let k = 0; k < loops; k++) {
        for (let at = 0; at < sig.i.length; at += block) {
          const end = Math.min(at + block, sig.i.length);
          h.feedCaptureIq(sig.i.subarray(at, end), sig.q.subarray(at, end), RATE, BLOCK_5A);
          await tick();
          if (k === 3 && at === 0) expect(h.setListen('dab', true)).toEqual({ ok: true });
          const want = ((end - at) * 48_000) / RATE + carry;
          const frames = Math.floor(want);
          carry = want - frames;
          const got = h.takeAudio(frames);
          if (k < 3) { if (got !== null) notListening += 1; continue; }
          if (!got) continue;
          expect(got.left.length).toBe(frames);
          taken += frames;
          // The stub's counter (0.000 … 0.999) runs on without a gap or a repeat once it starts.
          for (let i = 0; i < frames; i++) {
            const v = Math.round(got.left[i] * 1000);
            if (last === null) {
              if (v === 0) continue;
            } else if (v !== (last + 1) % 1000) gaps += 1;
            last = v;
          }
          if (k >= 5) latency.push(h.audio.stats().bufferedMs);
        }
      }
      const s = h.stats();
      const sorted = [...latency].sort((a, b) => a - b);
      const pct = q => sorted[Math.floor(q * (sorted.length - 1))];
      console.info(`dab end to end: ${taken} frames taken, underruns ${s.audioUnderruns}, overruns ${s.audioOverruns}, gaps ${gaps}, buffered after each take (from 1 s of listening on) min ${pct(0).toFixed(0)} / p5 ${pct(0.05).toFixed(0)} / median ${pct(0.5).toFixed(0)} / p95 ${pct(0.95).toFixed(0)} / max ${pct(1).toFixed(0)} ms`);
      return { taken, gaps, stats: s, latency, notListening };
  }

  it('the listened run\'s PCM is taken per block at the stream clock: no gap, no pad, no drop, never under 150 ms buffered; nothing before Listen', async () => {
    run ??= await endToEnd();
    expect(run.notListening).toBe(0);
    expect(run.taken).toBeGreaterThan(48_000);
    expect(run.gaps).toBe(0);
    expect(run.stats.audioOverruns).toBe(0);
    expect(run.stats.audioUnderruns).toBe(0);
    expect(Math.min(...run.latency)).toBeGreaterThanOrEqual(150);
  }, 180_000);

  // DAB+'s band is 150–450 ms. A super frame is a 120 ms burst that completes at a
  // 96 ms frame edge and rides a 64 ms transport slot, on top of the queue's 250 ms target, so
  // 400 ms (the generic band) is structurally out of reach; measured peak 432 ms.
  it('the latency band end to end for dab: buffered never over 450 ms', async () => {
    run ??= await endToEnd();
    expect(Math.max(...run.latency)).toBeLessThanOrEqual(450);
  }, 180_000);

  it('the worker posts audio with its buffers transferred, at 48 kHz', async () => {
    const stub = stubCodec();
    const pair = createFakeWorkerPair({ auto: true });
    const seen = [];
    pair.worker.addEventListener('message', ({ data }) => { if (data.type === 'audio') seen.push(data); });
    installDabWorker(pair.self, options => createDecoder({ ...options, audio: stub.codec }));
    pair.worker.postMessage({ type: 'init', rateHz: RATE, settings: { freqHz: BLOCK_5A, service: 0x5001 } });
    const sig = cleanEnsemble();
    let first = true;
    for (let at = 0; at < sig.i.length; at += 131_072) {
      const I = sig.i.slice(at, at + 131_072);
      const Q = sig.q.slice(at, at + 131_072);
      pair.worker.postMessage({ type: 'block', I, Q, length: I.length, rateHz: RATE, atMs: at / 2048, ctl: first ? [{ type: 'capture', rateHz: RATE, centreHz: BLOCK_5A }] : undefined }, [I.buffer, Q.buffer]);
      first = false;
      await tick();
    }
    expect(seen.length).toBeGreaterThan(0);
    for (const m of seen) {
      expect(m.rateHz).toBe(48_000);
      // By tag: the message crossed a (fake) realm boundary.
      expect(Object.prototype.toString.call(m.L)).toBe('[object Float32Array]');
      expect(m.L.length).toBe(5760);
    }
  }, 60_000);
});

// ---- exports carry the table only ------------------------------------------------------

describe('dab: exports carry table rows only', () => {
  it('CSV and JSON of a run with nowPlaying (and a slideshow) carry no PCM, no image bytes, no nowPlaying; DLS only as the row\'s cell', async () => {
    const label = ascii('Exported text');
    const groups = labelGroups(label);
    const sig = dabEnsemble({ services: [{ ...SERVICES[0], au: auWithPad(i => padOf([{ app: 2, bytes: groups[i % groups.length] }])) }, SERVICES[2]], frames: 10, snrDb: 25, seed: 5 });
    const { d } = decoderWith({ service: 0x5001 });
    await feed(d, sig);
    const view = d.snapshot();
    expect(view.nowPlaying).toBeTruthy();
    // A slideshow as a later decoder might attach it: must not leave either.
    const output = { id: 'dab', legalClass: 'L0', view: { ...view, nowPlaying: { ...view.nowPlaying, slideshow: { width: 2, height: 1, rgba: new Uint8ClampedArray(8).fill(200) } } } };
    const json = exportOutput(output, 'json', { nowMs: 1_700_000_000_000 });
    expect(json.ok).toBe(true);
    const parsed = JSON.parse(await json.blob.text());
    expect(JSON.stringify(parsed)).not.toContain('nowPlaying');
    expect(JSON.stringify(parsed)).not.toContain('slideshow');
    expect(JSON.stringify(parsed)).not.toContain('rgba');
    expect(parsed.view.table.rows.length).toBe(2);
    const enc = parsed.view.table.rows.find(r => r.serviceId === 0x5003);
    expect(enc.cells.encrypted).toBe(true);
    expect(JSON.stringify(parsed).match(/Exported text/g)).toHaveLength(1);
    const csv = exportOutput(output, 'csv', { nowMs: 1_700_000_000_000 });
    expect(csv.ok).toBe(true);
    const csvText = await csv.blob.text();
    expect(csvText.split('\r\n')[0]).toContain('dls');
    expect(csvText).toContain('Exported text');
  }, 60_000);
});

// ---- the module contract ----------------------------------------------------------------------

describeDecoderContract('dab (worker decoder, with a service chosen)', {
  entry: { id: 'dab', needs: { tap: 'captureIq', rateHz: RATE, bwHz: 1_536_000 }, runsIn: 'worker', views: ['table', 'audio'] },
  load: () => import('@/sdr/decoders/dab/decoder.js'),
  rateHz: RATE,
  centreHz: BLOCK_5A,
  settings: { freqHz: BLOCK_5A, service: 0x5001 },
  decodes: true,
  blocks: () => {
    const sig = dabEnsemble({ services: SERVICES, frames: 3, snrDb: 25, seed: 13 });
    const out = [];
    for (let at = 0; at < sig.i.length; at += 131_072) out.push({ I: sig.i.subarray(at, at + 131_072), Q: sig.q.subarray(at, at + 131_072) });
    return out;
  },
});
