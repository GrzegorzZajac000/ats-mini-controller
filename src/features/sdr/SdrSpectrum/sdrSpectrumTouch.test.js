/* Contract: touch on the spectrum and the waterfall. Touch pointers
 * go to the recogniser: a tap tunes the active VFO (at the lift), a drag
 * pans and never tunes, two fingers pinch the view (clamped as the wheel
 * is) or move the dB window, a long press hands the frequency to
 * onLongPress. The mouse keeps its own map (a drag tunes). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRef } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { VIEW_MIN_WIDTH_HZ } from '@/sdr/tuning';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSpectrum from './SdrSpectrum';
import SpectrumScreen from './SpectrumScreen';

const RECT = { left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200, x: 0, y: 0 };

function saveState() {
  return {
    settings: JSON.parse(JSON.stringify(sdrService.settings)),
    view: { ...sdrService.view },
    markers: sdrService.markers.map(m => ({ ...m })),
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    armed: sdrService.armed,
    captureCenterHz: sdrService.captureCenterHz,
    measuredDbRange: sdrService.measuredDbRange,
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
  sdrService.measuredDbRange = saved.measuredDbRange;
}

// The capture on 2 m, the view filling it (VFO A at 145.5 MHz on screen).
function onTwoMetres() {
  sdrService.captureCenterHz = 145_500_000;
  sdrService.resetView();
}

function renderScreen(props = {}) {
  const refs = { spec: createRef(), water: createRef(), stack: createRef() };
  const result = renderWithDevice(
    <SpectrumScreen
      specCanvasRef={refs.spec}
      waterCanvasRef={refs.water}
      stackRef={refs.stack}
      frozen={false}
      viewInfo=""
      {...props}
    />,
    { wrapper: SdrProvider },
  );
  const overlay = screen.getByTestId('sdr-spectrum-overlay');
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(RECT);
  return { ...result, overlay, waterfall: screen.getByTestId('sdr-waterfall-row') };
}

/** The frequency under x on the 1000 px overlay, snapped like a click. */
function freqAt(x) {
  const { centerHz, widthHz } = sdrService.view;
  const raw = centerHz - widthHz / 2 + (x / RECT.width) * widthHz;
  const vfo = sdrService.getActiveVfo();
  return vfo.stepSnap ? Math.round(raw / vfo.stepHz) * vfo.stepHz : Math.round(raw);
}

/** The x of a frequency on the 1000 px overlay. */
function xAt(freqHz) {
  const { centerHz, widthHz } = sdrService.view;
  return ((freqHz - (centerHz - widthHz / 2)) / widthHz) * RECT.width;
}

const touch = (pointerId, clientX, clientY = 100) => ({ pointerType: 'touch', pointerId, button: 0, clientX, clientY });

function tap(el, x, y = 100) {
  fireEvent.pointerDown(el, touch(1, x, y));
  fireEvent.pointerUp(el, touch(1, x, y));
}

/** requestAnimationFrame held until flush() (pans land once per frame). */
function holdFrames() {
  const frames = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  return () => act(() => frames.splice(0).forEach(cb => cb(0)));
}

