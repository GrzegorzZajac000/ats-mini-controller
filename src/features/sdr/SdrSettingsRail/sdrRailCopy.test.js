/* Contract: the rail's summaries read as sentences of at most two items, and Volume has -/+ beside the slider (WCAG 2.5.7). What each mode shows in Radio (the rest hidden) is sdrRadioModes.test.js. */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrSettingsRail from './SdrSettingsRail';

const trigger = name => screen.getByRole('button', { name: new RegExp(`^${name}`) });
const open = name => fireEvent.click(trigger(name));

describe('Settings rail copy', () => {
  const saved = { settings: { ...sdrService.settings }, vfos: sdrService.vfos.map(v => ({ ...v })), recordings: sdrService.recordings };
  beforeEach(() => {
    act(() => {
      sdrService.setVfoSquelchEnabled(sdrService.activeVfoId, false);
      sdrService.setVfoAgcPreset(sdrService.activeVfoId, 'slow');
    });
  });
  afterEach(() => {
    sdrService.settings = { ...saved.settings };
    sdrService.vfos = saved.vfos.map(v => ({ ...v }));
    // A capture row left 'active' would show REC in the next case's summary.
    sdrService.recordings = saved.recordings;
    vi.restoreAllMocks();
  });

  const renderRail = () => renderWithDevice(<SdrSettingsRail onCollapse={() => {}} />, { wrapper: SdrProvider });

  it('summaries: the gain on the source, mode and AGC on the radio, volume and filter on the audio, two items each', () => {
    act(() => {
      sdrService.settings.gainMode = 'auto';
      sdrService.setVfoMode(sdrService.activeVfoId, 'am');
      sdrService.setVfoBandwidth(sdrService.activeVfoId, 8000);
      sdrService.setVolume(60);
      sdrService.setAudioFilter('voice');
      sdrService.setSquelchGate(true);
    });
    renderRail();
    open('Radio'); // one section open at a time: Source collapses and shows its summary
    // Two items at most: the rate and the gain.
    expect(trigger('Source').textContent).toMatch(/MS\/s · Auto gain$/);
    open('Source');
    expect(trigger('Radio').textContent).toMatch(/AM · AGC slow$/);
    expect(trigger('Audio').textContent).toContain('Volume 60\u00a0% · Voice');
    // The squelch gate is the section's to show, not the summary's. No
    // Recording section any more (its settings sit beside
    // Record in the VFO bar).
    expect(screen.queryByRole('button', { name: /^Recording/ })).toBeNull();
  });

  it('Volume up and down step by 5 and clamp at 0 and 100', () => {
    act(() => sdrService.setVolume(60));
    renderRail();
    open('Audio');
    fireEvent.click(screen.getByRole('button', { name: 'Increase Volume' }));
    expect(sdrService.settings.volume).toBe(65);
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Volume' }));
    expect(sdrService.settings.volume).toBe(60);
    act(() => sdrService.setVolume(98));
    fireEvent.click(screen.getByRole('button', { name: 'Increase Volume' }));
    expect(sdrService.settings.volume).toBe(100);
    act(() => sdrService.setVolume(3));
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Volume' }));
    expect(sdrService.settings.volume).toBe(0);
  });

  it('the Audio summary names the output the user picked', async () => {
    vi.spyOn(sdrService, 'listAudioOutputs').mockResolvedValue([
      { deviceId: 'default', label: 'Default' },
      { deviceId: 'usb-dac', label: 'USB DAC' },
    ]);
    act(() => {
      sdrService.setVolume(60);
      sdrService.setAudioFilter('voice');
      sdrService.setOutputDeviceId('usb-dac');
    });
    renderRail();
    await vi.waitFor(() => expect(trigger('Audio').textContent).toMatch(/Volume 60\u00a0% · USB DAC$/));
  });

  it('the Audio summary names an output only when one was picked', () => {
    act(() => sdrService.setVolume(60));
    renderRail();
    expect(within(trigger('Audio')).queryByText(/Speakers/)).toBeNull();
    expect(trigger('Audio').textContent).not.toContain('System default');
  });
});
