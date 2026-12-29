/* Contract: the spectrum's actions menu. A mouse right-click, a
 * touch long press, the ContextMenu key or Shift+F10 on the focused
 * spectrum group opens a disclosure-style list (not an ARIA menu) titled
 * with the frequency, focus on its first item. Each item acts through the
 * service and closes with focus back on the spectrum group; an unavailable
 * item stays focusable and says why; Escape, an outside press and focus
 * leaving close it. A press on the spectrum that closes the menu does only
 * that. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { MAX_VFOS } from '@/sdr/SdrService';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSpectrum from './SdrSpectrum';
import { placeActions } from './SpectrumActions';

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

// The capture on 2 m, the view filling it: 144.3–146.7 MHz across the
// 1000 px overlay, VFO A at 145.5 MHz in the middle.
function onTwoMetres() {
  // The geometry is a 2.4 MS/s capture (the default is 1.8).
  sdrService.settings.sampleRate = 2_400_000;
  sdrService.captureCenterHz = 145_500_000;
  sdrService.resetView();
}

// Inside a <main tabindex="-1"> like the app's: a mousedown that is not
// prevented on non-focusable content focuses it.
function renderSpectrum() {
  const result = renderWithDevice(<main id="main-content" tabIndex={-1}><SdrSpectrum /></main>, { wrapper: SdrProvider });
  const overlay = screen.getByTestId('sdr-spectrum-overlay');
  vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue(RECT);
  return { ...result, overlay, group: screen.getByRole('group', { name: 'Spectrum display' }) };
}

/** The frequency under x on the 1000 px overlay, snapped like a click. */
function freqAt(x) {
  const { centerHz, widthHz } = sdrService.view;
  const raw = centerHz - widthHz / 2 + (x / RECT.width) * widthHz;
  const vfo = sdrService.getActiveVfo();
  return vfo.stepSnap ? Math.round(raw / vfo.stepHz) * vfo.stepHz : Math.round(raw);
}

const menu = () => screen.queryByTestId('sdr-spectrum-actions');
const rightClick = (el, x, y = 80) => fireEvent.contextMenu(el, { button: 2, clientX: x, clientY: y });
const touch = (pointerId, clientX, clientY = 100) => ({ pointerType: 'touch', pointerId, button: 0, clientX, clientY, isPrimary: true });

