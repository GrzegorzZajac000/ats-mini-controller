// The generic TDMA library,
// src/sdr/decoders/tdma/{syncSearch,slotClock}.js. The tolerances come from
// the clean-room specification (acquire
// at <= 2 symbol errors of 24, track at the predicted position +-1 with <= 6,
// lock at the second grid-aligned hit within 12 frames, hold through 8 missed
// syncs, relock within 2 frames); the nine SYNC patterns are ETSI TS 102 361-1's. The
// library itself knows no protocol constant.
import { describe, expect, it } from 'vitest';
import { createSlotClock } from '@/sdr/decoders/tdma/slotClock.js';
import { createSyncSearch } from '@/sdr/decoders/tdma/syncSearch.js';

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
// The SYNC patterns of ETSI TS 102 361-1, '+' = +3 and '-' = -3, written as the +-1 form the search takes.
const DMR_SYNC = {
  bsVoice: '+-++++---++--+--+-++--+-',
  bsData: '-+----+++--++-++-+--++-+',
  msVoice: '+---+--+++-+-++++--+---+',
  msData: '-+++-++---+-+----++-+++-',
  msRc: '+-+--+++++--+--+---++-+-',
  ts1Voice: '++-++++-+---+-+-+++-----',
  ts1Data: '--+----+-+++-+-+---+++++',
  ts2Voice: '+--+-----+++--++++-+++--',
  ts2Data: '-++-+++++---++----+---++',
};
const sym = s => Int8Array.from([...s].map(c => (c === '+' ? 1 : -1)));
const PATTERNS = Object.values(DMR_SYNC).map(sym);

function noiseStream(length, rand, pInner = 1 / 3) {
  const out = new Int8Array(length);
  for (let i = 0; i < length; i++) {
    const u = rand();
    out[i] = u < pInner ? 0 : u < pInner + (1 - pInner) / 2 ? 1 : -1;
  }
  return out;
}
function plant(stream, pattern, at, flips = []) {
  stream.set(pattern, at);
  for (const f of flips) stream[at + f] = stream[at + f] === 0 ? 1 : (stream[at + f] === 1 ? -1 : 1);
}

