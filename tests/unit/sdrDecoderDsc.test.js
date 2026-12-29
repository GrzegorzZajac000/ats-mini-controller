// App code (not a port).
// Written from ITU-R M.493-15.
// The DSC decoders. Every vector here is worked from the standard's tables in this
// file; the signals come from the builders (tests/unit/helpers), a second
// reading of M.493 that imports nothing from src/sdr/decoders.
import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { SYMBOL_OF, isKnownCall, mergeCopies, symbolRegister } from '@/sdr/decoders/dsc/symbols.js';
import { createDscFramer, positionOf } from '@/sdr/decoders/dsc/call.js';
import { createDecoder as createVhf } from '@/sdr/decoders/dsc/load.js';
import { createDecoder as createHf } from '@/sdr/decoders/dscHf/load.js';
import { DecoderHost } from '@/sdr/decoders/DecoderHost.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { legalRules } from '@/sdr/decoders/legal.js';
import { decoderById, visibleDecoders } from '@/sdr/decoders/registry.js';
import { dscCall, dscSymbolBits } from './helpers/decoderFrames.js';
import { addAudioNoise, addIqNoise, afsk, fsk100, gaussianSource } from './helpers/decoderSignals.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const T0 = 1_800_000_000_000;

// --- signal helpers -----------------------------------------------------------

/** A distress-kind body after self-ID (Tables A1-4.2/4.3): tc1, distress ID, nature, position, UTC, comm. */
function distressTail({ tc1, distressMmsi, nature = 105, pos = '0542101008', utc = '1234', comm = 100 }) {
  const pairs = s => s.match(/../g).map(Number);
  return [tc1, ...pairs(`${distressMmsi}0`), nature, ...pairs(pos), ...pairs(utc), comm];
}
/** A relay / acknowledgement through dscCall's generic body (tc1, tc2, message). */
function distressKindCall(opts, tail) {
  return dscCall({ ...opts, category: 112, tc1: tail[0], tc2: tail[1], message: tail.slice(2) });
}

const CALLS = {
  // Table A1-4.1 (VHF RT): 112 112, self, nature, position, UTC, 100, 127.
  distress: () => dscCall({ format: 112, selfMmsi: '211234560', nature: 105, lat: 54 + 21 / 60, lon: 10 + 8 / 60, utc: '1234' }),
  // Table A1-4.5 (VHF): 116 116, 108, self, 100, 126, EOS.
  allShipsSafety: () => dscCall({ format: 116, category: 108, selfMmsi: '002111240', tc1: 100 }),
  // Table A1-4.7: 120 120, address, 110, self, 100, 126, VHF channel 16 (90 00 16), 117.
  urgencyIndividual: () => dscCall({ format: 120, category: 110, selfMmsi: '244123450', addressMmsi: '211999990', tc1: 100, message: [90, 0, 16], eos: 117 }),
  // Table A1-4.2: 116 116, 112, self, 110, distress ID, nature …
  distressAck: () => distressKindCall({ format: 116, selfMmsi: '002111240' }, distressTail({ tc1: 110, distressMmsi: '211234560' })),
  // Table A1-4.3: 102 102, area, 112, self, 112, distress ID …
  areaRelay: () => distressKindCall({ format: 102, area: '0540101005', selfMmsi: '002190047' }, distressTail({ tc1: 112, distressMmsi: '232001230', nature: 101 })),
  routineIndividual: () => dscCall({ format: 120, category: 100, selfMmsi: '244123450', addressMmsi: '211999990', tc1: 100, message: [90, 0, 72], eos: 117 }),
  routineGroup: () => dscCall({ format: 114, category: 100, selfMmsi: '244123450', addressMmsi: '024400000', tc1: 100, message: [90, 0, 72] }),
};

function frame(calls) {
  const out = [];
  const counts = { syncs: 0, badFormat: 0, eccFail: 0, dxRxFail: 0, badCall: 0, incomplete: 0, fromEcc: 0 };
  const f = createDscFramer({ onCall: call => out.push(call), counts });
  for (const bits of calls) for (const b of bits) f.bit(b);
  for (let i = 0; i < 400; i++) f.bit(i & 1);
  return { out, counts };
}

