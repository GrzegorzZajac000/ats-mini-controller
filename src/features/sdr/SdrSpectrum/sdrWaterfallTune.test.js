/* Contract: the mouse and the pen on the waterfall. They do what they
 * do on the spectrum row (a click tunes the active VFO to the snapped
 * frequency under the pointer, a click on another VFO's passband makes it
 * active, Shift+click adds a VFO there, a drag tunes), and every row maps
 * through the view it was drawn in: after a pan, an old row still tunes to
 * the frequency it shows. The hover readout names the row's frequency, its
 * UTC time and its age, and is aria-hidden (the Events tab and the
 * spectrum group's keys are the text twins). Touch keeps its own gestures
 * (sdrSpectrumTouch.test.js). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Profiler, createRef } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { VFO_COLOURS } from '@/sdr/tuning';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSpectrum from './SdrSpectrum';
import SpectrumScreen from './SpectrumScreen';

// Who reads the 10 Hz levels (a pass-through count): a Profiler between the
// provider and a context consumer sees none of its renders (React finds
// context changes lazily, under the Profiler's bailout).
const levelReads = vi.hoisted(() => ({ n: 0 }));
vi.mock('../SdrProvider/SdrProvider', async importOriginal => {
  const mod = await importOriginal();
  return {
    ...mod,
    useSdrLevels: () => {
      levelReads.n += 1;
      return mod.useSdrLevels();
    },
  };
});

// The waterfall canvas: 1000 × 200 CSS px, 300 px down the page.
const WATER = { left: 0, top: 300, width: 1000, height: 200, right: 1000, bottom: 500, x: 0, y: 300 };
const SPEC = { left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200, x: 0, y: 0 };
const T0 = Date.UTC(2026, 9, 16, 12, 10, 0);

function saveState() {
  return {
    settings: JSON.parse(JSON.stringify(sdrService.settings)),
    view: { ...sdrService.view },
    markers: sdrService.markers.map(m => ({ ...m })),
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    armed: sdrService.armed,
    captureCenterHz: sdrService.captureCenterHz,
  };
}

function restoreState(saved) {
  sdrService.settings = saved.settings;
  sdrService.view = saved.view;
  sdrService.markers = saved.markers;
  sdrService.vfos = saved.vfos;
  sdrService.activeVfoId = saved.activeVfoId;
  sdrService.armed = saved.armed;
  sdrService.captureCenterHz = saved.captureCenterHz;
}

/** A 2d context that draws nothing: jsdom has none, and the waterfall only keeps rows it drew. */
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

let clock;
let wall;
beforeEach(() => {
  clock = 1_000_000;
  wall = T0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeContext());
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200);
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
});

// The capture on 2 m, zoomed in once so the view can pan inside it.
function onTwoMetresZoomed() {
  sdrService.captureCenterHz = 145_500_000;
  sdrService.resetView();
  sdrService.zoomSpectrum('in');
}

function renderScreen() {
  const refs = { spec: createRef(), water: createRef(), stack: createRef() };
  const result = renderWithDevice(
    <SpectrumScreen specCanvasRef={refs.spec} waterCanvasRef={refs.water} stackRef={refs.stack} frozen={false} viewInfo="" />,
    { wrapper: SdrProvider },
  );
  const overlay = screen.getByTestId('sdr-spectrum-overlay');
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(SPEC);
  const row = screen.getByTestId('sdr-waterfall-row');
  const canvas = refs.water.current;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(WATER);
  return { ...result, overlay, row, canvas };
}

/** n display frames, 40 ms apart on both clocks: n waterfall rows at 25 rows/s. */
function drawRows(n) {
  for (let i = 0; i < n; i++) {
    clock += 40;
    wall += 40;
    eventBus.emit('sdrSpectrum', {
      db: new Float32Array(1024).fill(-100),
      fftSize: 1024,
      sampleRate: sdrService.captureWidthHz(),
      centerHz: sdrService.captureCenterHz,
    });
  }
}