describe('createSyncSearch', () => {
  it('finds each pattern at every offset, with its absolute position, pattern index and error count', () => {
    const search = createSyncSearch({ patterns: PATTERNS, maxErrors: 2 });
    const rand = rng(85);
    const stream = noiseStream(400, rand);
    const at = [10, 70, 133, 200, 255, 301, 340, 11 + 340, 24];
    // spaced so they do not overlap
    const plantedAt = [10, 50, 90, 130, 170, 210, 250, 290, 330];
    plantedAt.forEach((pos, i) => plant(stream, PATTERNS[i], pos));
    void at;
    const hits = search.push(stream);
    for (let i = 0; i < 9; i++) {
      const found = hits.filter(h => h.index === i && h.pos === plantedAt[i]);
      expect(found.length, `pattern ${i}`).toBe(1);
      expect(found[0].errors).toBe(0);
    }
    // Hits are ordered by position, then pattern index.
    const sorted = [...hits].sort((a, b) => a.pos - b.pos || a.index - b.index);
    expect(hits).toEqual(sorted);
  });

  it('is the same hits however the stream is cut into pushes (a pattern across a boundary is found once)', () => {
    const rand = rng(86);
    const stream = noiseStream(6000, rand);
    for (let i = 0; i < 30; i++) plant(stream, PATTERNS[i % 9], 100 + i * 190 + Math.floor(rand() * 20), i % 3 ? [] : [2, 17]);
    const whole = createSyncSearch({ patterns: PATTERNS, maxErrors: 2 }).push(stream);
    expect(whole.length).toBeGreaterThanOrEqual(30);
    for (const seed of [1, 2, 3]) {
      const r = rng(seed);
      const search = createSyncSearch({ patterns: PATTERNS, maxErrors: 2 });
      const got = [];
      for (let at = 0; at < stream.length;) {
        const n = Math.min(stream.length - at, 1 + Math.floor(r() * 90));
        got.push(...search.push(stream.subarray(at, at + n)));
        at += n;
      }
      expect(got).toEqual(whole);
    }
  });

  it('accepts exactly maxErrors disagreeing symbols and rejects one more (an inner symbol counts as an error)', () => {
    for (const maxErrors of [2, 6]) {
      const p = PATTERNS[0];
      const ok = new Int8Array(60);
      const bad = new Int8Array(60);
      for (let i = 0; i < p.length; i++) { ok[10 + i] = p[i]; bad[10 + i] = p[i]; }
      for (let i = 0; i < maxErrors; i++) ok[10 + 3 * i] = i % 2 ? -p[3 * i] : 0; // wrong sign or an inner symbol
      for (let i = 0; i <= maxErrors; i++) bad[10 + 3 * i] = i % 2 ? -p[3 * i] : 0;
      const search = () => createSyncSearch({ patterns: [p], maxErrors });
      expect(search().push(ok)).toEqual([{ index: 0, pos: 10, errors: maxErrors }]);
      expect(search().push(bad)).toEqual([]);
    }
  });

  it('noise: at most one false sync per pattern in ten minutes (4 800 symbols/s), uniform and worst-case biased', () => {
    const symbols = 4800 * 600;
    for (const pInner of [1 / 3, 0.3]) {
      const rand = rng(10 + Math.round(pInner * 100));
      const search = createSyncSearch({ patterns: PATTERNS, maxErrors: 2 });
      const perPattern = new Array(9).fill(0);
      const chunk = 4800;
      for (let at = 0; at < symbols; at += chunk) for (const h of search.push(noiseStream(chunk, rand, pInner))) perPattern[h.index]++;
      for (let i = 0; i < 9; i++) expect(perPattern[i], `pattern ${i} at pInner ${pInner}`).toBeLessThanOrEqual(1);
    }
  });

  it('reset() forgets the tail and the position; patterns are validated', () => {
    const search = createSyncSearch({ patterns: [PATTERNS[1]], maxErrors: 0 });
    search.push(PATTERNS[1].subarray(0, 10));
    search.reset();
    expect(search.push(PATTERNS[1].subarray(10))).toEqual([]);
    expect(search.push(PATTERNS[1])).toEqual([{ index: 0, pos: 14, errors: 0 }]);
    search.reset();
    expect(search.push(PATTERNS[1])[0].pos).toBe(0);
    expect(() => createSyncSearch({ patterns: [], maxErrors: 1 })).toThrow();
    expect(() => createSyncSearch({ patterns: [[1, -1, 1]], maxErrors: 1 })).toThrow(/pattern/);
    expect(() => createSyncSearch({ patterns: [PATTERNS[0]], maxErrors: -1 })).toThrow();
  });
});

