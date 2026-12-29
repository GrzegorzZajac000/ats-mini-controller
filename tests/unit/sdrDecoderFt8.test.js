// App code (not a port). The FT8 decoder adapter: 48 kHz audio from a UTC slot boundary, decimated to 12 kS/s
// and placed by stream time, decodes all five generated signals at the slot
// end + 0.5 s; slots align to UTC whatever the block size; a reset (a seek)
// empties the slot buffer; a slot still waiting when the next one ends is
// skipped and counted; rows, the table (audio Hz, Δt in WSJT-X's sense) and
// CQ spots; one slot's decode in Node within its budget.
import { describe, expect, it } from 'vitest';
import { FT8_DUE_MS, FT8_SLOT_MS, createDecoder, ft8Cq } from '@/sdr/decoders/ft8/decoder.js';
import { decodeFt8 } from '@/decoders/ft8/decode.js';
import { AUDIO_RATE, FT8_FIVE, STREAM_START, cut, feed, ft8Audio } from './helpers/decoderAudio.js';

const DIAL = 14_074_000;
const make = (extra = {}) => createDecoder({ rateHz: AUDIO_RATE, settings: { freqHz: DIAL }, now: () => 1, ...extra });
const five = ft8Audio(FT8_FIVE, { seconds: 15.6 });

