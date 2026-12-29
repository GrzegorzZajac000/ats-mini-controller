/* Contract: the Output bar collapses to tab buttons with counts, expands
 * to a tablist (Signals in view, Events, RDS, Recordings: Decoder and Signal
 * history are hidden until they are built), and shows the signals, RDS
 * and recordings bodies — the PiP pop-out mirrors the active tab. */
import { act, fireEvent, renderHook, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';
import SdrCenterColumn from './SdrCenterColumn';
import { useSignalsInView } from './useSignalsInView';

// The open-file flow is useOpenIqFile's: the rows only ask it.
const openIq = vi.hoisted(() => ({ openRecording: null }));
vi.mock('../SdrIqFile/useOpenIqFile', () => {
  const useOpenIqFile = () => ({
    openPicker: () => {},
    openFiles: async () => {},
    openRecording: (...args) => openIq.openRecording?.(...args) ?? Promise.resolve(),
    opening: false,
    input: null,
    dialog: null,
    alert: null,
  });
  return { useOpenIqFile, default: useOpenIqFile };
});

function renderColumn() {
  return renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
}

function saveService() {
  return {
    status: sdrService.status,
    error: sdrService.error,
    radio: sdrService.radio,
    capture: sdrService.captureCenterHz,
    rdsSupported: sdrService.rdsSupported,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    rds: sdrService.rds ? { ...sdrService.rds } : null,
    recordings: sdrService.recordings.map(r => ({ ...r })),
    engine: sdrService.recordingEngine,
  };
}

function restoreService(saved) {
  sdrService.status = saved.status;
  sdrService.error = saved.error;
  sdrService.radio = saved.radio;
  sdrService.captureCenterHz = saved.capture;
  sdrService.rdsSupported = saved.rdsSupported;
  resetLostStore();
  sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
  sdrService.activeVfoId = saved.active;
  sdrService.rds = saved.rds;
  sdrService.recordings = saved.recordings.map(r => ({ ...r }));
  sdrService.recordingEngine = saved.engine;
}

// What the decoder publishes (src/sdr/rds/rdsDecoder.js RdsSnapshot): codes,
// which the tab names (PTY by its region's table, ECC by Intl.DisplayNames).
const RDS = {
  ps: 'RADIO 98',
  ptyCode: 10,
  region: 'europe',
  pi: '3201',
  tp: true,
  ta: false,
  music: true,
  qualityPct: 97,
  groupsPerSec: 11.4,
  pllLocked: true,
  rt: 'Now playing: The Artist – A Very Long Song Title',
  clockUtc: '12:43',
  af: [97.9, 99.3, 101.1],
  stereo: true,
  dynamicPty: true,
  ecc: 'E2',
  eccIso: 'PL',
  eonLinked: 2,
};

// The tab speaks for the active VFO: WFM with its RDS region on, unless a test says otherwise.
function activeVfo(patch) {
  const vfo = sdrService.vfos.find(v => v.id === sdrService.activeVfoId);
  Object.assign(vfo, { mode: 'wfm', rdsRegion: 'europe', ...patch });
}

function seedRecordings() {
  const live = sdrService.addRecording({
    fileName: '145500000_NFM_20260928T124307Z.wav',
    format: 'Audio',
  });
  sdrService.updateRecordingProgress(live.id, { durationSec: 133, bytes: 6400000 });
  const done = sdrService.addRecording({
    fileName: '145200000_IQ_2400k_20260928T122010Z.sigmf',
    format: 'IQ u8',
  });
  sdrService.finishRecording(done.id, { durationSec: 60, bytes: 288000000 });
  return { live, done };
}

describe('Output signals list', () => {
  const saved = saveService();
  afterEach(() => {
    restoreService(saved);
    vi.useRealTimers();
  });

  it('shows Signals in view from the start and reports no signals before the first frame', async () => {
    renderColumn();
    expect(screen.getByText('No signals above the noise in view.')).toBeInTheDocument();
  });

  it('a signal the stick refuses to tune toasts politely instead of rejecting', async () => {
    vi.useFakeTimers();
    const { control } = renderColumn();
    fireEvent.click(screen.getByRole('tab', { name: /^Signals in view/ }));
    const db = new Float32Array(64).fill(-110);
    db[41] = -58;
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('PLL not locked'));
    const savedView = { ...sdrService.view };
    sdrService.view = { centerHz: 101100000, widthHz: 2048000 };
    try {
      eventBus.emit('sdrSpectrum', { db, sampleRate: 2048000, centerHz: 101100000, fftSize: 64 });
      act(() => { vi.advanceTimersByTime(600); });
      fireEvent.click(screen.getByRole('row', { name: /Tune to .* MHz/ }));
      await act(async () => {});
      expect(control.toast.showToast).toHaveBeenCalledTimes(1);
      expect(control.toast.showToast).toHaveBeenCalledWith(
        expect.stringMatching(new RegExp(`^Could not tune VFO ${sdrService.activeVfoId} to \\d+\\.\\d{3} MHz\\.$`)),
        'warning', 6000, null, { live: 'polite' },
      );
    } finally {
      sdrService.view = savedView;
    }
  });

  it('lists the finder peaks with levels and tunes the active VFO on a row click', async () => {
    vi.useFakeTimers();
    renderColumn();
    fireEvent.click(screen.getByRole('tab', { name: /^Signals in view/ }));
    const db = new Float32Array(64).fill(-110);
    db[40] = -60;
    db[41] = -58;
    db[42] = -59;
    const tune = vi.spyOn(sdrService, 'tune');
    // The finder reads the view: put it over the frame being emitted.
    const savedView = { ...sdrService.view };
    sdrService.view = { centerHz: 101100000, widthHz: 2048000 };
    eventBus.emit('sdrSpectrum', { db, sampleRate: 2048000, centerHz: 101100000, fftSize: 64 });
    act(() => { vi.advanceTimersByTime(600); });
    const tuneRow = screen.getByRole('row', { name: /Tune to .* MHz/ });
    expect(screen.getByText(/[−-]58 dBFS/)).toBeInTheDocument();
    fireEvent.click(tuneRow);
    expect(tune).toHaveBeenCalledWith(sdrService.activeVfoId, expect.any(Number));
    tune.mockRestore();
    sdrService.view = savedView;
  });
});

