/* Contract: the spectrum toolbar, dB sliders, zoom scrollbar, split,
 * markers and armed placement drive the service and announce themselves. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Profiler } from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { formatFreqGrouped, formatFreqMhz } from '@/functions/sdrFormat';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import { freqToBin } from '@/sdr/spectrumView';
import { SDR_STATUS } from '@/sdr/status';
import { SCAN_IDLE } from '../useScan';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { makeDeviceControl, renderWithDevice } from '../../../../tests/utils/contexts';
import SdrTuning from '../SdrTuning/SdrTuning';
import ToastStack from '@/features/overlays/ToastStack/ToastStack';
import SdrSpectrum from './SdrSpectrum';
import { actionsAnchor } from './SpectrumScreen';
import { fitAirportLabels } from './AirportLabels';
import { clearAviationLabels, setAviationLabels } from '../stations/aviationLabels';

// Render counts: the airport-label strip calls useAviationLabels
// once per render, VfoFlags renders with every SpectrumScreen render (it is
// not memoised), so the two counters tell the strip's renders from the
// screen's. Transparent pass-throughs.
const counted = vi.hoisted(() => ({ labels: 0, flags: 0 }));
vi.mock('../stations/aviationLabels', async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, useAviationLabels: () => { counted.labels += 1; return actual.useAviationLabels(); } };
});
vi.mock('./VfoFlags', async importOriginal => {
  const actual = await importOriginal();
  const Counted = props => { counted.flags += 1; return <actual.default {...props} />; };
  return { ...actual, default: Counted };
});

// With the device contexts: a refused tune toasts through the control context.
function renderSpectrum() {
  return renderWithDevice(<SdrSpectrum />, { wrapper: SdrProvider });
}

function saveState() {
  return {
    settings: JSON.parse(JSON.stringify(sdrService.settings)),
    view: { ...sdrService.view },
    markers: sdrService.markers.map(m => ({ ...m })),
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    armed: sdrService.armed,
    captureCenterHz: sdrService.captureCenterHz,
    recordings: sdrService.recordings.map(r => ({ ...r })),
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
  sdrService.recordings = saved.recordings;
}

// The capture on 2 m (disconnected it sits at 0 Hz), the view filling it,
// so VFO A at 145.5 MHz and its neighbours are on screen.
function onTwoMetres() {
  // The expected views are a 2.4 MS/s capture (the default is 1.8).
  sdrService.settings.sampleRate = 2_400_000;
  sdrService.captureCenterHz = 145_500_000;
  sdrService.resetView();
}

/** One display frame: −100 dBFS everywhere but the given peaks. */
function emitFrame(peaks) {
  const fftSize = 1024;
  const sampleRate = sdrService.captureWidthHz();
  const db = new Float32Array(fftSize).fill(-100);
  for (const [freqHz, level] of peaks) {
    db[Math.round(freqToBin(freqHz, fftSize, sampleRate, sdrService.captureCenterHz))] = level;
  }
  eventBus.emit('sdrSpectrum', { db, fftSize, sampleRate, centerHz: sdrService.captureCenterHz });
}