/** Bit offset of content character i's DX (12 + 2i) or RX (17 + 2i) slot. */
const slotAt = (call, i, rx = false) => call.dotBits + 10 * (rx ? 17 + 2 * i : 12 + 2 * i);
function corrupt(call, i, { dx = false, rx = false, bit = 0, to } = {}) {
  const bits = Uint8Array.from(call.bits);
  for (const [on, isRx] of [[dx, false], [rx, true]]) {
    if (!on) continue;
    const at = slotAt(call, i, isRx);
    if (to === undefined) bits[at + bit] ^= 1;
    else dscSymbolBits(to).forEach((b, k) => { bits[at + k] = b; });
  }
  return bits;
}

/** VHF audio of a list of calls (48 kHz, 0.5 amplitude), with gaps. */
function vhfAudio(list, { snrDb, seed = 1, gapS = 0.05 } = {}) {
  const parts = list.map(c => afsk(c.bits, 1300, 2100, { leadS: gapS, tailS: gapS }).pcm);
  const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    pcm.set(p, at);
    at += p.length;
  }
  if (snrDb !== undefined) addAudioNoise(pcm, { snrDb, bandHz: 12_500, rateHz: 48_000, refPower: 0.125, seed });
  return pcm;
}

function runVhf(pcm, d = createVhf({ rateHz: 48_000, settings: { freqHz: 156_525_000 }, now: () => 0 }), block = 1024) {
  let at = T0;
  for (let i = 0; i < pcm.length; i += block) {
    d.process(pcm.subarray(i, i + block), 48_000, at);
    at += (block * 1000) / 48_000;
  }
  return d;
}

function hfIq(list, { snrDb, seed = 1, invert = false, offsetHz = 0 } = {}) {
  const bits = [];
  for (const c of list) bits.push(...c.bits, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1);
  const s = fsk100(bits, { rateHz: 2_000, leadS: 0.2, tailS: 0.5, invert, centreHz: offsetHz });
  if (snrDb !== undefined) addIqNoise(s, { snrDb, bandHz: 500, rateHz: 2_000, seed });
  return s;
}

function runHf(s, d = createHf({ rateHz: 2_000, settings: { freqHz: 2_187_500 }, now: () => 0 }), block = 256) {
  let at = T0;
  for (let i = 0; i < s.I.length; i += block) {
    d.process({ I: s.I.subarray(i, i + block), Q: s.Q.subarray(i, i + block) }, 2_000, at);
    at += (block * 1000) / 2_000;
  }
  return d;
}

// --- the code ----------------------------------------------------------------

describe('DSC ten-bit symbols (M.493-15 §1.1.1, Table A1-1)', () => {
  it('matches Table A1-1 rows worked by hand', () => {
    // 00: info 0000000 (LSB first: BBBBBBB), 7 B → 111 (MSB first) → BBBBBBB YYY.
    // 01: info LSB first 1000000 → YBBBBBB, 6 B → 110 → YYB.
    // 104 = 64 + 32 + 8: LSB first 0001011 → BBBYBYY, 4 B → 100 → YBB.
    // 125 = 64 + 32 + 16 + 8 + 4 + 1: LSB first 1011111 → YBYYYYY, 1 B → 001 → BBY.
    // 127: YYYYYYY, 0 B → BBB.
    const table = { 0: 'BBBBBBBYYY', 1: 'YBBBBBBYYB', 104: 'BBBYBYYYBB', 125: 'YBYYYYYBBY', 127: 'YYYYYYYBBB' };
    for (const [n, units] of Object.entries(table)) {
      const reg = Number.parseInt(units.replaceAll('B', '0').replaceAll('Y', '1'), 2);
      expect(symbolRegister(Number(n))).toBe(reg);
      expect(SYMBOL_OF[reg]).toBe(Number(n));
    }
  });

  it('agrees with the second reading for all 128 symbols, and every single-bit error is caught', () => {
    for (let n = 0; n < 128; n++) {
      const reg = dscSymbolBits(n).reduce((r, b) => (r << 1) | b, 0);
      expect(SYMBOL_OF[reg]).toBe(n);
      for (let k = 0; k < 10; k++) expect(SYMBOL_OF[reg ^ (1 << k)]).toBe(-1);
    }
    expect([...SYMBOL_OF].filter(v => v >= 0)).toHaveLength(128);
  });

  it('time diversity: one good copy is used, two good copies that differ are an error', () => {
    expect(mergeCopies(5, 5)).toBe(5);
    expect(mergeCopies(-1, 7)).toBe(7);
    expect(mergeCopies(7, -1)).toBe(7);
    expect(mergeCopies(7, 8)).toBe(-1);
    expect(mergeCopies(-1, -1)).toBe(-1);
  });

  it('position (§8.1.2): quadrant digit, ddmm, dddmm; ten 9s = none', () => {
    expect(positionOf('0542101008')).toEqual({ lat: 54 + 21 / 60, lon: 10 + 8 / 60 });
    expect(positionOf('3123407005')).toEqual({ lat: -(12 + 34 / 60), lon: -(70 + 5 / 60) });
    expect(positionOf('9999999999')).toEqual({});
    expect(positionOf('4000000000')).toBeNull();
  });
});

