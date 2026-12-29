// App code (not a port).
// The fake stick's
// `decodersTetra` scenario. e2e/support/fakeRtlsdr.mjs plays a TETRA V+D
// cell from COPIES of the generators (tests/unit/helpers/tetraGen.js; the
// page cannot import them); e2e/support/fakeTetraLoops.mjs holds the stored
// burst bits. These tests hold the stored data to the builders below (which
// assemble the MAC/LLC/MLE wrappers from the parser layouts in
// src/sdr/decoders/tetra/{mac,llc,mle,cmce}.js and encode every chain with
// tetraGen.js, importing nothing from src/sdr/decoders), check the fake's
// modulator against the stored bits, and run the fake's samples through the
// real decoder. Re-record the data file after a change to a helper or to
// the specs below with SDR_FAKE_TETRA_RECORD=1.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as g from './helpers/tetraGen.js';
import { createDecoder } from '@/sdr/decoders/tetra/decoder.js';
import { DecoderChannel } from '@/sdr/decoders/DecoderChannel.js';
import { createFakeRtlsdrDevice, RTLSDR_SCENARIOS } from '../../e2e/support/fakeRtlsdr.mjs';

const stored = await import('../../e2e/support/fakeTetraLoops.mjs').catch(() => ({}));

// ── the specs the data file records ─────────────────────────────────────
// A made-up cell (not a real network): MCC 144, MNC 1, colour code 1, LA
// 6699, its main carrier named as 391.500 MHz (band 3 = 300 MHz base,
// carrier 3660, offset 0, duplex 000 = 10 MHz, normal: uplink 381.500 MHz;
// TS 100 392-15 tables 1–2), no encryption service. A group call (call id
// 7, calling SSI 2000001, called group 901) set up and connected on the
// MCCH; two neighbour cells (carriers 3661 and 3662 = 391.525 and 391.550
// MHz on the serving band, the second with its own LA 11068), sent as
// BL-UDATA like a real network broadcast; a location-update accept. Two
// multiframes (MN1-MN2, 144 slots, 2.040 s) so the PHY locks on the second
// SB. Every layer is built by tetraGen's standard layouts.
const CELL = Object.freeze({
  mcc: 0x90, mnc: 1, colour: 1,
  main: 3660, band: 3, offset: 0, duplex: 0, reverse: 0,
  la: 0x1a2b, subClass: 0x55aa, hyper: 0xabcd, optional: 0xabcde,
});
const CALL = Object.freeze({ id: 7, calling: 2000001, called: 901 });
const NB1 = Object.freeze({ cellId: 3, reselectTypes: 0, sync: 1, load: 0, main: 3661, opts: {} });
const NB2 = Object.freeze({ cellId: 5, reselectTypes: 0, sync: 1, load: 0, main: 3662, opts: { la: 0x2b3c } });
const SPEC = Object.freeze({ hz: 391_500_000, multiframes: 2, mn0: 1 });

const E30 = [...g.bitsOf(CELL.mcc, 10), ...g.bitsOf(CELL.mnc, 14), ...g.bitsOf(CELL.colour, 6)];

const macResource = ({ addrType = 1, address = 0, tmsdu = [] }) => g.macResourceBits({ addrType, address, tmsdu });
const macNull = () => g.macNullBits();
const llcData = tlsdu => g.llcBits(tlsdu, { kind: 'data' });
const llcUdata = tlsdu => g.llcBits(tlsdu, { kind: 'udata' });
const mleCmce = cmce => g.mleBits('cmce', cmce);
const mleProto = proto => g.mleBits('mle', proto);
const mleMm = mm => g.mleBits('mm', mm);
const mmAcceptBits = () => g.mmAcceptBits({ acceptType: 1 });
function connectBits(callId) {
  // D-CONNECT (table 14.7): call id, time-out 2, hook 0, simplex 0, grant
  // 00, TX permission 1, ownership 0, O-bit 0.
  return [0, 0, 0, 1, 0, ...g.bitsOf(callId, 14), ...g.bitsOf(2, 4), 0, 0, ...g.bitsOf(0, 2), 1, 0, 0];
}

const padTo = (bits, n) => [...bits, ...new Array(Math.max(0, n - bits.length)).fill(0)];

