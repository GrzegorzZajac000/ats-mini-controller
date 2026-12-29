import { act, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrToolsMenu from './SdrToolsMenu';

const setUaMobile = mobile => Object.defineProperty(navigator, 'userAgentData', {
  value: mobile === undefined ? undefined : { mobile }, configurable: true,
});

describe('SdrToolsMenu', () => {
  const saved = { status: sdrService.status, radio: sdrService.radio };
  afterEach(() => {
    Object.assign(sdrService, saved);
    delete navigator.userAgentData;
  });

  async function open() {
    const view = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    await view.user.click(screen.getByRole('button', { name: 'Radio tools' }));
    return view;
  }

  // Tools not built yet are hidden until they are built
  // (Wideband survey, Signal history, Share); Decoders sits
  // right after Scanner.
  it('lists the built tools in the design order on a desktop, nothing pending', async () => {
    setUaMobile(false);
    await open();
    const items = within(screen.getByRole('list')).getAllByRole('listitem').map(li => li.textContent);
    const order = ['Scanner', 'Decoders', 'Calibrate frequency', 'Device info and USB test', 'Preferences', 'Keyboard shortcuts', 'Report a problem'];
    expect(items).toHaveLength(order.length);
    order.forEach((label, i) => expect(items[i]).toMatch(new RegExp(`^${label}`)));
    for (const name of [/Wideband survey/, /Signal history/, /Share this receiver/]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('has no Share entry on a phone either, nor without UA client hints', async () => {
    for (const mobile of [true, undefined]) {
      setUaMobile(mobile);
      const { unmount } = await open();
      expect(screen.queryByRole('button', { name: /Share this receiver/ })).not.toBeInTheDocument();
      unmount();
    }
  });

  it('without a stick Scanner is unavailable with the reason (there is no side panel to open), and a press opens nothing', async () => {
    sdrService.status = SDR_STATUS.IDLE;
    sdrService.radio = null;
    const opened = vi.fn();
    eventBus.on('sdrOpenSidePanel', opened);
    try {
      const { user } = await open();
      const item = screen.getByRole('button', { name: /^Scanner/ });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveAccessibleDescription('Range, bookmarks or a list; hits and activity Connect the receiver first');
      await user.click(item);
      expect(opened).not.toHaveBeenCalled();
    } finally {
      eventBus.off('sdrOpenSidePanel', opened);
    }
  });

  it.each([
    ['streams', { status: SDR_STATUS.RUNNING, error: null }],
    ['is lost (the workspace keeps its grid and the side panel)', { status: SDR_STATUS.ERROR, error: { code: 'lost', at: '2026-10-15T12:00:00.000Z', recordingSaved: false } }],
  ])('while the stick %s Scanner opens the side panel on the Scanner tab', async (_, state) => {
    const savedError = sdrService.error;
    Object.assign(sdrService, state);
    const opened = vi.fn();
    eventBus.on('sdrOpenSidePanel', opened);
    try {
      const { user } = await open();
      const item = screen.getByRole('button', { name: /^Scanner/ });
      expect(item).not.toHaveAttribute('aria-disabled');
      // An available item reads its description as part of its name (MenuButton).
      expect(item).toHaveAccessibleName(/Range, bookmarks or a list; hits and activity/);
      await user.click(item);
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened).toHaveBeenCalledWith({ tab: 'scanner' });
    } finally {
      eventBus.off('sdrOpenSidePanel', opened);
      sdrService.error = savedError;
    }
  });

  it('keeps Calibrate and Device info unavailable, with the reason, until the stick runs', async () => {
    sdrService.status = SDR_STATUS.IDLE;
    sdrService.radio = null;
    await open();
    for (const [name, description] of [
      [/^Calibrate frequency/, 'Measure the PPM error on a known carrier'],
      [/^Device info and USB test/, 'EEPROM, tuner, stable sample rates'],
    ]) {
      const item = screen.getByRole('button', { name });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      // The description stays; the reason follows it.
      expect(item).toHaveAccessibleDescription(`${description} Connect the receiver first`);
    }
  });

  // A hang throws nothing, so this entry is the way to report one: last,
  // always enabled, no stick and no consent needed (policy 3.13).
  it('ends with "Report a problem", enabled with no stick, opening the report from radio_tools', async () => {
    sdrService.status = SDR_STATUS.IDLE;
    sdrService.radio = null;
    const opened = vi.fn();
    eventBus.on('report:open', opened);
    try {
      const { user } = await open();
      const items = within(screen.getByRole('list')).getAllByRole('listitem');
      const last = items[items.length - 1];
      expect(last.textContent).toMatch(/^Report a problem/);
      const item = within(last).getByRole('button');
      expect(item).toBeEnabled();
      expect(item).not.toHaveAttribute('aria-disabled', 'true');
      await user.click(item);
      expect(opened).toHaveBeenCalledWith({ source: 'radio_tools' });
      // The menu closed on the trigger: focus is never left on <body>.
      expect(screen.getByRole('button', { name: 'Radio tools' })).toHaveFocus();
    } finally {
      eventBus.off('report:open', opened);
    }
  });

  // Preferences (background play, screen awake) is mounted with the
  // settings rail, i.e. while the workspace has its grid.
  it('Preferences asks for the preferences dialog while the workspace has its grid', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    const opened = vi.fn();
    eventBus.on('sdrOpenPreferences', opened);
    try {
      const { user } = await open();
      const item = screen.getByRole('button', { name: /^Preferences/ });
      expect(item).not.toHaveAttribute('aria-disabled');
      await user.click(item);
      expect(opened).toHaveBeenCalledTimes(1);
    } finally {
      eventBus.off('sdrOpenPreferences', opened);
    }
  });

  it('without a stick Preferences is unavailable with the reason, and a press asks for nothing', async () => {
    sdrService.status = SDR_STATUS.IDLE;
    sdrService.radio = null;
    const opened = vi.fn();
    eventBus.on('sdrOpenPreferences', opened);
    try {
      const { user } = await open();
      const item = screen.getByRole('button', { name: /^Preferences/ });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveAccessibleDescription(/Connect the receiver first$/);
      await user.click(item);
      expect(opened).not.toHaveBeenCalled();
    } finally {
      eventBus.off('sdrOpenPreferences', opened);
    }
  });

  it('opens the Calibrate dialog while the stick runs', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: /^Calibrate frequency/ }));
    expect(screen.getByRole('dialog', { name: 'Calibrate frequency correction' })).toBeInTheDocument();
  });
});

