import { act, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { renderWithIntl } from '../../../tests/utils/render';
import { SdrProvider } from './SdrProvider/SdrProvider';
import { useRecordingsLive } from './useRecordingsLive';

function Probe() {
  const live = useRecordingsLive();
  return (
    <>
      <p data-testid="live">{live.recording ? `REC ${live.durationSec} ${live.bytes} ${live.paused}` : 'idle'}</p>
      <p data-testid="counts">{`${live.list.length} ${live.active.length}`}</p>
    </>
  );
}

const saved = sdrService.recordings;
afterEach(() => { sdrService.recordings = saved; });

it('follows the fast recordings channel between structural changes', () => {
  renderWithIntl(<Probe />, { wrapper: SdrProvider });
  expect(screen.getByTestId('live')).toHaveTextContent('idle');
  let entry;
  act(() => { entry = sdrService.addRecording({ fileName: 'a.wav', format: 'Audio' }); });
  act(() => { sdrService.updateRecordingProgress(entry.id, { durationSec: 133, bytes: 6_400_000 }); });
  expect(screen.getByTestId('live')).toHaveTextContent('REC 133 6400000 false');
  act(() => { sdrService.setRecordingPaused(entry.id, true); });
  expect(screen.getByTestId('live')).toHaveTextContent('REC 133 6400000 true');
  act(() => { sdrService.finishRecording(entry.id, { durationSec: 134, bytes: 6_500_000 }); });
  expect(screen.getByTestId('live')).toHaveTextContent('idle');
  expect(screen.getByTestId('counts')).toHaveTextContent('1 0');
});

it('an audio + IQ session is one recording: the longer duration, the summed bytes, paused if either is', () => {
  renderWithIntl(<Probe />, { wrapper: SdrProvider });
  let audio;
  let iq;
  act(() => {
    audio = sdrService.addRecording({ fileName: 'a.wav', format: 'Audio' });
    iq = sdrService.addRecording({ fileName: 'a-iq.wav', format: 'IQ', kind: 'iq' });
  });
  act(() => {
    sdrService.updateRecordingProgress(audio.id, { durationSec: 12, bytes: 1000 });
    sdrService.updateRecordingProgress(iq.id, { durationSec: 13, bytes: 50_000 });
  });
  expect(screen.getByTestId('live')).toHaveTextContent('REC 13 51000 false');
  expect(screen.getByTestId('counts')).toHaveTextContent('2 2');
  act(() => { sdrService.setRecordingPaused(audio.id, true); });
  expect(screen.getByTestId('live')).toHaveTextContent('REC 13 51000 true');
  act(() => { sdrService.removeRecording(iq.id); });
  expect(screen.getByTestId('live')).toHaveTextContent('REC 12 1000 true');
});

it('mounted while a capture runs, it shows that capture at once (no wait for the next tick)', () => {
  let entry;
  act(() => {
    entry = sdrService.addRecording({ fileName: 'b.wav', format: 'Audio' });
    sdrService.updateRecordingProgress(entry.id, { durationSec: 61, bytes: 2_000 });
  });
  renderWithIntl(<Probe />, { wrapper: SdrProvider });
  expect(screen.getByTestId('live')).toHaveTextContent('REC 61 2000 false');
});

it('a settings change that carries no recordings change does not disturb the list', () => {
  renderWithIntl(<Probe />, { wrapper: SdrProvider });
  let entry;
  act(() => {
    entry = sdrService.addRecording({ fileName: 'c.wav', format: 'Audio' });
    sdrService.updateRecordingProgress(entry.id, { durationSec: 5, bytes: 10 });
  });
  act(() => { eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
  expect(screen.getByTestId('live')).toHaveTextContent('REC 5 10 false');
});

it('lets go of both channels on unmount', () => {
  const count = event => eventBus.listeners[event]?.length ?? 0;
  const before = { recordings: count('sdrRecordings'), settings: count('sdrSettings') };
  const { unmount } = renderWithIntl(<Probe />, { wrapper: SdrProvider });
  expect(count('sdrRecordings')).toBeGreaterThan(before.recordings);
  unmount();
  expect({ recordings: count('sdrRecordings'), settings: count('sdrSettings') }).toEqual(before);
  // Nothing is listening that could re-render a gone component.
  act(() => { sdrService.addRecording({ fileName: 'd.wav', format: 'Audio' }); });
});