const snapped = hz => {
  const vfo = sdrService.getActiveVfo();
  return vfo.stepSnap ? Math.round(hz / vfo.stepHz) * vfo.stepHz : Math.round(hz);
};
/** The frequency at x of the 1000 px canvas in a view. */
const freqIn = (view, x) => view.centerHz - view.widthHz / 2 + (x / WATER.width) * view.widthHz;
const xOf = (view, hz) => ((hz - (view.centerHz - view.widthHz / 2)) / view.widthHz) * WATER.width;

const mouse = (clientX, clientY, extra = {}) => ({ pointerType: 'mouse', pointerId: 1, button: 0, clientX, clientY, ...extra });

function click(el, x, y, extra = {}) {
  fireEvent.pointerDown(el, mouse(x, y, extra));
  fireEvent.pointerUp(el, mouse(x, y, extra));
}

describe('the waterfall under the mouse and the pen', () => {
  const saved = saveState();
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    vi.restoreAllMocks();
  });

  it('a click tunes the active VFO to the snapped frequency under the pointer', async () => {
    onTwoMetresZoomed();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { canvas } = renderScreen();
    drawRows(20);
    const view = { ...sdrService.view };
    click(canvas, 800, 300 + 5);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, snapped(freqIn(view, 800))]]);
  });

  it('after a pan, a row drawn before it tunes to its own frequency; a new row to the new view', async () => {
    onTwoMetresZoomed();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { canvas } = renderScreen();
    const before = { ...sdrService.view };
    drawRows(30);
    act(() => sdrService.setViewCenter(before.centerHz + 200_000));
    const after = { ...sdrService.view };
    expect(after.centerHz).toBe(before.centerHz + 200_000);
    drawRows(10);
    // Row 25 was drawn before the pan (10 rows since): the old view.
    click(canvas, 400, 300 + 25);
    await act(async () => {});
    expect(tune.mock.calls.at(-1)).toEqual([sdrService.getActiveVfo().id, snapped(freqIn(before, 400))]);
    // Row 3 is new: the view it was drawn in is today's.
    click(canvas, 400, 300 + 3);
    await act(async () => {});
    expect(tune.mock.calls.at(-1)).toEqual([sdrService.getActiveVfo().id, snapped(freqIn(after, 400))]);
    expect(snapped(freqIn(before, 400))).not.toBe(snapped(freqIn(after, 400)));
  });

  it('below the drawn rows (no history yet) a click maps through the live view', async () => {
    onTwoMetresZoomed();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { canvas } = renderScreen();
    drawRows(5);
    click(canvas, 600, 300 + 150);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, snapped(freqIn(sdrService.view, 600))]]);
  });

  it('a click on another VFO\'s passband makes it active and tunes nothing', async () => {
    onTwoMetresZoomed();
    const view = { ...sdrService.view };
    // addVfo makes the new VFO active: A is active again for the click.
    const active = sdrService.activeVfoId;
    const otherId = sdrService.addVfo(view.centerHz + 100_000, 'nfm');
    const other = sdrService.vfos.find(v => v.id === otherId);
    sdrService.activeVfoId = active;
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const requestVfo = vi.spyOn(sdrService, 'requestVfo');
    const { canvas } = renderScreen();
    drawRows(10);
    click(canvas, xOf(view, other.freqHz) + 1, 300 + 4);
    await act(async () => {});
    expect(requestVfo).toHaveBeenCalledWith(other.id);
    expect(tune).not.toHaveBeenCalled();
  });

  it('Shift+click adds a VFO at the snapped frequency of the row', async () => {
    onTwoMetresZoomed();
    const addVfo = vi.spyOn(sdrService, 'addVfo');
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { canvas } = renderScreen();
    const before = { ...sdrService.view };
    drawRows(20);
    act(() => sdrService.setViewCenter(before.centerHz - 200_000));
    drawRows(5);
    click(canvas, 250, 300 + 12, { shiftKey: true });
    await act(async () => {});
    expect(addVfo).toHaveBeenCalledTimes(1);
    expect(addVfo.mock.calls[0][0]).toBe(snapped(freqIn(before, 250)));
    expect(addVfo.mock.calls[0][1]).toBe(sdrService.getActiveVfo().mode);
    expect(tune).not.toHaveBeenCalled();
  });

  it('a mouse drag tunes as on the spectrum, and a pen does what the mouse does', async () => {
    onTwoMetresZoomed();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const setViewCenter = vi.spyOn(sdrService, 'setViewCenter');
    const { canvas, row } = renderScreen();
    drawRows(20);
    const view = { ...sdrService.view };
    fireEvent.pointerDown(canvas, mouse(100, 310));
    for (const x of [140, 200]) {
      clock += 100;
      fireEvent.pointerMove(row, mouse(x, 310));
    }
    fireEvent.pointerUp(row, mouse(200, 310));
    await act(async () => {});
    expect(tune).toHaveBeenCalledTimes(2);
    expect(tune.mock.calls.at(-1)).toEqual([sdrService.getActiveVfo().id, snapped(freqIn(view, 200))]);
    expect(setViewCenter).not.toHaveBeenCalled();

    tune.mockClear();
    click(canvas, 700, 305, { pointerType: 'pen' });
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, snapped(freqIn(view, 700))]]);
  });

  it('the time axis and the colour scale beside the canvas take no click', async () => {
    onTwoMetresZoomed();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { row } = renderScreen();
    drawRows(10);
    click(row, -20, 305);
    click(row, 1020, 305);
    await act(async () => {});
    expect(tune).not.toHaveBeenCalled();
  });

  it('a right-click on an old row opens the actions at that row\'s frequency', () => {
    onTwoMetresZoomed();
    const { canvas } = renderScreen();
    const before = { ...sdrService.view };
    drawRows(20);
    act(() => sdrService.setViewCenter(before.centerHz + 200_000));
    drawRows(5);
    clock += 10_000; // no touch about
    expect(fireEvent.contextMenu(canvas, { button: 2, clientX: 500, clientY: 300 + 15 })).toBe(false);
    const menu = screen.getByTestId('sdr-spectrum-actions');
    const mhz = (snapped(freqIn(before, 500)) / 1e6).toFixed(3);
    expect(menu.textContent).toContain(mhz);
  });

  it('the hover readout names the row\'s frequency, UTC time and age, and is aria-hidden', () => {
    const frames = manualFrames();
    onTwoMetresZoomed();
    const { canvas, row } = renderScreen();
    drawRows(40);
    const view = { ...sdrService.view };
    // Row 10 was drawn 10 rows (400 ms) before the last; 14 s later:
    const drawnAt = wall - 400;
    wall += 14_000;
    fireEvent.pointerMove(row, mouse(625, 300 + 10));
    frames.flush();
    const readout = screen.getByTestId('sdr-waterfall-hover');
    expect(readout).toHaveAttribute('aria-hidden', 'true');
    const text = readout.textContent;
    expect(text).toContain(`${(freqIn(view, 625) / 1e6).toFixed(4)} MHz`);
    expect(text).toContain(`${new Date(drawnAt).toISOString().slice(11, 19)} UTC`);
    expect(text).toContain('14 s ago');
    fireEvent.pointerLeave(row, mouse(625, 310));
    expect(screen.queryByTestId('sdr-waterfall-hover')).toBeNull();
    // A touch has no hover.
    fireEvent.pointerMove(row, { pointerType: 'touch', pointerId: 2, clientX: 625, clientY: 310 });
    frames.flush();
    expect(screen.queryByTestId('sdr-waterfall-hover')).toBeNull();
    expect(canvas).toBeInTheDocument();
  });

  it('the pointer is a crosshair over both rows', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const rule = name => css.slice(css.indexOf(`.${name} {`), css.indexOf('}', css.indexOf(`.${name} {`)));
    expect(rule('overlay')).toMatch(/cursor: crosshair;/);
    expect(rule('waterCanvas')).toMatch(/cursor: crosshair;/);
  });
});

