// App code (not a port). The DMR PHY acceptance re-run on the generator (tests/unit/helpers/dmrGen.js): the same acceptance as sdrDecoderDmrPhy.test.js (which carries its own
// signal builder) on the second reading of the specs. Helpers import nothing from src/sdr/decoders; this file does.
import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { createDecoder } from '@/sdr/decoders/dmr/decoder.js';
import * as g from './helpers/dmrGen.js';

const NOTES = '/tmp/ats-mini-notes/dmr-signals.txt';
const note = text => { try { appendFileSync(NOTES, `${text}\n`); } catch { /* the directory may not exist */ } };
afterAll(() => note('--- end of DMR run ---'));

/** A repeater with a voice call in slot 1 and control traffic in slot 2, `frames` frames long. */
function outboundScenario(frames, { cc = 1, seed = 1 } = {}) {
  const slot1 = [];
  const slot2 = [];
  let n = 0;
  while (slot1.length < frames) {
    slot1.push(...g.voiceCall({ cc, superframes: 4, payloadSeed: seed + n, lc: g.fullLc({ dst: 100 + n, src: 5000 + n }), piHeader: n % 3 === 1 }));
    n++;
  }
  slot1.length = frames;
  const ctl = [
    () => g.csbkBurst({ cc, octets12: g.csbk({ op: 'tvGrant', fields: { lpcn: 5, lcn: 1, target: 100, source: 7 } }) }),
    () => g.csbkBurst({ cc, octets12: g.csbk({ op: 'cAloha', fields: { sysCode: g.sysCode({ model: 1, net: 3, site: 4 }) } }) }),
    () => g.dataHeaderBurst({ cc, octets12: g.dataHeader({ dpf: 2, dst: 77, src: 78, bf: 3 }) }),
    () => g.idleBurst({ cc }),
    () => g.payloadBurst({ cc, dt: 7, seed: 3 }),
    () => g.csbkBurst({ cc, octets12: g.csbk({ op: 'pClear', fields: { pcn: 5, target: 100, source: 7 } }) }),
  ];
  for (let i = 0; i < frames; i++) slot2.push(ctl[i % ctl.length]());
  return g.repeaterOutbound({ slot1, slot2, shortLcBits: g.sysParmsShortLc({ model: 1, netSite: 100, counter: 7 }), lead: 40 });
}

function run(iq, { rateHz = iq.rateHz } = {}) {
  const bursts = [];
  const d = createDecoder({ rateHz, now: () => 0, onBurst: b => bursts.push(b) });
  const B = 1_200;
  for (let at = 0; at < iq.I.length; at += B) d.process({ I: iq.I.subarray(at, at + B), Q: iq.Q.subarray(at, at + B) }, rateHz, (at / rateHz) * 1000);
  return { d, bursts };
}

/** Time (ms) a mark is expected at: the first sample of the lead plus its sync position; the decoder's own offset is measured clean. */
const expectedMs = (mark, leadSeconds = 0.02) => leadSeconds * 1000 + ((mark.syncAt + 8) * 1000) / g.SYMBOL_RATE;

function score(timeline, bursts, { skip = 3, shiftMs = 0, tolMs = 1.5, direct = null } = {}) {
  const list = timeline.marks.slice(skip, -2);
  let good = 0;
  const bad = [];
  for (const mark of list) {
    const want = expectedMs(mark) + shiftMs;
    const b = bursts.find(x => Math.abs(x.atMs - want) <= tolMs);
    const meta = mark.meta;
    const kind = meta.kind;
    const ok = b && b.kind === kind
      && (kind === 'voice' ? b.superframe === meta.letter : b.dataType === meta.dt && b.cc === meta.cc)
      && (timeline.kind !== 'repeater' || b.slot === mark.slot)
      && (direct === null || b.direct === direct);
    if (ok) good++; else bad.push({ at: mark.syncAt, meta: `${meta.kind}${meta.letter ?? meta.dt}`, got: b ? `${b.kind}${b.superframe ?? b.dataType}/s${b.slot}` : null });
  }
  return { good, total: list.length, ratio: good / list.length, bad };
}

/** The decoder's time offset against `expectedMs`, from a clean run (the median over bursts). */
function measureShift(timeline, bursts) {
  const diffs = [];
  for (const mark of timeline.marks.slice(3, 40)) {
    const want = expectedMs(mark);
    const b = bursts.reduce((best, x) => (!best || Math.abs(x.atMs - want) < Math.abs(best.atMs - want) ? x : best), null);
    if (b) diffs.push(b.atMs - want);
  }
  diffs.sort((a, c) => a - c);
  return diffs[Math.floor(diffs.length / 2)] ?? 0;
}

