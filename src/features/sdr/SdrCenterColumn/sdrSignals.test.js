/* Contract: "Signals in view" is a grid (one tab stop, arrows between rows,
 * Enter tunes, B saves a bookmark) that holds still while the user is in it
 * or has paused it (WCAG 2.2.2), and never leaves focus on <body>. */
import { act, fireEvent, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { segmentAt } from '@/sdr/bandplan';
import SdrShortcuts from '../SdrShortcuts/SdrShortcuts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrCenterColumn from './SdrCenterColumn';
import { resetSignalsStoreForTests, setSignalsPaused, useSignalsCount, useSignalsInView } from './useSignalsInView';
import { SCAN_IDLE } from '../useScan';

const SAMPLE_RATE = 2048000;
const CENTER = 101100000;
const FFT = 256;
const binHz = (bin, fft = FFT) => CENTER - SAMPLE_RATE / 2 + bin * (SAMPLE_RATE / fft);

function frame(peakBins, fft = FFT) {
  const db = new Float32Array(fft).fill(-110);
  for (const bin of peakBins) {
    db[bin - 1] = -62;
    db[bin] = -58;
    db[bin + 1] = -63;
  }
  return { db, sampleRate: SAMPLE_RATE, centerHz: CENTER, fftSize: fft };
}

function feed(peakBins, fft = FFT) {
  eventBus.emit('sdrSpectrum', frame(peakBins, fft));
  act(() => { vi.advanceTimersByTime(500); });
}

function rows() {
  return screen.queryAllByRole('row').filter(row => row.hasAttribute('data-signal-hz'));
}

function renderGrid() {
  const view = renderWithDevice(<><SdrCenterColumn /><SdrShortcuts /></>, { wrapper: SdrProvider });
  fireEvent.click(screen.getByRole('tab', { name: /^Signals in view/ }));
  return view;
}

describe('Signals in view grid', () => {
  const saved = {
    status: sdrService.status,
    view: { ...sdrService.view },
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sdrService.view = { centerHz: CENTER, widthHz: SAMPLE_RATE };
  });
  afterEach(() => {
    resetSignalsStoreForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
    sdrService.status = saved.status;
    sdrService.view = { ...saved.view };
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
  });

  it('is a labelled grid with the five column headers and a row per peak', () => {
    renderGrid();
    feed([40, 120]);
    const grid = screen.getByRole('grid', { name: 'Signals in view' });
    expect(grid).toHaveAccessibleDescription(/Every signal the spectrum shows/);
    expect(within(grid).getAllByRole('columnheader').map(h => h.textContent))
      .toEqual(['Frequency', 'Level', 'Width', 'Bookmark', 'Band']);
    expect(rows()).toHaveLength(2);
    expect(rows().map(r => r.getAttribute('aria-rowindex'))).toEqual(['2', '3']);
    expect(rows()[0]).toHaveAttribute('data-signal-hz', String(Math.round(binHz(40))));
    // One tab stop: only the current row is in the tab order.
    expect(rows().map(r => r.tabIndex)).toEqual([0, -1]);
  });

  it('moves between rows with the arrows, Home and End', () => {
    renderGrid();
    feed([40, 120, 200]);
    act(() => rows()[0].focus());
    fireEvent.keyDown(rows()[0], { key: 'ArrowDown' });
    expect(rows()[1]).toHaveFocus();
    expect(rows().map(r => r.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(rows()[1], { key: 'End' });
    expect(rows()[2]).toHaveFocus();
    fireEvent.keyDown(rows()[2], { key: 'ArrowUp' });
    expect(rows()[1]).toHaveFocus();
    fireEvent.keyDown(rows()[1], { key: 'Home' });
    expect(rows()[0]).toHaveFocus();
  });

  it('Enter and a click tune the active VFO to the row', () => {
    renderGrid();
    feed([40, 120]);
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue();
    act(() => rows()[0].focus());
    fireEvent.keyDown(rows()[0], { key: 'ArrowDown' });
    fireEvent.keyDown(rows()[1], { key: 'Enter' });
    expect(tune).toHaveBeenLastCalledWith(sdrService.activeVfoId, Math.round(binHz(120)));
    fireEvent.click(rows()[0]);
    expect(tune).toHaveBeenLastCalledWith(sdrService.activeVfoId, Math.round(binHz(40)));
  });

  it('a refused tune toasts instead of rejecting', async () => {
    const { control } = renderGrid();
    feed([40]);
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    fireEvent.keyDown(rows()[0], { key: 'Enter' });
    await act(async () => {});
    expect(control.toast.showToast).toHaveBeenCalledWith(
      expect.stringMatching(/^Could not tune VFO/), 'warning', 6000, null, { live: 'polite' },
    );
  });

  it('B on a row adds one bookmark there, and the global B adds none', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    const { control } = renderGrid();
    feed([40, 120]);
    const add = vi.spyOn(sdrService, 'addBookmark').mockImplementation(entry => ({ id: 'bm-x', ...entry }));
    act(() => rows()[0].focus());
    fireEvent.keyDown(rows()[0], { key: 'b' });
    expect(add).toHaveBeenCalledTimes(1);
    const mhz = (binHz(40) / 1e6).toFixed(3);
    expect(add).toHaveBeenCalledWith(expect.objectContaining({
      freqHz: Math.round(binHz(40)),
      mode: sdrService.getActiveVfo().mode,
      bandwidthHz: null,
      name: expect.stringContaining(mhz),
    }));
    expect(control.toast.showToast).toHaveBeenCalledWith(
      expect.stringContaining('Bookmark saved:'), expect.any(String), expect.any(Number), null, { live: 'polite' },
    );
    // A held B does not repeat.
    fireEvent.keyDown(rows()[0], { key: 'b', repeat: true });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('shows the matching bookmark and the VFO in the Bookmark cell, and marks the tuned row', () => {
    const vfo = sdrService.getActiveVfo();
    vfo.freqHz = Math.round(binHz(40));
    sdrService.bookmarks = [{ id: 'bm-1', freqHz: Math.round(binHz(40)), mode: 'nfm', name: 'Repeater' }];
    renderGrid();
    feed([40, 120]);
    const [first, second] = rows();
    expect(first).toHaveAttribute('data-tuned');
    expect(within(first).getAllByRole('gridcell')[3]).toHaveTextContent(`Repeater (VFO ${vfo.id})`);
    expect(second).not.toHaveAttribute('data-tuned');
    expect(within(second).getAllByRole('gridcell')[3]).toHaveTextContent('—');
  });

  it('says VFO X alone when there is no bookmark', () => {
    const vfo = sdrService.getActiveVfo();
    vfo.freqHz = Math.round(binHz(120));
    renderGrid();
    feed([40, 120]);
    expect(within(rows()[1]).getAllByRole('gridcell')[3]).toHaveTextContent(`VFO ${vfo.id}`);
  });

  it('holds the rows while focus is in the grid and catches up after blur', () => {
    renderGrid();
    feed([40, 120]);
    act(() => rows()[0].focus());
    expect(screen.getByText('Updates pause while you are in the list.')).toBeInTheDocument();
    feed([40, 120, 200]);
    expect(rows()).toHaveLength(2);
    act(() => document.body.focus());
    act(() => { screen.getByRole('button', { name: 'Pause updates' }).focus(); });
    act(() => { vi.advanceTimersByTime(500); });
    expect(rows()).toHaveLength(3);
    expect(screen.queryByText('Updates pause while you are in the list.')).toBeNull();
  });

  it('"Pause updates" holds the rows without focus in the grid', () => {
    renderGrid();
    feed([40, 120]);
    const pause = screen.getByRole('button', { name: 'Pause updates' });
    expect(pause).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pause);
    expect(pause).toHaveAttribute('aria-pressed', 'true');
    feed([40]);
    expect(rows()).toHaveLength(2);
    fireEvent.click(pause);
    act(() => { vi.advanceTimersByTime(500); });
    expect(rows()).toHaveLength(1);
  });

  it('hands focus to the nearest row when the focused signal is gone', () => {
    renderGrid();
    feed([40, 120, 150]);
    act(() => rows()[1].focus());
    // The window loses focus: blur fires, document.activeElement stays in the grid.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    fireEvent.blur(rows()[1], { relatedTarget: null });
    feed([40, 150]);
    expect(rows()).toHaveLength(2);
    expect(rows()[1]).toHaveFocus();
  });

  it('with no rows left focus goes to the grid, never <body>', () => {
    renderGrid();
    feed([120]);
    act(() => rows()[0].focus());
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    fireEvent.blur(rows()[0], { relatedTarget: null });
    feed([]);
    expect(rows()).toHaveLength(0);
    expect(screen.getByText('No signals above the noise in view.')).toBeInTheDocument();
    expect(screen.getByRole('grid')).toHaveFocus();
  });

  it('ignores a frame from a hopping scan', () => {
    renderGrid();
    feed([40, 120]);
    eventBus.emit('sdrSpectrum', { ...frame([30]), hopping: true });
    act(() => { vi.advanceTimersByTime(500); });
    expect(rows()).toHaveLength(2);
  });

  it('shows the Width and the Band of a row', () => {
    renderGrid();
    feed([40, 120]);
    const cells = within(rows()[1]).getAllByRole('gridcell');
    expect(cells[2]).toHaveTextContent(/^\d+\.\d kHz$/);
    expect(cells[4]).toHaveTextContent(segmentAt(sdrService.settings.region, Math.round(binHz(120)))?.label ?? '—');
  });

  it('matches a bookmark within max(step/2, width/2): 5 kHz off on a 12.5 kHz step does, 7 kHz does not', () => {
    const vfo = sdrService.getActiveVfo();
    vfo.stepHz = 12500;
    vfo.freqHz = 99000000;
    const at = Math.round(binHz(4000, 8192));
    sdrService.bookmarks = [{ id: 'bm-near', freqHz: at + 5000, mode: 'nfm', name: 'Near' }];
    renderGrid();
    feed([4000], 8192);
    expect(within(rows()[0]).getAllByRole('gridcell')[3]).toHaveTextContent('Near');
    act(() => { sdrService.bookmarks = [{ id: 'bm-far', freqHz: at + 7000, mode: 'nfm', name: 'Far' }]; eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
    // step/2 is 6.25 kHz: 7 kHz is out.
    expect(within(rows()[0]).getAllByRole('gridcell')[3]).toHaveTextContent('—');
  });

  it('marks as tuned only the row the ACTIVE VFO sits on; another VFO there is named, not tuned', () => {
    const [a] = sdrService.vfos;
    const other = { ...JSON.parse(JSON.stringify(a)), id: 'B', freqHz: Math.round(binHz(40)) };
    a.freqHz = Math.round(binHz(120));
    sdrService.vfos = [a, other];
    sdrService.activeVfoId = a.id;
    renderGrid();
    feed([40, 120]);
    expect(rows()[0]).not.toHaveAttribute('data-tuned');
    expect(within(rows()[0]).getAllByRole('gridcell')[3]).toHaveTextContent('VFO B');
    expect(rows()[1]).toHaveAttribute('data-tuned');
  });

  it('Shift+B saves the row too, and Space tunes it without muting the VFO', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    renderGrid();
    feed([40, 120]);
    const add = vi.spyOn(sdrService, 'addBookmark').mockImplementation(entry => ({ id: 'x', ...entry }));
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue();
    const mute = vi.spyOn(sdrService, 'setVfoMuted');
    act(() => rows()[1].focus());
    fireEvent.keyDown(rows()[1], { key: 'B', shiftKey: true });
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ freqHz: Math.round(binHz(120)) }));
    fireEvent.keyDown(rows()[1], { key: ' ' });
    expect(tune).toHaveBeenCalledWith(sdrService.activeVfoId, Math.round(binHz(120)));
    expect(mute).not.toHaveBeenCalled();
  });

  it('says so, once, when the bookmark could not be saved', () => {
    const { control } = renderGrid();
    feed([40]);
    vi.spyOn(sdrService, 'addBookmark').mockReturnValue(null);
    fireEvent.keyDown(rows()[0], { key: 'b' });
    fireEvent.keyDown(rows()[0], { key: 'b' });
    const saves = control.toast.showToast.mock.calls.filter(([m]) => m === 'Could not save the bookmark.');
    expect(saves).toHaveLength(1);
    expect(saves[0]).toEqual(['Could not save the bookmark.', 'warning', 6000, null, { live: 'polite' }]);
  });

  it('the arrows stop at the ends (no wrap)', () => {
    renderGrid();
    feed([40, 120]);
    act(() => rows()[1].focus());
    fireEvent.keyDown(rows()[1], { key: 'ArrowDown' });
    expect(rows()[1]).toHaveFocus();
    act(() => rows()[0].focus());
    fireEvent.keyDown(rows()[0], { key: 'ArrowUp' });
    expect(rows()[0]).toHaveFocus();
  });

  it('counts its rows honestly, also when empty', () => {
    renderGrid();
    feed([40, 120]);
    expect(screen.getByRole('grid')).toHaveAttribute('aria-rowcount', '3');
    feed([]);
    expect(screen.getByRole('grid')).toHaveAttribute('aria-rowcount', '2');
  });

  it('says the updates are paused while the toggle is pressed, below the grid', () => {
    renderGrid();
    feed([40, 120]);
    const pause = screen.getByRole('button', { name: 'Pause updates' });
    expect(pause).not.toHaveAttribute('aria-describedby');
    fireEvent.click(pause);
    const note = screen.getByText('Updates paused.');
    expect(note.compareDocumentPosition(screen.getByRole('grid')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('the paused-while-focused note never sits above the grid (it must not move under the pointer)', () => {
    renderGrid();
    feed([40, 120]);
    act(() => rows()[0].focus());
    const note = screen.getByText('Updates pause while you are in the list.');
    expect(note.compareDocumentPosition(screen.getByRole('grid')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('a focus on the grid itself (after a rescue) does not keep the list paused', () => {
    renderGrid();
    feed([40]);
    act(() => screen.getByRole('grid').focus());
    expect(screen.queryByText('Updates pause while you are in the list.')).toBeNull();
    feed([40, 120]);
    expect(rows()).toHaveLength(2);
  });

  it('one NFM transmission is one row, two stations 25 kHz apart are two', () => {
    renderGrid();
    const fft = 8192;
    const rbw = SAMPLE_RATE / fft;
    const db = new Float32Array(fft).fill(-110);
    const centre = 3000;
    const j = [0.2601, 0.3391, 0.4861, 0.3091, 0.1320, 0.0430];
    const line = (c, n, sign) => {
      const bin = c + Math.round((sign * n * 1000) / rbw);
      db[bin] = Math.max(db[bin], -30 + 20 * Math.log10(j[n]));
    };
    j.forEach((_, n) => { line(centre, n, 1); line(centre, n, -1); });
    db[centre + Math.round(25000 / rbw)] = -40;
    eventBus.emit('sdrSpectrum', { db, sampleRate: SAMPLE_RATE, centerHz: CENTER, fftSize: fft });
    act(() => { vi.advanceTimersByTime(500); });
    expect(rows()).toHaveLength(2);
    const width = Number(within(rows()[0]).getAllByRole('gridcell')[2].textContent.replace(/[^\d.]/g, ''));
    expect(width).toBeGreaterThanOrEqual(6);
  });

  it('follows the active VFO mode: AM stations on a 5 kHz grid are four rows', () => {
    sdrService.getActiveVfo().mode = 'am';
    renderGrid();
    const fft = 32768;
    const rbw = SAMPLE_RATE / fft;
    const db = new Float32Array(fft).fill(-110);
    for (let k = 0; k < 4; k++) {
      const bin = 12000 + Math.round((k * 5000) / rbw);
      db[bin - 1] = -62;
      db[bin] = -58;
      db[bin + 1] = -63;
    }
    eventBus.emit('sdrSpectrum', { db, sampleRate: SAMPLE_RATE, centerHz: CENTER, fftSize: fft });
    act(() => { vi.advanceTimersByTime(500); });
    expect(rows()).toHaveLength(4);
  });

  it('keeps a transmitter row frequency and key when its strongest line alternates', () => {
    renderGrid();
    const fft = 8192;
    const rbw = SAMPLE_RATE / fft;
    const j = [0.2601, 0.3391, 0.4861, 0.3091, 0.1320, 0.0430];
    const centre = 3000;
    const lines = boost => {
      const db = new Float32Array(fft).fill(-110);
      j.forEach((v, n) => {
        for (const sign of n === 0 ? [1] : [-1, 1]) {
          const bin = centre + Math.round((sign * n * 1000) / rbw);
          db[bin] = Math.max(db[bin], -30 + 20 * Math.log10(v) + (n === 2 && sign === boost ? 0.3 : 0));
        }
      });
      return db;
    };
    const emit = db => {
      eventBus.emit('sdrSpectrum', { db, sampleRate: SAMPLE_RATE, centerHz: CENTER, fftSize: fft });
      act(() => { vi.advanceTimersByTime(500); });
    };
    emit(lines(1));
    expect(rows()).toHaveLength(1);
    const first = { hz: Number(rows()[0].getAttribute('data-signal-hz')), key: rows()[0].getAttribute('data-key') };
    emit(lines(-1));
    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute('data-key')).toBe(first.key);
    expect(Math.abs(first.hz - binHz(centre, fft))).toBeLessThan(200);
    expect(Math.abs(Number(rows()[0].getAttribute('data-signal-hz')) - binHz(centre, fft))).toBeLessThan(200);
  });

  it('sets the scroll padding from the measured header height', () => {
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() { return this.tagName === 'THEAD' ? 52 : 0; },
    });
    try {
      renderGrid();
      feed([40]);
      expect(screen.getByRole('grid').parentElement.style.getPropertyValue('--signals-head')).toBe('52px');
    } finally {
      if (desc) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', desc);
      else delete HTMLElement.prototype.offsetHeight;
    }
  });

  it('the Band cell uses the translated label from SdrBandPlan', async () => {
    sdrService.settings.region = 'region1';
    renderGrid();
    // 101.388 MHz is outside the tables: the dash. A frame over 2 m gives a label.
    const fft = 8192;
    const db = new Float32Array(fft).fill(-110);
    const bin = Math.round(((145500000 - 145500000) / SAMPLE_RATE + 0.5) * fft);
    db[bin - 1] = -62; db[bin] = -58; db[bin + 1] = -63;
    sdrService.view = { centerHz: 145500000, widthHz: SAMPLE_RATE };
    eventBus.emit('sdrSpectrum', { db, sampleRate: SAMPLE_RATE, centerHz: 145500000, fftSize: fft });
    act(() => { vi.advanceTimersByTime(500); });
    expect(within(rows()[0]).getAllByRole('gridcell')[4]).toHaveTextContent('FM simplex');
  });

  it('regroups when the active VFO mode changes between ticks, without a resubscribe', () => {
    renderGrid();
    const fft = 32768;
    const rbw = SAMPLE_RATE / fft;
    const db = new Float32Array(fft).fill(-110);
    for (const bin of [12000, 12000 + Math.round(3000 / rbw)]) {
      db[bin - 1] = -62; db[bin] = -58; db[bin + 1] = -63;
    }
    eventBus.emit('sdrSpectrum', { db, sampleRate: SAMPLE_RATE, centerHz: CENTER, fftSize: fft });
    sdrService.getActiveVfo().mode = 'nfm';
    act(() => { vi.advanceTimersByTime(500); });
    expect(rows()).toHaveLength(1);
    sdrService.getActiveVfo().mode = 'am';
    act(() => { vi.advanceTimersByTime(500); });
    expect(rows()).toHaveLength(2);
  });

  it('says the list shows the last frame while a hopping scan sweeps', () => {
    const before = sdrService.scan;
    try {
      renderGrid();
      expect(screen.queryByText(/this list shows the last frame/)).toBeNull();
      sdrService.scan = Object.freeze({ ...SCAN_IDLE, state: 'sweeping', hops: true, fromHz: 144e6, toHz: 148e6, stepHz: 12500 });
      act(() => { eventBus.emit('sdrScan'); });
      expect(screen.getByText('The spectrum pauses while the scanner sweeps; this list shows the last frame.')).toBeInTheDocument();
    } finally {
      sdrService.scan = before;
    }
  });

  it('keeps the last rows through a hopping sweep (no frames for longer than the stale limit)', () => {
    const before = sdrService.scan;
    try {
      renderGrid();
      feed([40, 120]);
      expect(rows()).toHaveLength(2);
      sdrService.scan = Object.freeze({ ...SCAN_IDLE, state: 'sweeping', hops: true, fromHz: 144e6, toHz: 148e6, stepHz: 12500 });
      act(() => { eventBus.emit('sdrScan'); });
      act(() => { vi.advanceTimersByTime(10000); });
      expect(rows()).toHaveLength(2);
      // The sweep ends: with no frames the rows go after the stale limit as before.
      sdrService.scan = before;
      act(() => { eventBus.emit('sdrScan'); });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(rows()).toHaveLength(0);
    } finally {
      sdrService.scan = before;
    }
  });

  it('a pause left set by an unmounted grid does not freeze the next one', () => {
    const first = renderHook(() => useSignalsCount());
    setSignalsPaused(true);
    first.unmount();
    const second = renderHook(() => useSignalsCount());
    eventBus.emit('sdrSpectrum', frame([40, 120]));
    act(() => { vi.advanceTimersByTime(1500); });
    expect(second.result.current).toBe(2);
  });

  describe('useSignalsCount (the Output tab count)', () => {
    afterEach(() => setSignalsPaused(false));

    // A frame every 500 ms for `ms` of timer time, so the rows stay fresh.
    const stream = (peaks, ms) => {
      for (let t = 0; t < ms; t += 500) {
        eventBus.emit('sdrSpectrum', frame(peaks));
        act(() => { vi.advanceTimersByTime(500); });
      }
    };

    it('re-renders only when the count changes, and the name changes at most once a minute', () => {
      let renders = 0;
      const { result } = renderHook(() => { renders++; return useSignalsCount(); });
      stream([40, 120], 2000); // the first read, 1.5 s in
      expect(result.current).toBe(2);
      // React renders once more after a state change before its bailout applies.
      stream([40, 120], 60000);
      const before = renders;
      stream([40, 120], 60000);
      expect(result.current).toBe(2);
      expect(renders).toBe(before);
      // A third signal appears: the name does not follow it for a minute.
      stream([40, 120, 200], 30000);
      expect(result.current).toBe(2);
      stream([40, 120, 200], 30000);
      expect(result.current).toBe(3);
    });

    it('stays put while the grid is paused', () => {
      const { result } = renderHook(() => useSignalsCount());
      stream([40], 2000);
      expect(result.current).toBe(1);
      setSignalsPaused(true);
      stream([40, 120, 200], 130000);
      expect(result.current).toBe(1);
      setSignalsPaused(false);
      stream([40, 120, 200], 60000);
      expect(result.current).toBe(3);
    });

    it('does not move while the SignalsList pause is pressed', () => {
      renderGrid();
      stream([40, 120], 2000);
      expect(screen.getByRole('tab', { name: /Signals in view/ })).toHaveAccessibleName('Signals in view 2');
      fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
      stream([40, 120, 200], 70000);
      expect(screen.getByRole('tab', { name: /Signals in view/ })).toHaveAccessibleName('Signals in view 2');
    });

    it('follows a loss at once: no minute of a stale number over an empty list', () => {
      const { result } = renderHook(() => useSignalsCount());
      stream([40, 120], 2000);
      expect(result.current).toBe(2);
      // Frames stop (the stick is lost): the rows age out after 3 s and the count with them.
      act(() => { vi.advanceTimersByTime(4000); });
      expect(result.current).toBe(0);
    });

    it('a reconnect brings the count back on the first read after rows return', () => {
      const { result } = renderHook(() => useSignalsCount());
      stream([40, 120], 2000);
      act(() => { vi.advanceTimersByTime(4000); });
      expect(result.current).toBe(0);
      // Reconnected: a status event, then frames; no minute to wait.
      act(() => { eventBus.emit('sdrStatus', { status: 'running' }); });
      stream([40, 120, 200], 2000);
      expect(result.current).toBe(3);
    });

    it('reads at once when the bar mounts after a status change (mounted while lost, then back)', () => {
      const { result } = renderHook(() => useSignalsCount());
      expect(result.current).toBe(0);
      act(() => { eventBus.emit('sdrStatus', { status: 'running' }); });
      stream([40], 2000);
      expect(result.current).toBe(1);
    });

    it('shares one computation with the grid hook and clears when frames stop', () => {
      const spy = vi.spyOn(sdrService, 'getActiveVfo');
      const grid = renderHook(() => useSignalsInView());
      const count = renderHook(() => useSignalsCount());
      for (let i = 0; i < 20; i++) {
        eventBus.emit('sdrSpectrum', frame([40, 120]));
        act(() => { vi.advanceTimersByTime(500); });
      }
      expect(grid.result.current).toHaveLength(2);
      expect(count.result.current).toBe(2); // the first read, 1.5 s in
      // One computation per 500 ms tick, not one per hook.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(21);
      // The stream stops: after a few seconds both read nothing.
      act(() => { vi.advanceTimersByTime(5000); });
      expect(grid.result.current).toHaveLength(0);
      // The count follows at its next minute.
      act(() => { vi.advanceTimersByTime(60000); });
      expect(count.result.current).toBe(0);
    });
  });
});
