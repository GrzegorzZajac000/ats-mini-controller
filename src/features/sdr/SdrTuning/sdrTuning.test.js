import { Profiler } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { formatFreqMhz } from '@/functions/sdrFormat';
import sdrService, { MAX_VFOS } from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import ToastStack from '@/features/overlays/ToastStack/ToastStack';
import useToast from '@/hooks/useToast';
import eibiService from '@/services/EibiService';
import { DeviceContexts, makeDeviceControl, renderWithDevice } from '../../../../tests/utils/contexts';
import { renderWithIntl } from '../../../../tests/utils/render';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { loadEibi, resetSdrEibi } from '../stations/sdrEibi';
import { SCAN_IDLE } from '../useScan';
import SdrTuning from './SdrTuning';

// The real toast queue and stack, so an action's click is the user's click.
function RealToasts({ children }) {
  const toast = useToast();
  return (
    <DeviceContexts control={makeDeviceControl({ toast })}>
      {children}
      <ToastStack />
    </DeviceContexts>
  );
}
function renderWithStack() {
  const Wrapper = ({ children }) => <SdrProvider><RealToasts>{children}</RealToasts></SdrProvider>;
  return renderWithIntl(<SdrTuning />, { wrapper: Wrapper });
}

// The S-meter's squelch word (the bar's badge moved into the meter).
const meterWord = () => document.querySelector('[data-sdr-squelch-word]')?.getAttribute('data-sdr-squelch-word');

function renderTuning() {
  return renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
}

