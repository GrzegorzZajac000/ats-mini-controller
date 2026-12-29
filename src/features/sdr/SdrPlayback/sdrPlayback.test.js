/* Contract: the file session's transport bar. It renders
 * only while a file plays, as ONE element of SdrCenterColumn that a
 * presentation flip does not remount; Play/Pause calls the façade once per
 * press and keeps focus while its name swaps; the position slider's keys
 * seek (arrows 1 s, PageUp/PageDown 10 s, Home/End); its aria-valuetext
 * holds while it has keyboard focus during playback and follows a key, a
 * seek and a pause; Loop is aria-pressed; Speed's items carry the reason
 * while a capture or a scan holds the speed, and away from 1× the bar says
 * audio plays at 1× only; a refusal from the façade toasts once. The
 * service is the real singleton with its transport methods stubbed: the
 * file session itself is pinned in tests/unit/sdrFileSession*.test.js. */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrCenterColumn from '../SdrCenterColumn/SdrCenterColumn';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';
import { REPEAT_MS } from '../failureToast';
import PlaybackBar from './PlaybackBar';
import { clockText, resetPlaybackStore } from './usePlayback';

/** A file session's state as SdrService#getPlaybackState answers it, driven by the test. */
function fakeTransport(over = {}) {
  const state = {
    playing: true,
    ended: false,
    durationSec: 605,
    loop: false,
    speed: 1,
    speeds: [0.5, 1, 2, 4],
    canSeek: true,
    seekReason: null,
    speedReason: null,
    seekEpoch: 0,
    positionSec: 83,
    ...over,
  };
  const structural = () => {
    const { positionSec: _p, ...rest } = state;
    return rest;
  };
  const emit = () => act(() => eventBus.emit('sdrPlayback', structural()));
  const calls = {
    toggle: vi.spyOn(sdrService, 'togglePlayback').mockImplementation(async () => {
      state.playing = !state.playing;
      emit();
      return { ok: true };
    }),
    seek: vi.spyOn(sdrService, 'seekPlayback').mockImplementation(async sec => {
      state.positionSec = sec;
      state.seekEpoch += 1;
      eventBus.emit('sdrPlayback', structural());
      return { ok: true };
    }),
    loop: vi.spyOn(sdrService, 'setPlaybackLoop').mockImplementation(async on => {
      state.loop = on;
      eventBus.emit('sdrPlayback', structural());
      return { ok: true };
    }),
    speed: vi.spyOn(sdrService, 'setPlaybackSpeed').mockImplementation(async x => {
      state.speed = x;
      eventBus.emit('sdrPlayback', structural());
      return { ok: true };
    }),
  };
  vi.spyOn(sdrService, 'getPlaybackState').mockImplementation(() => (state.closed ? null : { ...state }));
  const tick = sec => {
    state.positionSec = sec;
    act(() => eventBus.emit('sdrPlaybackClock', { positionSec: sec }));
  };
  const set = patch => {
    Object.assign(state, patch);
    emit();
  };
  return { state, calls, tick, set, emit };
}

const bar = () => screen.getByTestId('sdr-playback-bar');
const position = () => within(bar()).getByRole('slider', { name: 'Position' });