describe('DMR PHY on dmrGen', () => {
  const clean = outboundScenario(120);
  const cleanRun = run(g.dmrIq(clean, {}));
  const shiftMs = measureShift(clean, cleanRun.bursts);
  it('clean repeater outbound: every burst, slot, CC and Data Type exact; TACT clean', () => {
    note(`dmrGen: decoder time offset vs sync position + 8 symbols (median) ${shiftMs.toFixed(3)} ms`);
    const s = score(clean, cleanRun.bursts, { shiftMs });
    note(`dmrGen clean: ${s.good}/${s.total}; first misses ${JSON.stringify(s.bad.slice(0, 4))}`);
    expect(s.ratio).toBeGreaterThanOrEqual(0.98);
    const withCach = cleanRun.bursts.filter(b => b.cach);
    expect(withCach.length).toBeGreaterThan(100);
    expect(withCach.every(b => b.errors.tact === 0)).toBe(true);
  }, 120_000);

  for (const [name, opts] of [
    ['12 dB, +1.5 kHz', { snrDb: 12, offsetHz: 1500, seed: 3 }],
    ['12 dB, -1.5 kHz', { snrDb: 12, offsetHz: -1500, seed: 4 }],
    ['12 dB, +1.5 kHz, offset drifting 225 Hz/s (0.5 ppm/s at 450 MHz)', { snrDb: 12, offsetHz: 1500, offsetDriftHzPerS: 225, seed: 5 }],
    ['12 dB, 0.5 ppm/s symbol-clock drift (20 s) and +40 ppm', { snrDb: 12, offsetHz: -800, clockPpm: 40, clockDriftPpmPerS: 0.5, seed: 6 }],
    ['12 dB, -45 ppm symbol clock', { snrDb: 12, offsetHz: 300, clockPpm: -45, seed: 7 }],
    ['12 dB at 25 kS/s (fractional samples per symbol)', { snrDb: 12, offsetHz: -800, rateHz: 25_000, clockPpm: 40, seed: 8 }],
  ]) {
    it(`repeater outbound, ${name}: at least 95 % of 20 s of bursts exact`, () => {
      const tl = outboundScenario(330, { seed: 11 });
      const { bursts, d } = run(g.dmrIq(tl, opts));
      const s = score(tl, bursts, { shiftMs });
      note(`dmrGen ${name}: ${s.good}/${s.total} = ${s.ratio.toFixed(3)}; drops ${d.stats().drops}`);
      expect(s.ratio).toBeGreaterThanOrEqual(0.95);
      expect(d.stats().drops).toBe(0);
    }, 180_000);
  }

  it('an inverted discriminator: the same bursts, polarity found', () => {
    const tl = outboundScenario(200, { seed: 3 });
    const { bursts, d } = run(g.dmrIq(tl, { snrDb: 14, offsetHz: 500, inverted: true }));
    const s = score(tl, bursts, { shiftMs });
    note(`dmrGen inverted: ${s.good}/${s.total}; phy.inverted ${d.phy.inverted}`);
    expect(s.ratio).toBeGreaterThanOrEqual(0.95);
    expect(d.phy.inverted).toBe(true);
  }, 120_000);

  it('MS-sourced data SYNCs (direct mode, one burst a frame): told apart from BS, direct = true, no CACH', () => {
    const tl = g.burstTrain({ bursts: Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? g.idleBurst({ sync: 'msData', cc: 2 }) : g.csbkBurst({ cc: 2, octets12: g.csbk({ op: 'preCsbk', fields: { target: 9, source: i } }), sync: 'msData' }))), pitch: 288 });
    const { bursts } = run(g.dmrIq(tl, { snrDb: 14, offsetHz: -1000, seed: 2 }));
    const s = score(tl, bursts, { skip: 4, shiftMs, direct: true });
    note(`dmrGen MS data: ${s.good}/${s.total}`);
    expect(s.ratio).toBeGreaterThanOrEqual(0.95);
    expect(bursts.every(b => b.direct === true && b.cach === null)).toBe(true);
  }, 120_000);

  it('MS-sourced voice call (direct mode: Voice LC Header then superframes, SYNC A only every sixth burst): at least 95 % at 14 dB', () => {
    const calls = g.voiceCall({ family: 'ms', cc: 2, superframes: 3 });
    const tl = g.burstTrain({ bursts: calls.slice(0, 40), pitch: 288 });
    const { bursts } = run(g.dmrIq(tl, { snrDb: 14, offsetHz: -1000, seed: 2 }));
    const s = score(tl, bursts, { skip: 4, shiftMs, direct: true });
    note(`dmrGen MS direct: ${s.good}/${s.total}; first misses ${JSON.stringify(s.bad.slice(0, 3))}`);
    expect(s.ratio).toBeGreaterThanOrEqual(0.95);
    expect(bursts.every(b => b.direct === true && b.cach === null)).toBe(true);
    expect(new Set(bursts.map(b => b.sync))).toEqual(new Set(['msVoice', 'msData']));
  }, 120_000);

  it('TDMA direct mode SYNCs name the slot (TS1 and TS2 bursts alternate, 144 symbols apart)', () => {
    const a = g.voiceCall({ family: 'ts1', cc: 3, superframes: 3, header: true });
    const b = g.voiceCall({ family: 'ts2', cc: 3, superframes: 3, header: true });
    const bursts = [];
    for (let i = 0; i < 24; i++) bursts.push(a[i % a.length], b[i % b.length]);
    const tl = g.burstTrain({ bursts, pitch: 144 });
    const out = run(g.dmrIq(tl, { snrDb: 14, offsetHz: 700, seed: 4 }));
    const syncs = new Set(out.bursts.map(x => x.sync).filter(Boolean));
    note(`dmrGen TDMA direct: ${out.bursts.length} bursts of ${tl.marks.length}; syncs ${[...syncs].join(',')}`);
    expect(out.bursts.length).toBeGreaterThan(tl.marks.length * 0.9);
    expect([...syncs].every(s => s.startsWith('ts'))).toBe(true);
    const bySlot = x => x.slot;
    expect(new Set(out.bursts.filter(x => x.sync === 'ts1Data' || x.sync === 'ts1Voice').map(bySlot))).toEqual(new Set([1]));
    expect(new Set(out.bursts.filter(x => x.sync === 'ts2Data' || x.sync === 'ts2Voice').map(bySlot))).toEqual(new Set([2]));
  }, 120_000);

  it('BS bursts are not direct', () => {
    expect(cleanRun.bursts.length).toBeGreaterThan(100);
    expect(cleanRun.bursts.every(b => b.direct === false)).toBe(true);
  });

  it('streams that differ only in blanked positions give the same bursts', () => {
    const base = { piHeader: true, superframes: 3, fMode: 'seed' };
    const mk = seeds => {
      const call = g.voiceCall({ ...base, ...seeds });
      const ctl = g.csbkBurst({ octets12: g.csbk({ op: 'tvGrant', fields: { lpcn: 5, target: 9, source: 2 } }) });
      return g.repeaterOutbound({ slot1: [...call, ...call], slot2: [ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl, ctl] });
    };
    const a = run(g.dmrIq(mk({ payloadSeed: 1, fSeed: 1, piSeed: 1 }), {}));
    const b = run(g.dmrIq(mk({ payloadSeed: 60, fSeed: 90, piSeed: 5 }), {}));
    const key = x => JSON.stringify({ slot: x.slot, sync: x.sync, kind: x.kind, sf: x.superframe, cc: x.cc, dt: x.dataType, emb: x.emb, cach: x.cach, bits: Array.from(x.bits) });
    note(`dmrGen invariance: ${a.bursts.length} vs ${b.bursts.length} bursts`);
    expect(b.bursts.length).toBe(a.bursts.length);
    expect(b.bursts.slice(0, -2).map(key)).toEqual(a.bursts.slice(0, -2).map(key));
    // positive control: the blanked bits are the only difference of the inputs
    expect(a.bursts.some(x => x.kind === 'voice')).toBe(true);
  }, 120_000);

  it('0 bursts on 10 min of noise, NFM speech with CTCSS, POCSAG-like 2FSK and pi/4-DQPSK', () => {
    const feed = (iq) => {
      const d = createDecoder({ rateHz: iq.rateHz, now: () => 0 });
      for (let at = 0; at < iq.I.length; at += 4_800) d.process({ I: iq.I.subarray(at, at + 4_800), Q: iq.Q.subarray(at, at + 4_800) }, iq.rateHz, (at / iq.rateHz) * 1000);
      return d.stats();
    };
    const out = {};
    for (const [name, make] of [
      ['noise 10 min', () => g.noiseIq({ seconds: 600, snrDb: 12, seed: 7 })],
      ['speech + CTCSS', () => g.nfmSpeechCtcssIq({ seconds: 60, seed: 2 })],
      ['2FSK 1200', () => g.fsk2Iq({ seconds: 60, seed: 3 })],
      ['DQPSK 18 kbaud', () => g.dqpskIq({ seconds: 60, seed: 4 })],
    ]) {
      const st = feed(make());
      out[name] = st.bursts;
      expect(st.bursts, name).toBe(0);
    }
    note(`dmrGen negatives: ${JSON.stringify(out)}`);
  }, 300_000);
});