// The waterfall shows where each VFO is tuned, a line
// through its whole height at the VFO's frequency in the live view (the
// spectrum's passband marker carried down), in the VFO's own colour; the
// active VFO's line stands out. Lines are drawing only: aria-hidden, and a
// click on one still reaches the waterfall (it tunes).
describe('the VFO lines on the waterfall', () => {
  const saved = saveState();
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    vi.restoreAllMocks();
  });
  const line = id => document.querySelector(`[data-testid="sdr-waterfall-vfo-${id}"]`);
  const leftPct = (view, hz) => ((hz - (view.centerHz - view.widthHz / 2)) / view.widthHz) * 100;

  it('draws one line per VFO in view at its frequency, in its colour, the active one marked', () => {
    onTwoMetresZoomed();
    const view = { ...sdrService.view };
    const active = sdrService.activeVfoId;
    const otherId = sdrService.addVfo(view.centerHz + 100_000, 'nfm');
    sdrService.activeVfoId = active;
    const { row } = renderScreen();
    const a = sdrService.vfos.find(v => v.id === active);
    const lineA = line(active);
    const lineB = line(otherId);
    expect(lineA).not.toBeNull();
    expect(lineB).not.toBeNull();
    // Inside the waterfall row, not the spectrum's overlay.
    expect(row.contains(lineA)).toBe(true);
    expect(screen.getByTestId('sdr-spectrum-overlay').contains(lineA)).toBe(false);
    expect(parseFloat(lineA.style.left)).toBeCloseTo(leftPct(view, a.freqHz), 3);
    expect(parseFloat(lineB.style.left)).toBeCloseTo(leftPct(view, view.centerHz + 100_000), 3);
    expect(lineA.style.getPropertyValue('--vfo-color')).toBe(`var(${VFO_COLOURS['ABCDEF'.indexOf(active)]})`);
    expect(lineA.style.getPropertyValue('--vfo-color')).not.toBe(lineB.style.getPropertyValue('--vfo-color'));
    expect(lineA).toHaveAttribute('data-active', 'true');
    expect(lineB).not.toHaveAttribute('data-active');
    expect(lineA.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('follows a tune and the active VFO, and leaves out a VFO outside the view', () => {
    onTwoMetresZoomed();
    const view = { ...sdrService.view };
    const active = sdrService.activeVfoId;
    const otherId = sdrService.addVfo(view.centerHz + 100_000, 'nfm');
    sdrService.activeVfoId = active;
    renderScreen();
    act(() => sdrService.setActiveVfo(otherId));
    expect(line(otherId)).toHaveAttribute('data-active', 'true');
    expect(line(active)).not.toHaveAttribute('data-active');
    // Out of the view (past its high edge, still inside the capture or not):
    // no line.
    act(() => {
      sdrService.vfos.find(v => v.id === otherId).freqHz = view.centerHz + view.widthHz;
      sdrService.emitVfos();
    });
    expect(line(otherId)).toBeNull();
    expect(line(active)).not.toBeNull();
  });

  it('spans the whole waterfall and takes no pointer', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const rule = name => css.slice(css.indexOf(`.${name} {`), css.indexOf('}', css.indexOf(`.${name} {`)));
    expect(rule('waterLines')).toMatch(/inset: 0;/);
    expect(rule('waterLines')).toMatch(/pointer-events: none;/);
    expect(rule('waterVfo')).toMatch(/top: 0;/);
    expect(rule('waterVfo')).toMatch(/bottom: 0;/);
    expect(rule('waterVfo')).toMatch(/background: var\(--vfo-color\);/);
    // The active line is wider than the others.
    expect(css).toMatch(/\.waterVfo\[data-active\] \{[^}]*width: 2px;/);
  });

  it('a click on a line still tunes through the waterfall', async () => {
    onTwoMetresZoomed();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    renderScreen();
    drawRows(10);
    const view = { ...sdrService.view };
    const target = line(sdrService.activeVfoId);
    // The line is drawing on top of the canvas: its pointer events (none in
    // CSS) bubble to the row, which maps the press.
    click(target, 700, 300 + 4);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, snapped(freqIn(view, 700))]]);
  });
});