describe('DSC calls (M.493-15 §2–§10)', () => {
  it('a distress alert with its ECC worked by hand', () => {
    // 112, self 211234560 → 21 12 34 56 00 (§5.2: the tenth digit 0), nature
    // 105 (sinking), position 0 5421 01008 → 05 42 10 10 08, UTC 12 34,
    // comm 100, EOS 127. ECC = 112 ^ 21 ^ 12 ^ 34 ^ 56 ^ 0 ^ 105 ^ 5 ^ 42 ^
    // 10 ^ 10 ^ 8 ^ 12 ^ 34 ^ 100 ^ 127, bit by bit:
    // 1110000 → 1100101 → 1101001 → 1001011 → 1110011 → 1110011 → 0011010 →
    // 0011111 → 0110101 → 0111111 → 0110101 → 0111101 → 0110001 → 0010011 →
    // 1110111 → 0001000 = 8.
    const c = CALLS.distress();
    expect(c.content).toEqual([112, 112, 21, 12, 34, 56, 0, 105, 5, 42, 10, 10, 8, 12, 34, 100, 127]);
    expect(c.ecc).toBe(8);
    const { out, counts } = frame([c.bits]);
    expect(counts.syncs).toBe(1);
    expect(out).toEqual([{
      format: 112, category: 112, eos: 127, selfMmsi: '211234560', nature: 105,
      lat: 54 + 21 / 60, lon: 10 + 8 / 60, utc: '12:34', comm: 100,
    }]);
  });

  it('parses the shown kinds: all ships safety, individual urgency, distress acknowledgement, area relay', () => {
    const { out } = frame([CALLS.allShipsSafety().bits, CALLS.urgencyIndividual().bits, CALLS.distressAck().bits, CALLS.areaRelay().bits]);
    expect(out).toHaveLength(4);
    expect(out[0]).toMatchObject({ format: 116, category: 108, selfMmsi: '002111240', tc1: 100, tc2: 126, eos: 127 });
    expect(out[1]).toMatchObject({ format: 120, category: 110, addressMmsi: '211999990', selfMmsi: '244123450', channel: '16', eos: 117 });
    expect(out[2]).toMatchObject({ format: 116, category: 112, tc1: 110, distressMmsi: '211234560', nature: 105, utc: '12:34', comm: 100 });
    // Area 0 54 010 10 05 (§5.3): NW corner 54°N 10°E, 10° south, 5° east.
    expect(out[3]).toMatchObject({ format: 102, category: 112, tc1: 112, distressMmsi: '232001230', nature: 101, area: { lat: 54, lon: 10, dLat: 10, dLon: 5 } });
  });

  it('routine individual and group calls are parsed (and ECC-checked); an unknown category symbol is a badCall', () => {
    const badEcc = dscCall({ format: 120, category: 100, selfMmsi: '244123450', addressMmsi: '211999990', tc1: 100, ecc: 3 });
    const unknownCategory = dscCall({ format: 120, category: 101, selfMmsi: '244123450', addressMmsi: '211999990', tc1: 100, message: [90, 0, 72], eos: 117 });
    const { out, counts } = frame([CALLS.routineIndividual().bits, CALLS.routineGroup().bits, badEcc.bits, unknownCategory.bits]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ format: 120, category: 100, selfMmsi: '244123450', addressMmsi: '211999990', tc1: 100, eos: 117 });
    expect(out[1]).toMatchObject({ format: 114, category: 100, selfMmsi: '244123450', addressMmsi: '024400000', tc1: 100 });
    expect(counts.eccFail).toBe(1); // a routine call is checked like any other
    expect(counts.badCall).toBe(1);
    expect(counts).not.toHaveProperty('notShown');
    expect(isKnownCall(120, 100)).toBe(true);
    expect(isKnownCall(114, 112)).toBe(true);
    expect(isKnownCall(123, 108)).toBe(true);
    expect(isKnownCall(112, 0)).toBe(true); // a distress alert's format gives the priority
    expect(isKnownCall(120, 101)).toBe(false);
  });

  it('a single bad copy is mended by the other; two good copies that differ are settled by the ECC', () => {
    const c = CALLS.distress();
    expect(frame([corrupt(c, 7, { dx: true, bit: 3 })]).out).toHaveLength(1);
    // Nature both copies valid but different (105 vs 106): parity says 105.
    const r = frame([corrupt(c, 7, { dx: true, to: 106 })]);
    expect(r.out[0].nature).toBe(105);
    expect(r.counts.fromEcc).toBe(1);
  });

  it('a failed ECC or two lost copies is counted, not shown', () => {
    const bad = dscCall({ format: 112, selfMmsi: '211234560', nature: 105, utc: '1234', ecc: 9 });
    const lost = corrupt(CALLS.distress(), 9, { dx: true, rx: true, bit: 2 });
    const { out, counts } = frame([bad.bits, lost]);
    expect(out).toEqual([]);
    expect(counts.eccFail).toBe(1);
    expect(counts.dxRxFail).toBe(1);
  });

  it('§4.2: a distress alert needs both format copies; an individual call one', () => {
    const d = corrupt(CALLS.distress(), 1, { dx: true, rx: true, bit: 0 });
    const u = corrupt(CALLS.urgencyIndividual(), 1, { dx: true, rx: true, bit: 0 });
    const { out, counts } = frame([d, u]);
    expect(counts.badFormat).toBe(1);
    expect(out.map(o => o.format)).toEqual([120]);
  });

  it('§3.3: phasing holds with most of the phasing sequence lost', () => {
    const c = CALLS.distress();
    const bits = Uint8Array.from(c.bits);
    // Keep only DX 125 at slots 8 and 10 and RX 104 (slot 15): every other phasing slot broken.
    for (const s of [0, 1, 2, 3, 4, 5, 6, 7, 9, 11, 13]) bits[c.dotBits + 10 * s] ^= 1;
    expect(frame([bits]).out).toHaveLength(1);
  });
});