function sysinfoInfo124() {
  const c = CELL;
  return g.sysinfoBits({
    main: c.main, band: c.band, offset: c.offset, duplex: c.duplex, reverse: c.reverse,
    hyper: c.hyper, optional: c.optional, la: c.la, subClass: c.subClass, enc: false,
  });
}

function schFCallSetup() {
  const tmsdu = llcData(mleCmce(g.dSetupBits({ callId: CALL.id, callingSsi: CALL.calling })));
  return padTo(macResource({ address: CALL.called, tmsdu }), 268);
}
function schFConnect() {
  const tmsdu = llcData(mleCmce(connectBits(CALL.id)));
  return padTo(macResource({ address: CALL.called, tmsdu }), 268);
}
function schFNwrk() {
  const tmsdu = llcUdata(mleProto(g.nwrkBroadcastBits({ reselect: 0, cellLoad: 0, neighbours: [g.neighbourBits(NB1), g.neighbourBits(NB2)] })));
  return padTo(macResource({ address: 1, tmsdu }), 268);
}
const schFNull = () => padTo(macNull(), 268);
function schHdMmAccept() {
  const tmsdu = llcData(mleMm(mmAcceptBits()));
  return padTo(macResource({ address: 1, tmsdu }), 124);
}
const schHdNull = () => padTo(macNull(), 124);

const hexOfBits = bits => {
  let out = '';
  for (let i = 0; i < bits.length; i += 4) {
    out += (((bits[i] & 1) << 3) | (((bits[i + 1] ?? 0) & 1) << 2) | (((bits[i + 2] ?? 0) & 1) << 1) | (((bits[i + 3] ?? 0) & 1))).toString(16).toUpperCase();
  }
  return out;
};

const bschTn = mn => { const t = 4 - ((mn + 1) % 4); return t === 0 ? 4 : t; };
const TRAIN = Object.freeze({
  n: [...'1101000011101001111000'].map(Number),
  p: [...'011110100100001101111110'].map(Number),
  y: [...'11000001100111001110100111000001100111'].map(Number),
});
const Q3 = [...'101101110000011010111101'].map(Number);