describe('the FT8 adapter', () => {
  it('decodes all five signals of a slot at its end + 0.5 s, aligned to UTC; rows, table and CQ spots', () => {
    const d = make();
    const blocks = cut(five);
    const at15 = Math.round((FT8_SLOT_MS + FT8_DUE_MS - 100) * AUDIO_RATE / 1000 / blocks[0].length);
    feed(d, blocks.slice(0, at15));
    expect(d.stats().messages).toBe(0);
    feed(d, blocks.slice(at15), STREAM_START + (at15 * blocks[0].length * 1000) / AUDIO_RATE);
    const view = d.snapshot();
    expect(view.list.rows.map(r => r.text).sort()).toEqual(FT8_FIVE.map(s => s.text).sort());
    expect(d.stats()).toEqual({ messages: 5, skipped: 0 });
    for (const row of view.list.rows) expect(row.atMs).toBe(STREAM_START);
    const byText = Object.fromEntries(view.table.rows.map(r => [r.cells.message, r.cells]));
    for (const s of FT8_FIVE) {
      expect(Math.abs(byText[s.text].audioHz - s.audioHz)).toBeLessThanOrEqual(4);
      expect(Math.abs(byText[s.text].dt - ((s.dt ?? 0.5) - 0.5))).toBeLessThanOrEqual(0.2);
      expect(byText[s.text].time).toBe(STREAM_START);
    }
    expect(view.table.columns.map(c => [c.key, c.kind])).toEqual([['time', 'time'], ['score', 'num'], ['dt', 'num'], ['audioHz', 'audioHz'], ['message', 'text']]);
    const row = view.list.rows.find(r => r.text === 'CQ SP5XYZ KO02');
    expect(Math.abs(row.freqHz - (DIAL + 600))).toBeLessThanOrEqual(4);
    expect(view.spots.map(s => [s.call, s.grid, s.mode])).toEqual(expect.arrayContaining([['SP5XYZ', 'KO02', 'FT8'], ['G4ABC', 'IO91', 'FT8']]));
    expect(view.spots).toHaveLength(2);
    expect(Math.abs(view.spots.find(s => s.call === 'SP5XYZ').freqHz - (DIAL + 600))).toBeLessThanOrEqual(4);
    // Exactly the table rows that made a spot name it by index.
    const named = view.table.rows.filter(r => r.spotIndex !== undefined);
    expect(named).toHaveLength(2);
    for (const r of named) expect(r.cells.message).toContain(view.spots[r.spotIndex].call);
    expect(view.table.rows.filter(r => /^CQ /.test(r.cells.message) === false).every(r => r.spotIndex === undefined)).toBe(true);
  }, 60_000);

  it('any block size, and a stream that starts inside the slot it decodes only once covered: 1024-sample blocks decode too', () => {
    const d = make();
    feed(d, cut(five, 1024));
    expect(d.stats().messages).toBe(5);
  }, 60_000);

  it('aligns to UTC: the same audio 3 s late in the slot reads Δt + 3 s', () => {
    const late = ft8Audio([{ text: 'CQ SP5XYZ KO02', audioHz: 800, dt: 2.5 }], { seconds: 15.6 });
    const d = make();
    feed(d, cut(late));
    const cells = d.snapshot().table.rows[0].cells;
    expect(Math.abs(cells.dt - 2)).toBeLessThanOrEqual(0.2);
  }, 60_000);

  it('a stream started mid-slot does not decode that slot; jittered block times stay contiguous', () => {
    const d = make();
    // Started 4 s into the slot: 11 s of it, under 80 %.
    const blocks = cut(five.subarray(4 * AUDIO_RATE));
    feed(d, blocks, STREAM_START + 4_000);
    expect(d.stats().messages).toBe(0);
    // Jitter of ±30 ms on every block time (bursts) still decodes.
    const j = make();
    let at = STREAM_START;
    let k = 0;
    for (const block of cut(five)) {
      j.process(block, AUDIO_RATE, at + ((k++ % 7) - 3) * 10);
      at += (block.length * 1000) / AUDIO_RATE;
    }
    expect(j.stats().messages).toBe(5);
  }, 60_000);

  it('reset (a seek) empties the slot: nothing decodes across the jump', () => {
    const d = make();
    const blocks = cut(five);
    const half = Math.floor(blocks.length / 2);
    const at = feed(d, blocks.slice(0, half));
    d.reset();
    feed(d, blocks.slice(half), at);
    expect(d.stats().messages).toBe(0);
    expect(d.snapshot().list.rows).toEqual([]);
  }, 60_000);

  it('a slot still waiting for its decode when the next one ends is skipped and counted', () => {
    const decoded = [];
    const d = make({ decode: (buf, rate) => { decoded.push(rate); return []; } });
    // One long block spans two whole slots and ends before the first is due: two slots complete with no block in between.
    const audio = new Float32Array(Math.round(30.2 * AUDIO_RATE));
    d.process(audio, AUDIO_RATE, STREAM_START);
    // Slot 0 was still waiting when slot 1 ended: skipped; slot 1 is not due before 30.5 s.
    expect(decoded).toEqual([]);
    expect(d.stats().skipped).toBe(1);
    d.process(new Float32Array(Math.round(0.4 * AUDIO_RATE)), AUDIO_RATE, STREAM_START + 30_200);
    expect(d.stats().skipped).toBe(1);
    expect(decoded).toEqual([12_000]);
  });

  it('ft8Cq: the caller and grid of a CQ with a grid only', () => {
    expect(ft8Cq('CQ SP5XYZ KO02')).toEqual({ call: 'SP5XYZ', grid: 'KO02' });
    expect(ft8Cq('CQ DX G4ABC IO91')).toEqual({ call: 'G4ABC', grid: 'IO91' });
    expect(ft8Cq('CQ POTA SP5XYZ/P KO02')).toEqual({ call: 'SP5XYZ/P', grid: 'KO02' });
    expect(ft8Cq('CQ SP5XYZ')).toBeNull();
    expect(ft8Cq('SP5XYZ DL1ABC JO62')).toBeNull();
    expect(ft8Cq('K1ABC W9XYZ RR73')).toBeNull();
  });
});

describe('one slot\'s decode in Node (12 kS/s, 15 s, 5 signals)', () => {
  it('median ≤ 2.5 s, every run ≤ 10 s, all five decoded every time', () => {
    const times = [];
    let slot = null;
    const d = make({ decode: (buf, rate) => { slot = buf.slice(); return decodeFt8(buf, rate); } });
    feed(d, cut(five));
    expect(d.stats().messages).toBe(5);
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const results = decodeFt8(slot, 12_000);
      times.push(performance.now() - t0);
      expect(results.map(r => r.text).sort()).toEqual(FT8_FIVE.map(s => s.text).sort());
    }
    times.sort((a, b) => a - b);
    // The times depend on the machine: CI (CPU_BUDGETS=skip) checks only the decodes.
    if (process.env.CPU_BUDGETS !== 'skip') {
      expect(times[2]).toBeLessThanOrEqual(2_500);
      expect(times[4]).toBeLessThanOrEqual(10_000);
    }
    globalThis.__b16 = times;
  }, 120_000);
});