describe('the dsc decoder (VHF, fm tap)', () => {
  it('decodes clean audio into rows, table and map', () => {
    const d = runVhf(vhfAudio([CALLS.distress(), CALLS.routineIndividual(), CALLS.allShipsSafety()]));
    const v = d.snapshot();
    expect(v.list.rows.map(r => r.kind)).toEqual(['distressAlert', 'routine', 'safety']);
    expect(v.list.rows[1]).toMatchObject({ format: 120, category: 100, selfMmsi: '244123450', labelKey: 'SdrDecoderDsc.kinds.routine' });
    const row = v.list.rows[0];
    expect(row).toMatchObject({ freqHz: 156_525_000, format: 112, category: 112, selfMmsi: '211234560', nature: 105, eos: 127, eccOk: true, country: 'DE', labelKey: 'SdrDecoderDsc.kinds.distressAlert' });
    expect(row.atMs).toBeGreaterThan(T0);
    expect(v.table.rows.find(r => r.cells.kind === 'distressAlert').cells).toMatchObject({ kind: 'distressAlert', nature: 'sinking', position: '54°21′N 010°08′E', utc: '12:34' });
    expect(v.map.points).toEqual([expect.objectContaining({ lat: 54 + 21 / 60, lon: 10 + 8 / 60, label: '211234560' })]);
    expect(d.stats()).toMatchObject({ messages: 3, calls: 3 });
    expect(d.stats()).not.toHaveProperty('notShown');
  });

  it('repeats of one call within a minute are counted, not shown again', () => {
    const c = CALLS.distress();
    const d = runVhf(vhfAudio([c, c, c]));
    expect(d.snapshot().list.rows).toHaveLength(1);
    expect(d.stats().duplicates).toBe(2);
  });

  it('≥ 95 % of calls at 12 dB SNR in 12.5 kHz, and 60 s of noise gives no row', () => {
    const list = [];
    for (let k = 0; k < 20; k++) list.push(dscCall({ format: 112, selfMmsi: `21123${String(4560 + k).padStart(4, '0')}`, nature: 100 + (k % 11), utc: '1200' }));
    const d = runVhf(vhfAudio(list, { snrDb: 12, seed: 7 }));
    expect(d.snapshot().list.rows.length).toBeGreaterThanOrEqual(19);
    const g = gaussianSource(5);
    const noise = new Float32Array(48_000 * 60).map(() => 0.2 * g());
    const n = runVhf(noise);
    expect(n.snapshot().list.rows).toEqual([]);
  });

  it('fuzz: seeded bit flips and truncation never throw', () => {
    const g = gaussianSource(31);
    for (let run = 0; run < 10; run++) {
      const bits = Uint8Array.from(CALLS.areaRelay().bits);
      for (let k = 0; k < 6; k++) bits[Math.floor(Math.abs(g()) * 1e6) % bits.length] ^= 1;
      const cut = bits.subarray(0, bits.length - (run * 37) % 200);
      const d = createVhf({ rateHz: 48_000, now: () => 0 });
      expect(() => runVhf(afsk(cut, 1300, 2100).pcm, d, 100 + run * 97)).not.toThrow();
      expect(() => frame([cut])).not.toThrow();
    }
  });
});