describe('the clock ruler on the waterfall', () => {
  const saved = saveState();
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    vi.restoreAllMocks();
  });

  it('labels the drawn rows with their UTC clock time, none at the very top edge, and follows the clock', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    try {
      onTwoMetresZoomed();
      renderScreen();
      drawRows(200);
      act(() => vi.advanceTimersByTime(1000));
      const axis = screen.getByTestId('sdr-time-axis');
      expect(axis).toHaveAttribute('aria-hidden', 'true');
      const ticks = [...axis.querySelectorAll('[data-time-tick]')];
      expect(ticks.length).toBeGreaterThan(0);
      for (const tick of ticks) {
        expect(tick.textContent).toMatch(/^\d\d:\d\d:\d\d$/);
        expect(parseFloat(tick.style.top)).toBeGreaterThanOrEqual(8);
      }
      // Each label is the time of the row it sits on.
      const first = ticks[0];
      const y = parseFloat(first.style.top);
      expect(first.textContent).toBe(new Date(wall - y * 40).toISOString().slice(11, 19));
      expect(screen.queryByText('Now')).toBeNull();
      expect(screen.queryByText(/s ago$/)).toBeNull();
      // Two seconds of rows later the same place shows a later time.
      const was = first.textContent;
      drawRows(50);
      act(() => vi.advanceTimersByTime(1000));
      expect(axis.querySelector('[data-time-tick]').textContent).not.toBe(was);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders only when a label changes: an idle second commits nothing', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    try {
      onTwoMetresZoomed();
      const refs = { spec: createRef(), water: createRef(), stack: createRef() };
      let commits = 0;
      renderWithDevice(
        <Profiler id="screen" onRender={() => { commits += 1; }}>
          <SpectrumScreen specCanvasRef={refs.spec} waterCanvasRef={refs.water} stackRef={refs.stack} frozen={false} viewInfo="" />
        </Profiler>,
        { wrapper: SdrProvider },
      );
      drawRows(200);
      act(() => vi.advanceTimersByTime(1000));
      act(() => vi.advanceTimersByTime(1000)); // React may commit once more before its bailout applies
      const before = commits;
      // No new rows: the labels stay, and nothing commits for five seconds.
      act(() => vi.advanceTimersByTime(5000));
      expect(commits).toBe(before);
      // The control: new rows change the labels, and the ruler commits.
      drawRows(50);
      act(() => vi.advanceTimersByTime(1000));
      expect(commits).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('labels no row that was never drawn', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    try {
      onTwoMetresZoomed();
      renderScreen();
      act(() => vi.advanceTimersByTime(2000));
      expect(screen.getByTestId('sdr-time-axis').querySelectorAll('[data-time-tick]')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the full-screen tuning header and the levels', () => {
  const saved = saveState();
  const savedStatus = sdrService.status;
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    sdrService.status = savedStatus;
    delete document.fullscreenElement;
  });

  it('reads the 10 Hz levels only in full screen: outside it a level tick renders nothing of the card', () => {
    onTwoMetresZoomed();
    sdrService.status = SDR_STATUS.RUNNING;
    const { container } = renderWithDevice(<SdrSpectrum />, { wrapper: SdrProvider });
    const id = sdrService.getActiveVfo().id;
    const tick = dbfs => act(() => eventBus.emit('sdrLevels', { [id]: { dbfs, open: dbfs > -80, floor: -100, stereo: false, outside: false } }));
    tick(-60);
    const before = levelReads.n;
    for (let i = 0; i < 10; i++) tick(-60 - i);
    expect(levelReads.n).toBe(before);
    // The control: in full screen the header follows the level.
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => container.querySelector('[data-sdr-spectrum]') });
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
    const bar = () => screen.getByTestId('sdr-fullscreen-header').querySelector('[data-fullscreen-level]').style.width;
    const inside = levelReads.n;
    const was = bar();
    for (let i = 0; i < 10; i++) tick(-30 - 5 * i);
    expect(levelReads.n).toBeGreaterThanOrEqual(inside + 10);
    expect(bar()).not.toBe(was);
  });
});