describe('SdrSpectrum touch', () => {
  const saved = saveState();
  afterEach(() => restoreState(JSON.parse(JSON.stringify(saved))));

  it('jsdom hands pointerType through fireEvent', () => {
    const { overlay } = renderScreen();
    const seen = vi.fn();
    overlay.addEventListener('pointerdown', event => seen(event.pointerType));
    fireEvent.pointerDown(overlay, touch(1, 10));
    expect(seen).toHaveBeenCalledWith('touch');
  });

  it('a touch tap tunes VFO A to the snapped frequency under it, at the lift', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderScreen();
    const id = sdrService.getActiveVfo().id;
    const target = freqAt(750);
    fireEvent.pointerDown(overlay, touch(1, 750));
    expect(tune).not.toHaveBeenCalled();
    fireEvent.pointerUp(overlay, touch(1, 752));
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[id, target]]);
  });

  it('a tap on another VFO\'s passband makes it active (as a click does); elsewhere, or on the active one\'s, it tunes the active VFO', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const requestVfo = vi.spyOn(sdrService, 'requestVfo');
    const a = sdrService.getActiveVfo();
    // B 400 kHz above A: its 12.5 kHz passband is 5 px wide on this 1000 px
    // overlay, so it is hit across 24 px (2.5.8), 12 px either side.
    const b = sdrService.addVfo(a.freqHz + 400_000, 'nfm');
    act(() => sdrService.setActiveVfo(a.id));
    const { overlay } = renderScreen();
    // On A's own passband: A retunes there.
    tap(overlay, xAt(a.freqHz) + 2);
    // Elsewhere: A tunes.
    tap(overlay, 100);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[a.id, freqAt(xAt(a.freqHz) + 2)], [a.id, freqAt(100)]]);
    expect(requestVfo).not.toHaveBeenCalled();
    // 11 px off B's centre: B becomes active, nothing tunes.
    tap(overlay, xAt(sdrService.vfos.find(v => v.id === b).freqHz) + 11);
    await act(async () => {});
    expect(requestVfo.mock.calls).toEqual([[b]]);
    expect(sdrService.getActiveVfo().id).toBe(b);
    expect(tune).toHaveBeenCalledTimes(2);
    // 14 px off: outside the 24 px reach, so the active VFO (B now) tunes.
    tap(overlay, xAt(a.freqHz) + 14);
    await act(async () => {});
    expect(tune.mock.calls.at(-1)).toEqual([b, freqAt(xAt(a.freqHz) + 14)]);
  });

  it('a primary touch starts afresh: a finger whose lift was lost does not turn the next tap into a pinch', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderScreen();
    fireEvent.pointerDown(overlay, { ...touch(1, 200), isPrimary: true }); // never lifted
    fireEvent.pointerDown(overlay, { ...touch(2, 600), isPrimary: true });
    fireEvent.pointerUp(overlay, { ...touch(2, 600), isPrimary: true });
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, freqAt(600)]]);
  });

  it('a tap on the waterfall row tunes too', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { waterfall } = renderScreen();
    const target = freqAt(250);
    tap(waterfall, 250, 300);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, target]]);
  });

  it('a tap the stick refuses toasts politely and rejects nothing', async () => {
    onTwoMetres();
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    const { overlay, control } = renderScreen();
    tap(overlay, 600);
    await act(async () => {});
    expect(control.toast.showToast).toHaveBeenCalledWith(
      expect.stringMatching(/^Could not tune VFO/), 'warning', 6000, null, { live: 'polite' });
  });

  it('a touch drag of 100 px pans the view once per frame and tunes nothing', () => {
    const flush = holdFrames();
    sdrService.zoomSpectrum('in');
    const tune = vi.spyOn(sdrService, 'tune');
    const setViewCenter = vi.spyOn(sdrService, 'setViewCenter');
    const { overlay } = renderScreen();
    const { centerHz, widthHz } = sdrService.view;
    fireEvent.pointerDown(overlay, touch(1, 500));
    for (const x of [520, 560, 600]) fireEvent.pointerMove(overlay, touch(1, x));
    expect(setViewCenter).not.toHaveBeenCalled(); // not before the frame
    flush();
    expect(setViewCenter).toHaveBeenCalledTimes(1);
    // Dragged 100 px right on a 1000 px track: lower frequencies come in.
    expect(sdrService.view.centerHz).toBeCloseTo(centerHz - widthHz / 10, 0);
    fireEvent.pointerUp(overlay, touch(1, 600));
    flush();
    expect(tune).not.toHaveBeenCalled();
  });

  it('a capture the canvas loses to its row ends nothing; the row losing its own ends the gesture', () => {
    const flush = holdFrames();
    sdrService.zoomSpectrum('in');
    const { waterfall } = renderScreen();
    const canvas = waterfall.querySelector('canvas');
    const { centerHz, widthHz } = sdrService.view;
    // The touch is captured by the canvas it landed on, until the row
    // takes the capture over: the canvas's loss bubbles to the row.
    fireEvent.pointerDown(canvas, touch(1, 500, 300));
    fireEvent.lostPointerCapture(canvas, touch(1, 500, 300));
    fireEvent.pointerMove(canvas, touch(1, 600, 300));
    flush();
    expect(sdrService.view.centerHz).toBeCloseTo(centerHz - widthHz / 10, 0);
    fireEvent.lostPointerCapture(waterfall, touch(1, 600, 300));
    fireEvent.pointerMove(waterfall, touch(1, 700, 300));
    flush();
    expect(sdrService.view.centerHz).toBeCloseTo(centerHz - widthHz / 10, 0);
  });

  it('a mouse drag still tunes (the mouse path)', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    let clock = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const setViewCenter = vi.spyOn(sdrService, 'setViewCenter');
    const { overlay } = renderScreen();
    fireEvent.pointerDown(overlay, { pointerType: 'mouse', button: 0, pointerId: 1, clientX: 100 });
    for (const x of [140, 200]) {
      clock += 100;
      fireEvent.pointerMove(overlay, { pointerType: 'mouse', pointerId: 1, clientX: x });
    }
    fireEvent.pointerUp(overlay, { pointerType: 'mouse', pointerId: 1, clientX: 200 });
    await act(async () => {});
    expect(tune).toHaveBeenCalledTimes(2);
    expect(tune.mock.calls.at(-1)).toEqual([sdrService.getActiveVfo().id, freqAt(200)]);
    expect(setViewCenter).not.toHaveBeenCalled();
  });

  it('a pinch apart halves the view width around the fingers, and stops at the narrowest view', () => {
    const flush = holdFrames();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune');
    const { overlay } = renderScreen();
    const { centerHz, widthHz } = sdrService.view;
    fireEvent.pointerDown(overlay, touch(1, 400));
    fireEvent.pointerDown(overlay, touch(2, 600));
    fireEvent.pointerMove(overlay, touch(1, 300));
    fireEvent.pointerMove(overlay, touch(2, 700));
    flush();
    expect(sdrService.view.widthHz).toBeCloseTo(widthHz / 2, 0);
    expect(sdrService.view.centerHz).toBeCloseTo(centerHz, 0);
    fireEvent.pointerUp(overlay, touch(1, 300));
    fireEvent.pointerUp(overlay, touch(2, 700));
    // From 2 px apart to the full width: far past the narrowest view.
    fireEvent.pointerDown(overlay, touch(3, 499));
    fireEvent.pointerDown(overlay, touch(4, 501));
    fireEvent.pointerMove(overlay, touch(3, 0));
    fireEvent.pointerMove(overlay, touch(4, 1000));
    flush();
    expect(sdrService.view.widthHz).toBe(VIEW_MIN_WIDTH_HZ);
    // And back out: never wider than the capture.
    fireEvent.pointerUp(overlay, touch(3, 0));
    fireEvent.pointerUp(overlay, touch(4, 1000));
    fireEvent.pointerDown(overlay, touch(5, 0));
    fireEvent.pointerDown(overlay, touch(6, 1000));
    fireEvent.pointerMove(overlay, touch(5, 499));
    fireEvent.pointerMove(overlay, touch(6, 501));
    flush();
    expect(sdrService.view.widthHz).toBe(sdrService.captureWidthHz());
    expect(tune).not.toHaveBeenCalled();
  });

  it('a pinch frame lands as one view change (one sdrSettings)', () => {
    const flush = holdFrames();
    onTwoMetres();
    const { overlay } = renderScreen();
    const { widthHz } = sdrService.view;
    fireEvent.pointerDown(overlay, touch(1, 400));
    fireEvent.pointerDown(overlay, touch(2, 600));
    fireEvent.pointerMove(overlay, touch(1, 350));
    fireEvent.pointerMove(overlay, touch(2, 650));
    let emits = 0;
    const onSettings = () => { emits += 1; };
    eventBus.on('sdrSettings', onSettings);
    flush();
    eventBus.off('sdrSettings', onSettings);
    expect(sdrService.view.widthHz).toBeCloseTo(widthHz * (200 / 300), 0);
    expect(emits).toBe(1);
  });

  it('two fingers moving down together switch to Manual and move both dB edges with them, once per frame', () => {
    const flush = holdFrames();
    // Manual's stored pair differs from what Auto shows: the shift starts
    // from the screen, so nothing jumps to -20 / -60 first.
    sdrService.setDbMode('manual');
    sdrService.setDbBottom(-60);
    sdrService.setDbTop(-20);
    sdrService.setDbMode('auto');
    sdrService.measuredDbRange = { top: -40, bottom: -112 };
    const setDbTop = vi.spyOn(sdrService, 'setDbTop');
    const { overlay } = renderScreen();
    fireEvent.pointerDown(overlay, touch(1, 400, 100));
    fireEvent.pointerDown(overlay, touch(2, 600, 100));
    fireEvent.pointerMove(overlay, touch(1, 400, 150));
    fireEvent.pointerMove(overlay, touch(2, 600, 150));
    expect(sdrService.snapshotSettings().dbMode).toBe('auto'); // not before the frame
    flush();
    expect(setDbTop).toHaveBeenCalledTimes(1);
    // 50 px of a 200 px row showing 72 dB: the trace follows, 18 dB up,
    // from the range on screen (Auto's), not Manual's stored one.
    let s = sdrService.snapshotSettings();
    expect(s.dbMode).toBe('manual');
    expect([s.dbTop, s.dbBottom]).toEqual([-22, -94]);
    fireEvent.pointerMove(overlay, touch(1, 400, 125));
    fireEvent.pointerMove(overlay, touch(2, 600, 125));
    flush();
    s = sdrService.snapshotSettings();
    expect([s.dbTop, s.dbBottom]).toEqual([-31, -103]);
    expect(s.dbTop - s.dbBottom).toBe(72);
  });

  it('a dB shift stops at the rails without squeezing the window', () => {
    const flush = holdFrames();
    sdrService.setDbMode('manual');
    sdrService.setDbTop(10);
    sdrService.setDbBottom(-62);
    const { overlay } = renderScreen();
    fireEvent.pointerDown(overlay, touch(1, 400, 20));
    fireEvent.pointerDown(overlay, touch(2, 600, 20));
    fireEvent.pointerMove(overlay, touch(1, 400, 190));
    fireEvent.pointerMove(overlay, touch(2, 600, 190));
    flush();
    let s = sdrService.snapshotSettings();
    expect([s.dbTop, s.dbBottom]).toEqual([20, -52]);
    // Down to the floor: the window keeps its 72 dB there too.
    for (const y of [20, -200, -400]) {
      fireEvent.pointerMove(overlay, touch(1, 400, y));
      fireEvent.pointerMove(overlay, touch(2, 600, y));
    }
    flush();
    s = sdrService.snapshotSettings();
    expect([s.dbTop, s.dbBottom]).toEqual([-88, -160]);
  });

  it('a long press hands the snapped frequency to onLongPress, once, and tunes nothing', () => {
    vi.useFakeTimers();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune');
    const onLongPress = vi.fn();
    const { overlay } = renderScreen({ onLongPress });
    const target = freqAt(250);
    fireEvent.pointerDown(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(499));
    expect(onLongPress).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onLongPress.mock.calls).toEqual([[{ freqHz: target, clientX: 250, clientY: 80 }]]);
    // The actions menu opens at it (sdrSpectrumActions.test.js has the rest).
    expect(screen.getByTestId('sdr-spectrum-actions')).toBeInTheDocument();
    fireEvent.pointerUp(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(1000));
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(tune).not.toHaveBeenCalled();
  });

  it('a long press on the waterfall row works too, and a press that moved is none', () => {
    vi.useFakeTimers();
    onTwoMetres();
    const onLongPress = vi.fn();
    const { waterfall } = renderScreen({ onLongPress });
    fireEvent.pointerDown(waterfall, touch(1, 100, 300));
    fireEvent.pointerMove(waterfall, touch(1, 130, 300));
    act(() => vi.advanceTimersByTime(800));
    fireEvent.pointerUp(waterfall, touch(1, 130, 300));
    expect(onLongPress).not.toHaveBeenCalled();
    fireEvent.pointerDown(waterfall, touch(2, 100, 300));
    act(() => vi.advanceTimersByTime(600));
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onLongPress.mock.calls[0][0].freqHz).toBe(freqAt(100));
  });

  it('the long-press timer goes with the screen', () => {
    vi.useFakeTimers();
    const onLongPress = vi.fn();
    const { overlay, unmount } = renderScreen({ onLongPress });
    fireEvent.pointerDown(overlay, touch(1, 250));
    unmount();
    act(() => vi.advanceTimersByTime(1000));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('a cancelled touch does nothing (2.5.2), nor does a press held past the tap', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    let clock = 5_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const { overlay } = renderScreen();
    fireEvent.pointerDown(overlay, touch(1, 300));
    fireEvent.pointerCancel(overlay, touch(1, 300));
    fireEvent.pointerUp(overlay, touch(1, 300));
    fireEvent.pointerDown(overlay, touch(2, 300));
    clock += 400;
    fireEvent.pointerUp(overlay, touch(2, 300));
    await act(async () => {});
    expect(tune).not.toHaveBeenCalled();
  });

  it('times a touch by its event stamp, not by when a busy page handled it', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    vi.spyOn(performance, 'now').mockReturnValue(10_000);
    const { overlay } = renderScreen();
    const stamped = (type, timeStamp) => {
      const event = new PointerEvent(type, { ...touch(1, 300), bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: timeStamp });
      act(() => overlay.dispatchEvent(event));
    };
    // Both samples handled at 10 000 ms, but the finger was down 400 ms:
    // no tap. A stamp off performance.now()'s clock (jsdom's) is not used.
    stamped('pointerdown', 9_000);
    stamped('pointerup', 9_400);
    await act(async () => {});
    expect(tune).not.toHaveBeenCalled();
    stamped('pointerdown', 9_500);
    stamped('pointerup', 9_600);
    await act(async () => {});
    expect(tune).toHaveBeenCalledTimes(1);
  });

  it('a touch tap places an armed marker instead of tuning', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    act(() => sdrService.setArmed('marker'));
    const { overlay } = renderScreen();
    const { centerHz, widthHz } = sdrService.view;
    tap(overlay, 500);
    await act(async () => {});
    expect(tune).not.toHaveBeenCalled();
    expect(sdrService.markers.map(m => [m.type, Math.round(m.freqHz)])).toEqual([['marker', Math.round(centerHz - widthHz / 2 + widthHz / 2)]]);
  });

  it('a touch shows no hover readout (it has no hover)', () => {
    const { overlay } = renderScreen();
    fireEvent.pointerMove(overlay, { pointerType: 'mouse', clientX: 300 });
    expect(screen.getByText('— dBFS')).toBeInTheDocument();
    fireEvent.pointerLeave(overlay, { pointerType: 'mouse' });
    expect(screen.queryByText('— dBFS')).toBeNull();
    fireEvent.pointerDown(overlay, touch(1, 300));
    fireEvent.pointerMove(overlay, touch(1, 305));
    expect(screen.queryByText('— dBFS')).toBeNull();
  });

  it('keeps the browser\'s context menu of a touch long press from opening; a mouse right-click opens the actions instead', () => {
    const { overlay, waterfall } = renderScreen();
    fireEvent.pointerDown(overlay, touch(1, 300));
    expect(fireEvent.contextMenu(overlay)).toBe(false);
    fireEvent.pointerUp(overlay, touch(1, 300));
    fireEvent.pointerDown(waterfall, touch(2, 300, 300));
    expect(fireEvent.contextMenu(waterfall)).toBe(false);
    fireEvent.pointerUp(waterfall, touch(2, 300, 300));
    // The touch's own contextmenu is no right-click: no menu from it.
    expect(screen.queryByTestId('sdr-spectrum-actions')).toBeNull();
    // A mouse right-click, no touch about: prevented, and ours opens.
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 10_000);
    expect(fireEvent.contextMenu(overlay, { button: 2, clientX: 300, clientY: 50 })).toBe(false);
    expect(screen.getByTestId('sdr-spectrum-actions')).toBeInTheDocument();
  });

  it('the wheel over the waterfall row still tunes', () => {
    renderSpectrum();
    const row = screen.getByTestId('sdr-waterfall-row');
    const { freqHz, stepHz } = sdrService.getActiveVfo();
    expect(fireEvent.wheel(row, { deltaY: -100 })).toBe(false);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz + stepHz);
  });

  it('both rows take no browser touch action: the page never scrolls or zooms from the spectrum', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const rule = name => css.slice(css.indexOf(`.${name} {`), css.indexOf('}', css.indexOf(`.${name} {`)));
    expect(rule('specRow')).toMatch(/touch-action: none;/);
    expect(rule('waterRow')).toMatch(/touch-action: none;/);
  });

  it('describes the touch gestures on the spectrum group only for a coarse pointer', () => {
    const { unmount } = renderScreen();
    const group = screen.getByRole('group', { name: 'Spectrum display' });
    expect(group).not.toHaveAccessibleDescription(/Touch:/);
    unmount();
    setMedia({ '(pointer: coarse)': true });
    renderScreen();
    expect(screen.getByRole('group', { name: 'Spectrum display' })).toHaveAccessibleDescription(
      /Left and right arrows tune by the step.*Touch: tap tunes, drag pans, pinch zooms, two fingers up or down move the level range, a long press opens the actions\./,
    );
  });
});

function renderSpectrum() {
  return renderWithDevice(<SdrSpectrum />, { wrapper: SdrProvider });
}