describe('the transport bar', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  beforeEach(() => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    resetPlaybackStore();
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    resetMedia();
    resetLostStore();
    resetPlaybackStore();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows nothing outside a file session', () => {
    vi.spyOn(sdrService, 'getPlaybackState').mockReturnValue(null);
    renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    expect(screen.queryByTestId('sdr-playback-bar')).toBeNull();
  });

  it('appears and goes with the file session, named and described by its length', () => {
    const transport = fakeTransport({ closed: true });
    renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    expect(screen.queryByTestId('sdr-playback-bar')).toBeNull();
    transport.set({ closed: false });
    expect(bar()).toHaveAccessibleName('Playback');
    expect(bar()).toHaveAccessibleDescription('Length 10:05');
    transport.state.closed = true;
    act(() => eventBus.emit('sdrPlayback', null));
    expect(screen.queryByTestId('sdr-playback-bar')).toBeNull();
  });

  it('is ONE element of the centre column, between the VFO bar and the spectrum, kept across a flip', () => {
    fakeTransport();
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    const first = bar();
    const order = [...screen.getByTestId('sdr-center-column').querySelectorAll('[data-testid="sdr-tune-section"], [data-testid="sdr-playback-bar"], [data-testid="sdr-spectrum-section"]')]
      .map(el => el.dataset.testid);
    expect(order).toEqual(['sdr-tune-section', 'sdr-playback-bar', 'sdr-spectrum-section']);
    act(() => setMedia({ [MOBILE_QUERY]: true }));
    expect(screen.getAllByTestId('sdr-playback-bar')).toHaveLength(1);
    expect(bar()).toBe(first);
    act(() => setMedia({ [MOBILE_QUERY]: false }));
    expect(bar()).toBe(first);
  });

  it('Play/Pause calls the façade once per press, swaps its name and keeps focus', async () => {
    const transport = fakeTransport();
    const { user } = renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    const button = within(bar()).getByRole('button', { name: 'Pause' });
    await user.click(button);
    expect(transport.calls.toggle).toHaveBeenCalledTimes(1);
    expect(within(bar()).getByRole('button', { name: 'Play' })).toBe(button);
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(transport.calls.toggle).toHaveBeenCalledTimes(2);
    expect(button).toHaveAccessibleName('Pause');
    expect(button).toHaveFocus();
  });

  it('the slider keys seek: arrows 1 s, PageUp/PageDown 10 s, Home and End', () => {
    const transport = fakeTransport({ playing: false });
    renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    const slider = position();
    const press = key => act(() => { fireEvent.keyDown(slider, { key }); });
    press('ArrowRight');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(84);
    press('ArrowLeft');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(83);
    press('PageUp');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(93);
    press('PageDown');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(83);
    press('ArrowUp');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(84);
    press('ArrowDown');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(83);
    press('End');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(605);
    press('Home');
    expect(transport.calls.seek).toHaveBeenLastCalledWith(0);
    expect(transport.calls.seek).toHaveBeenCalledTimes(8);
    expect(slider).toHaveAttribute('aria-valuetext', '0:00 of 10:05');
  });

  it('the −/+ buttons step one second (the single-pointer way, 2.5.7)', async () => {
    const transport = fakeTransport({ playing: false });
    const { user } = renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    await user.click(within(bar()).getByRole('button', { name: /increase.*position/i }));
    expect(transport.calls.seek).toHaveBeenLastCalledWith(84);
  });

  it('aria-valuetext holds while focused during playback, then follows a key, a pause and a seek', async () => {
    const transport = fakeTransport();
    renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    const slider = position();
    expect(slider).toHaveAttribute('aria-valuetext', '1:23 of 10:05');
    act(() => slider.focus());
    for (let i = 1; i <= 10; i++) transport.tick(83 + i);
    expect(slider).toHaveAttribute('aria-valuetext', '1:23 of 10:05');
    expect(slider).toHaveValue('83');
    // The visible (aria-hidden) clock moves on.
    expect(within(bar()).getByText(`${clockText(93)} / 10:05`)).toHaveAttribute('aria-hidden', 'true');
    // A key: the new position, then held again.
    act(() => { fireEvent.keyDown(slider, { key: 'PageUp' }); });
    expect(transport.calls.seek).toHaveBeenLastCalledWith(93);
    expect(slider).toHaveAttribute('aria-valuetext', '1:33 of 10:05');
    transport.tick(94);
    transport.tick(95);
    expect(slider).toHaveAttribute('aria-valuetext', '1:33 of 10:05');
    // A pause: the slider tells where the file is.
    transport.set({ playing: false });
    expect(slider).toHaveAttribute('aria-valuetext', '1:35 of 10:05');
    // Playing again and unfocused: it follows the clock.
    transport.set({ playing: true });
    act(() => slider.blur());
    transport.tick(100);
    expect(slider).toHaveAttribute('aria-valuetext', '1:40 of 10:05');
  });

  it('Loop is a toggle (aria-pressed)', async () => {
    const transport = fakeTransport();
    const { user } = renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    const loop = within(bar()).getByRole('button', { name: 'Loop' });
    expect(loop).toHaveAttribute('aria-pressed', 'false');
    await user.click(loop);
    expect(transport.calls.loop).toHaveBeenCalledWith(true);
    expect(loop).toHaveAttribute('aria-pressed', 'true');
    expect(loop).toHaveFocus();
  });

  it('Speed: the offered speeds, the 1× note away from 1×, reasons while recording or scanning', async () => {
    const transport = fakeTransport();
    const { user } = renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    const trigger = within(bar()).getByRole('button', { name: 'Speed 1×' });
    expect(within(bar()).queryByText('Audio plays at 1× only.')).toBeNull();
    await user.click(trigger);
    const items = [/^0\.5×$/, /^1×/, /^2×$/, /^4×$/].map(name => within(bar()).getByRole('button', { name }));
    expect(items[1]).toHaveTextContent('Current speed');
    await user.click(items[2]);
    expect(transport.calls.speed).toHaveBeenCalledWith(2);
    expect(within(bar()).getByRole('button', { name: 'Speed 2×' })).toBeInTheDocument();
    expect(within(bar()).getByText('Audio plays at 1× only.')).toBeVisible();

    transport.set({ speedReason: 'recording', canSeek: false, seekReason: 'recording' });
    await user.click(within(bar()).getByRole('button', { name: 'Speed 2×' }));
    const half = within(bar()).getByRole('button', { name: /^0\.5×/ });
    expect(half).toHaveAttribute('aria-disabled', 'true');
    expect(half).toHaveAccessibleDescription('Stop the recording to change the speed.');
    expect(half).not.toBeDisabled();
    transport.calls.speed.mockClear();
    await user.click(half);
    expect(transport.calls.speed).not.toHaveBeenCalled();
    // The slider is held too, focusable, with its reason shown.
    expect(position()).toHaveAttribute('aria-disabled', 'true');
    expect(position()).toHaveAccessibleDescription('Seeking is off while recording.');
    expect(screen.getByText('Seeking is off while recording.')).toBeVisible();

    // (The list is still open: an unavailable item does not close it.)
    transport.set({ speedReason: 'scanning', canSeek: true, seekReason: null });
    expect(within(bar()).getByRole('button', { name: /^4×/ })).toHaveAccessibleDescription('Stop the scan to change the speed.');
  });

  it('the speed reads in the page\'s decimal', async () => {
    // Covered through the formatter: 0.5 is "0,5×" in pl (sdrFormatter).
    const { speedText } = await import('./SpeedMenu');
    const { sdrFormatter } = await import('@/functions/sdrFormat');
    expect(speedText(sdrFormatter('pl'), 0.5)).toBe('0,5×');
    expect(speedText(sdrFormatter('en'), 0.5)).toBe('0.5×');
    expect(speedText(sdrFormatter('de'), 2)).toBe('2×');
  });

  it('a refusal from the façade toasts once (showOnce), politely', async () => {
    const transport = fakeTransport();
    transport.calls.seek.mockResolvedValue({ ok: false, reason: 'recording' });
    const { control, user } = renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    const slider = position();
    await act(async () => { fireEvent.keyDown(slider, { key: 'ArrowRight' }); });
    await act(async () => { fireEvent.keyDown(slider, { key: 'ArrowRight' }); });
    await act(async () => { fireEvent.keyDown(slider, { key: 'PageUp' }); });
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).toHaveBeenCalledWith('Stop the recording to seek in the file.', 'warning', REPEAT_MS, null, { live: 'polite' });
    transport.calls.speed.mockResolvedValue({ ok: false, reason: 'scanning' });
    // The menu's press goes through the same guard.
    await user.click(within(bar()).getByRole('button', { name: 'Speed 1×' }));
    await user.click(within(bar()).getByRole('button', { name: /^2×/ }));
    expect(control.toast.showToast).toHaveBeenLastCalledWith('Stop the scan to change the speed.', 'warning', REPEAT_MS, null, { live: 'polite' });
  });

  it('the bar going away with focus on it (the file lost) leaves focus on the frequency field, never <body>', async () => {
    const transport = fakeTransport();
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    const button = within(bar()).getByRole('button', { name: 'Pause' });
    act(() => button.focus());
    transport.state.closed = true;
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-24T12:00:00.000Z', recordingSaved: false }));
    expect(screen.queryByTestId('sdr-playback-bar')).toBeNull();
    await act(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveAttribute('data-sdr-freq');
  });
});
