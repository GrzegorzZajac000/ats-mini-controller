/* Contract: the engine's asynchronous recording news (an auto-stop, a
 * schedule miss, a failed write, an IQ file that will not play) toasts
 * whether the recording settings are open or not: the listener lives in the
 * always-mounted workspace body. One toast each, also with RecordingBody
 * mounted (it opens beside the VFO bar's Record button;
 * here it is mounted next to the workspace, as that host does). */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import RecordingBody from '../SdrSettingsRail/RecordingBody';
import SdrWorkspace from './SdrWorkspace';

const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };

describe('recording toasts in the workspace', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, radio: sdrService.radio };
  afterEach(() => {
    Object.assign(sdrService, saved);
    vi.restoreAllMocks();
  });

  function running({ body = false } = {}) {
    Object.assign(sdrService, {
      status: SDR_STATUS.RUNNING,
      error: null,
      deviceInfo: STICK,
      radio: { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null },
    });
    return renderWithDevice(<><SdrWorkspace />{body && <RecordingBody />}</>, { wrapper: SdrProvider });
  }

  it('an auto-stop toasts with the recording settings closed: expected stops politely, a failed write as an alert', async () => {
    const { control } = running();
    await screen.findByTestId('sdr-workspace');
    // The recording settings are not in the tree.
    expect(screen.queryByRole('button', { name: 'Start recording' })).not.toBeInTheDocument();
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'time'));
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'busy'));
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'writeError'));
    expect(control.toast.showToast.mock.calls).toEqual([
      ['Recording stopped — time limit reached.', 'warning', undefined, null, { live: 'polite' }],
      ['Scheduled capture missed — a capture was already running.', 'warning', undefined, null, { live: 'polite' }],
      ['Recording stopped — the write failed.', 'warning'],
    ]);
  });

  it('with the recording settings mounted each auto-stop still toasts once', async () => {
    const { control } = running({ body: true });
    await screen.findByTestId('sdr-workspace');
    expect(screen.getByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'size'));
    expect(control.toast.showToast.mock.calls).toEqual([
      ['Recording stopped — the 200 MB memory limit. Pick a folder for longer captures.', 'warning', undefined, null, { live: 'polite' }],
    ]);
  });

  it('a recording the browser will not play back says so politely (not an alert)', async () => {
    const { control } = running();
    await screen.findByTestId('sdr-workspace');
    act(() => eventBus.emit('sdrRecordingPlayError', 'audio'));
    expect(control.toast.showToast.mock.calls).toEqual([
      ['Could not play that recording.', 'warning', undefined, null, { live: 'polite' }],
    ]);
  });

  it('the old IQ playback event says nothing any more (a file opens as a source instead)', async () => {
    const { control } = running();
    await screen.findByTestId('sdr-workspace');
    act(() => eventBus.emit('sdrIqPlayError', 'notWav'));
    expect(control.toast.showToast).not.toHaveBeenCalled();
    // Positive control: the listener is mounted.
    act(() => eventBus.emit('sdrRecordingPlayError', 'audio'));
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
  });

  it('a capture whose file cannot be finished: one alert, the row ends, and Record works again', async () => {
    const savedSettings = { ...sdrService.settings };
    const savedRecordings = sdrService.recordings;
    try {
      sdrService.settings = { ...sdrService.settings, recordMode: 'audio', stopAfterMin: 0 };
      vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
      const { control, user } = running({ body: true });
      await screen.findByTestId('sdr-workspace');
      await user.click(screen.getByRole('button', { name: 'Start recording' }));
      const stop = await screen.findByRole('button', { name: 'Stop recording' });
      vi.spyOn(sdrService.recordingEngine, 'finalizeSink').mockRejectedValueOnce(new RangeError('Array buffer allocation failed'));
      await user.click(stop);
      expect(await screen.findByRole('button', { name: 'Start recording' })).toHaveFocus();
      expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(0);
      expect(control.toast.showToast.mock.calls).toEqual([['Recording stopped — the write failed.', 'warning']]);
      await user.click(screen.getByRole('button', { name: 'Start recording' }));
      expect(await screen.findByRole('button', { name: 'Stop recording' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Stop recording' }));
      expect(await screen.findByRole('button', { name: 'Start recording' })).toBeInTheDocument();
    } finally {
      sdrService.settings = savedSettings;
      sdrService.recordings = savedRecordings;
    }
  });

  it('listens from the connect card on: a schedule miss with no stick running still toasts', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null, deviceInfo: null });
    const { control } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    expect(await screen.findByTestId('sdr-connect')).toBeInTheDocument();
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'notRunning'));
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'Scheduled capture missed — the receiver was not running.', 'warning', undefined, null, { live: 'polite' },
    );
  });
});
