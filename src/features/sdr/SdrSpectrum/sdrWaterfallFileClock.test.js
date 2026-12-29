/* Contract: with a recording as the source the
 * waterfall's clock ruler and hover readout show the time IN the recording:
 * each row carries the `fileMs` of the frame it drew (the file's own start
 * plus the position), so a label reads "12:11:42" (UTC, the start known) or
 * "1:00" (a place in the file, no start), whatever the wall clock or the
 * speed. The hover says "12:11:42 UTC · 1:00 in the file" (or "1:00 in the
 * file"), never "s ago". A mark's tip on the waterfall uses its file time
 * too. A live session keeps the wall-clock labels (the positive control;
 * sdrWaterfallTune.test.js pins them in full). */
import { createRef } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { FILE_INFO, fileSession, keepService } from '../../../../tests/unit/helpers/sdrFileUi';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { addWaterfallMarks, resetWaterfallMarksForTests } from '../waterfallMarks';
import SpectrumScreen from './SpectrumScreen';

const WATER = { left: 0, top: 300, width: 1000, height: 200, right: 1000, bottom: 500, x: 0, y: 300 };
const SPEC = { left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200, x: 0, y: 0 };
// The wall clock (a week before the recording) and the recording's start.
const T0 = Date.UTC(2026, 9, 16, 9, 0, 0);
const FILE0 = Date.parse(FILE_INFO.file.startedAt); // 2026-10-24 12:10:42 UTC
const NO_START = Object.freeze({ ...FILE_INFO, file: Object.freeze({ ...FILE_INFO.file, startedAt: null }) });

function fakeContext() {
  const target = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    measureText: () => ({ width: 0 }),
  };
  return new Proxy(target, {
    get: (obj, key) => (key in obj ? obj[key] : () => {}),
    set: (obj, key, value) => {
      obj[key] = value;
      return true;
    },
  });
}

function manualFrames() {
  const queue = new Map();
  let next = 1;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
    const id = next++;
    queue.set(id, cb);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { queue.delete(id); });
  return {
    flush() {
      const due = [...queue.values()];
      queue.clear();
      act(() => { for (const cb of due) cb(performance.now()); });
    },
  };
}