// --- Follow-up fixes and the marks on the waterfall --

/** requestAnimationFrame by hand: `flush()` runs the frames asked so far. */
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
    pending: () => queue.size,
  };
}

describe('fixes on the waterfall', () => {
  const saved = saveState();
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    vi.restoreAllMocks();
  });

  it('Shift+click on an old row outside the capture adds the VFO, then asks for it (free tuning)', async () => {
    onTwoMetresZoomed();
    sdrService.getActiveVfo().tuningMode = 'free';
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const requestVfo = vi.spyOn(sdrService, 'requestVfo').mockImplementation(() => {});
    const { canvas } = renderScreen();
    const before = { ...sdrService.view };
    drawRows(20);
    // The capture has moved on since those rows: today the old frequency is outside it.
    vi.spyOn(sdrService, 'isVfoInCapture').mockImplementation(id => sdrService.vfos.find(v => v.id === id)?.freqHz > 146_000_000);
    click(canvas, 250, 300 + 12, { shiftKey: true });
    await act(async () => {});
    const added = sdrService.vfos.at(-1);
    expect(added.freqHz).toBe(snapped(freqIn(before, 250)));
    expect(requestVfo).toHaveBeenCalledWith(added.id);
    expect(tune).not.toHaveBeenCalled();
  });

  it('a drag that ends on an old row outside the capture asks for the VFO once (free tuning)', async () => {
    onTwoMetresZoomed();
    sdrService.getActiveVfo().tuningMode = 'free';
    vi.spyOn(sdrService, 'tune').mockImplementation(async (id, hz) => { sdrService.vfos.find(v => v.id === id).freqHz = hz; });
    const requestVfo = vi.spyOn(sdrService, 'requestVfo').mockImplementation(() => {});
    vi.spyOn(sdrService, 'isVfoInCapture').mockReturnValue(false);
    const { canvas, row } = renderScreen();
    drawRows(20);
    fireEvent.pointerDown(canvas, mouse(100, 310));
    for (const x of [140, 200]) {
      clock += 100;
      fireEvent.pointerMove(row, mouse(x, 310));
    }
    fireEvent.pointerUp(row, mouse(200, 310));
    await act(async () => {});
    expect(requestVfo).toHaveBeenCalledTimes(1);
    expect(requestVfo).toHaveBeenCalledWith(sdrService.getActiveVfo().id);
  });

  it('the hover readout renders on its own, once a frame, and keeps its age current while the pointer stands still', () => {
    const frames = manualFrames();
    onTwoMetresZoomed();
    const refs = { spec: createRef(), water: createRef(), stack: createRef() };
    let commits = 0;
    renderWithDevice(
      <Profiler id="screen" onRender={(id, phase, actual, base, start, commit) => { if (phase === 'update') commits += 1; void commit; }}>
        <SpectrumScreen specCanvasRef={refs.spec} waterCanvasRef={refs.water} stackRef={refs.stack} frozen={false} viewInfo="" />
      </Profiler>,
      { wrapper: SdrProvider },
    );
    vi.spyOn(refs.water.current, 'getBoundingClientRect').mockReturnValue(WATER);
    const row = screen.getByTestId('sdr-waterfall-row');
    drawRows(40);
    frames.flush();
    const start = commits;
    // Ten moves before a frame: one readout.
    for (let i = 0; i < 10; i++) fireEvent.pointerMove(row, mouse(600 + i, 300 + 10));
    expect(frames.pending()).toBeGreaterThan(0);
    frames.flush();
    const readout = screen.getByTestId('sdr-waterfall-hover');
    expect(readout.textContent).toContain(`${(freqIn(sdrService.view, 609) / 1e6).toFixed(4)} MHz`);
    const ago = readout.textContent.match(/(\d+) s ago/)[1];
    // The pointer stands still; three seconds pass: the age follows.
    wall += 3000;
    frames.flush();
    expect(readout.textContent).toContain(`${Number(ago) + 3} s ago`);
    // The readout is its own component: the moves did not render the screen.
    // (The Profiler wraps the screen; its own child's updates still count,
    // so the bound is the readout's few commits, not one per move.)
    expect(commits - start).toBeLessThanOrEqual(3);
  });

  it('a short waterfall the ruler cannot tick still shows one time, at mid-height', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    try {
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(60);
      onTwoMetresZoomed();
      renderScreen();
      drawRows(80);
      act(() => vi.advanceTimersByTime(1000));
      const ticks = [...screen.getByTestId('sdr-time-axis').querySelectorAll('[data-time-tick]')];
      expect(ticks).toHaveLength(1);
      expect(parseFloat(ticks[0].style.top)).toBe(30);
      expect(ticks[0].textContent).toBe(new Date(wall - 30 * 40).toISOString().slice(11, 19));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('marks on the waterfall', () => {
  const saved = saveState();
  let marks;
  beforeEach(async () => {
    marks = await import('../waterfallMarks');
    marks.resetWaterfallMarksForTests();
  });
  afterEach(() => {
    marks.resetWaterfallMarksForTests();
    restoreState(JSON.parse(JSON.stringify(saved)));
    vi.restoreAllMocks();
  });

  // A burst that started on the row drawn `rowsAgo` rows before the last, at freqHz, 1.8 s long.
  function burstOn(rowsAgo, freqHz) {
    const startMs = wall - rowsAgo * 40;
    act(() => marks.addWaterfallMarks([{ source: 'burst', freqHz, widthHz: 12_500, peakDb: -60, startMs, endMs: startMs + 1800 }]));
    return startMs;
  }

  it('hovering near a mark names it; a click within 8 px tunes the active VFO to it', async () => {
    const frames = manualFrames();
    onTwoMetresZoomed();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { canvas, row } = renderScreen();
    drawRows(60);
    const view = { ...sdrService.view };
    const freqHz = 145_625_000;
    const startMs = burstOn(20, freqHz);
    const x = xOf(view, freqHz);
    fireEvent.pointerMove(row, mouse(x + 5, 300 + 20 + 3));
    frames.flush();
    expect(screen.getByTestId('sdr-waterfall-hover').textContent)
      .toContain(`Burst · 145.625 MHz · ${new Date(startMs).toISOString().slice(11, 19)} UTC · 1.8 s`);
    click(canvas, x + 5, 300 + 20 + 3);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, snapped(freqHz)]]);
    // 12 px off: an ordinary click, at the pointer's own frequency.
    tune.mockClear();
    click(canvas, x + 12, 300 + 20);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, snapped(freqIn(view, x + 12))]]);
  });

  it('draws a burst as a ring at its row and frequency, and only the marks on the canvas', () => {
    onTwoMetresZoomed();
    const arcs = [];
    const recording = () => {
      const target = {
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        measureText: () => ({ width: 0 }),
        arc: (x, y, r) => arcs.push({ x, y, r }),
      };
      return new Proxy(target, {
        get: (obj, key) => (key in obj ? obj[key] : () => {}),
        set: (obj, key, value) => { obj[key] = value; return true; },
      });
    };
    HTMLCanvasElement.prototype.getContext.mockImplementation(recording);
    renderScreen();
    drawRows(60);
    const view = { ...sdrService.view };
    burstOn(20, 145_625_000);
    // Long gone: drawn 1000 rows ago, off the 200 px canvas.
    act(() => marks.addWaterfallMarks([{ source: 'burst', freqHz: 145_700_000, widthHz: 12_500, peakDb: -60, startMs: wall - 1000 * 40, endMs: null }]));
    arcs.length = 0;
    drawRows(1);
    // One more row: the mark is 21 rows down now.
    expect(arcs).toHaveLength(1);
    expect(arcs[0].x).toBeCloseTo(xOf(view, 145_625_000), 0);
    expect(arcs[0].y).toBe(21);
  });
});