describe('useSignalsInView', () => {
  it('keeps the same array while the spectrum is steady (one render for two ticks)', () => {
    vi.useFakeTimers();
    const savedView = { ...sdrService.view };
    sdrService.view = { centerHz: 101100000, widthHz: 2048000 };
    let renders = 0;
    const { result } = renderHook(() => { renders++; return useSignalsInView(); });
    const db = new Float32Array(64).fill(-110);
    db[40] = -60;
    eventBus.emit('sdrSpectrum', { db, sampleRate: 2048000, centerHz: 101100000, fftSize: 64 });
    act(() => { vi.advanceTimersByTime(500); });
    const first = result.current;
    expect(first).toHaveLength(1);
    // React renders once more on the tick after a state change before its
    // same-state bailout applies: warm up, then count.
    act(() => { vi.advanceTimersByTime(500); });
    const before = renders;
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current).toBe(first);
    expect(renders).toBe(before);
    sdrService.view = savedView;
    vi.useRealTimers();
  });
});

describe('Output tabs', () => {
  const saved = saveService();
  afterEach(() => {
    resetMedia();
    restoreService(saved);
    vi.useRealTimers();
  });

  it('phone: opens the panel on the clicked tab and counts signals and recordings', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    seedRecordings();
    const { user } = renderColumn();
    expect(screen.getByRole('button', { name: 'Signals in view · 0' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recordings · 2' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'RDS' }));
    expect(screen.getByRole('tab', { name: 'RDS' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('No RDS data yet — tune a WFM station.')).toBeInTheDocument();
  });

  it('moves with arrows over its five tabs (Decoders among them); nothing pending is shown', async () => {
    const { user } = renderColumn();
    const tabs = screen.getByRole('tablist', { name: 'Output' });
    expect(within(tabs).getAllByRole('tab')).toHaveLength(5);
    expect(screen.getByRole('tab', { name: /Signals in view/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(within(tabs).getByRole('tab', { name: /Signals in view/ }), { key: 'ArrowRight' });
    // Events sits after Signals in view.
    expect(screen.getByRole('tab', { name: /^Events/ })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: /^Events/ }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'RDS' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'RDS' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Decoders' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Decoders' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /Recordings/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: /Signal history/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Arrives later in this delivery')).not.toBeInTheDocument();
  });

  it('phone, collapsed, it offers the five live tabs and no pending button', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderColumn();
    const bar = within(screen.getByTestId('sdr-output-bar'));
    const buttons = bar.getAllByRole('button');
    expect(buttons).toHaveLength(6);
    expect(buttons[0]).toHaveAccessibleName(/^Signals in view · \d+$/);
    expect(buttons[1]).toHaveAccessibleName(/^Events · \d+$/);
    expect(buttons[2]).toHaveAccessibleName('RDS');
    expect(buttons[3]).toHaveAccessibleName('Decoders');
    expect(buttons[4]).toHaveAccessibleName(/^Recordings · \d+$/);
    expect(buttons[5]).toHaveAccessibleName('Show output panel');
    expect(bar.queryByRole('button', { name: 'Signal history' })).not.toBeInTheDocument();
  });

  it('offers no pop-out where Document PiP is missing', async () => {
    const { user } = renderColumn();
    expect(screen.queryByRole('button', { name: 'Pop out' })).not.toBeInTheDocument();
  });
});

describe('Output RDS tab', () => {
  const saved = saveService();
  afterEach(() => {
    restoreService(saved);
    vi.useRealTimers();
  });

  // The VFO bar shows an RDS line too: everything here is read in the Output bar.
  const outputBar = () => within(screen.getByTestId('sdr-output-bar'));
  async function openRds(user) {
    await user.click(screen.getByRole('tab', { name: 'RDS' }));
    return outputBar();
  }
  // A stick streaming, capture centred on 145.5 MHz at 2.4 MS/s (±1.2 MHz).
  function streaming() {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
    sdrService.captureCenterHz = 145_500_000;
  }

  it('renders the decode: identity, RadioText and readouts', async () => {
    activeVfo();
    sdrService.setRds(RDS);
    const { user } = renderColumn();
    const bar = await openRds(user);
    expect(bar.getByText('RADIO 98')).toBeInTheDocument();
    expect(bar.getByText('PTY · Pop Music')).toBeInTheDocument();
    expect(bar.getByText('PI 3201')).toBeInTheDocument();
    expect(bar.getByText('TP')).toBeInTheDocument();
    expect(bar.getByText('TA off')).toBeInTheDocument();
    expect(bar.getByText('Music')).toBeInTheDocument();
    expect(bar.getByText('Quality 97 % · 11.4 groups/s · PLL locked')).toBeInTheDocument();
    expect(bar.getByText(RDS.rt)).toBeInTheDocument();
    expect(bar.getByText('12:43 UTC')).toBeInTheDocument();
    expect(bar.getByText('97.9 · 99.3 · 101.1')).toBeInTheDocument();
    expect(bar.getByText('Stereo · dynamic PTY')).toBeInTheDocument();
    expect(bar.getByText('E2 · Poland')).toBeInTheDocument();
    expect(bar.getByText('2 linked')).toBeInTheDocument();
  });

  it('copies the RadioText to the clipboard', async () => {
    activeVfo();
    sdrService.setRds(RDS);
    const { user } = renderColumn();
    const bar = await openRds(user);
    await user.click(bar.getByRole('button', { name: 'Copy RadioText' }));
    expect(await navigator.clipboard.readText()).toBe(RDS.rt);
    expect(bar.getByRole('button', { name: 'RadioText copied' })).toBeInTheDocument();
  });

  it("names PTY 10 from the active VFO's table: RBDS for the Americas", async () => {
    // The decode says Europe; the VFO is set to the Americas: the VFO decides.
    activeVfo({ rdsRegion: 'americas' });
    sdrService.setRds(RDS);
    const { user } = renderColumn();
    const bar = await openRds(user);
    expect(bar.getByText('PTY · Country')).toBeInTheDocument();
  });

  it('shows the PS without its padding, and no country for an ECC the table does not place', async () => {
    activeVfo();
    sdrService.setRds({ ...RDS, ps: '  ZET   ', eccIso: null });
    const { user } = renderColumn();
    const bar = await openRds(user);
    expect(bar.getByText('ZET')).toBeInTheDocument();
    expect(bar.getByText('E2')).toBeInTheDocument();
  });

  it('says why there is nothing to read: not WFM, RDS off, or still listening', async () => {
    streaming();
    activeVfo({ mode: 'nfm' });
    const { user, unmount } = renderColumn();
    let bar = await openRds(user);
    expect(bar.getByText('RDS rides WFM broadcasts. Switch VFO A to WFM to read it.')).toBeInTheDocument();
    unmount();

    activeVfo({ rdsRegion: 'off' });
    const off = renderColumn();
    bar = await openRds(off.user);
    expect(bar.getByText('RDS is off for VFO A. Turn it on in Radio → RDS.')).toBeInTheDocument();
    off.unmount();

    activeVfo();
    const listening = renderColumn();
    bar = await openRds(listening.user);
    expect(bar.getByText('Listening for RDS…')).toBeInTheDocument();
    // None of it is a live region: the tab is read, not announced.
    expect(bar.getByText('Listening for RDS…').closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
  });

  it('a VFO outside the capture is not decoded, and the tab says so instead of listening', async () => {
    streaming();
    activeVfo({ freqHz: 150_000_000 }); // 4.5 MHz from the centre
    const { user } = renderColumn();
    const bar = await openRds(user);
    expect(bar.getByText('VFO A is outside the capture, so it is not decoded. Re-centre on it to read RDS.')).toBeInTheDocument();
    expect(bar.queryByText('Listening for RDS…')).not.toBeInTheDocument();
  });

  it('a capture too narrow for the RDS subcarrier says so', async () => {
    streaming();
    activeVfo();
    sdrService.rdsSupported = false;
    const { user } = renderColumn();
    const bar = await openRds(user);
    expect(bar.getByText('The capture is too narrow for RDS (it needs 128 kHz). Lower the decimation in Source to read it.')).toBeInTheDocument();
  });

  it('a lost stick keeps its last decode; without one, and while reconnecting, the tab says RDS comes back with the stream', async () => {
    activeVfo();
    sdrService.status = SDR_STATUS.ERROR;
    sdrService.error = { code: 'lost', at: '2026-10-15T00:00:00.000Z', recordingSaved: false };
    sdrService.setRds(RDS);
    const kept = renderColumn();
    let bar = await openRds(kept.user);
    expect(bar.getByText('RADIO 98')).toBeInTheDocument();
    kept.unmount();

    sdrService.rds = null;
    const { user } = renderColumn();
    bar = await openRds(user);
    const lostText = 'The stream is lost. RDS comes back when the stream does.';
    expect(bar.getByText(lostText)).toBeInTheDocument();
    expect(bar.queryByText('No RDS data yet — tune a WFM station.')).not.toBeInTheDocument();
    // Reconnect: STARTING, the error already cleared.
    act(() => { eventBus.emit('sdrStatus', { status: SDR_STATUS.STARTING, error: null, deviceInfo: null }); });
    expect(bar.getByText(lostText)).toBeInTheDocument();
  });

  it('shows a decode only for the VFO it was decoded for', async () => {
    streaming();
    activeVfo();
    sdrService.setRds({ ...RDS, vfoId: 'B' });
    const { user } = renderColumn();
    const bar = await openRds(user);
    expect(bar.queryByText('RADIO 98')).not.toBeInTheDocument();
    expect(bar.getByText('Listening for RDS…')).toBeInTheDocument();
  });

  it('stamps the active VFO into a decode set without one', () => {
    sdrService.setRds(RDS);
    expect(sdrService.rds.vfoId).toBe(sdrService.activeVfoId);
  });

  it('an NFM VFO over a kept decode says so instead of showing a station it does not hear', async () => {
    activeVfo({ mode: 'nfm' });
    sdrService.setRds(RDS);
    const { user } = renderColumn();
    const bar = await openRds(user);
    expect(bar.getByText('RDS rides WFM broadcasts. Switch VFO A to WFM to read it.')).toBeInTheDocument();
    expect(bar.queryByText('RADIO 98')).not.toBeInTheDocument();
  });
});

describe('Output recordings tab', () => {
  const saved = saveService();
  afterEach(() => {
    restoreService(saved);
    vi.useRealTimers();
  });

  it('lists the running capture over finished files, engine actions live', async () => {
    seedRecordings();
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    expect(screen.getByText('Recording now · Audio · 02:13 · 6.4 MB')).toBeInTheDocument();
    expect(screen.getByText('IQ u8 · 01:00 · 288 MB')).toBeInTheDocument();
    // Live: Stop/Play/Download are enabled; the seeded entries own no
    // engine session, so Stop is an honest no-op and the row stays.
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(stop).toBeEnabled();
    expect(stop).not.toHaveAttribute('title');
    expect(screen.getByRole('button', { name: /Play 145200000/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Download 145200000/ })).toBeEnabled();
    await user.click(stop);
    expect(screen.getByText('Recording now · Audio · 02:13 · 6.4 MB')).toBeInTheDocument();
  });

  // A finished IQ capture reopens as the source (no dialog: the
  // engine knows its rate and centre); audio rows still play.
  it('an IQ row offers "Open as source", which asks the open flow and keeps focus on the action', async () => {
    seedRecordings();
    const iq = sdrService.addRecording({ fileName: '145000000_IQ_1024k_20261024T121042Z.wav', format: 'IQ u8', kind: 'iq' });
    sdrService.finishRecording(iq.id, { durationSec: 3, bytes: 6_144_000 });
    const open = vi.fn(() => Promise.resolve());
    openIq.openRecording = open;
    try {
      const { user } = renderColumn();
      await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
      expect(screen.queryByRole('button', { name: /^Play 145000000/ })).not.toBeInTheDocument();
      const button = screen.getByRole('button', { name: 'Open 145000000_IQ_1024k_20261024T121042Z.wav as source' });
      await user.click(button);
      // The row's file name goes along: a refusal names it.
      expect(open).toHaveBeenCalledWith(iq.id, button, { name: '145000000_IQ_1024k_20261024T121042Z.wav' });
      // The session changes under it (the stick closes, the file opens):
      // the row and its action stay, focus with them.
      act(() => {
        sdrService.setStatus(SDR_STATUS.STARTING, null);
        sdrService.setStatus(SDR_STATUS.RUNNING, null);
      });
      expect(screen.getByRole('button', { name: 'Open 145000000_IQ_1024k_20261024T121042Z.wav as source' })).toHaveFocus();
      // The audio rows keep Play (positive control).
      expect(screen.getByRole('button', { name: /^Play 145200000/ })).toBeInTheDocument();
    } finally {
      openIq.openRecording = null;
    }
  });

  it('names a squelch-paused capture and a playing file', async () => {
    const { live, done } = seedRecordings();
    sdrService.setRecordingPaused(live.id, true);
    sdrService.setRecordingPlaying(done.id, true);
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    expect(screen.getByText(/Paused while the squelch is closed · Audio/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Stop 145200000/ })).toBeInTheDocument();
  });

  it('deletes a finished file and follows progress ticks', async () => {
    const { live } = seedRecordings();
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    await user.click(screen.getByRole('button', { name: /Delete 145200000/ }));
    expect(sdrService.recordings).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Recordings 1' })).toBeInTheDocument();
    act(() => {
      eventBus.emit('sdrRecordings', [{ ...live, durationSec: 200, bytes: 9600000 }]);
    });
    expect(screen.getByText('Recording now · Audio · 03:20 · 9.6 MB')).toBeInTheDocument();
  });

  it('Delete moves focus to the next row, else the one before, else the Recordings tab', async () => {
    seedRecordings();
    const other = sdrService.addRecording({ fileName: '146000000_NFM_20260928T130000Z.wav', format: 'Audio' });
    sdrService.finishRecording(other.id, { durationSec: 5, bytes: 480000 });
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    // The IQ file is followed by the 146 MHz one: focus goes there.
    await user.click(screen.getByRole('button', { name: /Delete 145200000/ }));
    expect(screen.getByRole('button', { name: /Play 146000000/ })).toHaveFocus();
    // The last row: focus goes to the row before it (the running capture).
    await user.click(screen.getByRole('button', { name: /Delete 146000000/ }));
    expect(screen.getByRole('button', { name: 'Stop' })).toHaveFocus();
  });

  it('deleting the only file puts focus on the Recordings tab', async () => {
    const done = sdrService.addRecording({ fileName: '145200000_x.wav', format: 'Audio' });
    sdrService.finishRecording(done.id, { durationSec: 5, bytes: 480000 });
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    await user.click(screen.getByRole('button', { name: /Delete 145200000/ }));
    expect(screen.getByText('No recordings yet.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Recordings/ })).toHaveFocus();
  });

  it('a stopped capture keeps focus in its row once its file is finished (Stop gives way to Play)', async () => {
    const { live } = seedRecordings();
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    const stop = screen.getByRole('button', { name: 'Stop' });
    await user.click(stop);
    expect(stop).toHaveFocus();
    act(() => sdrService.finishRecording(live.id, { durationSec: 133, bytes: 6400000 }));
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Play 145500000/ })).toHaveFocus();
  });

  it('reports no recordings with the empty state', async () => {
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    expect(screen.getByText('No recordings yet.')).toBeInTheDocument();
  });

  it('a stopped capture still saving says "Saving…", and its Stop answers a press with a polite note', async () => {
    const { live } = seedRecordings();
    const stopRecording = vi.spyOn(sdrService, 'stopRecording');
    const { control, user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    const stop = screen.getByRole('button', { name: 'Stop' });
    stop.focus();
    // What the engine's stop does before it finishes the file.
    act(() => { sdrService.patchRecording(live.id, { saving: true }); });
    expect(screen.getByText('Saving… · Audio · 02:13 · 6.4 MB')).toBeInTheDocument();
    expect(screen.queryByText(/Recording now/)).not.toBeInTheDocument();
    // The same button, still focused, aria-disabled with the row's state as its reason.
    expect(screen.getByRole('button', { name: 'Stop' })).toBe(stop);
    expect(stop).toHaveFocus();
    expect(stop).toHaveAttribute('aria-disabled', 'true');
    expect(stop).toHaveAccessibleDescription('Saving… · Audio · 02:13 · 6.4 MB');
    expect(stop.closest('li').querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    await user.click(stop);
    await user.click(stop);
    expect(stopRecording).not.toHaveBeenCalled();
    expect(control.toast.showToast.mock.calls).toEqual([
      ['Still saving the recording…', 'info', 6000, null, { live: 'polite' }],
    ]);
    // Saved: Stop gives way to Play, focus with it.
    act(() => sdrService.finishRecording(live.id, { durationSec: 133, bytes: 6400000 }));
    expect(screen.getByRole('button', { name: /Play 145500000/ })).toHaveFocus();
  });

  it('a capture whose file could not be finished says "Not saved" and offers only Delete', async () => {
    const { live } = seedRecordings();
    act(() => sdrService.finishRecording(live.id, { durationSec: 133, bytes: 0, failed: true }));
    const { user } = renderColumn();
    await user.click(screen.getByRole('tab', { name: /^Recordings/ }));
    const row = screen.getByText('145500000_NFM_20260928T124307Z.wav').closest('li');
    expect(row).toHaveTextContent('Audio · Not saved');
    expect(within(row).getAllByRole('button').map(b => b.getAttribute('aria-label'))).toEqual([
      'Delete 145500000_NFM_20260928T124307Z.wav',
    ]);
  });
});