let clock;
let wall;
let restore;
let savedView;
beforeEach(() => {
  clock = 1_000_000;
  wall = T0;
  restore = keepService(sdrService);
  savedView = { ...sdrService.view };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeContext());
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200);
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
});
afterEach(() => {
  restore();
  sdrService.view = savedView;
  resetWaterfallMarksForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function renderScreen() {
  const refs = { spec: createRef(), water: createRef(), stack: createRef() };
  const result = renderWithDevice(
    <SpectrumScreen specCanvasRef={refs.spec} waterCanvasRef={refs.water} stackRef={refs.stack} frozen={false} viewInfo="" />,
    { wrapper: SdrProvider },
  );
  vi.spyOn(screen.getByTestId('sdr-spectrum-overlay'), 'getBoundingClientRect').mockReturnValue(SPEC);
  vi.spyOn(refs.water.current, 'getBoundingClientRect').mockReturnValue(WATER);
  return { ...result, row: screen.getByTestId('sdr-waterfall-row') };
}

/**
 * n frames 40 ms of wall time apart; the file time of frame i is `fileAt(i)`
 * (null: a live frame). Returns the file time of the last frame drawn.
 */
function drawRows(n, fileAt) {
  let last = null;
  for (let i = 0; i < n; i++) {
    clock += 40;
    wall += 40;
    last = fileAt(i);
    eventBus.emit('sdrSpectrum', {
      db: new Float32Array(1024).fill(-100),
      fftSize: 1024,
      sampleRate: sdrService.captureWidthHz(),
      centerHz: sdrService.captureCenterHz,
      fileMs: last,
    });
  }
  return last;
}

const ticks = () => [...screen.getByTestId('sdr-time-axis').querySelectorAll('[data-time-tick]')];
const utc = ms => new Date(ms).toISOString().slice(11, 19);

describe('the waterfall in file time', () => {
  it('the ruler: each label is the recording\'s UTC time of its row, at 2× too', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    fileSession(sdrService);
    renderScreen();
    // A minute into the file, at 2×: 80 ms of the file per 40 ms row.
    const last = drawRows(200, i => FILE0 + 60_000 + i * 80);
    act(() => vi.advanceTimersByTime(1000));
    const list = ticks();
    expect(list.length).toBeGreaterThan(0);
    for (const tick of list) {
      const y = parseFloat(tick.style.top);
      expect(tick.textContent).toBe(utc(last - y * 80));
      // Not the wall clock's time of that row.
      expect(tick.textContent).not.toBe(utc(wall - y * 40));
    }
  });

  it('the ruler without a recorded start: the place in the file, "m:ss"', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    fileSession(sdrService, { info: NO_START });
    renderScreen();
    // fileMs is 0-based when the file names no start.
    const last = drawRows(200, i => 60_000 + i * 40);
    act(() => vi.advanceTimersByTime(1000));
    const list = ticks();
    expect(list.length).toBeGreaterThan(0);
    for (const tick of list) {
      const y = parseFloat(tick.style.top);
      const s = Math.floor((last - y * 40) / 1000);
      expect(tick.textContent).toBe(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    }
  });

  it('positive control: a live session\'s rows (fileMs null) keep the wall clock', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    renderScreen();
    drawRows(200, () => null);
    act(() => vi.advanceTimersByTime(1000));
    const [first] = ticks();
    expect(first.textContent).toBe(utc(wall - parseFloat(first.style.top) * 40));
  });

  it('the hover: the recording\'s UTC time and the place in the file, no age', () => {
    const frames = manualFrames();
    fileSession(sdrService);
    const { row } = renderScreen();
    const last = drawRows(40, i => FILE0 + 60_000 + i * 40);
    wall += 14_000;
    fireEvent.pointerMove(row, { pointerType: 'mouse', pointerId: 1, clientX: 500, clientY: 300 + 10 });
    frames.flush();
    const text = screen.getByTestId('sdr-waterfall-hover').textContent;
    const at = last - 10 * 40;
    const pos = Math.floor((at - FILE0) / 1000);
    expect(text).toContain(`${utc(at)} UTC · 1:${String(pos - 60).padStart(2, '0')} in the file`);
    expect(text).not.toMatch(/s ago/);
  });

  it('the hover without a recorded start: the place in the file alone', () => {
    const frames = manualFrames();
    fileSession(sdrService, { info: NO_START });
    const { row } = renderScreen();
    drawRows(40, i => 65_000 + i * 40);
    fireEvent.pointerMove(row, { pointerType: 'mouse', pointerId: 1, clientX: 500, clientY: 300 + 10 });
    frames.flush();
    const text = screen.getByTestId('sdr-waterfall-hover').textContent;
    expect(text).toContain('1:06 in the file');
    expect(text).not.toMatch(/UTC|s ago/);
  });

  it('positive control: a live hover keeps "UTC · s ago"', () => {
    const frames = manualFrames();
    const { row } = renderScreen();
    drawRows(40, () => null);
    wall += 14_000;
    fireEvent.pointerMove(row, { pointerType: 'mouse', pointerId: 1, clientX: 500, clientY: 300 + 10 });
    frames.flush();
    expect(screen.getByTestId('sdr-waterfall-hover').textContent).toContain('14 s ago');
  });

  it('a mark\'s tip names its file time and its duration in the file', () => {
    const frames = manualFrames();
    fileSession(sdrService, { info: NO_START });
    const { row } = renderScreen();
    drawRows(40, i => 65_000 + i * 40);
    // A burst on the row 10 px down, under the pointer, 1.8 s long in the file.
    const startMs = wall - 10 * 40;
    act(() => {
      addWaterfallMarks([{
        source: 'burst', freqHz: sdrService.view.centerHz, widthHz: 10_000, startMs, endMs: startMs + 900,
        fileMs: 65_000 + 29 * 40, fileEndMs: 65_000 + 29 * 40 + 1_800, fileStartMs: null,
      }]);
    });
    fireEvent.pointerMove(row, { pointerType: 'mouse', pointerId: 1, clientX: 500, clientY: 300 + 10 });
    frames.flush();
    const text = screen.getByTestId('sdr-waterfall-hover').textContent;
    expect(text).toContain('1:06');
    expect(text).toContain('1.8 s');
    expect(text).not.toMatch(/UTC/);
  });
});