function mulberry(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSlots() {
  const aach = g.aachChain(g.aachBits(), E30);
  const sysinfo = g.schHdChain(sysinfoInfo124(), E30);
  const nullF = g.schFChain(schFNull(), E30);
  const setupF = g.schFChain(schFCallSetup(), E30);
  const connectF = g.schFChain(schFConnect(), E30);
  const nwrkF = g.schFChain(schFNwrk(), E30);
  const mmHd = g.schHdChain(schHdMmAccept(), E30);
  const nullHd = g.schHdChain(schHdNull(), E30);
  const r = mulberry(7);
  const rand = n => Array.from({ length: n }, () => (r() < 0.5 ? 0 : 1));
  const slots = [];
  for (let m = 0; m < SPEC.multiframes; m++) {
    const mn = SPEC.mn0 + m;
    const sbTn = bschTn(mn);
    for (let fn = 1; fn <= 18; fn++) {
      for (let tn = 1; tn <= 4; tn++) {
        const burst = new Array(510).fill(0);
        const put = (bits, at) => { for (let i = 0; i < bits.length; i++) burst[at + i] = bits[i] & 1; };
        const isSB = fn === 18 && tn === sbTn;
        put(Q3.slice(0, 12), 0);
        put(Q3.slice(-10), 500);
        put(aach.slice(0, 14), isSB ? 252 : 230);
        put(aach.slice(14), isSB ? 266 : 266);
        if (isSB) {
          put(g.bschChain(g.syncInfoBits({ tn: tn - 1, fn, mn })), 94);
          put(TRAIN.y, 214);
          put(sysinfo, 282);
        } else if (tn === 1 && fn <= 17) {
          put(TRAIN.n, 244);
          const full = fn === 2 ? setupF : fn === 4 ? nwrkF : fn === 6 ? connectF : nullF;
          put(full.slice(0, 216), 14);
          put(full.slice(216), 282);
          if (fn === 8) {
            put(TRAIN.p, 244);
            put(mmHd, 14);
            put(nullHd, 282);
          }
        } else if (fn === 18) {
          put(TRAIN.n, 244);
          put(nullHd, 14);
          put(sysinfo, 282);
        } else {
          put(TRAIN.n, 244);
          put(rand(216), 14);
          put(rand(216), 282);
        }
        slots.push(burst);
      }
    }
  }
  return slots;
}

const SLOTS = buildSlots();
const FAKE_TETRA = {
  tetra: {
    hz: SPEC.hz,
    periodMs: (SLOTS.length * 255 / 18000) * 1000,
    slotsHex: SLOTS.map(hexOfBits),
  },
};

if (process.env.SDR_FAKE_TETRA_RECORD === '1') {
  writeFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../e2e/support/fakeTetraLoops.mjs'), `// App code (not a port).
// GENERATED by tests/unit/sdrFakeTetraLoops.test.js (SDR_FAKE_TETRA_RECORD=1):
// the TETRA cell bursts and signalling of the generators (tests/unit/
// helpers/tetraGen.js) for the fake stick's \`decodersTetra\` scenario. The
// DQPSK/SRRC rendering is copied into e2e/support/fakeRtlsdr.mjs
// (createTetraModulator), because the page cannot import it; the test above
// holds both to the helpers and runs the fake's samples through the real
// decoder. Do not edit by hand.
//
// - tetra: a TETRA V+D cell on 391.500 MHz in a 2.040 s loop (two
//   multiframes, MN1-MN2): synchronisation bursts with a valid BSCH, cell
//   info (SYSINFO) on FN18 block 2, a group call set-up and connect on the
//   MCCH, two neighbour cells and a location-update accept, so the card
//   shows a live cell table, call and neighbour rows within seconds.
//   Every ID is made up (MCC 144, MNC 1, LA 6699); the voice slots carry
//   noise the PHY blanks by position.
// Each entry of slotsHex is one 510-bit burst (128 hex digits, first bit =
// MSB of the first digit, two pad zeros at the end); the slot order is two
// multiframes of 18 frames × 4 slots.
export const FAKE_TETRA = Object.freeze(${JSON.stringify(FAKE_TETRA, null, 2)});
`);
}

const device = createFakeRtlsdrDevice({}, globalThis);

describe('the stored data (re-record with SDR_FAKE_TETRA_RECORD=1)', () => {
  it('is what the builders encode', () => {
    expect(stored.FAKE_TETRA).toEqual(JSON.parse(JSON.stringify(FAKE_TETRA)));
  });

  it('pins the scenario: one cell loop on 391.500 MHz, two multiframes', () => {
    expect(stored.FAKE_TETRA.tetra.hz).toBe(391_500_000);
    expect(stored.FAKE_TETRA.tetra.periodMs).toBe(2040);
    expect(stored.FAKE_TETRA.tetra.slotsHex).toHaveLength(144);
    for (const hex of stored.FAKE_TETRA.tetra.slotsHex) expect(hex).toMatch(/^[0-9A-F]{128}$/);
  });

  it('every chain the builders use is a tetraGen chain of the spec length', () => {
    expect(g.bschChain(g.syncInfoBits({ tn: 1, fn: 18, mn: 1 }))).toHaveLength(120);
    expect(g.schHdChain(sysinfoInfo124())).toHaveLength(216);
    expect(g.schFChain(schFCallSetup())).toHaveLength(432);
    expect(g.aachChain(g.aachBits())).toHaveLength(30);
  });
});

describe('the fake carrier decodes through the real decoder', () => {
  it('the cell table, the call, both neighbours and the control row are live, nothing encrypted', () => {
    const t = stored.FAKE_TETRA.tetra;
    const m = device.tetraLoop({ hz: t.hz, dbfs: -20, tetra: { kind: 'tetra', slotsHex: t.slotsHex, periodMs: t.periodMs } });
    const RATE = 2_400_000;
    const N = Math.floor(RATE * 3);
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    expect(m.render(re, im, N, RATE, 0)).toBe(true);
    const ch = new DecoderChannel({ sampleRate: RATE, offsetHz: 0, outRateHz: 72_000, bwHz: 25_000 });
    const d = createDecoder({ rateHz: 72_000, now: () => 0 });
    const B = 48_000;
    let at = 0;
    for (let o = 0; o < N; o += B) {
      const n = Math.min(B, N - o);
      const out = ch.process(re.subarray(o, o + n), im.subarray(o, o + n));
      d.process({ I: out.I, Q: out.Q }, out.rate, (at / 72_000) * 1000);
      at += out.I.length;
    }
    const st = d.stats();
    expect(st.locks).toBeGreaterThanOrEqual(1);
    expect(st.drops).toBe(0);
    expect(st.sysinfoOk).toBeGreaterThanOrEqual(1);
    expect(st.cells).toBe(1);
    expect(st.setup).toBeGreaterThanOrEqual(1);
    expect(st.neighbours).toBeGreaterThanOrEqual(2);
    expect(st.mmAccept).toBeGreaterThanOrEqual(1);
    const snap = d.snapshot();
    expect(snap.table.rows).toHaveLength(1);
    expect(snap.table.rows[0]).toMatchObject({ mcc: CELL.mcc, mnc: CELL.mnc, la: CELL.la, encClass: 'none' });
    // The SYSINFO names the very carrier the fake transmits on.
    expect(snap.table.rows[0]).toMatchObject({ downlink: SPEC.hz, uplink: SPEC.hz - 10_000_000 });
    expect(snap.list.rows.find(r => r.kind === 'sysinfo')?.freqHz).toBe(SPEC.hz);
    // Neighbours on the serving band (no extension, table 18.64 note 1).
    const nbHz = snap.list.rows.filter(r => r.kind === 'neighbour').map(r => r.freqHz);
    expect(nbHz).toContain(SPEC.hz + 25_000);
    expect(nbHz).toContain(SPEC.hz + 50_000);
    expect(st.udata).toBeGreaterThanOrEqual(1);
    const texts = snap.list.rows.map(r => r.text ?? '');
    expect(snap.list.rows.some(r => r.mcc === CELL.mcc && r.la === CELL.la)).toBe(true);
    expect(texts.some(x => x.includes(`Call ${CALL.id} from ${CALL.calling}`))).toBe(true);
    expect(texts.some(x => x.includes(`Neighbour carrier ${NB1.main}`))).toBe(true);
    expect(texts.some(x => x.includes(`Neighbour carrier ${NB2.main}`))).toBe(true);
    expect(texts.some(x => x.includes('Location update accepted'))).toBe(true);
    for (const row of snap.list.rows) expect(row.encrypted).toBe(false);
  }, 120_000);

  it('the decodersTetra scenario carries only the tetra cell', () => {
    expect(RTLSDR_SCENARIOS.decodersTetra.carriers).toHaveLength(1);
    expect(RTLSDR_SCENARIOS.decodersTetra.carriers[0].hz).toBe(SPEC.hz);
  });

  it('joins mid-loop at a fractional symbol phase (a browser join)', () => {
    // 12.3456789 s is 222222.22 symbols in: the sync word lands between
    // samples, and the old integer-grid-only acquisition never locked
    // here. The rescue re-samples at ±1..2 samples and adopts the phase.
    const t = stored.FAKE_TETRA.tetra;
    const m = device.tetraLoop({ hz: t.hz, dbfs: -20, tetra: { kind: 'tetra', slotsHex: t.slotsHex, periodMs: t.periodMs } });
    const RATE = 2_400_000;
    const N = Math.floor(RATE * 6);
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    expect(m.render(re, im, N, RATE, 12.3456789)).toBe(true);
    const ch = new DecoderChannel({ sampleRate: RATE, offsetHz: 0, outRateHz: 72_000, bwHz: 25_000 });
    const d = createDecoder({ rateHz: 72_000, now: () => 0 });
    const B = 48_000;
    let at = 0;
    for (let o = 0; o < N; o += B) {
      const n = Math.min(B, N - o);
      const out = ch.process(re.subarray(o, o + n), im.subarray(o, o + n));
      d.process({ I: out.I, Q: out.Q }, out.rate, (at / 72_000) * 1000);
      at += out.I.length;
    }
    const st = d.stats();
    expect(st.locks).toBeGreaterThanOrEqual(1);
    expect(st.sysinfoOk).toBeGreaterThanOrEqual(1);
  }, 120_000);
});