describe('SdrSpectrum UI', () => {
  const saved = saveState();
  afterEach(() => restoreState(JSON.parse(JSON.stringify(saved))));

  it('zooms, centres and toggles peak hold, markers and freeze', async () => {
    const { user } = renderSpectrum();
    const startWidth = sdrService.view.widthHz;
    await user.click(screen.getByRole('button', { name: 'Zoom in (+)' }));
    expect(sdrService.view.widthHz).toBeLessThan(startWidth);
    await user.click(screen.getByRole('button', { name: 'Zoom out (−)' }));
    expect(sdrService.view.widthHz).toBeCloseTo(startWidth, 5);

    // Disconnected the capture sits at 0 Hz, so the centre target moves
    // into it (a direct assignment: centreViewOnVfo reads it live).
    await user.click(screen.getByRole('button', { name: 'Zoom in (+)' }));
    sdrService.getActiveVfo().freqHz = 100000;
    sdrService.setViewCenter(500000);
    await user.click(screen.getByRole('button', { name: 'Centre on VFO (C)' }));
    expect(sdrService.view.centerHz).toBe(100000);

    const peak = screen.getByRole('button', { name: 'Peak hold' });
    const peakStart = sdrService.snapshotSettings().peakHold;
    expect(peak).toHaveAttribute('aria-pressed', String(peakStart));
    await user.click(peak);
    expect(sdrService.snapshotSettings().peakHold).toBe(!peakStart);
    expect(peak).toHaveAttribute('aria-pressed', String(!peakStart));

    const markers = screen.getByRole('button', { name: 'Markers' });
    const markersStart = sdrService.snapshotSettings().showMarkers;
    await user.click(markers);
    expect(sdrService.snapshotSettings().showMarkers).toBe(!markersStart);

    const freeze = screen.getByRole('button', { name: 'Freeze' });
    expect(freeze).toHaveAttribute('aria-pressed', 'false');
    await user.click(freeze);
    expect(freeze).toHaveAttribute('aria-pressed', 'true');
  });

  it('resets to Auto range, saves PNG without a context and goes fullscreen', async () => {
    sdrService.setDbMode('manual');
    const { user, container } = renderSpectrum();
    await user.click(screen.getByRole('button', { name: 'Auto range' }));
    expect(sdrService.snapshotSettings().dbMode).toBe('auto');

    // jsdom has no 2d context or encoder: the click must simply do nothing.
    await user.click(screen.getByRole('button', { name: 'Save as PNG' }));

    const requestFullscreen = vi.fn(() => Promise.resolve());
    Object.defineProperty(container.firstChild, 'requestFullscreen', { value: requestFullscreen, configurable: true });
    await user.click(screen.getByRole('button', { name: 'Full screen (F)' }));
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
  });

  it('names the dB sliders and steps the top handle with ArrowUp', async () => {
    sdrService.setDbMode('manual');
    sdrService.setDbTop(-30);
    sdrService.setDbBottom(-100);
    const { user } = renderSpectrum();
    const top = screen.getByRole('slider', { name: 'Spectrum top' });
    expect(top).toHaveAttribute('aria-valuenow', '-30');
    expect(top).toHaveAttribute('aria-valuetext', '-30 dBFS');
    expect(screen.getByRole('slider', { name: 'Spectrum bottom' })).toHaveAttribute('aria-valuenow', '-100');
    top.focus();
    await user.keyboard('{ArrowUp}');
    expect(sdrService.snapshotSettings().dbTop).toBe(-29);
  });

  it('pans the view with the scrollbar arrows', async () => {
    const { user } = renderSpectrum();
    const bar = screen.getByRole('scrollbar', { name: 'Visible spectrum window' });
    expect(bar).toHaveAttribute('aria-controls', 'sdr-spectrum-canvas');
    expect(bar).toHaveAttribute('aria-orientation', 'horizontal');
    // The unzoomed view fills the capture, so there is no room to pan.
    await user.click(screen.getByRole('button', { name: 'Zoom in (+)' }));
    const step = sdrService.view.widthHz / 10;
    const start = sdrService.view.centerHz;
    bar.focus();
    await user.keyboard('{ArrowRight}');
    expect(sdrService.view.centerHz).toBeCloseTo(start + step, 5);
  });

  it('resizes the split with ArrowUp through the fixed options', async () => {
    const { user } = renderSpectrum();
    const split = screen.getByRole('separator', { name: 'Spectrum and waterfall split' });
    // 40 % by default; the next option up is 50.
    expect(split).toHaveAttribute('aria-valuenow', '40');
    expect(split).toHaveAttribute('aria-valuetext', '40% spectrum');
    split.focus();
    await user.keyboard('{ArrowUp}');
    expect(sdrService.snapshotSettings().spectrumHeightPct).toBe(50);
  });

  it('the split says the share it draws: rows held at their floors (a short stack, a phone) are measured, not assumed', () => {
    // A ResizeObserver the test can fire (the global stub never does).
    const observers = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    renderSpectrum();
    const split = screen.getByRole('separator', { name: 'Spectrum and waterfall split' });
    const specRow = screen.getByTestId('sdr-spectrum-overlay').closest('[style*="flex-grow"]');
    const waterRow = screen.getByTestId('sdr-waterfall-row');
    const sized = (el, height) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, width: 300, height, right: 300, bottom: height });
    // 40 % asked, the spectrum's floor holds it at 95 of 178 px: 53 %.
    sized(specRow, 95);
    sized(waterRow, 83);
    act(() => observers.forEach(o => o.callback([])));
    expect(split).toHaveAttribute('aria-valuenow', '40');
    expect(split).toHaveAttribute('aria-valuetext', '53% spectrum');
  });

  it('on a phone every split option moves the rows: each row grows from its floor by the ratio', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const rule = name => css.slice(css.indexOf(`.${name} {`), css.indexOf('\n}', css.indexOf(`.${name} {`)));
    expect(rule('specRow')).toMatch(/@include mobile \{\s*flex-basis: 72px;\s*min-height: 72px;/);
    expect(rule('waterRow')).toMatch(/@include mobile \{\s*flex-basis: 40px;\s*min-height: 40px;/);
  });

  it('deletes a marker from its button and recentres from an off-screen chip', async () => {
    // Written in 2.4 MS/s geometry (0.8 MHz is inside that capture); the
    // default of 1.8 MS/s is set explicitly away.
    sdrService.settings.sampleRate = 2_400_000;
    const vfo = sdrService.getActiveVfo();
    // Disconnected the view sits at 0 Hz: the marker goes on the centre,
    // the second VFO off the zoomed view but inside the capture.
    sdrService.addMarker({ type: 'marker', freqHz: sdrService.view.centerHz });
    sdrService.zoomSpectrum('in');
    sdrService.zoomSpectrum('in');
    const awayFreq = 800000;
    sdrService.addVfo(awayFreq, vfo.mode);
    const away = sdrService.vfos.at(-1);
    const { user } = renderSpectrum();

    await user.click(screen.getByRole('button', { name: /^Delete marker M1:/ }));
    expect(sdrService.markers).toHaveLength(0);

    // The edge marker: "Show VFO B at 0.800 MHz"; inside the capture it pans.
    await user.click(screen.getByRole('button', { name: `Show VFO ${away.id} at 0.800 MHz` }));
    expect(sdrService.view.centerHz).toBe(away.freqHz);
  });

  it('steps the VFO with the wheel, widens with Ctrl, shifts with Shift, and never lets the page scroll', () => {
    renderSpectrum();
    const overlay = screen.getByTestId('sdr-spectrum-overlay');
    const vfo = sdrService.getActiveVfo();
    const start = vfo.freqHz;
    expect(fireEvent.wheel(overlay, { deltaY: 100 })).toBe(false); // prevented
    expect(sdrService.getActiveVfo().freqHz).toBe(start - vfo.stepHz);
    // Ctrl (a trackpad pinch too) must never reach the page: it would zoom it.
    expect(fireEvent.wheel(overlay, { deltaY: -100, ctrlKey: true })).toBe(false);
    expect(sdrService.getActiveVfo().bandwidth).toBe(25_000);
    expect(fireEvent.wheel(overlay, { deltaY: -100, metaKey: true })).toBe(false); // ⌘ as Ctrl; 25 kHz is the widest NFM preset
    expect(sdrService.getActiveVfo().bandwidth).toBe(25_000);
    expect(fireEvent.wheel(overlay, { deltaX: -100, shiftKey: true })).toBe(false); // NFM: nothing to shift, still no scroll
    expect(sdrService.getActiveVfo().passbandHz).toBe(0);
    sdrService.setVfoMode(vfo.id, 'usb');
    fireEvent.wheel(overlay, { deltaX: -100, shiftKey: true });
    expect(sdrService.getActiveVfo().passbandHz).toBe(50);
  });

  it('keeps one remainder per gesture and tunes over the waterfall too', () => {
    const { container } = renderSpectrum();
    const overlay = screen.getByTestId('sdr-spectrum-overlay');
    const { freqHz, stepHz, bandwidth } = sdrService.getActiveVfo();
    // 60 px of tuning, then 60 px of Ctrl: neither is a whole notch, and
    // the tuning remainder must not finish the bandwidth's notch.
    fireEvent.wheel(overlay, { deltaY: -60 });
    fireEvent.wheel(overlay, { deltaY: -60, ctrlKey: true });
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz);
    expect(sdrService.getActiveVfo().bandwidth).toBe(bandwidth);
    fireEvent.wheel(overlay, { deltaY: -40 });
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz + stepHz);
    // The waterfall canvas is the second canvas of the screen.
    const waterfall = container.querySelectorAll('canvas')[1];
    expect(fireEvent.wheel(waterfall, { deltaY: -100 })).toBe(false);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz + 2 * stepHz);
  });

  it('pans with a horizontal trackpad swipe once per animation frame, without tuning', () => {
    const frames = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
    try {
      sdrService.zoomSpectrum('in');
      renderSpectrum();
      const overlay = screen.getByTestId('sdr-spectrum-overlay');
      vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200 });
      const { freqHz } = sdrService.getActiveVfo();
      const { centerHz, widthHz } = sdrService.view;
      const before = frames.length; // the canvases may ask for frames of their own
      expect(fireEvent.wheel(overlay, { deltaX: 50, deltaY: 4 })).toBe(false);
      expect(fireEvent.wheel(overlay, { deltaX: 50, deltaY: -3 })).toBe(false);
      expect(sdrService.view.centerHz).toBe(centerHz); // not before the frame
      expect(frames).toHaveLength(before + 1);
      frames.splice(0).forEach(cb => cb(0));
      // 100 px of a 1000 px track: a tenth of the view, up in frequency.
      expect(sdrService.view.centerHz).toBe(centerHz + widthHz / 10);
      expect(sdrService.getActiveVfo().freqHz).toBe(freqHz);
      // The swipe drifts vertical within the same burst: still a pan, never
      // a tune in between (the axis is locked until the burst ends).
      fireEvent.wheel(overlay, { deltaX: 20, deltaY: 120 });
      frames.splice(0).forEach(cb => cb(0));
      expect(sdrService.getActiveVfo().freqHz).toBe(freqHz);
      expect(sdrService.view.centerHz).toBe(centerHz + widthHz / 10 + widthHz / 50);
    } finally {
      raf.mockRestore();
    }
  });

  it('steps once per notch of a macOS mouse, whose notch is ~4 px with wheelDeltaY 120', () => {
    renderSpectrum();
    const overlay = screen.getByTestId('sdr-spectrum-overlay');
    const { freqHz, stepHz } = sdrService.getActiveVfo();
    const notch = (deltaY, wheelDeltaY) => {
      const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'wheelDeltaY', { value: wheelDeltaY });
      act(() => overlay.dispatchEvent(event));
      return event.defaultPrevented;
    };
    expect(notch(4.000244140625, -120)).toBe(true);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz - stepHz);
    notch(-9.5, 240); // an accelerated double notch
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz + stepHz);
  });

  it('zooms around the pointer with the wheel on the frequency axis', () => {
    renderSpectrum();
    const axis = screen.getByTestId('sdr-freq-axis');
    vi.spyOn(axis, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 20, right: 1000, bottom: 20 });
    const width = sdrService.view.widthHz;
    expect(fireEvent.wheel(axis, { deltaY: -100, clientX: 500 })).toBe(false);
    expect(sdrService.view.widthHz).toBe(width / 2);
    // Three quarters across: the frequency under the pointer stays put.
    const { centerHz, widthHz } = sdrService.view;
    const anchor = centerHz - widthHz / 2 + 0.75 * widthHz;
    fireEvent.wheel(axis, { deltaY: -100, clientX: 750 });
    expect(sdrService.view.widthHz).toBe(widthHz / 2);
    const lo = sdrService.view.centerHz - sdrService.view.widthHz / 2;
    expect((anchor - lo) / sdrService.view.widthHz).toBeCloseTo(0.75, 6);
    fireEvent.wheel(axis, { deltaY: 100, clientX: 750 });
    expect(sdrService.view.widthHz).toBe(widthHz);
  });

  it('pans the view by dragging the frequency axis, one update per frame', () => {
    const frames = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
    try {
      sdrService.zoomSpectrum('in');
      renderSpectrum();
      const axis = screen.getByTestId('sdr-freq-axis');
      vi.spyOn(axis, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 20, right: 1000, bottom: 20 });
      const { centerHz, widthHz } = sdrService.view;
      const before = frames.length;
      fireEvent.pointerDown(axis, { button: 0, clientX: 500, pointerId: 1 });
      fireEvent.pointerMove(axis, { clientX: 450, pointerId: 1 });
      fireEvent.pointerMove(axis, { clientX: 400, pointerId: 1 });
      expect(frames).toHaveLength(before + 1);
      frames.splice(0).forEach(cb => cb(0));
      // Dragged 100 px left: the spectrum follows the pointer, the view
      // moves up by a tenth of its width.
      expect(sdrService.view.centerHz).toBe(centerHz + widthHz / 10);
      fireEvent.pointerUp(axis, { clientX: 400, pointerId: 1 });
      fireEvent.pointerMove(axis, { clientX: 100, pointerId: 1 });
      frames.splice(0).forEach(cb => cb(0));
      expect(sdrService.view.centerHz).toBe(centerHz + widthHz / 10); // released: no more panning
    } finally {
      raf.mockRestore();
    }
  });

  it('tunes, changes the bandwidth and pans from the keyboard with the spectrum focused', async () => {
    const { user } = renderSpectrum();
    const group = screen.getByRole('group', { name: 'Spectrum display' });
    expect(group).toHaveAttribute('tabindex', '0');
    expect(group).toHaveAccessibleDescription(/Left and right arrows tune by the step/);
    group.focus();
    const { freqHz, stepHz } = sdrService.getActiveVfo();
    await user.keyboard('{ArrowRight}');
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz + stepHz);
    await user.keyboard('{ArrowUp}');
    expect(sdrService.getActiveVfo().bandwidth).toBe(25_000);
    await user.keyboard('{ArrowDown}');
    expect(sdrService.getActiveVfo().bandwidth).toBe(12_500);
    sdrService.zoomSpectrum('in');
    const centre = sdrService.view.centerHz;
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(sdrService.view.centerHz).toBeLessThan(centre);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz + stepHz);
  });

  it('a tune the stick refuses (wheel, arrows) toasts once per VFO in 6 s, politely, and rejects nothing', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    const { control } = renderSpectrum();
    const overlay = screen.getByTestId('sdr-spectrum-overlay');
    const group = screen.getByRole('group', { name: 'Spectrum display' });
    const vfo = sdrService.getActiveVfo();
    const down = `Could not tune VFO ${vfo.id} to ${formatFreqMhz(vfo.freqHz - vfo.stepHz)} MHz.`;
    // Two notches down and two presses up: two refused targets, one VFO,
    // one toast (the first refusal's).
    fireEvent.wheel(overlay, { deltaY: 100 });
    fireEvent.wheel(overlay, { deltaY: 100 });
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    await act(async () => {});
    expect(tune).toHaveBeenCalledTimes(4);
    expect(control.toast.showToast.mock.calls).toEqual([
      [down, 'warning', 6000, null, { live: 'polite' }],
    ]);
  });

  it('a drag the stick keeps refusing asks a new frequency each step and still toasts once per VFO per 6 s', async () => {
    onTwoMetres();
    const tune = vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    let clock = 1_000_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const { control } = renderSpectrum();
    const overlay = screen.getByTestId('sdr-spectrum-overlay');
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200 });
    const toasts = () => control.toast.showToast.mock.calls.filter(([message]) => /^Could not tune VFO/.test(message));
    // Off the VFO (it sits mid-view): a press on empty spectrum, then a drag.
    fireEvent.pointerDown(overlay, { button: 0, clientX: 100, pointerId: 1 });
    for (const x of [140, 180, 220, 260, 300]) {
      clock += 100; // past the drag throttle: every step tunes
      fireEvent.pointerMove(overlay, { clientX: x, pointerId: 1 });
    }
    await act(async () => {});
    expect(new Set(tune.mock.calls.map(([, hz]) => hz)).size).toBe(5);
    expect(toasts()).toHaveLength(1);
    // Still refusing 6 s after that toast: one more, not one per step.
    clock += 6_000;
    for (const x of [340, 380]) {
      clock += 100;
      fireEvent.pointerMove(overlay, { clientX: x, pointerId: 1 });
    }
    fireEvent.pointerUp(overlay, { clientX: 380, pointerId: 1 });
    await act(async () => {});
    expect(toasts()).toHaveLength(2);
  });

  it('another VFO refused inside the same 6 s gets its own toast', async () => {
    onTwoMetres();
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    const { control } = renderSpectrum();
    const group = screen.getByRole('group', { name: 'Spectrum display' });
    const first = sdrService.getActiveVfo().id;
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    await act(async () => {});
    const second = sdrService.addVfo(145_550_000, 'nfm');
    act(() => { sdrService.setActiveVfo(second); });
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    await act(async () => {});
    const ids = control.toast.showToast.mock.calls.map(([message]) => message.match(/^Could not tune VFO (\w+)/)?.[1]);
    expect(ids).toEqual([first, second]);
  });

  it('leaves the keys of a control inside the spectrum to that control', () => {
    sdrService.addMarker({ type: 'marker', freqHz: sdrService.view.centerHz });
    renderSpectrum();
    const { freqHz } = sdrService.getActiveVfo();
    const marker = screen.getByRole('button', { name: /^Delete marker M1:/ });
    expect(fireEvent.keyDown(marker, { key: 'ArrowRight' })).toBe(true);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz);
  });

  it('announces a key action once, after the keys stop, and never a wheel burst', () => {
    vi.useFakeTimers();
    try {
      renderSpectrum();
      const group = screen.getByRole('group', { name: 'Spectrum display' });
      const status = screen.getByTestId('sdr-spectrum-announcer');
      expect(status).toHaveAttribute('role', 'status');
      sdrService.getActiveVfo().freqHz = 145_500_000;
      fireEvent.keyDown(group, { key: 'ArrowRight' });
      fireEvent.keyDown(group, { key: 'ArrowRight' });
      act(() => vi.advanceTimersByTime(399));
      expect(status).toHaveTextContent(/^$/);
      act(() => vi.advanceTimersByTime(1));
      expect(status.textContent).toBe('145.525 MHz');
      fireEvent.keyDown(group, { key: 'ArrowUp' });
      act(() => vi.advanceTimersByTime(400));
      expect(status.textContent).toBe('Bandwidth 25 kHz');
      // At the widest preset ArrowUp changes nothing, and says so again.
      fireEvent.keyDown(group, { key: 'ArrowUp' });
      act(() => vi.advanceTimersByTime(400));
      expect(status.textContent).not.toBe('Bandwidth 25 kHz');
      expect(status.textContent.replace(/\u200B/g, '')).toBe('Bandwidth 25 kHz');
      // Shift+← / → pans: the view it ended on is said once.
      sdrService.zoomSpectrum('in');
      fireEvent.keyDown(group, { key: 'ArrowRight', shiftKey: true });
      fireEvent.keyDown(group, { key: 'ArrowRight', shiftKey: true });
      act(() => vi.advanceTimersByTime(400));
      const { centerHz, widthHz } = sdrService.view;
      const mhz = hz => (hz / 1e6).toFixed(3);
      expect(status.textContent).toBe(`View ${mhz(centerHz - widthHz / 2)}–${mhz(centerHz + widthHz / 2)} MHz`);
      const before = status.textContent;
      fireEvent.wheel(screen.getByTestId('sdr-spectrum-overlay'), { deltaY: -100 });
      act(() => vi.advanceTimersByTime(1000));
      expect(status.textContent).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces a keyboard pan once with the view it ended on, and never a wheel pan', () => {
    vi.useFakeTimers();
    const frames = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
    try {
      onTwoMetres();
      sdrService.zoomSpectrum('in');
      renderSpectrum();
      const group = screen.getByRole('group', { name: 'Spectrum display' });
      const status = screen.getByTestId('sdr-spectrum-announcer');
      fireEvent.keyDown(group, { key: 'ArrowLeft', shiftKey: true });
      fireEvent.keyDown(group, { key: 'ArrowLeft', shiftKey: true });
      act(() => vi.advanceTimersByTime(399));
      expect(status.textContent).toBe('');
      act(() => vi.advanceTimersByTime(1));
      // 2 × a tenth of 1.2 MHz below 145.5: 144.66–145.86 MHz.
      expect(status.textContent).toBe('View 144.660–145.860 MHz');
      // A swipe pans too, but the wheel is never announced.
      const overlay = screen.getByTestId('sdr-spectrum-overlay');
      vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200 });
      const centre = sdrService.view.centerHz;
      fireEvent.wheel(overlay, { deltaX: 100, deltaY: 0 });
      act(() => frames.splice(0).forEach(cb => cb(0)));
      expect(sdrService.view.centerHz).toBeGreaterThan(centre);
      act(() => vi.advanceTimersByTime(1000));
      expect(status.textContent).toBe('View 144.660–145.860 MHz');
    } finally {
      raf.mockRestore();
      vi.useRealTimers();
    }
  });

  it('numbers markers M1, M2 and shows their difference in frequency and level', () => {
    vi.useFakeTimers();
    try {
      onTwoMetres();
      sdrService.setShowMarkers(true);
      sdrService.addMarker({ type: 'marker', freqHz: 145_400_000 });
      sdrService.addMarker({ type: 'power', freqHz: 145_500_000, bwHz: 12_500 }); // a probe takes no number
      sdrService.addMarker({ type: 'marker', freqHz: 145_650_500 });
      renderSpectrum();
      act(() => {
        emitFrame([[145_400_000, -72], [145_650_500, -55]]);
        vi.advanceTimersByTime(600);
      });
      // (dBm offset at its default 0; formatFreqGrouped pads to nine digits, hence a VHF frequency here.)
      // The name repeats the visible frequency (WCAG 2.5.3 Label in Name).
      expect(screen.getByRole('button', { name: 'Delete marker M1: 145.400 MHz, −72 dBFS' })).toHaveTextContent('M1 · 145.400 · −72 dBFS');
      const m2 = screen.getByRole('button', { name: /^Delete marker M2: 145\.65\d MHz, −55 dBFS$/ });
      expect(m2.getAttribute('aria-label')).toContain(m2.textContent.split(' · ')[1]);
      const probe = screen.getByRole('button', { name: /^Delete power probe: 145\.500 MHz, −\d+ dBFS$/ });
      expect(probe.getAttribute('aria-label')).toContain(probe.textContent);
      expect(screen.getByText('Δ M1→M2 250.5 kHz')).toBeInTheDocument();
      const levels = screen.getByText('M1 −72 · M2 −55 · Δ +17 dB');
      // It ticks with the frames: plain text, never a live region.
      expect(levels.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();

      // M1 removed: the old M2 is M1 now, and one marker has no difference.
      fireEvent.click(screen.getByRole('button', { name: /^Delete marker M1:/ }));
      expect(screen.getByRole('button', { name: /^Delete marker M1: 145\.65\d MHz, −55 dBFS$/ })).toBeInTheDocument();
      expect(screen.queryByText(/^Δ M1→M2/)).toBeNull();
      // M2 below M1 and outside the capture: a negative difference, and no
      // level to compare; the markers layer off hides it all.
      act(() => {
        sdrService.addMarker({ type: 'marker', freqHz: 140_000_000 });
      });
      expect(screen.getByText('Δ M1→M2 −5.65 MHz')).toBeInTheDocument();
      expect(screen.getByText('M1 −55 · M2 — · Δ — dB')).toBeInTheDocument();
      act(() => sdrService.setShowMarkers(false));
      expect(screen.queryByText(/^Δ M1→M2/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks "· REC" on every VFO in the file and "(muted)" on every silenced one', () => {
    onTwoMetres();
    const a = sdrService.getActiveVfo();
    sdrService.addVfo(145_600_000, a.mode);
    const b = sdrService.vfos.at(-1);
    sdrService.setActiveVfo(a.id); // addVfo makes the new one active
    renderSpectrum();
    // The VFO flag's text: "A · NFM 12.5k", then " · REC" and "(muted)".
    const label = id => screen.getByTestId(`sdr-passband-label-${id}`).textContent;
    const flag = id => `${id} · NFM 12.5k`;
    expect(label(a.id)).not.toMatch(/REC|muted/);

    // An audio capture records the mix: every audible VFO, not only the active one.
    let rec = null;
    act(() => {
      rec = sdrService.addRecording({ fileName: 'sdr-a.wav', format: 'WAV', kind: 'audio' });
    });
    expect(label(a.id)).toMatch(/ · REC$/);
    expect(label(b.id)).toMatch(/ · REC$/);
    act(() => sdrService.setVfoMuted(b.id, true));
    expect(label(b.id)).toBe(`${flag(b.id)} (muted)`); // muted: not in an audio file
    expect(label(a.id)).toMatch(/ · REC$/);
    act(() => sdrService.finishRecording(rec.id));
    expect(label(a.id)).not.toMatch(/REC/);

    // An IQ capture holds the whole capture: every VFO in it, muted or not.
    act(() => {
      rec = sdrService.addRecording({ fileName: 'sdr-iq.wav', format: 'RF64', kind: 'iq' });
    });
    expect(label(a.id)).toMatch(/ · REC$/);
    expect(label(b.id)).toBe(`${flag(b.id)} · REC (muted)`);
    act(() => sdrService.finishRecording(rec.id));
    expect(label(b.id)).toBe(`${flag(b.id)} (muted)`);
    act(() => sdrService.setVfoMuted(b.id, false));

    act(() => sdrService.setVfoMuted(a.id, true));
    expect(label(a.id)).toMatch(/ \(muted\)$/);
    act(() => sdrService.setVfoMuted(a.id, false));
    // B's solo silences A; B itself stays unmarked.
    act(() => sdrService.setVfoSolo(b.id, true));
    expect(label(a.id)).toMatch(/ \(muted\)$/);
    expect(label(b.id)).not.toMatch(/muted/);
    // A muted solo stays silent (mute always wins).
    act(() => sdrService.setVfoMuted(b.id, true));
    expect(label(b.id)).toMatch(/ \(muted\)$/);
  });

  it('freezes the level in a focused marker’s name, so a screen reader does not re-read it twice a second', () => {
    vi.useFakeTimers();
    try {
      onTwoMetres();
      sdrService.addMarker({ type: 'marker', freqHz: 145_400_000 });
      renderSpectrum();
      // No frame yet, so no level: the name does not read out a dash.
      const m1 = screen.getByRole('button', { name: 'Delete marker M1: 145.400 MHz' });
      expect(m1).toHaveTextContent('M1 · 145.400 · — dBFS');
      act(() => {
        emitFrame([[145_400_000, -72]]);
        vi.advanceTimersByTime(600);
      });
      expect(m1).toHaveAccessibleName('Delete marker M1: 145.400 MHz, −72 dBFS');
      act(() => m1.focus());
      act(() => {
        emitFrame([[145_400_000, -60]]);
        vi.advanceTimersByTime(600);
      });
      expect(m1).toHaveTextContent('M1 · 145.400 · −60 dBFS'); // the text keeps ticking
      expect(m1).toHaveAccessibleName('Delete marker M1: 145.400 MHz, −72 dBFS'); // the name does not
      act(() => m1.blur());
      expect(m1).toHaveAccessibleName('Delete marker M1: 145.400 MHz, −60 dBFS');
      act(() => m1.focus());
      act(() => {
        emitFrame([[145_400_000, -50]]);
        vi.advanceTimersByTime(600);
      });
      expect(m1).toHaveAccessibleName('Delete marker M1: 145.400 MHz, −60 dBFS');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps focus in the spectrum when a focused marker is deleted or leaves the view', () => {
    onTwoMetres();
    sdrService.addMarker({ type: 'marker', freqHz: 145_000_000 });
    sdrService.addMarker({ type: 'marker', freqHz: 145_400_000 });
    sdrService.addMarker({ type: 'marker', freqHz: 146_000_000 });
    renderSpectrum();
    const marker = name => screen.getByRole('button', { name });
    act(() => marker(/^Delete marker M2: 145\.400/).focus());
    fireEvent.click(document.activeElement);
    // The next one takes focus (146.0 MHz, M2 now).
    expect(document.activeElement).toBe(marker(/^Delete marker M2: 146\.000/));
    // The last one gone: the one before it.
    fireEvent.click(document.activeElement);
    expect(document.activeElement).toBe(marker(/^Delete marker M1: 145\.000/));
    // Zoomed in round 145.5 MHz, M1 leaves the view; with no marker left in
    // it, the spectrum group itself takes focus, never <body>.
    act(() => {
      sdrService.zoomSpectrum('in');
      sdrService.zoomSpectrum('in');
    });
    expect(screen.queryByRole('button', { name: /^Delete marker/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Spectrum display' }));
  });

  it('drags a dB handle from where it was pressed, without a jump', () => {
    sdrService.setDbMode('manual');
    sdrService.setDbTop(-30);
    sdrService.setDbBottom(-100);
    renderSpectrum();
    const top = screen.getByRole('slider', { name: 'Spectrum top' });
    // A 180 px track for the 180 dB of rails: 1 px per dB, so −30 dB sits 50 px down.
    vi.spyOn(top.parentElement, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 180, left: 0, width: 4, right: 4, bottom: 180 });
    vi.spyOn(top, 'getBoundingClientRect').mockReturnValue({ top: 44, height: 12, left: -4, width: 12, right: 8, bottom: 56 });
    // Pressed 10 px above its centre, inside the hit area: no jump to −20.
    fireEvent.pointerDown(top, { clientY: 40, pointerId: 1 });
    fireEvent.pointerMove(window, { clientY: 40 });
    expect(sdrService.snapshotSettings().dbTop).toBe(-30);
    fireEvent.pointerMove(window, { clientY: 50 });
    expect(sdrService.snapshotSettings().dbTop).toBe(-40);
    fireEvent.pointerUp(window, {});
  });

  it('a press on the bottom handle\'s circle does not jump either, when the handle\'s box is taller than its circle (touch)', () => {
    sdrService.setDbMode('manual');
    sdrService.setDbTop(-30);
    sdrService.setDbBottom(-100);
    renderSpectrum();
    const bottom = screen.getByRole('slider', { name: 'Spectrum bottom' });
    vi.spyOn(bottom.parentElement, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 180, left: 0, width: 4, right: 4, bottom: 180 });
    // On a coarse pointer the box is 24 px and grows away from the top
    // handle: the 12 px circle (−100 dB, 120 px down) is its top half.
    vi.spyOn(bottom, 'getBoundingClientRect').mockReturnValue({ top: 114, height: 24, left: -10, width: 24, right: 14, bottom: 138 });
    fireEvent.pointerDown(bottom, { clientY: 120, pointerId: 1 });
    fireEvent.pointerMove(window, { clientY: 120 });
    expect(sdrService.snapshotSettings().dbBottom).toBe(-100);
    fireEvent.pointerMove(window, { clientY: 130 });
    expect(sdrService.snapshotSettings().dbBottom).toBe(-110);
    fireEvent.pointerUp(window, {});
  });

  it('on a coarse pointer each dB handle is a 24 px target of its own (axe target-size), growing away from the other', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/DbRange.module.scss'), 'utf8');
    const touch = css.slice(css.indexOf('@include touch {'));
    expect(touch).toMatch(/\.handle \{[^}]*height: 24px;[^}]*width: 24px;/);
    // The circle is drawn at the end next to the other handle.
    expect(touch).toMatch(/\.handleBottom \{[^}]*bottom: calc\(var\(--at\) - 18px\);/);
  });

  it('keeps the wheel over the zoom bar (zoom, as the axis) and the split (tune, as the waterfall its hit area reaches into)', () => {
    onTwoMetres();
    renderSpectrum();
    const axis = screen.getByTestId('sdr-freq-axis');
    vi.spyOn(axis, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 20, right: 1000, bottom: 20 });
    const width = sdrService.view.widthHz;
    expect(fireEvent.wheel(screen.getByRole('scrollbar', { name: 'Visible spectrum window' }), { deltaY: -100, clientX: 500 })).toBe(false);
    expect(sdrService.view.widthHz).toBe(width / 2);
    const { freqHz, stepHz } = sdrService.getActiveVfo();
    expect(fireEvent.wheel(screen.getByRole('separator', { name: 'Spectrum and waterfall split' }), { deltaY: -100 })).toBe(false);
    expect(sdrService.getActiveVfo().freqHz).toBe(freqHz + stepHz);
  });

  it('double-clicking the dB axis asks for auto range once', () => {
    renderSpectrum();
    const axis = screen.getByTestId('sdr-db-axis');
    expect(axis).toHaveAttribute('title', 'Double-click: auto range once');
    expect(screen.getByTestId('sdr-freq-axis').closest('[title]')).toHaveAttribute('title', 'Wheel: zoom · drag: pan');
    fireEvent.doubleClick(axis);
    expect(sdrService.snapshotSettings().dbMode).toBe('once');
  });

  it('an Escape that closes a typed frequency leaves an armed marker armed; the next one disarms it', () => {
    sdrService.setArmed('marker');
    renderWithDevice(<><SdrTuning /><SdrSpectrum /></>, { wrapper: SdrProvider });
    const spin = screen.getByRole('spinbutton', { name: `VFO ${sdrService.activeVfoId} frequency` });
    spin.focus();
    fireEvent.keyDown(spin, { key: '1' }); // opens the typed entry
    fireEvent.keyDown(spin, { key: 'Escape' }); // abandons it (the field's own Escape)
    expect(sdrService.armed).toBe('marker');
    fireEvent.keyDown(spin, { key: 'Escape' });
    expect(sdrService.armed).toBeNull();
  });

  it('places an armed marker with a click and disarms with Escape', async () => {
    sdrService.setArmed('marker');
    const { user } = renderSpectrum();
    fireEvent.pointerDown(screen.getByTestId('sdr-spectrum-overlay'), { button: 0, clientX: 50 });
    expect(sdrService.markers).toHaveLength(1);
    expect(sdrService.markers[0].type).toBe('marker');
    await user.keyboard('{Escape}');
    expect(sdrService.armed).toBeNull();
  });
});

describe('the spectrum toolbar on a phone', () => {
  const saved = saveState();
  afterEach(() => restoreState(JSON.parse(JSON.stringify(saved))));

  // What each toolbar button is called, in order (an icon button by its label).
  const toolbarButtons = () => within(screen.getByRole('toolbar', { name: 'Spectrum tools' }))
    .getAllByRole('button')
    .map(button => button.getAttribute('aria-label') ?? button.textContent);

  it('a desktop keeps the whole set, and no More menu', () => {
    renderSpectrum();
    expect(toolbarButtons()).toEqual([
      'Zoom out (−)', 'Zoom in (+)', 'Centre on VFO (C)', 'Peak hold', 'Markers', 'Freeze', 'Auto range', 'Save as PNG', 'Display settings', 'Full screen (F)',
    ]);
    expect(screen.getByRole('toolbar')).toHaveTextContent(/^Spectrum/);
  });

  // At 834 px the whole set wrapped Full screen onto a row of its own,
  // 44 px less canvas. A tablet keeps the title, the full view info, the
  // single-pointer twins, Freeze and Full screen in view; the rest is in
  // More (the phone's menu, without "Level range…": a tablet has the rail).
  it('a tablet keeps zoom, centre, freeze and full screen in view and puts the rest under "More spectrum tools"', async () => {
    setMedia({ [TABLET_QUERY]: true });
    sdrService.setPeakHold(true);
    sdrService.setShowMarkers(true);
    const { user } = renderSpectrum();
    expect(toolbarButtons()).toEqual(['Zoom out (−)', 'Zoom in (+)', 'Centre on VFO (C)', 'Freeze', 'Full screen (F)', 'More spectrum tools']);
    const toolbar = screen.getByRole('toolbar');
    expect(toolbar).toHaveTextContent(/^Spectrum/);
    expect(toolbar).toHaveTextContent(' of ');
    const more = screen.getByRole('button', { name: 'More spectrum tools' });
    await user.click(more);
    const items = within(toolbar).getAllByRole('button').slice(6).map(b => b.textContent);
    expect(items).toEqual(['Peak hold, on', 'Markers, on', 'Auto range', 'Save as PNG', 'Display settings…']);
    await user.click(screen.getByRole('button', { name: 'Peak hold, on' }));
    expect(sdrService.snapshotSettings().peakHold).toBe(false);
    expect(document.activeElement).toBe(more);
  });

  it('keeps zoom, centre and freeze in view and puts the rest under "More spectrum tools"', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderSpectrum();
    expect(toolbarButtons()).toEqual(['Zoom out (−)', 'Zoom in (+)', 'Centre on VFO (C)', 'Freeze', 'More spectrum tools']);
    const toolbar = screen.getByRole('toolbar');
    // The view info stays, short (one toolbar row at 360 and 375 px;
    // the capture's width is the strip's Rate); the "Spectrum" title goes.
    const mhz = String(sdrService.captureWidthHz() / 1e6).replace('.', '\\.');
    expect(toolbar).toHaveTextContent(new RegExp(`^${mhz} MHz · RBW \\d+ Hz`));
    expect(toolbar).not.toHaveTextContent(' of ');
    expect(within(toolbar).queryByText('Spectrum', { exact: true })).toBeNull();
    const more = screen.getByRole('button', { name: 'More spectrum tools' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    // The four in view still work.
    const startWidth = sdrService.view.widthHz;
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in (+)' }));
    expect(sdrService.view.widthHz).toBeLessThan(startWidth);
    const freeze = screen.getByRole('button', { name: 'Freeze' });
    fireEvent.click(freeze);
    expect(freeze).toHaveAttribute('aria-pressed', 'true');
  });

  it('a resize or zoom across 1280 px keeps focus in the toolbar: on the same button, else on More', () => {
    renderSpectrum();
    screen.getByRole('button', { name: 'Peak hold' }).focus();
    act(() => setMedia({ [TABLET_QUERY]: true }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More spectrum tools' }));
    screen.getByRole('button', { name: 'Zoom in (+)' }).focus();
    act(() => setMedia({ [TABLET_QUERY]: false }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zoom in (+)' }));
    // Freeze is drawn at another place in each set: React makes it anew.
    screen.getByRole('button', { name: 'Freeze' }).focus();
    act(() => setMedia({ [TABLET_QUERY]: true }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Freeze' }));
    act(() => setMedia({ [TABLET_QUERY]: false }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Freeze' }));
  });

  it('the More menu names each toggle with its state, acts, and closes with focus back on its button', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    sdrService.setPeakHold(false);
    sdrService.setShowMarkers(true);
    sdrService.setDbMode('manual');
    const { user, container } = renderSpectrum();
    const more = screen.getByRole('button', { name: 'More spectrum tools' });
    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    const items = within(screen.getByRole('toolbar')).getAllByRole('button').slice(5).map(b => b.textContent);
    expect(items).toEqual(['Peak hold, off', 'Markers, on', 'Auto range', 'Level range…', 'Display settings…', 'Save as PNG', 'Full screen (F)']);
    await user.click(screen.getByRole('button', { name: 'Peak hold, off' }));
    expect(sdrService.snapshotSettings().peakHold).toBe(true);
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(more);

    await user.click(more);
    expect(screen.getByRole('button', { name: 'Peak hold, on' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Markers, on' }));
    expect(sdrService.snapshotSettings().showMarkers).toBe(false);

    await user.click(more);
    await user.click(screen.getByRole('button', { name: 'Auto range' }));
    expect(sdrService.snapshotSettings().dbMode).toBe('auto');

    // jsdom has no 2d context: Save does nothing, and nothing crashes.
    await user.click(more);
    await user.click(screen.getByRole('button', { name: 'Save as PNG' }));

    const requestFullscreen = vi.fn(() => Promise.resolve());
    Object.defineProperty(container.firstChild, 'requestFullscreen', { value: requestFullscreen, configurable: true });
    await user.click(more);
    await user.click(screen.getByRole('button', { name: 'Full screen (F)' }));
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
  });

  it('the phone stack is 244 px tall (a 308 px card), taller on a taller phone, split between the two rows by the stored ratio', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SdrSpectrum.module.scss'), 'utf8');
    expect(css).toMatch(/@include mobile \{[^}]*height: 244px;/);
    // A phone with the room (390 × 844 and taller) gets a
    // taller stack; the first screen is the e2e's to prove.
    expect(css).toMatch(/@include mobile \{[\s\S]*@media \(min-height: 840px\) \{\s*height: 272px;/);
    expect(css).toMatch(/@include mobile \{[\s\S]*@media \(min-height: 900px\) \{\s*height: 300px;/);
    setMedia({ [MOBILE_QUERY]: true });
    renderSpectrum();
    const spec = screen.getByTestId('sdr-spectrum-overlay').closest('[style*="flex-grow"]');
    expect(spec.style.flexGrow).toBe(String(sdrService.snapshotSettings().spectrumHeightPct));
    expect(screen.getByTestId('sdr-waterfall-row').style.flexGrow).toBe(String(100 - sdrService.snapshotSettings().spectrumHeightPct));
  });
});

describe('the scanner on the spectrum', () => {
  const saved = saveState();
  const savedScan = sdrService.scan;
  const savedBookmarks = sdrService.bookmarks;
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    sdrService.scan = savedScan;
    sdrService.bookmarks = savedBookmarks;
  });

  const publish = patch => {
    sdrService.scan = Object.freeze({ ...SCAN_IDLE, ...patch });
    act(() => { eventBus.emit('sdrScan'); });
  };
  const SWEEP = { state: 'sweeping', fromHz: 144_000_000, toHz: 146_000_000, stepHz: 12_500, channels: 161, vfoId: 'A' };

  it('shows the range, the view info and no overlay for a one-window sweep', () => {
    onTwoMetres();
    renderSpectrum();
    expect(screen.queryByTestId('sdr-scan-range')).toBeNull();
    expect(screen.getByRole('toolbar').textContent).not.toContain('scanning');
    publish(SWEEP);
    expect(screen.getByRole('toolbar')).toHaveTextContent('scanning 144.000–146.000 · step 12.5 kHz');
    const range = screen.getByTestId('sdr-scan-range');
    expect(range).toHaveAttribute('aria-hidden', 'true');
    // The view is 144.3-146.7 MHz: the range starts at its left edge and covers 1.7 of 2.4 MHz.
    expect(parseFloat(range.style.left)).toBeCloseTo(0, 3);
    expect(parseFloat(range.style.width)).toBeGreaterThan(60);
    expect(parseFloat(range.style.width)).toBeLessThan(80);
    expect(screen.queryByText(/^Sweeping/)).toBeNull();
    publish({ state: 'idle' });
    expect(screen.queryByTestId('sdr-scan-range')).toBeNull();
  });

  it('a Bookmarks or List scan has no step and no range wash', () => {
    onTwoMetres();
    renderSpectrum();
    publish({ ...SWEEP, stepHz: null });
    const info = screen.getByRole('toolbar').textContent;
    expect(info).toContain('scanning 144.000–146.000');
    expect(info).not.toMatch(/step|0 Hz/);
    // First-to-last channel as one band would suggest a range the scan does not sweep.
    expect(screen.queryByTestId('sdr-scan-range')).toBeNull();
  });

  it('flags the held channel', () => {
    onTwoMetres();
    renderSpectrum();
    publish({ ...SWEEP, state: 'holding', hold: { key: 'k', freqHz: 145_625_000, dbfs: -40, resumeInMs: 2000 } });
    const flag = screen.getByTestId('sdr-scan-flag');
    expect(flag).toHaveTextContent('Holding · 145.625');
    expect(flag).toHaveAttribute('aria-hidden', 'true');
    // 145.625 in 144.3..146.7 MHz is 55.2 % across.
    expect(parseFloat(flag.style.left)).toBeCloseTo(55.2, 0);
  });

  it('describes the scan to assistive tech on the spectrum group, by transition', () => {
    onTwoMetres();
    renderSpectrum();
    const group = screen.getByRole('group', { name: 'Spectrum display' });
    expect(group).not.toHaveAccessibleDescription(/Scanning/);
    publish(SWEEP);
    expect(group).toHaveAccessibleDescription(/Scanning 144\.000–146\.000 MHz\./);
    publish({ ...SWEEP, state: 'holding', hold: { key: 'k', freqHz: 145_625_000, dbfs: -40, resumeInMs: 2000 } });
    expect(group).toHaveAccessibleDescription(/Scanning 144\.000–146\.000 MHz, holding on 145\.625 MHz\./);
    publish({ state: 'idle' });
    expect(group).not.toHaveAccessibleDescription(/Scanning/);
  });

  it('puts the Holding flag at the bottom of the screen, clear of the passband labels', () => {
    onTwoMetres();
    renderSpectrum();
    publish({ ...SWEEP, state: 'holding', hold: { key: 'k', freqHz: 145_625_000, dbfs: -40, resumeInMs: 2000 } });
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const flag = css.slice(css.indexOf('.scanFlag {'), css.indexOf('}', css.indexOf('.scanFlag {')));
    expect(flag).toMatch(/bottom:/);
    expect(flag).not.toMatch(/top:/);
  });

  it('says the display is sweeping, and only for a hopping sweep', () => {
    onTwoMetres();
    renderSpectrum();
    publish({ ...SWEEP, toHz: 148_000_000, hops: true });
    const overlay = screen.getByText('Sweeping 144.000–148.000 MHz');
    expect(overlay.closest('[aria-hidden="true"]')).not.toBeNull();
    publish({ ...SWEEP, toHz: 148_000_000, hops: true, state: 'holding', hold: { key: 'k', freqHz: 145_625_000, dbfs: -40, resumeInMs: 1 } });
    expect(screen.queryByText(/^Sweeping/)).toBeNull();
  });

  it('does not re-render the screen on progress-only publishes', () => {
    onTwoMetres();
    let commits = 0;
    renderWithDevice(<Profiler id="s" onRender={() => { commits += 1; }}><SdrSpectrum /></Profiler>, { wrapper: SdrProvider });
    publish(SWEEP);
    publish({ ...SWEEP, progress: 0.01 }); // React may render once more before its bailout applies
    const before = commits;
    for (let i = 2; i < 12; i++) publish({ ...SWEEP, progress: i / 12, sweep: i, hold: null });
    expect(commits).toBe(before);
    // The control: a transition the screen does show (the Holding flag)
    // commits, so the Profiler sees this subtree's own updates and the
    // count above is not empty by construction.
    publish({ ...SWEEP, state: 'holding', hold: { key: 'k', freqHz: 145_625_000, dbfs: -40, resumeInMs: 2000 } });
    expect(screen.getByTestId('sdr-scan-flag')).toBeInTheDocument();
    expect(commits).toBeGreaterThan(before);
  });

  it('draws no flag for a scene, even one marked for the spectrum', () => {
    onTwoMetres();
    sdrService.settings.bookmarksOnSpectrum = true;
    sdrService.bookmarks = [
      { id: 's1', kind: 'scene', name: 'Scene one', freqHz: 145_500_000, mode: null, showOnSpectrum: true },
      { id: 'b1', kind: 'frequency', name: 'Repeater', freqHz: 145_600_000, mode: 'nfm' },
    ];
    renderSpectrum();
    expect(screen.getByText('Repeater')).toBeInTheDocument();
    expect(screen.queryByText('Scene one')).toBeNull();
  });
});

describe('the screen\'s smaller fixes and full screen', () => {
  const saved = saveState();
  const savedStatus = sdrService.status;
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    sdrService.status = savedStatus;
    delete document.fullscreenElement;
  });

  const enterFullscreen = el => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => el });
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
  };
  const leaveFullscreen = () => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
  };

  it('hides a band-plan label its segment cannot hold (label + 8 px), and keeps the name as the segment\'s tip', () => {
    onTwoMetres();
    sdrService.settings.bandPlan = true;
    // Widths stubbed: the 1000 px track shares out by the segments' style
    // widths, a label is 7 px a character.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      let width = 0;
      if (this.hasAttribute?.('data-band-label')) width = this.textContent.length * 7;
      else if (this.hasAttribute?.('data-band-seg')) width = parseFloat(this.style.width) * 10;
      return { left: 0, top: 0, right: width, bottom: 14, width, height: 14, x: 0, y: 0 };
    });
    renderSpectrum();
    const segments = [...document.querySelectorAll('[data-band-seg]')];
    expect(segments.length).toBeGreaterThan(3);
    let hidden = 0;
    let shown = 0;
    for (const seg of segments) {
      const label = seg.querySelector('[data-band-label]');
      expect(seg.getAttribute('title')).toBe(label.textContent);
      const tight = label.textContent.length * 7 + 8 > parseFloat(seg.style.width) * 10;
      expect(seg.hasAttribute('data-tight')).toBe(tight);
      if (tight) hidden += 1;
      else shown += 1;
    }
    expect(hidden).toBeGreaterThan(0);
    expect(shown).toBeGreaterThan(0);
    rect.mockRestore();
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    expect(css).toMatch(/\.band\[data-tight\] \.bandLabel \{\s*visibility: hidden;/);
  });

  it('band labels are measured once per animation frame while the view pans, not per pan step', () => {
    onTwoMetres();
    sdrService.zoomSpectrum('in'); // room to pan inside the capture
    sdrService.settings.bandPlan = true;
    const frames = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    let measured = 0;
    const real = Element.prototype.getBoundingClientRect;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      if (this.hasAttribute?.('data-band-label')) measured += 1;
      return real.call(this);
    });
    renderSpectrum();
    act(() => frames.splice(0).forEach(cb => cb(0)));
    const labels = document.querySelectorAll('[data-band-label]').length;
    expect(labels).toBeGreaterThan(0);
    measured = 0;
    // Ten small pans before the next frame: one measuring pass at most.
    for (let i = 1; i <= 10; i++) act(() => sdrService.setViewCenter(sdrService.view.centerHz + 1_000));
    expect(measured).toBe(0);
    act(() => frames.splice(0).forEach(cb => cb(0)));
    expect(measured).toBeLessThanOrEqual(document.querySelectorAll('[data-band-label]').length);
    expect(measured).toBeGreaterThan(0);
    rect.mockRestore();
  });

  // The snowflake did not read as "freeze the
  // display"; a circled pause does, and stays a toggle (aria-pressed).
  it('Freeze is a circled pause and Markers a flag, each with a label tip', async () => {
    const { CirclePause, Flag } = await import('lucide-react');
    renderSpectrum();
    const freeze = screen.getByRole('button', { name: 'Freeze' });
    const markers = screen.getByRole('button', { name: 'Markers' });
    expect(freeze).toHaveAttribute('aria-pressed', 'false');
    const probe = renderWithDevice(<><CirclePause data-testid="probe-pause" /><Flag data-testid="probe-flag" /></>);
    expect(freeze.querySelector('svg').innerHTML).toBe(probe.getByTestId('probe-pause').innerHTML);
    expect(markers.querySelector('svg').innerHTML).toBe(probe.getByTestId('probe-flag').innerHTML);
    for (const [button, name] of [[freeze, 'Freeze'], [markers, 'Markers']]) {
      act(() => button.focus());
      const tip = button.closest('span').parentElement.querySelector('[data-infotip-open]');
      expect(tip).not.toBeNull();
      expect(tip).toHaveTextContent(name);
      expect(tip).toHaveAttribute('aria-hidden', 'true');
      act(() => button.blur());
    }
  });

  it('the axes and the view info are set in mono-small', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const rule = name => css.slice(css.indexOf(`.${name} {`), css.indexOf('}', css.indexOf(`.${name} {`)));
    for (const name of ['dbTick', 'freqTick', 'timeTick']) expect(rule(name)).toMatch(/@include type\('mono-small'\);/);
    const toolbar = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumToolbar.module.scss'), 'utf8');
    const at = toolbar.indexOf('\n.viewInfo {');
    const info = toolbar.slice(at, toolbar.indexOf('}', at));
    expect(info).toMatch(/@include type\('mono-small'\);/);
    // Never cut: it wraps instead of an ellipsis.
    expect(info).not.toMatch(/text-overflow|nowrap/);
  });

  it('in full screen the card takes the full-screen layout, a read-only tuning header and the real toast stack', () => {
    onTwoMetres();
    sdrService.status = SDR_STATUS.RUNNING;
    const undo = vi.fn();
    const control = makeDeviceControl({ toast: { toasts: [{ id: 1, message: 'VFO B removed', type: 'info', action: { label: 'Undo', onClick: undo }, live: null }] } });
    const { container } = renderWithDevice(<><SdrSpectrum /><ToastStack /></>, { wrapper: SdrProvider, control });
    const card = container.querySelector('[data-sdr-spectrum]');
    expect(card.className).not.toMatch(/fullscreen/);
    expect(screen.queryByTestId('sdr-fullscreen-header')).toBeNull();
    // The page's toast stack, outside the card while it is not full screen.
    expect(card.contains(screen.getByText('VFO B removed'))).toBe(false);

    enterFullscreen(card);
    expect(card.className).toMatch(/fullscreen/);
    const header = screen.getByTestId('sdr-fullscreen-header');
    const vfo = sdrService.getActiveVfo();
    expect(header).toHaveTextContent(vfo.id);
    expect(header).toHaveTextContent(formatFreqGrouped(vfo.freqHz));
    expect(header).toHaveTextContent('NFM');
    sdrService.getActiveVfo().squelchEnabled = false;
    act(() => sdrService.emitVfos());
    expect(header).toHaveTextContent(/Squelch\s*Off/);
    act(() => sdrService.setVfoSquelchEnabled(vfo.id, true));
    act(() => eventBus.emit('sdrLevels', { [vfo.id]: { dbfs: -40, open: true, floor: -100, stereo: false, outside: false } }));
    expect(header).toHaveTextContent(/Squelch\s*Open/);
    act(() => eventBus.emit('sdrLevels', { [vfo.id]: { dbfs: -110, open: false, floor: -100, stereo: false, outside: false } }));
    expect(header).toHaveTextContent(/Squelch\s*Closed/);
    // The level is a bar without numbers, hidden from assistive tech.
    const bar = header.querySelector('[data-fullscreen-level]');
    expect(bar.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(bar.textContent).toBe('');

    // The page's own toast stack moved into the card: its
    // live regions, once (nothing mirrored, nothing aria-hidden), and its
    // actions work in full screen.
    const message = screen.getByText('VFO B removed');
    expect(card.contains(message)).toBe(true);
    expect(message.closest('[aria-hidden="true"]')).toBeNull();
    expect(message.closest('[role="status"]')).not.toBeNull();
    expect(screen.getAllByText('VFO B removed')).toHaveLength(1);
    expect(screen.queryByTestId('sdr-fullscreen-toasts')).toBeNull();
    act(() => within(card).getByRole('button', { name: 'Undo' }).click());
    expect(undo).toHaveBeenCalledTimes(1);
    expect(control.toast.dismissToast).toHaveBeenCalledWith(1);

    // The button now leaves full screen, and so does F.
    const exit = vi.fn(() => Promise.resolve());
    document.exitFullscreen = exit;
    act(() => screen.getByRole('button', { name: 'Exit full screen (F)' }).click());
    expect(exit).toHaveBeenCalledTimes(1);
    act(() => eventBus.emit('sdrFullscreenRequest'));
    expect(exit).toHaveBeenCalledTimes(2);
    // Escape leaves it too (2.1.2), even when a tip takes the key for itself.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(exit).toHaveBeenCalledTimes(3);
    delete document.exitFullscreen;

    leaveFullscreen();
    expect(card.className).not.toMatch(/fullscreen/);
    expect(screen.queryByTestId('sdr-fullscreen-header')).toBeNull();
    // Back on the page.
    expect(card.contains(screen.getByText('VFO B removed'))).toBe(false);
    expect(screen.getByRole('button', { name: 'Full screen (F)' })).toBeInTheDocument();
  });

  it('the toast stack: a focused toast action keeps focus as the stack moves into the card, and a stack mounted during full screen starts there', () => {
    onTwoMetres();
    const undo = vi.fn();
    const control = makeDeviceControl({ toast: { toasts: [{ id: 7, message: 'VFO B removed', type: 'info', action: { label: 'Undo', onClick: undo }, live: null }] } });
    const { container, unmount } = renderWithDevice(<><SdrSpectrum /><ToastStack /></>, { wrapper: SdrProvider, control });
    const card = container.querySelector('[data-sdr-spectrum]');
    const frames = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
    act(() => screen.getByRole('button', { name: 'Undo' }).focus());
    enterFullscreen(card);
    act(() => frames.splice(0).forEach(cb => cb(0)));
    const moved = within(card).getByRole('button', { name: 'Undo' });
    expect(moved).toHaveFocus();
    unmount();

    // Mounted while a toast host is already full screen: it starts inside it.
    const host = document.createElement('div');
    host.setAttribute('data-toast-host', '');
    document.body.append(host);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => host });
    renderWithDevice(<ToastStack />, { control });
    expect(host).toHaveTextContent('VFO B removed');
    host.remove();
  });

  it('another element in full screen is not this card\'s full screen', () => {
    const { container } = renderSpectrum();
    enterFullscreen(document.body);
    expect(container.querySelector('[data-sdr-spectrum]').className).not.toMatch(/fullscreen/);
    expect(screen.queryByTestId('sdr-fullscreen-header')).toBeNull();
  });

  it('fills its section inside a column marked data-sdr-fill (the desktop frame); without it the clamp stays', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SdrSpectrum.module.scss'), 'utf8');
    // The section's height is the card's (the column's rule).
    expect(css).toMatch(/:global\(\[data-sdr-fill\]\) \.spectrum \{[^}]*flex: 1 1 auto;[^}]*min-height: 0;/);
    expect(css).toMatch(/:global\(\[data-sdr-fill\]\) \.spectrum \.stack \{[^}]*flex: 1 1 auto;[^}]*height: auto;/);
    // A taller spectrum: tablets give the stack 64 %
    // of the window, up to 760 px (was 56 %, 620 px); 380 px stays the floor.
    expect(css).toMatch(/height: clamp\(380px, 64vh, 760px\);/);
    expect(css).toMatch(/\.fullscreen,\s*\.spectrum:fullscreen \{[^}]*height: 100dvh;[^}]*width: 100vw;/);
  });

  // The spectrum was still far too low in a
  // window-height frame: the desktop is a scrolling page; the card fills the rest of
  // the first screen under the VFO bar, never under 560 px; the Output
  // section follows below (open for good). The geometry is
  // e2e/specs/sdr/layout.spec.mjs.
  it('fills the first screen under the VFO bar on a desktop, at least 560 px; no share with the Output section', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrCenterColumn/SdrCenterColumn.module.scss'), 'utf8');
    const block = css.slice(css.indexOf('.column[data-sdr-fill] {'));
    expect(block).toMatch(/> \.fill \{[^}]*height: max\(560px, calc\(100dvh - var\(--sdr-chrome\) - var\(--sdr-tune-h, 0px\) - var\(--space-4\) \* 3\)\);/);
    expect(block).not.toMatch(/flex: 2 1 0/);
    expect(block).not.toMatch(/60vh/);
    const card = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SdrSpectrum.module.scss'), 'utf8');
    expect(card).not.toMatch(/60vh/);
  });

  it('starts the plot split at 40 % spectrum, one of the offered options', async () => {
    const { SPECTRUM_HEIGHT_DEFAULT_PCT, SPECTRUM_HEIGHT_OPTIONS_PCT } = await import('@/sdr/tuning');
    expect(SPECTRUM_HEIGHT_DEFAULT_PCT).toBe(40);
    expect(SPECTRUM_HEIGHT_OPTIONS_PCT).toEqual([25, 35, 40, 50, 65]);
  });

  it('lays itself out at any height from 320 px: only the stack gives way, never the toolbar (at 1280)', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SdrSpectrum.module.scss'), 'utf8');
    expect(css).toMatch(/\.spectrum > :not\(\.stack\) \{\s*flex: none;/);
    // Held under that in a short window (200 px), it never paints
    // outside itself (the waterfall took the Output bar's clicks).
    expect(css).toMatch(/:global\(\[data-sdr-fill\]\) \.spectrum \{[^}]*overflow: clip;/);
  });

  it('the frequency axis never reaches past the canvas width, not even for the first frame after a resize (a 390 → 320 px resize)', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const track = css.slice(css.indexOf('.freqTrack {'), css.indexOf('\n}', css.indexOf('.freqTrack {')));
    expect(track).toMatch(/overflow-x: clip;/);
  });

  it('the actions menu stays in the unobscured band of the window: under the sticky chrome, above the BottomBar (phone sweep, 320 × 568)', () => {
    const html = document.documentElement;
    const was = { top: html.style.scrollPaddingTop, bottom: html.style.scrollPaddingBottom, h: window.innerHeight };
    html.style.scrollPaddingTop = '109px';
    html.style.scrollPaddingBottom = '96px';
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 568 });
    try {
      const rect = (top, bottom) => ({ getBoundingClientRect: () => ({ left: 0, top, right: 320, bottom, width: 320, height: bottom - top }) });
      // The canvas wrap at 90 px, the spectrum + waterfall box 90 … 700 px.
      const anchor = actionsAnchor({ rx: 0.5, y: 8 }, rect(90, 300), rect(90, 700));
      expect(anchor.bounds.top).toBe(109 - 90);
      expect(anchor.bounds.bottom).toBe(568 - 96 - 90);
      // A press under the sticky chrome opens the menu below it.
      expect(anchor.y).toBe(109 - 90);
    } finally {
      html.style.scrollPaddingTop = was.top;
      html.style.scrollPaddingBottom = was.bottom;
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: was.h });
    }
  });

  it('on touch the split sits right under the zoom bar: no dead band (2.7)', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/features/sdr/SdrSpectrum/SpectrumScreen.module.scss'), 'utf8');
    const zoom = css.slice(css.indexOf('.zoomRow {'), css.indexOf('\n}', css.indexOf('.zoomRow {')));
    expect(zoom).toMatch(/@include touch \{\s*padding: 17px 0 0;/);
  });
});