describe('the dscHf decoder (MF/HF, iq tap)', () => {
  it('decodes 100 Bd FSK, both polarities', () => {
    for (const invert of [false, true]) {
      const d = runHf(hfIq([dscCall({ format: 112, selfMmsi: '211234560', nature: 105, band: 'hf', utc: '0815' })], { invert }));
      expect(d.snapshot().list.rows.map(r => [r.kind, r.utc, r.freqHz])).toEqual([['distressAlert', '08:15', 2_187_500]]);
    }
  });

  it('≥ 95 % at 10 dB SNR in 500 Hz with ±10 Hz offset; 60 s of noise gives no row', () => {
    const list = [];
    for (let k = 0; k < 20; k++) list.push(dscCall({ format: 116, category: 110, selfMmsi: `00211${String(1240 + k).padStart(4, '0')}`, tc1: 109, band: 'hf' }));
    let found = 0;
    for (const [half, offsetHz] of [[0, 10], [10, -10]]) {
      found += runHf(hfIq(list.slice(half, half + 10), { snrDb: 10, seed: 3 + half, offsetHz })).snapshot().list.rows.length;
    }
    expect(found).toBeGreaterThanOrEqual(19);
    const s = { I: new Float32Array(2_000 * 60), Q: new Float32Array(2_000 * 60) };
    addIqNoise(s, { snrDb: 0, bandHz: 500, rateHz: 2_000, seed: 9 });
    expect(runHf(s).snapshot().list.rows).toEqual([]);
  });
});

