/* Contract: the display
 * settings (DisplayBody, in the spectrum toolbar's dialog) and the
 * recording settings (RecordingBody, beside Record) left the rail, so no
 * SurfaceShownProvider hides them any more. They must not wake for what
 * ticks while their dialog is closed: the level range (`sdrDbRange`) and
 * the live session (`sdrRecordings`). Each body is wrapped in a Profiler
 * here (their readers are useSyncExternalStore, which a Profiler counts);
 * the open case is the positive control that proves the counter moves. */
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../utils/contexts';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import SdrSpectrum from '@/features/sdr/SdrSpectrum/SdrSpectrum';
import SdrTuning from '@/features/sdr/SdrTuning/SdrTuning';

const { commits, counted } = vi.hoisted(() => {
  const { createElement, Profiler: P } = require('react');
  const tally = { display: 0, recording: 0 };
  const wrap = (name, Real) => function Counted(props) {
    return createElement(P, { id: name, onRender: () => { tally[name] += 1; } }, createElement(Real, props));
  };
  return { commits: tally, counted: wrap };
});
vi.mock('@/features/sdr/SdrSettingsRail/DisplayBody', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: counted('display', real.default) };
});
vi.mock('@/features/sdr/SdrSettingsRail/RecordingBody', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: counted('recording', real.default) };
});

const saved = { status: sdrService.status, recordings: sdrService.recordings, measuredDbRange: sdrService.measuredDbRange };
afterEach(() => {
  Object.assign(sdrService, saved);
  commits.display = 0;
  commits.recording = 0;
});

const rangeTick = i => {
  sdrService.measuredDbRange = { top: -20 - i, bottom: -110 + i };
  eventBus.emit('sdrDbRange', sdrService.measuredDbRange);
};
const recordingTick = i => {
  sdrService.recordings = [{
    id: 'rec-1', status: 'active', fileName: 'capture.wav', durationSec: i, bytes: 1000 * i, paused: false, saving: false,
  }];
  eventBus.emit('sdrRecordings', sdrService.recordings);
};
const ticks = (tick, from) => { for (let i = from; i < from + 10; i += 1) act(() => tick(i)); };

describe('settings dialog bodies stop ticking while their dialog is closed', () => {
  it('should not render the display settings for level-range ticks while closed, and should while open', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    const { user } = renderWithDevice(<SdrSpectrum />, { wrapper: SdrProvider });
    ticks(rangeTick, 1);
    expect(commits.display).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Display settings' }));
    const opened = commits.display;
    expect(opened).toBeGreaterThan(0);
    ticks(rangeTick, 20);
    expect(commits.display).toBeGreaterThan(opened);

    await user.click(screen.getByRole('button', { name: 'Close' }));
    const closed = commits.display;
    ticks(rangeTick, 40);
    expect(commits.display).toBe(closed);
  });

  it('should not render the recording settings for session ticks while closed, and should while open', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING });
    const { user } = renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    ticks(recordingTick, 1);
    expect(commits.recording).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Recording settings' }));
    const opened = commits.recording;
    expect(opened).toBeGreaterThan(0);
    ticks(recordingTick, 20);
    expect(commits.recording).toBeGreaterThan(opened);

    await user.click(screen.getByRole('button', { name: 'Close' }));
    const closed = commits.recording;
    ticks(recordingTick, 40);
    expect(commits.recording).toBe(closed);
  });
});