describe('SdrTuning', () => {
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  const savedView = { ...sdrService.view };
  const savedStatus = sdrService.status;
  const savedRadio = sdrService.radio;
  const savedCentre = sdrService.captureCenterHz;
  const savedRds = sdrService.rds;
  const savedRecordings = sdrService.recordings;
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  const savedRecent = sdrService.recentTunes.map(r => ({ ...r }));
  const savedProfileRecent = sdrService.profiles.recentTunes;
  afterEach(() => {
    // The light store keeps the last levels it heard: a case that left a VFO
    // "outside" would colour the next one's badge. Said while the provider
    // still listens (this runs before the render cleanup).
    act(() => eventBus.emit('sdrLevels', {}));
    vi.restoreAllMocks();
    sdrService.status = savedStatus;
    sdrService.radio = savedRadio;
    sdrService.captureCenterHz = savedCentre;
    sdrService.rds = savedRds;
    sdrService.recordings = savedRecordings;
    Object.assign(sdrService.view, savedView);
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    // A typed commit remembers its frequency: the list is global.
    sdrService.recentTunes = savedRecent.map(r => ({ ...r }));
    sdrService.profiles.recentTunes = savedProfileRecent;
    // The EiBi store is module state: a case that read a list must not
    // name a station in the next one.
    resetSdrEibi();
  });

  it('names the tablist, the spinbutton value and the meter', () => {
    renderTuning();
    const vfo = sdrService.getActiveVfo();
    const tablist = screen.getByRole('tablist', { name: 'VFOs' });
    // Named by its content (a read twin of the shown pill), never an
    // aria-label missing the shown digits (label in name, SC 2.5.3).
    const tab = within(tablist).getByRole('tab', { selected: true });
    expect(tab).not.toHaveAttribute('aria-label');
    expect(tab).toHaveAccessibleName(expect.stringContaining(`VFO ${vfo.id}`));
    expect(screen.getByRole('spinbutton', { name: `VFO ${vfo.id} frequency` })).toHaveAttribute(
      'aria-valuetext', `${formatFreqMhz(vfo.freqHz)} MHz, NFM`,
    );
    expect(screen.getByRole('meter', { name: 'Signal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add VFO' })).toBeInTheDocument();
  });

  it('tunes the active digit with ArrowUp and announces digit moves', async () => {
    const { user } = renderTuning();
    // Snapshot: getActiveVfo returns the live object tune() mutates.
    const { freqHz: startFreq, stepHz } = sdrService.getActiveVfo();
    const spin = screen.getByRole('spinbutton', { name: /frequency/ });
    spin.focus();
    await user.keyboard('{ArrowUp}');
    // Default active digit: the step's decade (12.5 kHz → 10 kHz).
    const place = 10 ** Math.floor(Math.log10(stepHz));
    expect(sdrService.getActiveVfo().freqHz).toBe(startFreq + place);
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByText(/, .* digit$/)).toBeInTheDocument();
  });

  it('an idle VFO\'s tab shows the bookmark it sits on, and its name holds that word too (label in name, SC 2.5.3)', () => {
    sdrService.bookmarks = [{ id: 'rep', kind: 'frequency', freqHz: 145_600_000, mode: 'nfm', name: 'Repeater' }];
    renderTuning();
    const first = sdrService.getActiveVfo().id;
    act(() => { sdrService.addVfo(145_600_000, 'nfm'); });
    const added = sdrService.getActiveVfo().id;
    act(() => { sdrService.setActiveVfo(first); });
    const tab = screen.getByRole('tab', { name: new RegExp(`^VFO ${added},`) });
    expect(tab).toHaveTextContent('Repeater');
    expect(tab).toHaveAccessibleName(expect.stringMatching(/, NFM, Repeater(,|$)/));
  });

  it('drives mode, mute and the bookmark button', async () => {
    const { user } = renderTuning();
    const { freqHz: startFreq, muted: startMuted } = sdrService.getActiveVfo();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mode' }), 'usb');
    expect(sdrService.getActiveVfo().mode).toBe('usb');
    await user.click(screen.getByRole('button', { name: 'Mute' }));
    expect(sdrService.getActiveVfo().muted).toBe(!startMuted);
    await user.click(screen.getByRole('button', { name: 'Add bookmark' }));
    expect(sdrService.bookmarks).toHaveLength(savedBookmarks.length + 1);
    expect(sdrService.bookmarks.at(-1).freqHz).toBe(startFreq);
  });

  it('types a frequency with suffixes and abandons on Escape', async () => {
    const { user } = renderTuning();
    const spin = screen.getByRole('spinbutton', { name: /frequency/ });
    spin.focus();
    await user.keyboard('145.5M{Enter}');
    expect(sdrService.getActiveVfo().freqHz).toBe(145500000);
    await user.keyboard('7074k{Enter}');
    expect(sdrService.getActiveVfo().freqHz).toBe(7074000);
    await user.keyboard('99k');
    expect(spin).toHaveAttribute('aria-valuetext', '99k');
    await user.keyboard('{Escape}');
    expect(sdrService.getActiveVfo().freqHz).toBe(7074000);
    // Below 30 MHz the NFM VFO became AM (the 30 MHz auto-switch).
    expect(spin).toHaveAttribute('aria-valuetext', '7.074 MHz, AM');
  });

  it('a typed commit remembers the frequency with the VFO mode; steps and Escape do not', async () => {
    const remember = vi.spyOn(sdrService, 'rememberRecentTune');
    const { user } = renderTuning();
    const spin = screen.getByRole('spinbutton', { name: /frequency/ });
    spin.focus();
    await user.keyboard('{ArrowUp}{ArrowDown}');
    await user.keyboard('99k{Escape}');
    expect(remember).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Mode' }), 'usb');
    spin.focus();
    await user.keyboard('7074k{Enter}');
    expect(remember).toHaveBeenCalledTimes(1);
    expect(remember).toHaveBeenCalledWith(7_074_000, 'usb');
    expect(sdrService.recentTunes[0]).toMatchObject({ freqHz: 7_074_000, mode: 'usb' });
  });

  it('types a frequency with a bandwidth and announces both', async () => {
    const { user } = renderTuning();
    screen.getByRole('spinbutton', { name: /frequency/ }).focus();
    await user.keyboard('162.4/12.5k{Enter}');
    expect(sdrService.getActiveVfo()).toMatchObject({ freqHz: 162_400_000, bandwidth: 12_500 });
    expect(screen.getByText('162.400 MHz, NFM, bandwidth 12.5 kHz')).toBeInTheDocument();
  });

  it('refuses 3G with the hint and keeps the frequency', async () => {
    const { user } = renderTuning();
    const before = sdrService.getActiveVfo().freqHz;
    screen.getByRole('spinbutton', { name: /frequency/ }).focus();
    await user.keyboard('3G{Enter}');
    expect(sdrService.getActiveVfo().freqHz).toBe(before);
    expect(screen.getByText(/Not a frequency/)).toBeInTheDocument();
  });

  it('right-click keeps the clicked digit and zeroes only the lower ones', () => {
    sdrService.getActiveVfo().freqHz = 145_678_900;
    renderTuning();
    const digit = document.querySelector('[data-digit="4"]');
    expect(digit.textContent).toBe('7');
    fireEvent.contextMenu(digit);
    expect(sdrService.getActiveVfo().freqHz).toBe(145_670_000);
  });

  it('switches VFOs and refuses past the cap', async () => {
    sdrService.addVfo(144800000, 'nfm');
    const { user } = renderTuning();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    await user.click(tabs[0]);
    expect(sdrService.activeVfoId).toBe('A');
    // Fill to the cap: the button disables with the reason as its title.
    while (sdrService.vfos.length < 6) sdrService.addVfo(145000000, 'nfm');
    expect(sdrService.addVfo(145000000, 'nfm')).toBe(null);
  });
  it('removes a VFO from its bar, focuses the new tab, and undoes from the toast', async () => {
    sdrService.addVfo(144_800_000, 'nfm'); // B, active
    const { user, control } = renderTuning();
    await user.click(screen.getByRole('button', { name: 'Remove VFO B' }));
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A']);
    await waitFor(() => expect(screen.getByRole('tab', { selected: true })).toHaveFocus());
    const [message, , , action] = control.toast.showToast.mock.calls.at(-1);
    expect(message).toBe('VFO B removed');
    act(() => action.onClick());
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A', 'B']);
  });

  it('keeps Remove on the last VFO focusable, with the reason, and explains a press', async () => {
    const { user, control } = renderTuning();
    const remove = screen.getByRole('button', { name: 'Remove VFO A' });
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    expect(remove).toHaveAccessibleDescription('The receiver keeps at least one VFO.');
    await user.click(remove);
    expect(sdrService.vfos).toHaveLength(1);
    expect(control.toast.showToast).toHaveBeenCalledWith('The receiver keeps at least one VFO.', 'info');
  });

  it('Delete on a focused VFO tab removes that VFO; on the last one it explains', () => {
    sdrService.addVfo(144_800_000, 'nfm');
    const { control } = renderTuning();
    fireEvent.keyDown(screen.getByRole('tab', { name: /^VFO B,/ }), { key: 'Delete' });
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A']);
    fireEvent.keyDown(screen.getByRole('tab', { name: /^VFO A,/ }), { key: 'Delete' });
    expect(sdrService.vfos).toHaveLength(1);
    expect(control.toast.showToast).toHaveBeenLastCalledWith('The receiver keeps at least one VFO.', 'info');
  });

  it('solos from the bar: Solo on that tab, Silent on the others', async () => {
    sdrService.addVfo(144_800_000, 'nfm');
    // Both VFOs in view, or "Out of view" (which wins) names the tabs.
    const centre = sdrService.captureCenterHz;
    sdrService.vfos[0].freqHz = centre - 100_000;
    sdrService.vfos[1].freqHz = centre + 100_000;
    sdrService.resetView();
    const { user } = renderTuning();
    await user.click(screen.getByRole('button', { name: 'Solo VFO B' }));
    expect(screen.getByRole('button', { name: 'Solo VFO B' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('tab', { name: /^VFO B,.*Solo$/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^VFO A,.*Silent$/ })).toBeInTheDocument();
  });

  it('says an active VFO outside the capture is silent and offers to re-centre there', async () => {
    const recentre = vi.spyOn(sdrService, 'requestVfo').mockImplementation(() => {});
    sdrService.status = SDR_STATUS.RUNNING;
    const { user } = renderTuning();
    const outsideLevel = { dbfs: -120, open: false, floor: -100, stereo: false, outside: true };
    act(() => eventBus.emit('sdrLevels', { A: outsideLevel }));
    expect(screen.getByText(/Outside the .* capture: VFO A is silent\./)).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Signal' }))
      .toHaveAttribute('aria-valuetext', 'No signal: outside the capture');
    await user.click(screen.getByRole('button', { name: 'Re-centre here' }));
    expect(recentre).toHaveBeenCalledWith('A');
  });

  it('a rejected tune toasts politely and re-announces the frequency the service ends with', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = {
      getSampleRate: () => 2_400_000,
      async setFrequency() { throw new Error('usb'); },
      async setDirectSamplingMethod() {},
      isBiasTeeEnabled: () => false,
      getDevice: () => null,
    };
    sdrService.captureCenterHz = 145_500_000;
    Object.assign(sdrService.vfos[0], { freqHz: 145_500_000, tuningMode: 'centre' });
    const { user, control } = renderTuning();
    screen.getByRole('spinbutton', { name: /frequency/ }).focus();
    await user.keyboard('150M{Enter}');
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'Could not tune VFO A to 150.000 MHz.', 'warning', 6000, null, { live: 'polite' },
    ));
    const real = sdrService.vfos[0].freqHz;
    expect(real).toBe(145_500_000);
    expect(await screen.findByText(`${formatFreqMhz(real)} MHz, NFM`)).toBeInTheDocument();
    expect(screen.queryByText(/^150\.000 MHz/)).toBeNull();
  });

  it('toasts a failed re-centre once, politely', () => {
    const { control } = renderTuning();
    act(() => {
      eventBus.emit('sdrRecenterFailed', { vfoId: 'A', freqHz: 150_000_000 });
      eventBus.emit('sdrRecenterFailed', { vfoId: 'A', freqHz: 150_000_000 });
    });
    const calls = control.toast.showToast.mock.calls.filter(c => /re-centre/.test(c[0]));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      'Could not re-centre the capture on 150.000 MHz.', 'warning', 6000, null, { live: 'polite' },
    ]);
  });

  describe('Record, RDS and stream states', () => {
    it('presses Record into toggleRecording when the stick runs, and is not pressed without a capture', async () => {
      sdrService.status = SDR_STATUS.RUNNING;
      const toggle = vi.spyOn(sdrService, 'toggleRecording').mockResolvedValue({ ok: true, started: true });
      const { user } = renderTuning();
      const record = screen.getByRole('button', { name: 'Record' });
      expect(record).toHaveAttribute('aria-pressed', 'false');
      await user.click(record);
      expect(toggle).toHaveBeenCalledTimes(1);
    });

    it('follows a session that starts and ends after the render', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      renderTuning();
      const record = () => screen.getByRole('button', { name: 'Record' });
      expect(record()).toHaveAttribute('aria-pressed', 'false');
      let entry;
      act(() => { entry = sdrService.addRecording({ fileName: 'a.wav', format: 'WAV' }); });
      expect(record()).toHaveAttribute('aria-pressed', 'true');
      act(() => { sdrService.removeRecording(entry.id); });
      expect(record()).toHaveAttribute('aria-pressed', 'false');
    });

    it('toasts a failed start once for a double press, and an unknown reason as a write error', async () => {
      sdrService.status = SDR_STATUS.RUNNING;
      let settle;
      vi.spyOn(sdrService, 'toggleRecording').mockImplementation(
        () => new Promise(resolve => { settle = resolve; }),
      );
      const { control } = renderTuning();
      const record = screen.getByRole('button', { name: 'Record' });
      fireEvent.click(record);
      fireEvent.click(record);
      await act(async () => settle({ ok: false, reason: 'somethingNew' }));
      const calls = control.toast.showToast.mock.calls.filter(c => c[1] === 'warning');
      expect(calls).toEqual([['Could not write the file.', 'warning']]);
    });

    it('catches a rejected toggle and toasts it', async () => {
      sdrService.status = SDR_STATUS.RUNNING;
      vi.spyOn(sdrService, 'toggleRecording').mockRejectedValue(new Error('disk'));
      const { user, control } = renderTuning();
      await user.click(screen.getByRole('button', { name: 'Record' }));
      expect(control.toast.showToast).toHaveBeenCalledWith('Could not write the file.', 'warning');
    });

    it('a press while a stopped capture is still being saved says so, politely and once', async () => {
      sdrService.status = SDR_STATUS.RUNNING;
      vi.spyOn(sdrService, 'toggleRecording').mockResolvedValue({ ok: true, started: false, saving: true });
      const { user, control } = renderTuning();
      await user.click(screen.getByRole('button', { name: 'Record' }));
      await user.click(screen.getByRole('button', { name: 'Record' }));
      expect(control.toast.showToast.mock.calls).toEqual([
        ['Still saving the recording…', 'info', 6000, null, { live: 'polite' }],
      ]);
    });

    it('without a stick stays focusable, explains itself, and a press only toasts', async () => {
      const toggle = vi.spyOn(sdrService, 'toggleRecording');
      const { user, control } = renderTuning();
      const record = screen.getByRole('button', { name: 'Record' });
      expect(record).toHaveAttribute('aria-disabled', 'true');
      expect(record).toHaveAccessibleDescription('Connect the receiver first — there is nothing to record.');
      await user.click(record);
      expect(toggle).not.toHaveBeenCalled();
      expect(control.toast.showToast)
        .toHaveBeenCalledWith(
          'Connect the receiver first — there is nothing to record.', 'warning', undefined, null, { live: 'polite' },
        );
      // Still explained after the press.
      expect(record).toHaveAttribute('aria-disabled', 'true');
      expect(record).toHaveAccessibleDescription('Connect the receiver first — there is nothing to record.');
    });

    it('shows the station and RadioText for a WFM VFO, nothing for NFM', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.getActiveVfo().mode = 'wfm';
      sdrService.setRds({ pi: '3201', ps: 'RADIO 98 ', ptyCode: 10, region: 'europe', rt: 'Now playing' });
      const { unmount } = renderTuning();
      const line = screen.getByText('RADIO 98 · Pop Music');
      expect(line).toBeInTheDocument();
      expect(screen.getByText('Now playing')).toBeInTheDocument();
      // Reading material, not an announcement; a separator survives copy and AT.
      expect(line.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
      expect(line.parentElement.textContent).toContain('Pop Music . Now playing');
      unmount();
      sdrService.getActiveVfo().mode = 'nfm';
      renderTuning();
      expect(screen.queryByText('RADIO 98 · Pop Music')).toBeNull();
    });

    it('keeps a long RadioText whole in the DOM and names no PTY 0', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.getActiveVfo().mode = 'wfm';
      const rt = 'Now playing: The Artist – A Very Long Song Title That Needs An Ellipsis';
      sdrService.setRds({ ps: 'RADIO 98', ptyCode: 0, region: 'europe', rt });
      renderTuning();
      expect(screen.getByText(rt)).toBeInTheDocument();
      expect(screen.getByText('RADIO 98')).toBeInTheDocument();
      expect(screen.queryByText(/None/)).toBeNull();
    });

    it('shows no RDS line while the receiver is not streaming, and none from another VFO', () => {
      sdrService.getActiveVfo().mode = 'wfm';
      sdrService.setRds({ ps: 'RADIO 98', ptyCode: 10, region: 'europe', vfoId: 'A' });
      const { unmount } = renderTuning();
      expect(screen.queryByText('RADIO 98 · Pop Music')).toBeNull();
      unmount();
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.setRds({ ps: 'RADIO 98', ptyCode: 10, region: 'europe', vfoId: 'B' });
      renderTuning();
      expect(screen.queryByText(/RADIO 98/)).toBeNull();
    });

    it('names the PTY by the active VFO’s region', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      Object.assign(sdrService.getActiveVfo(), { mode: 'wfm', rdsRegion: 'americas' });
      sdrService.setRds({ ps: 'RADIO 98', ptyCode: 10, region: 'europe' });
      renderTuning();
      expect(screen.getByText('RADIO 98 · Country')).toBeInTheDocument();
    });

    it('says "No stream" when the stick is idle, "Squelch off" when the gate is off', () => {
      const { unmount } = renderTuning();
      expect(screen.getByText('No stream')).toBeInTheDocument();
      expect(screen.getByRole('meter', { name: 'Signal' }))
        .toHaveAttribute('aria-valuetext', 'No signal: the receiver is not streaming');
      expect(screen.getByRole('meter', { name: 'Signal' }).textContent).not.toMatch(/dBFS/);
      unmount();
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.setVfoSquelchEnabled('A', false);
      renderTuning();
      expect(screen.getByText('Squelch off')).toBeInTheDocument();
    });

    it('outside the capture the meter says the VFO is not captured, not that its squelch is shut', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.setVfoSquelchEnabled('A', true);
      renderTuning();
      // The meter a VFO outside the capture gets (SdrService OUTSIDE_LEVEL).
      act(() => eventBus.emit('sdrLevels', { A: { dbfs: -120, open: false, floor: -100, stereo: false, outside: true } }));
      expect(screen.getByText('Not captured')).toBeInTheDocument();
      expect(meterWord()).toBe('outside');
      act(() => eventBus.emit('sdrLevels', { A: { dbfs: -90, open: false, floor: -100, stereo: false, outside: false } }));
      expect(screen.getByText('Closed')).toBeInTheDocument();
    });
  });

  // the design: "Radio Romania Int. · EiBi" under the frequency, where a
  // matching bookmark's name shows. Read from the real SDR EiBi store over a
  // stubbed cache (peek), so the case also proves the bar only reads what the
  // browser holds: never init() (the ATS reader's start-up, which downloads
  // by itself) and never refresh().
  describe('the EiBi name under the frequency', () => {
    const onAir = (freqKHz, station) => ({
      freqKHz,
      freqHz: Math.round(freqKHz * 1000),
      startMin: -1,
      endMin: -1,
      days: '',
      itu: 'ROU',
      station,
      language: 'E',
      target: 'Eu',
      remarks: '',
      mode: 'AM',
      modeLabel: 'AM',
    });
    let peek;
    let init;
    let refresh;
    const atHf = freqHz => Object.assign(sdrService.getActiveVfo(), { freqHz, mode: 'am', stepHz: 5_000 });
    const cache = list => { peek.mockResolvedValue(list); };
    beforeEach(() => {
      resetSdrEibi();
      peek = vi.spyOn(eibiService, 'peek').mockResolvedValue([]);
      vi.spyOn(eibiService, 'peekMeta').mockResolvedValue(null);
      init = vi.spyOn(eibiService, 'init').mockResolvedValue();
      refresh = vi.spyOn(eibiService, 'refresh').mockResolvedValue();
    });

    it('names the station on the air under the frequency, as plain text, reading the cache only', async () => {
      atHf(9_610_000);
      cache([onAir(9610, 'Radio Romania Int.')]);
      renderTuning();
      const line = await screen.findByText('Radio Romania Int. · EiBi');
      expect(screen.getByText('MHz').closest('[class*="unitBox"]')).toContainElement(line);
      // An ellipsis may cut it: the tooltip shows it whole to a sighted
      // pointer user, and the text itself stays what assistive tech reads.
      expect(line).toHaveAttribute('title', 'Radio Romania Int. · EiBi');
      expect(line).not.toHaveAttribute('aria-label');
      // Reading material, not news: a tune that names a station is not announced.
      expect(line.closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
      expect(peek).toHaveBeenCalled();
      expect(init).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('a bookmark on that frequency wins', async () => {
      atHf(9_610_000);
      cache([onAir(9610, 'Radio Romania Int.')]);
      sdrService.bookmarks = [{ id: 'rri', kind: 'frequency', freqHz: 9_610_000, mode: 'am', name: 'RRI' }];
      renderTuning();
      await act(async () => { await loadEibi(); });
      expect(screen.getByText('RRI')).toBeInTheDocument();
      expect(screen.queryByText(/· EiBi/)).toBeNull();
    });

    it('several on the air: the first and how many more', async () => {
      atHf(9_610_000);
      cache([onAir(9610, 'Radio Romania Int.'), onAir(9610, 'Radio Two')]);
      renderTuning();
      expect(await screen.findByText('Radio Romania Int. · EiBi · +1'))
        .toHaveAttribute('title', 'Radio Romania Int. · EiBi · +1');
      expect(screen.queryByText(/Radio Two/)).toBeNull();
    });

    it('nothing listed there, or an empty cache: no line, and still no download', async () => {
      atHf(9_615_000);
      cache([onAir(9610, 'Radio Romania Int.')]);
      const { unmount } = renderTuning();
      await act(async () => { await loadEibi(); });
      expect(screen.queryByText(/· EiBi/)).toBeNull();
      unmount();
      resetSdrEibi();
      atHf(9_610_000);
      cache([]);
      renderTuning();
      await act(async () => { await loadEibi(); });
      expect(screen.queryByText(/· EiBi/)).toBeNull();
      expect(init).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });

    it('follows a tune from VHF onto a listed frequency; on VHF it reads nothing', async () => {
      cache([onAir(9610, 'Radio Romania Int.')]);
      const { user } = renderTuning();
      await act(async () => {});
      // 145.5 MHz: above every EiBi entry, so not even the cache is read.
      expect(peek).not.toHaveBeenCalled();
      screen.getByRole('spinbutton', { name: /frequency/ }).focus();
      await user.keyboard('9610k{Enter}');
      expect(await screen.findByText('Radio Romania Int. · EiBi')).toBeInTheDocument();
      expect(init).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
    });
  });

  // the design: the scan VFO's tab says "Scanning" (over "Out of view",
  // which a hopping sweep would otherwise show), its meter's squelch word
  // says "Scanner holding" on a hold, and the hint says who moves the VFO.
  // Driven the way SdrService publishes: a new frozen `scanStatus` on a
  // transition only, a new `scan` on every tick ('sdrScan').
  describe('the scanner on the tune card', () => {
    const savedScan = sdrService.scan;
    const savedScanStatus = sdrService.scanStatus;
    afterEach(() => {
      // While the provider still listens (before the render cleanup).
      act(() => {
        sdrService.scan = savedScan;
        sdrService.scanStatus = savedScanStatus;
        eventBus.emit('sdrScan', savedScan);
      });
    });
    // Every VFO inside the view (the test default leaves A "Out of view").
    const allInView = () => {
      sdrService.captureCenterHz = 145_500_000;
      for (const vfo of sdrService.vfos) vfo.freqHz = 145_500_000;
      sdrService.resetView();
    };
    const publish = (state, { vfoId = 'A', holdFreqHz = null, progress = 0 } = {}) => act(() => {
      const status = sdrService.scanStatus;
      if (status.state !== state || status.vfoId !== vfoId || status.holdFreqHz !== holdFreqHz) {
        sdrService.scanStatus = Object.freeze({ state, vfoId, holdFreqHz, hops: false });
      }
      sdrService.scan = Object.freeze({ ...SCAN_IDLE, state, vfoId, progress });
      eventBus.emit('sdrScan', sdrService.scan);
    });

    it('sweeping: the scan VFO\'s tab says "Scanning", out of view too, and the hint says the scanner moves it', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      const view = sdrService.view;
      sdrService.getActiveVfo().freqHz = view.centerHz + view.widthHz;
      renderTuning();
      expect(screen.getByRole('tab', { name: /^VFO A,.*Out of view$/ })).toBeInTheDocument();
      publish('sweeping');
      const tab = screen.getByRole('tab', { name: /^VFO A,.*Scanning$/ });
      expect(within(tab).getByText('Scanning')).toBeInTheDocument();
      expect(screen.getByText('The scanner moves VFO A; the centre follows. Pause to stay on a station.')).toBeInTheDocument();
    });

    it('names the scan VFO, not the active one', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.addVfo(sdrService.getActiveVfo().freqHz, 'nfm'); // B, active
      allInView();
      renderTuning();
      publish('sweeping', { vfoId: 'A' });
      expect(screen.getByRole('tab', { name: /^VFO A,.*Scanning$/ })).toBeInTheDocument();
      // No state to report: no badge, nothing after the mode.
      expect(screen.getByRole('tab', { name: /^VFO B, [0-9.]+ MHz, NFM$/ })).toBeInTheDocument();
      expect(screen.getByText('The scanner moves VFO A; the centre follows. Pause to stay on a station.')).toBeInTheDocument();
    });

    it('holding: the scan VFO\'s bar says "Scanner holding"; another VFO\'s bar keeps its squelch', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.setVfoSquelchEnabled('A', true);
      const { unmount } = renderTuning();
      publish('holding', { holdFreqHz: 144_800_000 });
      expect(screen.getByText('Scanner holding')).toBeInTheDocument();
      expect(meterWord()).toBe('holding');
      expect(screen.getByRole('tab', { name: /^VFO A,.*Scanning$/ })).toBeInTheDocument();
      unmount();
      sdrService.addVfo(sdrService.getActiveVfo().freqHz, 'nfm'); // B, active
      renderTuning();
      expect(screen.queryByText('Scanner holding')).toBeNull();
      // B's own squelch: off (a new VFO's factory default).
      expect(meterWord()).toBe('off');
    });

    // A paused scan is not scanning. The tab and the hint say
    // it is paused; the bar's squelch badge is the VFO's own again.
    it('paused: the tab says "Scan paused", the hint says the VFO stays until a resume, the squelch is the VFO\'s own', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.setVfoSquelchEnabled('A', true);
      renderTuning();
      publish('sweeping');
      publish('paused', { holdFreqHz: null });
      const tab = screen.getByRole('tab', { name: /^VFO A,.*Scan paused$/ });
      expect(within(tab).getByText('Scan paused')).toBeInTheDocument();
      expect(screen.getByText('Scan paused: VFO A stays here until you resume.')).toBeInTheDocument();
      expect(screen.queryByText(/The scanner moves/)).toBeNull();
      const bar = screen.getByRole('tabpanel');
      expect(within(bar).queryByText('Scanner holding')).toBeNull();
      expect(within(bar).queryByText('Scanning')).toBeNull();
      // The VFO's own squelch word (no level tick yet: closed).
      expect(meterWord()).toBe('closed');
    });

    // A Re-centre button with focus that goes away because a sweep starts
    // (the entry turns `sweeping`) hands focus to the frequency field, never
    // to <body> (WCAG 2.4.3).
    it('a focused Re-centre here that a sweep takes away leaves focus on the frequency field', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      renderTuning();
      act(() => eventBus.emit('sdrLevels', { A: { ...FROZEN_OUTSIDE, sweeping: false } }));
      const recentre = screen.getByRole('button', { name: 'Re-centre here' });
      act(() => recentre.focus());
      expect(recentre).toHaveFocus();
      publish('sweeping');
      act(() => eventBus.emit('sdrLevels', { A: FROZEN_OUTSIDE }));
      expect(screen.queryByRole('button', { name: 'Re-centre here' })).toBeNull();
      expect(document.activeElement).toBe(document.querySelector('[data-sdr-freq]'));
      expect(document.activeElement).not.toBe(document.body);
    });

    // While a hopping scan sweeps, the service freezes every
    // VFO's level entry at its last pre-sweep value with `sweeping: true`.
    // The bar must not blink an outside line and a Re-centre button
    // at the hop rate (WCAG 2.2.2; a press would stop the scan): it says
    // Scanning instead, and holds still.
    const FROZEN_OUTSIDE = { dbfs: -120, open: false, floor: -100, stereo: false, outside: true, sweeping: true };

    it('a hopping sweep: no outside line and no Re-centre on a frozen entry; the badge says Scanning', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      renderTuning();
      publish('sweeping');
      act(() => eventBus.emit('sdrLevels', { A: FROZEN_OUTSIDE }));
      const bar = screen.getByRole('tabpanel');
      expect(within(bar).queryByText(/Outside the .* capture/)).toBeNull();
      expect(within(bar).queryByRole('button', { name: 'Re-centre here' })).toBeNull();
      expect(within(bar).getByText('Scanning')).toBeInTheDocument();
      expect(within(bar).queryByText('Not captured')).toBeNull();
    });

    it('another VFO during a hopping sweep: its frozen entry says Scanning too, without the outside line', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.addVfo(sdrService.getActiveVfo().freqHz, 'nfm'); // B, active
      renderTuning();
      publish('sweeping', { vfoId: 'A' });
      act(() => eventBus.emit('sdrLevels', { A: FROZEN_OUTSIDE, B: FROZEN_OUTSIDE }));
      const bar = screen.getByRole('tabpanel');
      expect(within(bar).queryByText(/Outside the .* capture/)).toBeNull();
      expect(within(bar).queryByRole('button', { name: 'Re-centre here' })).toBeNull();
      expect(within(bar).getByText('Scanning')).toBeInTheDocument();
      // The sweep over (live levels again): the outside line is back.
      publish('idle', { vfoId: null });
      act(() => eventBus.emit('sdrLevels', { A: { ...FROZEN_OUTSIDE, sweeping: false }, B: { ...FROZEN_OUTSIDE, sweeping: false } }));
      expect(within(bar).getByText(/Outside the .* capture: VFO B is silent\./)).toBeInTheDocument();
      expect(within(bar).getByRole('button', { name: 'Re-centre here' })).toBeInTheDocument();
    });

    it('the scan VFO\'s bar says Scanning while the scanner sweeps (its audio is the scanner\'s), not its squelch', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.setVfoSquelchEnabled('A', true);
      renderTuning();
      publish('sweeping');
      const bar = screen.getByRole('tabpanel');
      expect(within(bar).getByText('Scanning')).toBeInTheDocument();
      expect(meterWord()).toBe('scanning');
    });

    it('idle: today\'s badge and hint', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      allInView();
      renderTuning();
      publish('sweeping');
      publish('idle', { vfoId: null });
      expect(screen.getByRole('tab', { name: /^VFO A, [0-9.]+ MHz, [A-Z]+$/ })).toBeInTheDocument();
      expect(screen.queryByText('Scanning')).toBeNull();
      expect(screen.queryByText(/The scanner moves/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Add VFO' })).toHaveAccessibleDescription('Shift+click adds a VFO');
    });

    it('the max-VFO reason wins over the scan hint', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      while (sdrService.vfos.length < MAX_VFOS) sdrService.addVfo(145_000_000, 'nfm');
      renderTuning();
      publish('sweeping', { vfoId: 'A' });
      expect(screen.getByText(`Already at ${MAX_VFOS} VFOs`)).toBeInTheDocument();
      expect(screen.queryByText(/The scanner moves/)).toBeNull();
    });

    it('ten progress publishes render the tuning card not once; a transition renders it', () => {
      sdrService.status = SDR_STATUS.RUNNING;
      let commits = 0;
      const Wrapper = ({ children }) => (
        <SdrProvider><Profiler id="tuning" onRender={() => { commits += 1; }}>{children}</Profiler></SdrProvider>
      );
      renderWithDevice(<SdrTuning />, { wrapper: Wrapper });
      publish('sweeping');
      expect(screen.getByRole('tab', { name: /^VFO A,.*Scanning$/ })).toBeInTheDocument();
      const afterStart = commits;
      for (let i = 1; i <= 10; i++) publish('sweeping', { progress: i / 10 });
      expect(commits).toBe(afterStart);
      publish('holding', { holdFreqHz: 144_800_000 });
      expect(commits).toBe(afterStart + 1);
    });
  });

  it('Add VFO keeps focus when the press reaches the cap, and says why it adds no more', async () => {
    const { user } = renderTuning();
    const add = screen.getByRole('button', { name: 'Add VFO' });
    while (sdrService.vfos.length < MAX_VFOS - 1) act(() => { sdrService.addVfo(145_500_000, 'nfm'); });
    expect(add).not.toHaveAttribute('aria-disabled');
    await user.click(add);
    expect(sdrService.vfos).toHaveLength(MAX_VFOS);
    // A native disabled under the user's focus would drop it on <body>.
    expect(add).toHaveFocus();
    expect(add).not.toBeDisabled();
    expect(add).not.toHaveAttribute('title');
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(add).toHaveAccessibleDescription(`Already at ${MAX_VFOS} VFOs`);
    expect(screen.getByText(`Already at ${MAX_VFOS} VFOs`)).toBeVisible();
    await user.click(add);
    expect(sdrService.vfos).toHaveLength(MAX_VFOS);
  });

  it('reads a second identical refusal out again', async () => {
    const { user } = renderTuning();
    screen.getByRole('spinbutton', { name: /frequency/ }).focus();
    await user.keyboard('3G{Enter}');
    const first = document.querySelector('[aria-live="polite"]').textContent;
    await user.keyboard('{Enter}');
    expect(document.querySelector('[aria-live="polite"]').textContent).not.toBe(first);
  });
  it('a refused Undo says why and keeps focus on a tab; a good Undo keeps it too', async () => {
    sdrService.addVfo(144_800_000, 'nfm'); // B, active
    const { user } = renderWithStack();
    await user.click(screen.getByRole('button', { name: 'Remove VFO B' }));
    sdrService.addVfo(146_000_000, 'nfm'); // hands out B again
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/VFO B could not come back: the receiver already has a VFO B/))
      .toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('tab', { selected: true })).toHaveFocus());

    sdrService.removeVfo('B');
    sdrService.vfos = sdrService.vfos.slice(0, 1);
    sdrService.addVfo(144_800_000, 'nfm');
    await user.click(screen.getByRole('button', { name: 'Remove VFO B' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A', 'B']);
    await waitFor(() => expect(screen.getByRole('tab', { selected: true })).toHaveFocus());
  });

  it('Delete ignores a held key and modifiers; Backspace removes', () => {
    sdrService.addVfo(144_800_000, 'nfm');
    renderTuning();
    const tabB = () => screen.getByRole('tab', { name: /^VFO B,/ });
    fireEvent.keyDown(tabB(), { key: 'Delete', repeat: true });
    fireEvent.keyDown(tabB(), { key: 'Delete', ctrlKey: true });
    fireEvent.keyDown(tabB(), { key: 'Delete', shiftKey: true });
    expect(sdrService.vfos).toHaveLength(2);
    fireEvent.keyDown(tabB(), { key: 'Backspace' });
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A']);
  });

  it('shows the hint that fits: single (Add\'s tip only), WFM alone, several', () => {
    const { unmount } = renderTuning();
    // The Shift+click hint is Add's tip (and its description), not a line.
    const add = screen.getByRole('button', { name: 'Add VFO' });
    expect(add).toHaveAccessibleDescription('Shift+click adds a VFO');
    expect(screen.getByText('Shift+click adds a VFO').closest('[aria-hidden="true"]')).not.toBeNull();
    unmount();
    sdrService.getActiveVfo().mode = 'wfm';
    const second = renderTuning();
    expect(screen.getByText(/One VFO fits a 200 kHz broadcast/)).toBeInTheDocument();
    second.unmount();
    sdrService.addVfo(144_800_000, 'nfm');
    renderTuning();
    expect(screen.getByText('All 2 play at once; mute or solo each one.')).toBeInTheDocument();
  });

  // The VFO tab row is the one place VFOs come and go. The
  // tablist, then Add and Remove side by side after it (never inside it),
  // in every count; the tablist wraps, nothing scrolls sideways.
  describe('the VFO tab row', () => {
    it.each([1, 2, 3, 4, 5, 6])('%i VFO(s): the tablist, then "Add VFO" and "Remove VFO <active>", no button inside the tablist', count => {
      while (sdrService.vfos.length < count) sdrService.addVfo(145_000_000 + sdrService.vfos.length * 25_000, 'nfm');
      renderTuning();
      const tablist = screen.getByRole('tablist', { name: 'VFOs' });
      expect(within(tablist).getAllByRole('tab')).toHaveLength(count);
      expect(within(tablist).queryAllByRole('button')).toEqual([]);
      const active = sdrService.getActiveVfo().id;
      const add = screen.getByRole('button', { name: 'Add VFO' });
      const remove = screen.getByRole('button', { name: `Remove VFO ${active}` });
      // After the tablist, Add then Remove, in one box (they wrap together).
      expect(tablist.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(add.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const pair = add.closest('[data-sdr-vfo-buttons]');
      expect(pair).not.toBeNull();
      expect(pair).toContainElement(remove);
      expect(pair.parentElement).toBe(tablist.parentElement);
      // The visible words are the names (2.5.3).
      expect(add).toHaveTextContent('Add VFO');
      expect(remove).toHaveTextContent(`Remove VFO ${active}`);
      // The tablist wraps: the card has no sideways scroller.
      expect(tablist.className).toMatch(/vfoTabs/);
      expect(document.querySelector('[class*="tabScroller"]')).toBeNull();
      // Remove is only there: the bar's mode row has none.
      expect(screen.getAllByRole('button', { name: /^Remove VFO/ })).toHaveLength(1);
      if (count === 1) {
        expect(remove).toHaveAttribute('aria-disabled', 'true');
        expect(remove).toHaveAccessibleDescription('The receiver keeps at least one VFO.');
      } else {
        expect(remove).not.toHaveAttribute('aria-disabled');
      }
      if (count === MAX_VFOS) {
        expect(add).toHaveAttribute('aria-disabled', 'true');
        expect(add).toHaveAccessibleDescription(`Already at ${MAX_VFOS} VFOs`);
      } else {
        expect(add).not.toHaveAttribute('aria-disabled');
      }
    });

    // An RTL-SDR only receives, so "RX" said nothing. A VFO
    // with no state to report has no badge and no state in its tab's name;
    // a state that matters (out of view here) still shows and is said.
    it('a VFO with nothing to report shows no badge and its tab name ends with the mode', () => {
      sdrService.captureCenterHz = 145_500_000;
      sdrService.vfos[0].freqHz = 145_500_000;
      sdrService.vfos[0].mode = 'nfm';
      sdrService.addVfo(145_525_000, 'nfm'); // B, active, in view
      sdrService.resetView();
      sdrService.vfos[0].freqHz = sdrService.view.centerHz + sdrService.view.widthHz; // A out of view
      renderTuning();
      const tabB = screen.getByRole('tab', { name: 'VFO B, 145.525 MHz, NFM' });
      expect(tabB.querySelector('[data-sdr-badge]')).toBeNull();
      expect(within(tabB).queryByText('RX')).toBeNull();
      const tabA = screen.getByRole('tab', { name: /^VFO A,.*, NFM, Out of view$/ });
      expect(tabA.querySelector('[data-sdr-badge]')).toHaveTextContent('Out of view');
      expect(screen.queryByText('RX')).toBeNull();
    });

    it('Remove in the tab row removes the active VFO and puts focus on the new active tab', async () => {
      sdrService.addVfo(144_800_000, 'nfm'); // B, active
      const { user } = renderTuning();
      await user.click(screen.getByRole('button', { name: 'Remove VFO B' }));
      expect(sdrService.vfos.map(v => v.id)).toEqual(['A']);
      await waitFor(() => expect(screen.getByRole('tab', { selected: true })).toHaveFocus());
      expect(screen.getByRole('button', { name: 'Remove VFO A' })).toHaveAttribute('aria-disabled', 'true');
    });
  });

  // Add places the new VFO (placeNewVfo), copies the active
  // VFO's demodulator, keeps focus and says once where it went.
  describe('Add VFO places the new VFO', () => {
    const live = () => document.querySelector('[role="status"]').textContent;
    const setScene = () => {
      sdrService.captureCenterHz = 145_000_000;
      Object.assign(sdrService.vfos[0], { freqHz: 145_500_000, mode: 'nfm', bandwidth: 25_000, stepHz: 12_500 });
      sdrService.resetView();
    };

    it('no signal in view: the middle of the view, the active VFO\'s mode, width and step, announced once', async () => {
      setScene();
      const spy = vi.spyOn(sdrService, 'addVfo');
      const { user } = renderTuning();
      const add = screen.getByRole('button', { name: 'Add VFO' });
      await user.click(add);
      expect(spy).toHaveBeenCalledTimes(1);
      const [freqHz, mode, options] = spy.mock.calls[0];
      expect(freqHz).toBe(145_000_000);
      expect(mode).toBe('nfm');
      expect(options).toMatchObject({ copyFrom: 'A' });
      expect(sdrService.getActiveVfo()).toMatchObject({ id: 'B', freqHz: 145_000_000, bandwidth: 25_000, stepHz: 12_500 });
      expect(live()).toBe('VFO B added at 145.000 MHz: the middle of the view');
      // Focus stays on Add, for the next one.
      expect(add).toHaveFocus();
      // The second goes next to B (the centre is B's now).
      await user.click(add);
      expect(spy.mock.calls[1][0]).toBe(145_050_000);
      expect(live()).toBe('VFO C added at 145.050 MHz: next to VFO B');
    });

    it('a carrier in view: the strongest free signal, snapped to the step', async () => {
      setScene();
      const spy = vi.spyOn(sdrService, 'addVfo');
      const { user } = renderTuning();
      // A frame with one carrier 300 kHz above the centre (+ 2 kHz).
      const fftSize = 2048;
      const sampleRate = sdrService.captureWidthHz();
      const db = new Float32Array(fftSize).fill(-100);
      const bin = Math.round(((145_302_000 - 145_000_000) * fftSize) / sampleRate + fftSize / 2);
      db[bin] = -30;
      act(() => eventBus.emit('sdrSpectrum', { db, fftSize, sampleRate, centerHz: 145_000_000, rbwHz: sampleRate / fftSize }));
      await user.click(screen.getByRole('button', { name: 'Add VFO' }));
      const freqHz = spy.mock.calls[0][0];
      expect(freqHz % 12_500).toBe(0);
      expect(Math.abs(freqHz - 145_302_000)).toBeLessThanOrEqual(6_250 + sampleRate / fftSize);
      expect(live()).toBe(`VFO B added at ${formatFreqMhz(freqHz)} MHz: the strongest signal in view`);
    });

    it('a stale frame (the stream stopped) is not "in view"', async () => {
      setScene();
      const spy = vi.spyOn(sdrService, 'addVfo');
      const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const { user } = renderTuning();
      const fftSize = 1024;
      const sampleRate = sdrService.captureWidthHz();
      const db = new Float32Array(fftSize).fill(-100);
      db[700] = -30;
      act(() => eventBus.emit('sdrSpectrum', { db, fftSize, sampleRate, centerHz: 145_000_000 }));
      now.mockReturnValue(1_004_000);
      await user.click(screen.getByRole('button', { name: 'Add VFO' }));
      expect(spy.mock.calls[0][0]).toBe(145_000_000);
    });

    it('at the cap it adds nothing and announces nothing', async () => {
      while (sdrService.vfos.length < MAX_VFOS) sdrService.addVfo(145_000_000 + sdrService.vfos.length * 25_000, 'nfm');
      const spy = vi.spyOn(sdrService, 'addVfo');
      const { user } = renderTuning();
      await user.click(screen.getByRole('button', { name: 'Add VFO' }));
      expect(spy).not.toHaveBeenCalled();
      expect(live()).toBe('');
    });
  });

  // Mode / Bandwidth / Step carry visible overline labels; the
  // actions sit at the end of the mode row with label tips.
  describe('the mode row', () => {
    it('labels Mode, Bandwidth and Step with visible overlines that name them; Bandwidth is a number, not a select', () => {
      renderTuning();
      for (const name of ['Mode', 'Step']) {
        const select = screen.getByRole('combobox', { name });
        expect(select.labels).toHaveLength(1);
        expect(select.labels[0]).toHaveTextContent(name);
        expect(select).not.toHaveAttribute('aria-label');
      }
      expect(screen.queryByRole('combobox', { name: 'Bandwidth' })).toBeNull();
      const bw = screen.getByRole('spinbutton', { name: 'Bandwidth' });
      expect(bw.labels[0]).toHaveTextContent('Bandwidth');
      expect(bw).toHaveAttribute('aria-valuetext', '12.5 kHz');
      // The values no longer repeat the label: "12.5 kHz", not "Step 12.5 kHz".
      const step = screen.getByRole('combobox', { name: 'Step' });
      expect(within(step).getByRole('option', { name: '12.5 kHz' }).selected).toBe(true);
    });

    // The actions moved from after the selects to the end of
    // the tuning row, after the frequency field and the meter.
    it('Record, Recording settings, Bookmark, Mute and Solo after the frequency field, each with a label tip of its name', () => {
      renderTuning();
      const freq = document.querySelector('[data-sdr-freq]');
      const names = ['Record', 'Recording settings', 'Add bookmark', 'Mute', 'Solo VFO A'];
      for (const name of names) {
        const button = screen.getByRole('button', { name });
        expect(freq.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // The tip: the visible tooltip, its text the name, hidden from AT.
        const tip = button.closest('span').parentElement.querySelector(':scope > [aria-hidden="true"]');
        expect(tip).toHaveTextContent(name);
      }
    });

    it('Solo shows a "Solo" badge while on', async () => {
      const { user } = renderTuning();
      const solo = screen.getByRole('button', { name: 'Solo VFO A' });
      expect(document.querySelector('[data-sdr-solo-badge]')).toBeNull();
      await user.click(solo);
      expect(solo).toHaveAttribute('aria-pressed', 'true');
      const badge = document.querySelector('[data-sdr-solo-badge]');
      expect(badge).toHaveTextContent('Solo');
      expect(badge).toHaveAttribute('aria-hidden', 'true');
      await user.click(solo);
      expect(document.querySelector('[data-sdr-solo-badge]')).toBeNull();
    });

    it('the S-meter\'s scale stays inside its box: each label shifted by its own place', () => {
      renderTuning();
      const meter = screen.getByRole('meter', { name: 'Signal' });
      const ticks = [...meter.querySelectorAll('[class*="tick"]')];
      expect(ticks.map(t => t.textContent)).toEqual(['1', '3', '5', '7', '9', '+20', '+40', '+60']);
      for (const tick of ticks) {
        const left = tick.style.left;
        expect(tick.style.transform).toBe(`translateX(-${left})`);
      }
      expect(ticks.at(-1).style.left).toBe('100%');
    });
  });

  it('a failed bandwidth change has its own polite message, shown once while it repeats', async () => {
    vi.spyOn(sdrService, 'setVfoBandwidth').mockRejectedValue(new Error('usb'));
    const { user, control } = renderTuning();
    const field = screen.getByRole('spinbutton', { name: 'Bandwidth' });
    await user.click(field);
    await user.keyboard('25{Enter}');
    await user.keyboard('{Control>}a{/Control}6.25{Enter}');
    const calls = () => control.toast.showToast.mock.calls.filter(c => /bandwidth of VFO A/.test(c[0]));
    await waitFor(() => expect(calls()).toHaveLength(2)); // two different widths, two different messages
    expect(calls()[0][4]).toEqual({ live: 'polite' });
    await user.keyboard('{Control>}a{/Control}6.25{Enter}');
    await user.keyboard('{Control>}a{/Control}6.25{Enter}');
    expect(control.toast.showToast.mock.calls.filter(c => /to 6.25 kHz/.test(c[0]))).toHaveLength(1);
  });
});
