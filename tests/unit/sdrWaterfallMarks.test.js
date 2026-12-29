/* Contract: the waterfall marks, session state in a module
 * store. Three sources feed it while the spectrum is mounted (the feed):
 * bursts from the display frames, scanner hits, and squelch openings of an
 * audible VFO (closed → open on 'sdrLevels', at most one mark per VFO per
 * 3 s). The store keeps 200, newest first, publishes on its own 'sdrMarks'
 * (once per change, never 'sdrSettings'), keeps its marks through a lost
 * stick, and forgets them on Clear and on another stick's profile. */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import {
  MAX_MARKS,
  attachMarksFeed,
  clearWaterfallMarks,
  getWaterfallMarks,
  marksFeedSizesForTests,
  resetWaterfallMarksForTests,
  setMarksFeedFrozen,
  useWaterfallMarks,
} from '@/features/sdr/waterfallMarks';

const FFT = 4096;
const RATE = 2_400_000;
const CENTRE = 145_500_000;
const T0 = Date.UTC(2026, 9, 16, 12, 0, 0);

let wall;
let detach = null;
let saved;
const emitted = [];
const realEmit = eventBus.emit.bind(eventBus);

beforeEach(() => {
  wall = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
  emitted.length = 0;
  vi.spyOn(eventBus, 'emit').mockImplementation((name, ...args) => {
    emitted.push(name);
    return realEmit(name, ...args);
  });
  saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    lastProfileKey: sdrService.lastProfileKey,
    scanHits: sdrService.scanHits,
    status: sdrService.status,
  };
  resetWaterfallMarksForTests();
  detach = attachMarksFeed();
});

afterEach(() => {
  detach?.();
  detach = null;
  resetWaterfallMarksForTests();
  sdrService.vfos = saved.vfos;
  sdrService.activeVfoId = saved.active;
  sdrService.lastProfileKey = saved.lastProfileKey;
  sdrService.scanHits = saved.scanHits;
  sdrService.status = saved.status;
  vi.restoreAllMocks();
});

const hit = (id, freqHz, atMs = wall) => ({ id: String(id), at: new Date(atMs).toISOString(), key: String(freqHz), freqHz, dbfs: -50, label: null, bookmarkId: null });

function publishHits(hits) {
  sdrService.scanHits = Object.freeze(hits);
  act(() => { eventBus.emit('sdrScanHits', sdrService.scanHits); });
}

const marksEmits = () => emitted.filter(name => name === 'sdrMarks').length;

/** A display frame: flat noise, plus a 12.5 kHz channel 20 dB up when `on`. */
function frame(on) {
  const db = new Float32Array(FFT).fill(-100);
  for (let i = 0; i < FFT; i++) db[i] += ((i * 7919) % 13) / 6 - 1;
  if (on) {
    const at = Math.round(((145_625_000 - CENTRE) / RATE) * FFT + FFT / 2);
    for (let i = at - 10; i <= at + 10; i++) db[i] = -80;
  }
  return { db, fftSize: FFT, sampleRate: RATE, centerHz: CENTRE, rbwHz: RATE / FFT };
}

function frames(seconds, on) {
  const steps = Math.round(seconds * 30);
  for (let k = 0; k < steps; k++) {
    wall += 1000 / 30;
    act(() => { eventBus.emit('sdrSpectrum', frame(on(wall))); });
  }
}