describe('marks the waterfall has no row for yet', () => {
  const saved = saveState();
  afterEach(async () => {
    (await import('../waterfallMarks')).resetWaterfallMarksForTests();
    restoreState(JSON.parse(JSON.stringify(saved)));
    vi.restoreAllMocks();
  });

  it('a mark newer than the newest row (a still waterfall: frozen, a hopping sweep) is not drawn on an old row', async () => {
    const marks = await import('../waterfallMarks');
    marks.resetWaterfallMarksForTests();
    onTwoMetresZoomed();
    const arcs = [];
    HTMLCanvasElement.prototype.getContext.mockImplementation(() => {
      const target = {
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        arc: (x, y) => arcs.push({ x, y }),
      };
      return new Proxy(target, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
    });
    renderScreen();
    drawRows(30);
    // The rows stop; 3 s later a burst starts: no row shows that time.
    wall += 3000;
    arcs.length = 0;
    act(() => marks.addWaterfallMarks([{ source: 'burst', freqHz: 145_625_000, widthHz: 12_500, peakDb: -60, startMs: wall, endMs: null }]));
    expect(arcs).toHaveLength(0);
    // Rows come again: it goes on the first row drawn after it (y 2 of the
    // three new ones), never the last row before the pause (y 3).
    drawRows(3);
    expect(arcs.length).toBeGreaterThan(0);
    expect(arcs.at(-1).y).toBe(2);
  });
});
