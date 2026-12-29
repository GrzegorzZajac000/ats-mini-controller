/* Contract: the playback position ticks at 4 Hz on its own event
 * ('sdrPlaybackClock'), never through the session. Hidden, its reader does
 * not listen: 20 clock ticks render it 0 times; shown, they render it
 * (positive control: a counter that never moves proves nothing).
 * The VFO bar, beside the transport in the centre
 * column, renders 0 times over the ticks; a session change renders it
 * (positive control). Counted through pass-through module mocks, not a
 * <Profiler>. */
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrCenterColumn from '../SdrCenterColumn/SdrCenterColumn';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { SurfaceShownProvider } from '../surfaceShown';
import { resetLostStore } from '../useReconnectLost';
import PlaybackBar from './PlaybackBar';
import { resetPlaybackStore } from './usePlayback';

const counts = vi.hoisted(() => ({ position: 0, vfoBar: 0 }));

vi.mock('./PlaybackPosition', async importOriginal => {
  const real = await importOriginal();
  const { memo } = await import('react');
  const inner = real.default.type;
  return { ...real, default: memo(props => { counts.position += 1; return inner(props); }) };
});
vi.mock('../SdrTuning/VfoBar', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: props => { counts.vfoBar += 1; return real.default(props); } };
});

const STATE = {
  playing: true, ended: false, durationSec: 600, loop: false, speed: 1, speeds: [0.5, 1, 2],
  canSeek: true, seekReason: null, speedReason: null, seekEpoch: 0,
};
let position = 0;

const ticks = n => {
  for (let i = 0; i < n; i++) {
    position += 1;
    act(() => eventBus.emit('sdrPlaybackClock', { positionSec: position }));
  }
};
const reset = () => { for (const key of Object.keys(counts)) counts[key] = 0; };

describe('the playback clock renders only its reader, only while shown', () => {
  const saved = { status: sdrService.status, error: sdrService.error, volume: sdrService.settings.volume };
  beforeEach(() => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    position = 10;
    vi.spyOn(sdrService, 'getPlaybackState').mockImplementation(() => ({ ...STATE, positionSec: position }));
    resetPlaybackStore();
    reset();
  });
  afterEach(() => {
    Object.assign(sdrService, { status: saved.status, error: saved.error });
    sdrService.settings.volume = saved.volume;
    resetMedia();
    resetLostStore();
    resetPlaybackStore();
    vi.restoreAllMocks();
  });

  it('hidden: 20 ticks render the position reader 0 times; shown: they do', () => {
    const view = renderWithDevice(
      <SurfaceShownProvider value={false}><PlaybackBar /></SurfaceShownProvider>,
      { wrapper: SdrProvider },
    );
    expect(screen.getByTestId('sdr-playback-bar')).toBeInTheDocument();
    reset();
    ticks(20);
    expect(counts.position).toBe(0);
    view.rerender(<SurfaceShownProvider value><PlaybackBar /></SurfaceShownProvider>);
    reset();
    ticks(20);
    expect(counts.position).toBeGreaterThan(0);
  });

  it('a quarter-second clock renders the reader once a second, not four times', () => {
    renderWithDevice(<PlaybackBar />, { wrapper: SdrProvider });
    // One render (StrictMode may double it) for one new second…
    reset();
    act(() => eventBus.emit('sdrPlaybackClock', { positionSec: 11 }));
    const perSecond = counts.position;
    expect(perSecond).toBeGreaterThan(0);
    // …and eight quarter-second ticks over the next two seconds give two.
    reset();
    for (let i = 1; i <= 8; i++) act(() => eventBus.emit('sdrPlaybackClock', { positionSec: 11 + i * 0.25 }));
    expect(counts.position).toBe(2 * perSecond);
  });

  it('the VFO bar renders 0 times over 20 ticks; a session change renders it', () => {
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-playback-bar')).toBeInTheDocument();
    reset();
    ticks(20);
    expect(counts.vfoBar).toBe(0);
    expect(counts.position).toBeGreaterThan(0);
    act(() => sdrService.setVolume(sdrService.settings.volume === 0 ? 40 : 0));
    expect(counts.vfoBar).toBeGreaterThan(0);
  });
});
