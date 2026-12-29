/* Contract: the side panel's selected tab outlives a remount of the
 * workspace (the language switch remounts the [locale] layout), and is
 * forgotten when the page leaves RTL-SDR for the ATS family. */
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrWorkspace from './SdrWorkspace';
import { getAviationLabels, getAviationLabelsShown, resetAviationLabels, setAviationLabels, setAviationLabelsShown } from '../stations/aviationLabels';

const family = vi.hoisted(() => ({ now: 'rtlsdr' }));
// Only what the workspace reads at unmount; the provider keeps the real
// store ('ats' in tests), so no session host loads.
vi.mock('@/shell/deviceFamilyStore', async importOriginal => ({
  ...(await importOriginal()),
  readDeviceFamily: () => family.now,
}));

describe('the side panel tab across a remount', () => {
  const saved = { status: sdrService.status, error: sdrService.error };
  afterEach(() => {
    Object.assign(sdrService, saved);
    family.now = 'rtlsdr';
  });

  const selected = async () => {
    const panel = await screen.findByTestId('sdr-side-panel');
    return within(panel).getAllByRole('tab').find(tab => tab.getAttribute('aria-selected') === 'true');
  };

  it('a remount (the language switch) lands on the tab that was open; leaving RTL-SDR forgets it', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const first = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    // The panel starts collapsed; the Scan shortcut opens it on that tab.
    await first.user.click(within(await screen.findByTestId('sdr-side-strip')).getByRole('button', { name: /^Scan/ }));
    first.unmount();

    const second = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    expect(await selected()).toHaveAccessibleName(/^Scanner/);
    // The switch to the ATS family unmounts the workspace with the family already changed.
    family.now = 'ats';
    second.unmount();

    family.now = 'rtlsdr';
    const third = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await third.user.click(within(await screen.findByTestId('sdr-side-strip')).getByRole('button', { name: 'Side panel' }));
    expect(await selected()).toHaveAccessibleName(/^Bookmarks/);
    // Leave the remembered choice at its defaults for the next test.
    family.now = 'ats';
    third.unmount();
  });

  // The desktop rails' open state is local and remembered the same
  // way. A collapsed rail is its strip (hidden, never unmounted).
  it('the side panel starts collapsed, the rail open; a collapsed rail stays collapsed across a remount; leaving RTL-SDR restores the defaults', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const first = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await first.user.click(within(await screen.findByTestId('sdr-settings-rail')).getByRole('button', { name: 'Settings panel' }));
    // Collapsed from the start: its strip is already there.
    expect(screen.getByTestId('sdr-side-panel')).not.toBeVisible();
    expect(screen.getByTestId('sdr-side-strip')).toBeInTheDocument();
    expect(screen.getByTestId('sdr-settings-strip')).toBeInTheDocument();
    expect(screen.getByTestId('sdr-side-strip')).toBeInTheDocument();
    first.unmount();

    const second = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    expect(await screen.findByTestId('sdr-settings-strip')).toBeInTheDocument();
    expect(screen.getByTestId('sdr-side-strip')).toBeInTheDocument();
    expect(screen.getByTestId('sdr-settings-rail')).not.toBeVisible();
    expect(screen.getByTestId('sdr-side-panel')).not.toBeVisible();
    family.now = 'ats';
    second.unmount();

    family.now = 'rtlsdr';
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    expect(await screen.findByTestId('sdr-settings-rail')).toBeVisible();
    expect(screen.queryByTestId('sdr-settings-strip')).toBeNull();
    expect(screen.getByTestId('sdr-side-panel')).not.toBeVisible();
    expect(screen.getByTestId('sdr-side-strip')).toBeInTheDocument();
  });

  // The aviation labels live for the RTL-SDR session, past a remount,
  // and go when the page leaves RTL-SDR.
  it('the aviation labels survive a remount and are forgotten when RTL-SDR is left', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    resetAviationLabels();
    setAviationLabels([{ freqHz: 118_300_000, text: 'EPWA TWR', spacing: 8.33 }]);
    setAviationLabelsShown(false);
    const first = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-side-panel');
    first.unmount();
    setAviationLabelsShown(true);
    expect(getAviationLabels()).toHaveLength(1);
    setAviationLabelsShown(false);

    const second = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-side-panel');
    family.now = 'ats';
    second.unmount();
    expect(getAviationLabels()).toEqual([]);
    expect(getAviationLabelsShown()).toBe(true);
  });
});