describe('createSlotClock', () => {
  const make = (extra = {}) => createSlotClock({ slotSymbols: 144, slotsPerFrame: 2, framesPerMultiframe: 1, ...extra });
  const hit = pos => ({ pos });
  /** Drives a clock on an absolute stream time. */
  const sim = clock => {
    const s = { now: 0, events: [], to(pos) { const ev = clock.advance(pos - s.now); s.now = pos; s.events.push(...ev); return ev; } };
    return s;
  };

  it('locks at the second hit that lies on the slot grid within the window, and takes numbering from the hits', () => {
    const clock = make();
    const t = sim(clock);
    expect(clock.state().locked).toBe(false);
    expect(clock.onSync(hit(1000), { slot: 1 })).toMatchObject({ accepted: true, locked: false });
    // Not on the grid (+7): stays a candidate, no lock.
    expect(clock.onSync(hit(1000 + 144 * 3 + 7), { slot: 0 })).toMatchObject({ locked: false });
    // Two ticks after the first, +1 symbol: on the grid, slot number agrees (1 -> 1 after two ticks).
    expect(clock.onSync(hit(1000 + 144 * 2 + 1), { slot: 1 })).toMatchObject({ accepted: true, locked: true, justLocked: true });
    t.to(1289 + 10);
    const s = clock.state();
    expect(s.locked).toBe(true);
    expect(s.slot).toBe(1);
    expect(s.tickPos).toBe(1289);
    expect(s.nextTickPos).toBe(1289 + 144);
    expect(s.symbolInSlot).toBe(10);
    t.to(1289 + 144 + 10);
    expect(clock.state().slot).toBe(0);
  });

  it('does not lock on a second hit beyond the window or off the grid by more than the tolerance', () => {
    const far = make({ lockWindowSlots: 24 });
    far.onSync(hit(0));
    expect(far.onSync(hit(144 * 25)).locked).toBe(false);
    const off = make();
    off.onSync(hit(0));
    expect(off.onSync(hit(144 * 4 + 2)).locked).toBe(false); // tolerance 1
    const wide = make({ tolerance: 2 });
    wide.onSync(hit(0));
    expect(wide.onSync(hit(144 * 4 + 2)).locked).toBe(true);
  });

  it('a tracking hit re-anchors by up to the tolerance and clears the missed count; an off-grid hit is ignored', () => {
    const clock = make({ settle: 30 });
    const t = sim(clock);
    clock.onSync(hit(0));
    t.to(288);
    clock.onSync(hit(288));
    expect(clock.state().locked).toBe(true);
    const events = t.to(288 + 144 * 3 + 30);
    expect(events.map(e => [e.index, e.hit])).toEqual([[1, false], [0, false], [1, false]]);
    expect(clock.state().missed).toBe(3);
    expect(clock.onSync(hit(288 + 144 * 3 + 1))).toMatchObject({ accepted: true });
    expect(clock.state().missed).toBe(0);
    expect(clock.state().tickPos).toBe(288 + 144 * 3 + 1);
    expect(clock.onSync(hit(288 + 144 * 3 + 1 + 144 * 5 + 20))).toMatchObject({ accepted: false });
    expect(clock.state().tickPos).toBe(288 + 144 * 3 + 1);
    // One symbol past the tolerance is off the grid, one inside is a tracking hit.
    expect(clock.onSync(hit(288 + 144 * 4 + 1 + 2))).toMatchObject({ accepted: false });
    expect(clock.onSync(hit(288 + 144 * 4 + 1 + 1))).toMatchObject({ accepted: true });
  });

  it('holds through 8 missed ticks and drops at the 9th; a hit for the 8th tick keeps the lock', () => {
    const lockAt = () => {
      const clock = make({ settle: 30 });
      const t = sim(clock);
      clock.onSync(hit(0));
      t.to(288);
      clock.onSync(hit(288));
      return { clock, t };
    };
    // Eight ticks without a sync: still locked; the ninth drops.
    const a = lockAt();
    a.t.to(288 + 144 * 8 + 30);
    expect(a.clock.state()).toMatchObject({ locked: true, missed: 8 });
    const ev = a.t.to(288 + 144 * 9 + 30);
    expect(ev.at(-1)).toMatchObject({ hit: false, dropped: true });
    expect(a.clock.state()).toMatchObject({ locked: false, drops: 1 });
    // A hit arriving for the 8th tick: no drop, ever (the next miss count restarts at 0).
    const b = lockAt();
    b.t.to(288 + 144 * 8);
    b.clock.onSync(hit(288 + 144 * 8));
    b.t.to(288 + 144 * 16 + 30);
    expect(b.clock.state()).toMatchObject({ locked: true, drops: 0, missed: 8 });
  });

  it('after a drop it relocks within two frames of hits (the second hit locks)', () => {
    const clock = make({ settle: 30 });
    const t = sim(clock);
    clock.onSync(hit(0));
    t.to(288);
    clock.onSync(hit(288));
    t.to(288 + 144 * 9 + 30);
    expect(clock.state().locked).toBe(false);
    const base = 288 + 144 * 9 + 100;
    t.to(base);
    expect(clock.onSync(hit(base)).locked).toBe(false);
    t.to(base + 288);
    expect(clock.onSync(hit(base + 288))).toMatchObject({ locked: true, justLocked: true });
    expect(clock.state().tickPos).toBe(base + 288);
  });

  it('a conflicting numbering from a tracking hit renumbers the clock', () => {
    const clock = make();
    const t = sim(clock);
    clock.onSync(hit(0), { slot: 0 });
    t.to(288);
    clock.onSync(hit(288), { slot: 0 });
    t.to(300);
    expect(clock.state().slot).toBe(0);
    t.to(432);
    expect(clock.state().slot).toBe(1); // counting on: tick 1 would be slot 1
    expect(clock.onSync(hit(432), { slot: 0 })).toMatchObject({ accepted: true, renumbered: true });
    t.to(440);
    expect(clock.state().slot).toBe(0);
    t.to(432 + 144 + 5);
    expect(clock.state().slot).toBe(1);
    expect(() => clock.onSync(hit(576), { slot: 5 })).toThrow(/numbering/);
  });

  it('frames and multiframes: TETRA-shaped numbering wraps (4 slots, 18 frames, 60 multiframes) and stays exact', () => {
    const clock = createSlotClock({ slotSymbols: 255, slotsPerFrame: 4, framesPerMultiframe: 18, multiframesPerHyperframe: 60, maxMissed: 100 });
    const t = sim(clock);
    clock.onSync(hit(0), { slot: 3, frame: 17, multiframe: 59 });
    t.to(510);
    clock.onSync(hit(510), { slot: 1, frame: 0, multiframe: 0 });
    expect(clock.state().locked).toBe(true);
    t.to(515);
    expect(clock.state()).toMatchObject({ slot: 1, frame: 0, multiframe: 0 });
    t.to(515 + 255 * 3);
    expect(clock.state()).toMatchObject({ slot: 0, frame: 1, multiframe: 0 });
    t.to(515 + 255 * 71);
    expect(clock.state()).toMatchObject({ slot: 0, frame: 0, multiframe: 1 });
  });

  it('slot numbering is exact across one hour at +-50 ppm symbol clock error, through 8-tick gaps and single skips', () => {
    for (const ppm of [-50, 0, 50]) {
      const clock = make({ settle: 30 });
      const t = sim(clock);
      const rand = rng(3600 + ppm);
      const period = 144 * (1 + ppm * 1e-6);
      const ticks = 120_000; // 1 h of 30 ms slots
      const tickPos = k => Math.round(k * period) + 1000;
      let wrong = 0;
      let checked = 0;
      for (let k = 0; k < ticks; k++) {
        const gap = k >= 5000 && k < 5008; // exactly 8 misses, bounded by forced syncs at 4999 and 5008
        const skip = k % 2 === 1 && k !== 4999 && rand() < 0.2;
        t.to(tickPos(k) + 25);
        if (!gap && !skip) clock.onSync(hit(tickPos(k)), { slot: k % 2 });
        t.to(tickPos(k) + 60);
        const s = clock.state();
        if (s.locked) {
          checked++;
          if (s.slot !== k % 2) wrong++;
        }
      }
      expect(wrong, `ppm ${ppm}`).toBe(0);
      expect(checked, `ppm ${ppm}`).toBeGreaterThan(ticks - 3);
      expect(clock.state().drops).toBe(0);
    }
  });

  it('validates its parameters', () => {
    expect(() => createSlotClock({ slotSymbols: 0, slotsPerFrame: 2 })).toThrow();
    expect(() => createSlotClock({ slotSymbols: 144, slotsPerFrame: 0 })).toThrow();
    expect(() => createSlotClock({ slotSymbols: 144, slotsPerFrame: 2, tolerance: -1 })).toThrow();
    expect(() => make().advance(-1)).toThrow();
  });
});