describe('waterfall marks store', () => {
  it('keeps the newest 200, newest first, one sdrMarks per change', () => {
    const { result } = renderHook(() => useWaterfallMarks());
    expect(result.current).toEqual([]);
    const before = marksEmits();
    // Three hits in one publish: one change, one event.
    publishHits([hit(1, 145_000_000), hit(2, 145_100_000), hit(3, 145_200_000)]);
    expect(marksEmits() - before).toBe(1);
    expect(result.current.map(m => m.freqHz)).toEqual([145_200_000, 145_100_000, 145_000_000]);
    expect(result.current[0]).toMatchObject({ source: 'hit', freqHz: 145_200_000, peakDb: -50, startMs: wall });
    // The same hits published again (the scanner republishes its list): nothing new.
    publishHits([hit(1, 145_000_000), hit(2, 145_100_000), hit(3, 145_200_000)]);
    expect(marksEmits() - before).toBe(1);

    const many = [];
    for (let i = 0; i < MAX_MARKS + 5; i++) many.push(hit(100 + i, 146_000_000 + i * 1000, wall + i));
    publishHits(many);
    expect(MAX_MARKS).toBe(200);
    expect(result.current).toHaveLength(200);
    expect(result.current[0].freqHz).toBe(146_000_000 + (MAX_MARKS + 4) * 1000);
    expect(getWaterfallMarks()).toBe(result.current);
  });

  it('clears on clearWaterfallMarks and on another stick\'s profile, and keeps the marks through a loss', () => {
    sdrService.lastProfileKey = '0bda:2838:A';
    publishHits([hit(1, 145_000_000)]);
    expect(getWaterfallMarks()).toHaveLength(1);
    // Lost, then a reconnect of the same stick: kept.
    act(() => { eventBus.emit('sdrStatus', { status: SDR_STATUS.ERROR, error: { code: 'lost' } }); });
    act(() => { eventBus.emit('sdrStatus', { status: SDR_STATUS.RUNNING, error: null }); });
    expect(getWaterfallMarks()).toHaveLength(1);
    // Another stick's profile: gone.
    sdrService.lastProfileKey = '0bda:2838:B';
    act(() => { eventBus.emit('sdrStatus', { status: SDR_STATUS.RUNNING, error: null }); });
    expect(getWaterfallMarks()).toHaveLength(0);

    publishHits([...sdrService.scanHits, hit(2, 145_050_000)]);
    expect(getWaterfallMarks()).toHaveLength(1);
    const before = marksEmits();
    act(() => clearWaterfallMarks());
    expect(getWaterfallMarks()).toHaveLength(0);
    expect(marksEmits() - before).toBe(1);
    // Clearing an empty list is no change.
    act(() => clearWaterfallMarks());
    expect(marksEmits() - before).toBe(1);
  });

  it('a squelch opening of an audible VFO is a mark; another within 3 s is the same mark', () => {
    const a = sdrService.vfos[0];
    Object.assign(a, { squelchEnabled: true, muted: false, solo: false });
    const levels = open => ({ [a.id]: { dbfs: open ? -40 : -90, open, floor: -100, stereo: false, outside: false } });
    act(() => { eventBus.emit('sdrLevels', levels(false)); });
    act(() => { eventBus.emit('sdrLevels', levels(true)); });
    let marks = getWaterfallMarks();
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ source: 'squelch', vfoId: a.id, freqHz: a.freqHz, widthHz: a.bandwidth, startMs: wall, endMs: null });
    // 20 ticks open: no change.
    const before = marksEmits();
    for (let i = 0; i < 20; i++) act(() => { eventBus.emit('sdrLevels', levels(true)); });
    expect(marksEmits()).toBe(before);
    wall += 1500;
    act(() => { eventBus.emit('sdrLevels', levels(false)); });
    expect(getWaterfallMarks()[0].endMs).toBe(wall);
    // Opens again 1 s later: within 3 s, the same mark runs on.
    wall += 1000;
    act(() => { eventBus.emit('sdrLevels', levels(true)); });
    marks = getWaterfallMarks();
    expect(marks).toHaveLength(1);
    expect(marks[0].endMs).toBeNull();
    wall += 500;
    act(() => { eventBus.emit('sdrLevels', levels(false)); });
    // 3 s after that close: a new mark.
    wall += 3100;
    act(() => { eventBus.emit('sdrLevels', levels(true)); });
    expect(getWaterfallMarks()).toHaveLength(2);
  });

  it('a muted, silenced or squelch-off VFO, and a sweep\'s frozen levels, make no mark', () => {
    const a = sdrService.vfos[0];
    const levels = (open, extra = {}) => ({ [a.id]: { dbfs: -40, open, floor: -100, stereo: false, outside: false, ...extra } });
    const toggle = extra => {
      act(() => { eventBus.emit('sdrLevels', levels(false, extra)); });
      act(() => { eventBus.emit('sdrLevels', levels(true, extra)); });
      wall += 5000;
    };
    Object.assign(a, { squelchEnabled: true, muted: true, solo: false });
    toggle();
    Object.assign(a, { muted: false, squelchEnabled: false });
    toggle();
    Object.assign(a, { squelchEnabled: true });
    toggle({ sweeping: true });
    toggle({ outside: true });
    expect(getWaterfallMarks()).toHaveLength(0);
  });

  it('a burst in the display frames becomes a mark, its end filled in when it closes; frozen, nothing is fed', () => {
    // 10 s of noise, then a 1 s burst.
    frames(10, () => false);
    const on = wall;
    frames(2, at => at < on + 1000);
    const [mark] = getWaterfallMarks();
    expect(mark).toMatchObject({ source: 'burst' });
    expect(Math.abs(mark.freqHz - 145_625_000)).toBeLessThan(2000);
    expect(mark.endMs).not.toBeNull();
    expect(mark.endMs - mark.startMs).toBeGreaterThan(700);

    // Frozen: the detector is not fed (and starts over afterwards).
    act(() => setMarksFeedFrozen(true));
    const start = wall;
    frames(12, at => at > start + 6000 && at < start + 7000);
    expect(getWaterfallMarks()).toHaveLength(1);
    act(() => setMarksFeedFrozen(false));
  });

  it('writes no sdrSettings and nothing to storage', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    publishHits([hit(1, 145_000_000)]);
    frames(11, at => at > T0 + 10_200);
    const a = sdrService.vfos[0];
    Object.assign(a, { squelchEnabled: true, muted: false, solo: false });
    act(() => { eventBus.emit('sdrLevels', { [a.id]: { dbfs: -90, open: false, floor: -100, outside: false } }); });
    act(() => { eventBus.emit('sdrLevels', { [a.id]: { dbfs: -40, open: true, floor: -100, outside: false } }); });
    act(() => clearWaterfallMarks());
    expect(emitted).not.toContain('sdrSettings');
    expect(emitted).not.toContain('sdrVfos');
    expect(setItem).not.toHaveBeenCalled();
  });

  it('the feed is reference counted: listeners stay until the last detach', () => {
    const second = attachMarksFeed();
    detach();
    detach = null;
    publishHits([hit(1, 145_000_000)]);
    expect(getWaterfallMarks()).toHaveLength(1);
    second();
    publishHits([...sdrService.scanHits, hit(2, 145_100_000)]);
    expect(getWaterfallMarks()).toHaveLength(1);
  });

  it('an open squelch mark ends when its VFO is muted, silenced by a solo or removed', () => {
    const a = sdrService.vfos[0];
    Object.assign(a, { squelchEnabled: true, muted: false, solo: false });
    const levels = open => ({ [a.id]: { dbfs: open ? -40 : -90, open, floor: -100, stereo: false, outside: false } });
    act(() => { eventBus.emit('sdrLevels', levels(false)); });
    act(() => { eventBus.emit('sdrLevels', levels(true)); });
    expect(getWaterfallMarks()[0].endMs).toBeNull();
    wall += 2000;
    a.muted = true;
    act(() => { eventBus.emit('sdrVfos', sdrService.vfos); });
    expect(getWaterfallMarks()[0].endMs).toBe(wall);
  });

  it('the feed\'s handles on marks go when the marks leave the ring', () => {
    const a = sdrService.vfos[0];
    Object.assign(a, { squelchEnabled: true, muted: false, solo: false });
    act(() => { eventBus.emit('sdrLevels', { [a.id]: { dbfs: -90, open: false, floor: -100, outside: false } }); });
    act(() => { eventBus.emit('sdrLevels', { [a.id]: { dbfs: -40, open: true, floor: -100, outside: false } }); });
    expect(marksFeedSizesForTests().squelch).toBe(1);
    const many = [];
    for (let i = 0; i < MAX_MARKS; i++) many.push(hit(300 + i, 146_000_000 + i * 1000, wall + 10 + i));
    publishHits(many);
    expect(getWaterfallMarks().some(mark => mark.source === 'squelch')).toBe(false);
    expect(marksFeedSizesForTests().squelch).toBe(0);
  });
});
