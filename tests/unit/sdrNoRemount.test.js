/* Contract: the receiver settings and the side panel
 * are ONE element each, whatever the presentation. A rotation or a resize
 * through desktop → tablet → phone → tablet → desktop never remounts them or
 * their bodies: a running tuner-filter measurement is never cancelled (the
 * dialog's clean-up would cancel it) and its dialog stays open with focus in
 * it, the side panel's three tab panels are the same nodes, and the Scanner
 * tab's typed From entry (one that does not read, so the field holds it with
 * its error) survives. The surfaces stay open on the way
 * (#settings), as an open overlay stays open as the phone's sheet. */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import SdrWorkspace from '@/features/sdr/SdrWorkspace/SdrWorkspace';
import { openView } from '@/features/controller/viewStore';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { setMedia } from '../setup/browserStubs';
import { renderWithDevice } from '../utils/contexts';

const saved = {
  status: sdrService.status,
  error: sdrService.error,
  deviceInfo: sdrService.deviceInfo,
  radio: sdrService.radio,
  exclusive: sdrService.exclusive,
};
const START = window.location.href;

afterEach(() => {
  Object.assign(sdrService, saved);
  window.history.replaceState(null, '', START);
  vi.restoreAllMocks();
});

// A stick the Source panel can measure (as sdrTabletLayout.test.js seeds one).
function seedStick() {
  vi.spyOn(sdrService, 'persistSettings').mockImplementation(() => {});
  sdrService.deviceInfo = {
    label: 'RTL2838UHIDIR', manufacturer: 'Realtek', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838, tuner: 'R820T', basicMode: false, biasTForced: null,
  };
  sdrService.radio = {
    isBiasTeeEnabled: () => false,
    getSampleRate: () => 2_400_000,
    getDevice: () => ({
      getTunerBandwidthState: () => null,
      getTuner: () => ({ constructor: { getInfo: () => ({ name: 'R820T' }) } }),
    }),
  };
}

const panels = () => ['bookmarks', 'stations', 'scanner'].map(tab => document.getElementById(`sdr-side-panel-${tab}`));

describe('no remount across presentations', () => {
  // Four presentations of the whole workspace: well under a second alone,
  // several seconds on a machine busy with builds (hence the timeout).
  it('desktop → tablet → phone → tablet → desktop: the measurement runs on, its dialog stays open and focused, the surfaces and tab panels are the same nodes, a typed From entry survives', async () => {
    window.history.pushState(null, '', START);
    seedStick();
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    vi.spyOn(sdrService, 'runTunerFilterMeasurement').mockImplementation(() => {
      // As the service does: exclusive mode on, published; the run never ends here.
      sdrService.exclusive = { kind: 'filter-measure', cancel: false, done: Promise.resolve(), reapplying: false };
      eventBus.emit('sdrSettings', sdrService.snapshotSettings());
      return new Promise(() => {});
    });
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');

    // The Scanner tab, a From entry that does not read as a frequency: the
    // field keeps the text and its error (its own state, which only a
    // remount would lose; a good entry is committed to the profile on blur).
    // The panel starts collapsed on desktop: open it first.
    await user.click(screen.getByRole('button', { name: 'Side panel' }));
    const side = screen.getByTestId('sdr-side-panel');
    await user.click(within(side).getByRole('tab', { name: /^Scanner/ }));
    const from = within(side).getByRole('textbox', { name: 'From' });
    await user.clear(from);
    await user.type(from, '14x.5');

    // Source (open by default) → Measure → Start.
    const rail = screen.getByTestId('sdr-settings-rail');
    await user.click(within(rail).getByRole('button', { name: 'Measure tuner filter…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    await user.click(within(dialog).getByRole('button', { name: 'Start' }));
    expect(sdrService.runTunerFilterMeasurement).toHaveBeenCalledOnce();
    // Spied from here on: StrictMode's mount check runs the dialog's clean-up
    // once when it opens, before any run.
    const cancel = vi.spyOn(sdrService, 'cancelTunerFilterMeasurement');
    expect(dialog.contains(document.activeElement)).toBe(true);
    const before = { rail, side, panels: panels(), dialog, from };
    const same = label => {
      expect(screen.getByTestId('sdr-settings-rail'), `${label}: rail`).toBe(before.rail);
      expect(screen.getByTestId('sdr-side-panel'), `${label}: side panel`).toBe(before.side);
      panels().forEach((node, i) => expect(node, `${label}: tab panel ${i}`).toBe(before.panels[i]));
      expect(dialog.isConnected && dialog.open, `${label}: dialog open`).toBe(true);
      expect(cancel, `${label}: no cancel`).not.toHaveBeenCalled();
    };

    act(() => setMedia({ [TABLET_QUERY]: true }));
    // The overlay open, so the rail is shown on the way (the open view a
    // rotation carries to the phone's sheet).
    act(() => openView('settings'));
    same('tablet');
    expect(rail).toHaveAttribute('data-presentation', 'overlay');
    expect(rail).toBeVisible();

    act(() => setMedia({ [TABLET_QUERY]: false, [MOBILE_QUERY]: true }));
    same('phone');
    expect(rail).toHaveAttribute('data-presentation', 'sheet');
    expect(screen.getByRole('dialog', { name: 'Receiver settings' })).toBeVisible();
    await act(() => new Promise(requestAnimationFrame));

    act(() => setMedia({ [MOBILE_QUERY]: false, [TABLET_QUERY]: true }));
    same('tablet again');
    expect(rail).toHaveAttribute('data-presentation', 'overlay');

    act(() => setMedia({ [TABLET_QUERY]: false }));
    same('desktop');
    expect(rail).toHaveAttribute('data-presentation', 'rail');
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(rail).toBeVisible();
    expect(dialog.contains(document.activeElement)).toBe(true);
    // The side panel on its Scanner tab, the typed text still there.
    expect(within(side).getByRole('tab', { name: /^Scanner/ })).toHaveAttribute('aria-selected', 'true');
    expect(within(side).getByRole('textbox', { name: 'From' })).toBe(before.from);
    expect(before.from).toHaveValue('14x.5');
    expect(before.from).toHaveAttribute('aria-invalid', 'true');
    expect(cancel).not.toHaveBeenCalled();
  }, 20_000);
});