describe('the spectrum actions menu', () => {
  const saved = saveState();
  afterEach(() => restoreState(JSON.parse(JSON.stringify(saved))));

  it('a right-click opens it titled with the snapped frequency there, focus on "Tune here"', () => {
    onTwoMetres();
    const { overlay } = renderSpectrum();
    expect(menu()).toBeNull();
    // Prevented: the browser's own menu does not open over ours.
    expect(rightClick(overlay, 250)).toBe(false);
    expect(freqAt(250)).toBe(144_900_000);
    const list = screen.getByRole('group', { name: '144.900 MHz' });
    expect(list).toBe(menu());
    expect(screen.getByText('144.900 MHz')).toBeVisible();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tune here' }));
    // The board's items, in order, every one a plain button (not role=menuitem).
    expect([...list.querySelectorAll('button')].map(b => b.textContent)).toEqual([
      'Tune here',
      'Add a VFO here',
      'Bookmark 144.900 MHz',
      'Add a marker here',
      // The decoders have landed.
      'Decode here',
    ]);
    expect(list.querySelector('[role="menu"], [role="menuitem"]')).toBeNull();
  });

  it('"Tune here" tunes the active VFO there, closes, puts focus back on the spectrum and says where it ended', async () => {
    vi.useFakeTimers();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune');
    const { overlay, group } = renderSpectrum();
    const id = sdrService.getActiveVfo().id;
    rightClick(overlay, 250);
    fireEvent.click(screen.getByRole('button', { name: 'Tune here' }));
    expect(tune.mock.calls).toEqual([[id, 144_900_000]]);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(group);
    act(() => vi.advanceTimersByTime(400));
    expect(screen.getByTestId('sdr-spectrum-announcer')).toHaveTextContent('144.900 MHz');
  });

  it('"Add a VFO here" adds one there in the active VFO\'s mode and closes with focus on the spectrum', () => {
    onTwoMetres();
    const addVfo = vi.spyOn(sdrService, 'addVfo');
    const { overlay, group } = renderSpectrum();
    const { mode } = sdrService.getActiveVfo();
    rightClick(overlay, 750);
    fireEvent.click(screen.getByRole('button', { name: 'Add a VFO here' }));
    expect(addVfo.mock.calls).toEqual([[freqAt(750), mode]]);
    expect(sdrService.vfos).toHaveLength(2);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqAt(750));
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(group);
  });

  it('"Bookmark …" saves it like B (name, mode) and says so in a polite toast; a refusal says that', () => {
    onTwoMetres();
    const added = [];
    const addBookmark = vi.spyOn(sdrService, 'addBookmark').mockImplementation(input => {
      added.push(input);
      return added.length === 1 ? { id: 'bm-test', kind: 'frequency', ...input } : null;
    });
    const { overlay, group, control } = renderSpectrum();
    const { mode } = sdrService.getActiveVfo();
    const name = `144.900 ${VFO_MODE_LABELS[mode]}`;
    rightClick(overlay, 250);
    fireEvent.click(screen.getByRole('button', { name: 'Bookmark 144.900 MHz' }));
    expect(addBookmark).toHaveBeenCalledTimes(1);
    expect(added[0]).toEqual({ freqHz: 144_900_000, mode, name });
    expect(control.toast.showToast).toHaveBeenCalledWith(`Bookmark saved: ${name}`, 'info', 6000, null, { live: 'polite' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(group);

    rightClick(overlay, 250);
    fireEvent.click(screen.getByRole('button', { name: 'Bookmark 144.900 MHz' }));
    expect(control.toast.showToast).toHaveBeenLastCalledWith('Could not save the bookmark.', 'warning', 6000, null, { live: 'polite' });
  });

  it('"Add a marker here" places a frequency marker there and closes with focus on the spectrum', () => {
    onTwoMetres();
    const addMarker = vi.spyOn(sdrService, 'addMarker');
    const { overlay, group } = renderSpectrum();
    rightClick(overlay, 250);
    fireEvent.click(screen.getByRole('button', { name: 'Add a marker here' }));
    expect(addMarker.mock.calls).toEqual([[{ type: 'marker', freqHz: 144_900_000 }]]);
    expect(sdrService.markers.map(m => [m.type, m.freqHz])).toEqual([['marker', 144_900_000]]);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(group);
  });

  it('has "Decode here" now the decoders have landed (hidden until then), never pending', () => {
    onTwoMetres();
    const { overlay } = renderSpectrum();
    rightClick(overlay, 250);
    expect(screen.getByRole('button', { name: 'Decode here' })).toBeInTheDocument();
    expect(menu()).not.toHaveTextContent('Arrives later in this delivery');
  });

  it('at six VFOs "Add a VFO here" stays focusable and says why; a press adds nothing', () => {
    onTwoMetres();
    while (sdrService.vfos.length < MAX_VFOS) sdrService.addVfo(145_000_000 + sdrService.vfos.length * 25_000, 'nfm');
    const addVfo = vi.spyOn(sdrService, 'addVfo');
    const { overlay } = renderSpectrum();
    rightClick(overlay, 250);
    const add = screen.getByRole('button', { name: 'Add a VFO here' });
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(add).toHaveAccessibleDescription('Six VFOs is the most');
    expect(screen.getByText('Six VFOs is the most', { selector: '[aria-hidden="true"]' })).toBeVisible();
    fireEvent.click(add);
    expect(addVfo).not.toHaveBeenCalled();
    expect(sdrService.vfos).toHaveLength(MAX_VFOS);
    expect(menu()).not.toBeNull();
  });

  it('Escape closes it with focus on the spectrum and leaves an armed marker armed (the Escape was the menu\'s)', () => {
    onTwoMetres();
    sdrService.setArmed('marker');
    const { overlay, group } = renderSpectrum();
    rightClick(overlay, 250);
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(group);
    expect(sdrService.armed).toBe('marker');
  });

  it('a press outside closes it; left on <body>, focus goes back to the spectrum once the press settles', async () => {
    onTwoMetres();
    const { overlay, group } = renderSpectrum();
    rightClick(overlay, 250);
    expect(menu()).not.toBeNull();
    // A press inside does not close it.
    fireEvent.pointerDown(screen.getByText('144.900 MHz'));
    expect(menu()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(menu()).toBeNull();
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(document.activeElement).toBe(group);
  });

  it('a press on the spectrum that closes it neither tunes nor starts a gesture; the next one tunes', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay, group } = renderSpectrum();
    rightClick(overlay, 250);
    expect(fireEvent.pointerDown(overlay, { button: 0, clientX: 600, pointerId: 1, pointerType: 'mouse' })).toBe(false);
    fireEvent.pointerUp(overlay, { button: 0, clientX: 600, pointerId: 1, pointerType: 'mouse' });
    // A touch tap that closes it does not tune either.
    rightClick(overlay, 250);
    fireEvent.pointerDown(overlay, touch(7, 600));
    fireEvent.pointerUp(overlay, touch(7, 600));
    await act(async () => {});
    expect(tune).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(group);
    fireEvent.pointerDown(overlay, { button: 0, clientX: 600, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(overlay, { button: 0, clientX: 600, pointerId: 1, pointerType: 'mouse' });
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, freqAt(600)]]);
  });

  it('focus leaving it (Tab past its end) closes it and stays where it went', async () => {
    onTwoMetres();
    const { overlay, user } = renderSpectrum();
    rightClick(overlay, 250);
    act(() => screen.getByRole('button', { name: 'Decode here' }).focus());
    await user.tab();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('slider', { name: 'Spectrum top' }));
  });

  it('a status change (a loss, a stop) closes it, and the focus it held goes back to the spectrum, never <body>', () => {
    onTwoMetres();
    const { overlay, group } = renderSpectrum();
    rightClick(overlay, 250);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tune here' }));
    // The lost banner, mounting in the same commit, finds focus in the
    // spectrum section and takes it to Reconnect (SdrLostBanner).
    act(() => { eventBus.emit('sdrStatus', { status: 'error', error: { code: 'lost' }, deviceInfo: null }); });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(group);
  });

  it('the ContextMenu key and Shift+F10 on the focused spectrum open it at the active VFO\'s frequency', () => {
    onTwoMetres();
    const { group } = renderSpectrum();
    act(() => group.focus());
    expect(fireEvent.keyDown(group, { key: 'F10' })).toBe(true);
    expect(menu()).toBeNull();
    expect(fireEvent.keyDown(group, { key: 'ContextMenu' })).toBe(false);
    expect(screen.getByRole('group', { name: '145.500 MHz' })).toBe(menu());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tune here' }));
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(document.activeElement).toBe(group);
    expect(fireEvent.keyDown(group, { key: 'F10', shiftKey: true })).toBe(false);
    expect(screen.getByRole('group', { name: '145.500 MHz' })).toBe(menu());
  });

  it('a touch long press opens it at the press (onLongPress), and lifting the finger leaves it open', () => {
    vi.useFakeTimers();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune');
    const { overlay } = renderSpectrum();
    fireEvent.pointerDown(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByRole('group', { name: '144.900 MHz' })).toBe(menu());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tune here' }));
    fireEvent.pointerUp(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(1000));
    expect(menu()).not.toBeNull();
    expect(tune).not.toHaveBeenCalled();
    // No test hook left on the overlay (the one-frame data-long-press-hz).
    expect(overlay).not.toHaveAttribute('data-long-press-hz');
  });

  // What Chromium sends at a touch's lift: at the finger, detail 1.
  const atFinger = (x = 250, y = 80) => ({ button: 0, detail: 1, clientX: x, clientY: y });

  it('the lift of the long press that opened it presses nothing: Chromium\'s mouse events at the finger are swallowed', () => {
    vi.useFakeTimers();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderSpectrum();
    fireEvent.pointerDown(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(500));
    const tuneHere = screen.getByRole('button', { name: 'Tune here' });
    // While the finger is down, and right after it lifts: the mousedown
    // (no focus move), mouseup and click Chromium sends where it was.
    expect(fireEvent.mouseDown(tuneHere, atFinger())).toBe(false);
    fireEvent.pointerUp(overlay, touch(1, 250, 80));
    expect(fireEvent.mouseDown(tuneHere, atFinger(256, 86))).toBe(false);
    expect(fireEvent.mouseUp(tuneHere, atFinger(256, 86))).toBe(false);
    fireEvent.click(tuneHere, atFinger(256, 86));
    expect(tune).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
    expect(document.activeElement).toBe(tuneHere);
    // The lift's click ended it: the user's own press works.
    expect(fireEvent.mouseDown(tuneHere, atFinger())).toBe(true);
    fireEvent.click(tuneHere, atFinger());
    expect(tune).toHaveBeenCalledTimes(1);
  });

  it('the guard takes only mouse events at the finger: a keyboard or assistive click (detail 0) and a press elsewhere go through', () => {
    vi.useFakeTimers();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderSpectrum();
    fireEvent.pointerDown(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(500));
    // Finger still down: Enter on the focused item clicks it (detail 0).
    fireEvent.click(screen.getByRole('button', { name: 'Tune here' }), { detail: 0, clientX: 250, clientY: 80 });
    expect(tune).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(overlay, touch(1, 250, 80));

    // Open again; a mouse press more than 20 px from the finger is not the lift's.
    fireEvent.pointerDown(overlay, touch(2, 250, 80));
    act(() => vi.advanceTimersByTime(500));
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'Tune here' }), atFinger(250, 120))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Tune here' }), atFinger(250, 120));
    expect(tune).toHaveBeenCalledTimes(2);
    fireEvent.pointerUp(overlay, touch(2, 250, 80));
  });

  it('a finger held on and on ends the guard after a while (no lift ever came)', () => {
    vi.useFakeTimers();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderSpectrum();
    fireEvent.pointerDown(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(500));
    act(() => vi.advanceTimersByTime(10_000));
    fireEvent.click(screen.getByRole('button', { name: 'Tune here' }), atFinger());
    expect(tune).toHaveBeenCalledTimes(1);
  });

  it('a new press after the lift ends the guard at once, and so does its time', () => {
    vi.useFakeTimers();
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderSpectrum();
    fireEvent.pointerDown(overlay, touch(1, 250, 80));
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerUp(overlay, touch(1, 250, 80));
    // No click came with the lift (Android sends none): a tap on an item is the user's.
    const tuneHere = screen.getByRole('button', { name: 'Tune here' });
    fireEvent.pointerDown(tuneHere, touch(2, 252, 82));
    fireEvent.click(tuneHere, atFinger(252, 82));
    expect(tune).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(overlay, touch(3, 250, 80));
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerUp(overlay, touch(3, 250, 80));
    act(() => vi.advanceTimersByTime(400));
    fireEvent.click(screen.getByRole('button', { name: 'Tune here' }), atFinger());
    expect(tune).toHaveBeenCalledTimes(2);
  });

  it('a press on the menu\'s title or padding keeps it open and focus where it was (that mousedown moves no focus)', () => {
    onTwoMetres();
    const { overlay } = renderSpectrum();
    rightClick(overlay, 250);
    const tuneHere = screen.getByRole('button', { name: 'Tune here' });
    const main = document.getElementById('main-content');
    for (const target of [screen.getByText('144.900 MHz'), menu()]) {
      fireEvent.pointerDown(target, { button: 0, pointerType: 'mouse', clientX: 260, clientY: 90 });
      // What a browser does next: a mousedown nobody prevented focuses the
      // nearest focusable ancestor, <main tabindex="-1">.
      if (fireEvent.mouseDown(target, { button: 0, detail: 1 })) act(() => main.focus());
      expect(menu()).not.toBeNull();
      expect(document.activeElement).toBe(tuneHere);
    }
    // A mousedown on an item is the item's own (it takes focus as a button does).
    expect(fireEvent.mouseDown(tuneHere, { button: 0, detail: 1 })).toBe(true);
  });

  it('on a Mac, Ctrl+click is the right-click: it opens the menu, and neither tunes nor picks a passband', async () => {
    onTwoMetres();
    document.documentElement.dataset.platform = 'apple';
    try {
      const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
      const requestVfo = vi.spyOn(sdrService, 'requestVfo');
      const { overlay } = renderSpectrum();
      // Off the VFO, then on VFO A's passband (mid-view, x 500).
      for (const x of [600, 500]) {
        const mouse = { button: 0, ctrlKey: true, clientX: x, clientY: 80, pointerId: 1, pointerType: 'mouse' };
        fireEvent.pointerDown(overlay, mouse);
        // macOS raises the context menu on the press itself.
        expect(fireEvent.contextMenu(overlay, { button: 0, ctrlKey: true, clientX: x, clientY: 80 })).toBe(false);
        fireEvent.pointerUp(overlay, mouse);
        await act(async () => {});
        expect(menu()).not.toBeNull();
        fireEvent.keyDown(document.activeElement, { key: 'Escape' });
      }
      expect(tune).not.toHaveBeenCalled();
      expect(requestVfo).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.platform;
    }
  });

  it('elsewhere Ctrl+click is no right-click: it tunes, as a click does', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderSpectrum();
    const mouse = { button: 0, ctrlKey: true, clientX: 600, clientY: 80, pointerId: 1, pointerType: 'mouse' };
    fireEvent.pointerDown(overlay, mouse);
    fireEvent.pointerUp(overlay, mouse);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, freqAt(600)]]);
    expect(menu()).toBeNull();
  });

  it('a pen press that becomes a context menu (Windows press-and-hold) opens the menu and does not also tune on the lift; a pen tap tunes', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    const { overlay } = renderSpectrum();
    const pen = { button: 0, clientX: 600, clientY: 80, pointerId: 5, pointerType: 'pen' };
    fireEvent.pointerDown(overlay, pen);
    fireEvent.contextMenu(overlay, { button: 2, clientX: 600, clientY: 80 });
    fireEvent.pointerUp(overlay, pen);
    await act(async () => {});
    expect(tune).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    fireEvent.pointerDown(overlay, pen);
    fireEvent.pointerUp(overlay, pen);
    await act(async () => {});
    expect(tune.mock.calls).toEqual([[sdrService.getActiveVfo().id, freqAt(600)]]);
  });

  it('an open list is placed again when the window narrows: inside the new box, focus left where it was', () => {
    onTwoMetres();
    const { overlay } = renderSpectrum();
    const wrap = overlay.parentElement;
    const screenBox = wrap.closest('[class*="screen"]');
    const rect = (el, left, width, top = 0, height = 300) => vi.spyOn(el, 'getBoundingClientRect')
      .mockReturnValue({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
    // 390 px: the canvas 73–339, the screen 29–383.
    rect(wrap, 73, 266);
    rect(screenBox, 29, 354);
    rightClick(overlay, 98, 40);
    const list = menu();
    Object.defineProperty(list, 'offsetWidth', { configurable: true, value: 263 });
    Object.defineProperty(list, 'offsetHeight', { configurable: true, value: 200 });
    // The list opened at the press (25 px into the canvas).
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(parseFloat(list.style.left)).toBe(25);
    const add = screen.getByRole('button', { name: 'Add a VFO here' });
    act(() => add.focus());
    // 320 px: the canvas 73–269, the screen 29–313. The press keeps its
    // share of the canvas; the list fits against the screen's right edge.
    rect(wrap, 73, 196);
    rect(screenBox, 29, 284);
    // With focus in it, the list is first scrolled into the page's
    // unobscured band (the phone sweep: a resize to 320 × 568 had left
    // "Tune here" under the BottomBar).
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function scroll() {});
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(scrolled.mock.contexts).toContain(list);
    expect(scrolled.mock.calls.at(-1)).toEqual([{ block: 'nearest' }]);
    const left = parseFloat(list.style.left);
    expect(73 + left).toBeGreaterThanOrEqual(29);
    expect(73 + left + 263).toBeLessThanOrEqual(313);
    expect(menu()).toBe(list);
    expect(document.activeElement).toBe(add);
  });

  it('the list is as wide as its content wherever it opens (the flip measures the width it will have)', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumActions.module.scss'), 'utf8');
    const rule = css.slice(css.indexOf('.menu {'), css.indexOf('}', css.indexOf('.menu {')));
    expect(rule).toMatch(/width: max-content;/);
  });

  it('the wheel over the open menu leaves the VFO alone (it is not the spectrum)', () => {
    onTwoMetres();
    const { overlay } = renderSpectrum();
    const { freqHz } = sdrService.getActiveVfo();
    rightClick(overlay, 250);
    expect(fireEvent.wheel(screen.getByRole('button', { name: 'Tune here' }), { deltaY: -100 })).toBe(false);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz);
  });
});

describe('placeActions: inside the spectrum box, flipped at its edges', () => {
  const bounds = { left: -44, top: 0, right: 956, bottom: 300 };

  it('opens down and to the right of the press when it fits', () => {
    expect(placeActions({ x: 100, y: 20, width: 220, height: 200, bounds })).toEqual({ left: 100, top: 20 });
  });

  it('flips left at the right edge and up at the bottom edge', () => {
    expect(placeActions({ x: 900, y: 250, width: 220, height: 200, bounds })).toEqual({ left: 680, top: 50 });
  });

  it('fits against the far edge when neither side has room, and pins to the top when it is taller than the box', () => {
    expect(placeActions({ x: 150, y: 120, width: 220, height: 200, bounds: { left: 0, top: 0, right: 300, bottom: 250 } })).toEqual({ left: 80, top: 50 });
    expect(placeActions({ x: 10, y: 100, width: 220, height: 400, bounds })).toEqual({ left: 10, top: 0 });
  });
});