/* Contract: the airports the Aviation body lists, as a strip under
 * the band plan: a tick per carrier in view and its name where it fits
 * (hidden, not cut, when the next label or the end is too close),
 * nothing while there are none. The strip follows 'sdrAviationLabels'
 * alone: a labels change renders it and not the screen; the screen's other
 * renders do not reach it unless the view moved. */
describe('airport labels on the spectrum', () => {
  const saved = saveState();
  afterEach(() => {
    restoreState(JSON.parse(JSON.stringify(saved)));
    clearAviationLabels();
    vi.restoreAllMocks();
  });
  const LABELS = [
    { freqHz: 145_100_000, text: 'TEST TWR', spacing: 25 },
    { freqHz: 145_102_000, text: 'TEST GND', spacing: 25 },
    { freqHz: 145_900_000, text: 'TEST APP', spacing: 8.33 },
    { freqHz: 150_000_000, text: 'OUTSIDE', spacing: 25 },
  ];

  it('fits labels left to right with 8 px to spare, never past the end', () => {
    expect(fitAirportLabels([{ x: 0, w: 50 }, { x: 40, w: 50 }, { x: 60, w: 30 }, { x: 280, w: 30 }], 300))
      .toEqual([true, false, true, false]);
    expect(fitAirportLabels([{ x: 0, w: 50 }, { x: 57, w: 10 }, { x: 58, w: 10 }], 300)).toEqual([true, false, true]);
    // The 8 px count at the end too: 280 + 15 + 8 > 300.
    expect(fitAirportLabels([{ x: 280, w: 15 }], 300)).toEqual([false]);
    expect(fitAirportLabels([{ x: 277, w: 15 }], 300)).toEqual([true]);
  });

  it('draws nothing without labels, and the ones in view with their names', () => {
    onTwoMetres();
    renderSpectrum();
    expect(screen.queryByTestId('sdr-airport-labels')).toBeNull();
    act(() => setAviationLabels(LABELS));
    const strip = screen.getByTestId('sdr-airport-labels');
    expect(strip).toHaveAttribute('aria-hidden', 'true');
    const drawn = [...strip.querySelectorAll('[data-air-label]')].map(el => el.dataset.airText);
    expect(drawn).toEqual(['TEST TWR', 'TEST GND', 'TEST APP']);
    act(() => clearAviationLabels());
    expect(screen.queryByTestId('sdr-airport-labels')).toBeNull();
  });

  it('hides a name that has no room (the neighbour 2 kHz away), not cuts it', () => {
    onTwoMetres();
    const rect = (width) => ({ width, height: 14, top: 0, left: 0, right: width, bottom: 14, x: 0, y: 0, toJSON: () => ({}) });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      if (this.hasAttribute?.('data-air-name')) return rect(64);
      if (this.parentElement?.dataset?.testid === 'sdr-airport-labels') return rect(1000);
      return rect(1000);
    });
    renderSpectrum();
    act(() => setAviationLabels(LABELS));
    const tight = name => screen.getByTestId('sdr-airport-labels').querySelector(`[data-air-text="${name}"]`).hasAttribute('data-tight');
    expect(tight('TEST TWR')).toBe(false);
    expect(tight('TEST GND')).toBe(true);
    expect(tight('TEST APP')).toBe(false);
  });

  it('a labels change renders the strip, not the screen; unrelated settings render the screen, not the strip (positive controls both ways)', () => {
    onTwoMetres();
    renderSpectrum();
    act(() => setAviationLabels(LABELS));
    let before = { ...counted };
    // Unrelated settings: the screen renders (VfoFlags counts), the strip does not.
    act(() => sdrService.setVolume?.(0.3));
    act(() => eventBus.emit('sdrSettings', sdrService.snapshotSettings()));
    expect(counted.flags).toBeGreaterThan(before.flags);
    expect(counted.labels).toBe(before.labels);
    // A labels change: the strip renders, the screen does not.
    before = { ...counted };
    act(() => setAviationLabels([...LABELS, { freqHz: 145_500_000, text: 'NEW TWR', spacing: 25 }]));
    expect(counted.labels).toBeGreaterThan(before.labels);
    expect(counted.flags).toBe(before.flags);
    expect(screen.getByTestId('sdr-airport-labels').querySelector('[data-air-text="NEW TWR"]')).not.toBeNull();
  });

  it('measures the names again once the web fonts are in (a fallback font\'s widths would stay)', async () => {
    onTwoMetres();
    let fontsReady;
    const ready = new Promise(resolve => { fontsReady = resolve; });
    const fonts = document.fonts;
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready } });
    let nameWidth = 400;
    const rect = width => ({ width, height: 14, top: 0, left: 0, right: width, bottom: 14, x: 0, y: 0, toJSON: () => ({}) });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      return this.hasAttribute?.('data-air-name') ? rect(nameWidth) : rect(1000);
    });
    try {
      renderSpectrum();
      act(() => setAviationLabels([{ freqHz: 145_900_000, text: 'TEST APP', spacing: 25 }]));
      const node = () => screen.getByTestId('sdr-airport-labels').querySelector('[data-air-text="TEST APP"]');
      // Too wide with the fallback font: hidden.
      expect(node().hasAttribute('data-tight')).toBe(true);
      nameWidth = 60;
      await act(async () => { fontsReady(); await ready; });
      expect(node().hasAttribute('data-tight')).toBe(false);
    } finally {
      Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    }
  });
});