describe('CPU', () => {
  const baseline = nfmBaseline();
  it('dsc on 1 s of 48 kHz audio ≤ 0.02×; dscHf on 1 s at 2 kS/s ≤ 0.01×', () => {
    const pcm = vhfAudio([CALLS.distress(), CALLS.allShipsSafety()]).subarray(0, 48_000);
    const vhf = createVhf({ rateHz: 48_000, now: () => 0 });
    const a = bestRatio(() => { for (let i = 0; i < pcm.length; i += 1024) vhf.process(pcm.subarray(i, i + 1024), 48_000, T0); }, baseline);
    const s = hfIq([CALLS.distress()]);
    const I = s.I.subarray(0, 2_000);
    const Q = s.Q.subarray(0, 2_000);
    const hf = createHf({ rateHz: 2_000, now: () => 0 });
    const b = bestRatio(() => { for (let i = 0; i < 2_000; i += 256) hf.process({ I: I.subarray(i, i + 256), Q: Q.subarray(i, i + 256) }, 2_000, T0); }, baseline);
    if (process.env.SDR_BUDGET_OUT) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify({ B38: { dsc: a, dscHf: b } })}\n`);
    expect(a).toBeLessThanOrEqual(0.02);
    expect(b).toBeLessThanOrEqual(0.01);
  });
});

describe('every call, routine ones included, reaches rows and exports (1 000-call seeded mix through the host)', () => {
  it('rows, getDecoderOutput and the CSV/JSON files carry the newest calls of every kind; nothing is counted away', async () => {
    const g = gaussianSource(43);
    const pick = n => Math.floor(Math.abs(g()) * 1e6) % n;
    const host = new DecoderHost({ emit: () => {} });
    const entry = decoderById('dsc');
    // The real entry, its decoder kept for its counters (the transport passes on only `messages`).
    let decoder = null;
    const watched = { ...entry, load: async () => { const m = await entry.load(); return { createDecoder: o => (decoder = m.createDecoder(o)) }; } };
    expect((await host.start(watched, { kind: 'vfo', vfoId: 'A' })).ok).toBe(true);
    const sent = [];
    let clock = 0;
    for (let k = 0; k < 1000; k++) {
      const format = [102, 112, 114, 116, 120, 123][pick(6)];
      let category = [100, 108, 110, 112][pick(4)];
      if (format === 116 && category === 100) category = 108;
      const self = `${String(200 + pick(570)).padStart(3, '0')}${String(k).padStart(6, '0')}`;
      const address = `9${String(k).padStart(7, '0')}0`; // marked: 9 + call number
      let call;
      if (format === 112) call = dscCall({ format, selfMmsi: self, nature: 100 + pick(11), utc: '0101' });
      else if (category === 112) call = distressKindCall({ format, selfMmsi: self, addressMmsi: address, area: '0540101005' }, distressTail({ tc1: 112, distressMmsi: self }));
      else call = dscCall({ format, category, selfMmsi: self, addressMmsi: address, area: '0540101005', tc1: 100, eos: format === 120 || format === 123 ? 117 : 127 });
      sent.push({ self, routine: format !== 112 && category === 100 }); // M.493 category 100, any format but a distress alert
      const pcm = vhfAudio([call], { gapS: 0.01 });
      for (let i = 0; i < pcm.length; i += 2048) {
        host.feedFm('A', pcm.subarray(i, i + 2048));
        host.endBlock((clock += (2048 * 1000) / 48_000));
      }
      // An all-ships repeat inside a minute counts as a duplicate: space them out.
      clock += 61_000;
      host.endBlock(clock);
    }
    const out = host.output('dsc');
    expect(out.view.list.rows).toHaveLength(200); // MAX_ROWS
    expect(out.view.table.rows.length).toBe(200);
    const s = decoder.stats();
    expect(s).not.toHaveProperty('notShown');
    expect(s.calls).toBe(1000);
    expect(s.eccFail + s.dxRxFail + s.badFormat + s.badCall).toBe(0);
    const newest = sent.slice(-200);
    expect(newest.some(c => c.routine)).toBe(true); // the mix holds routine calls (positive control)
    expect(out.view.list.rows.map(r => r.selfMmsi)).toEqual(newest.map(c => c.self));
    expect(out.view.list.rows.filter(r => r.kind === 'routine').length).toBe(newest.filter(c => c.routine).length);
    const json = await exportOutput(out, 'json').blob.text();
    for (const c of newest) expect(json).toContain(c.self);
    const csv = exportOutput(out, 'csv');
    expect(csv.ok).toBe(true);
    expect((await csv.blob.text()).split('\r\n')).toHaveLength(201);
    // No bridge payload exists for any decoder output (legal.js: bridge false).
    expect(legalRules(entry).bridge).toBe(false);
  }, 120_000);
});

describe('registry', () => {
  it('both entries are offered', () => {
    const ids = visibleDecoders().map(e => e.id);
    expect(ids).toContain('dsc');
    expect(ids).toContain('dscHf');
  });
});