/* Contract: below 1280 px the strip has no Logbook button, so the
 * menu carries Logbook as an item (it asks the strip, which owns the dialog,
 * through `sdrOpenLogbook`). The menu also answers `sdrOpenTool { tool }`
 * from the phone's More sheet and from ⌘K: Calibrate and Device info open as
 * their items do, and without a streaming stick the reason is a polite toast,
 * once, and nothing opens. On phones the menu has no trigger in the strip
 * (More holds the tools) and still answers the event. */
describe('SdrToolsMenu below 1280 px and its events', () => {
  const RADIO = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
  const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '1', vendorId: 0x0bda, productId: 0x2838 };
  const saved = { status: sdrService.status, radio: sdrService.radio, error: sdrService.error, deviceInfo: sdrService.deviceInfo };
  afterEach(() => Object.assign(sdrService, saved));

  it('lists Logbook below 1280 px, with its description; choosing it asks for the logbook', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const opened = vi.fn();
    eventBus.on('sdrOpenLogbook', opened);
    const view = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    await view.user.click(screen.getByRole('button', { name: 'Radio tools' }));
    const item = screen.getByRole('button', { name: /^Logbook/ });
    expect(item).not.toHaveAttribute('aria-disabled');
    expect(item).toHaveAccessibleName(/The receptions you logged/);
    await view.user.click(item);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('has no Logbook item on a desktop (the strip has the button)', async () => {
    const view = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    await view.user.click(screen.getByRole('button', { name: 'Radio tools' }));
    expect(screen.queryByRole('button', { name: /^Logbook/ })).not.toBeInTheDocument();
  });

  it('sdrOpenTool { tool: calibrate } opens Calibrate while the stick runs', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, radio: RADIO, error: null });
    renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenTool', { tool: 'calibrate' }));
    expect(screen.getByRole('dialog', { name: 'Calibrate frequency correction' })).toBeInTheDocument();
  });

  it('sdrOpenTool { tool: deviceInfo } opens Device info (named by the stick) while the stick runs', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, radio: RADIO, error: null, deviceInfo: { ...STICK } });
    // The dialog runs its USB test on open: not here.
    vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    vi.spyOn(sdrService, 'cancelUsbTest').mockImplementation(() => {});
    renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenTool', { tool: 'deviceInfo' }));
    expect(screen.getByRole('dialog', { name: 'Blog V4' })).toBeInTheDocument();
  });

  it('sdrOpenTool without a stick says why, politely and once, and opens nothing', () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, radio: null, error: null });
    const { control } = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenTool', { tool: 'calibrate' }));
    act(() => eventBus.emit('sdrOpenTool', { tool: 'deviceInfo' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).toHaveBeenCalledWith('Connect the receiver first', 'warning', 6000, null, { live: 'polite' });
  });

  it('ignores a tool it does not have', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, radio: RADIO, error: null });
    const { control } = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenTool', { tool: 'survey' }));
    act(() => eventBus.emit('sdrOpenTool'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(control.toast.showToast).not.toHaveBeenCalled();
  });

  it('on a phone it renders no trigger and still answers sdrOpenTool', () => {
    setMedia({ [MOBILE_QUERY]: true });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, radio: RADIO, error: null });
    renderWithDevice(<SdrToolsMenu trigger={false} />, { wrapper: SdrProvider });
    expect(screen.queryByRole('button', { name: 'Radio tools' })).not.toBeInTheDocument();
    act(() => eventBus.emit('sdrOpenTool', { tool: 'calibrate' }));
    expect(screen.getByRole('dialog', { name: 'Calibrate frequency correction' })).toBeInTheDocument();
  });
});
