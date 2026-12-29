import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { resetBridgeStore, setBridgeState } from '@/shell/bridgeStore';
import MoreSheet from '@/shell/MoreSheet/MoreSheet';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import useMoreSheetTiles from './ControllerView/useMoreSheetTiles';
import { PanelsProvider } from './panels/PanelsContext';

// The controller's tiles in the phone's More sheet, as the sheet renders them.
function Controller() {
  useMoreSheetTiles();
  return <MoreSheet open onClose={() => {}} />;
}

const panels = ({ children }) => (
  <PanelsProvider available={['propagation', 'audio', 'logbook', 'terminal']}>{children}</PanelsProvider>
);

function renderSheet({ connected }) {
  renderWithDevice(<Controller />, {
    status: makeDeviceStatus({ version: 241 }),
    control: makeDeviceControl({ serial: { connected }, pip: { supported: true } }),
    wrapper: panels,
  });
  return within(screen.getByRole('dialog', { name: 'More' }));
}

const RADIO_TOOLS = ['Spectrum scanner', 'Seek station', 'Decoder', 'Gallery', 'Cockpit', 'Mini window', 'Theme editor'];
// Side panels that work without a radio, as on desktop: weather and the
// ionosphere, the sound card, the logbook, the log.
const ALWAYS = ['Propagation', 'Audio', 'Logbook', 'Terminal'];

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});

describe('More sheet: the controller tiles', () => {
  it('without a radio, the radio tools are greyed out and the side panels still open', () => {
    const sheet = renderSheet({ connected: false });
    for (const name of RADIO_TOOLS) expect(sheet.getByRole('button', { name })).toBeDisabled();
    for (const name of ALWAYS) expect(sheet.getByRole('button', { name })).toBeEnabled();
  });

  it('with a radio, every tile works', () => {
    const sheet = renderSheet({ connected: true });
    for (const name of [...RADIO_TOOLS, ...ALWAYS]) expect(sheet.getByRole('button', { name })).toBeEnabled();
  });
});

// Below 640 px (a phone, or a desktop window at 400% zoom) the status bar's
// Radio tools and the sharing chip are hidden: the More sheet is the way to
// share, and to reach the guests and Stop while sharing (WCAG 1.4.10).
describe('More sheet: sharing the radio', () => {
  const FRAME = { version: 242, frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', volume: 35 };
  const ready = () => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed' });
  const sheetWith = ({ status, connected }) => {
    renderWithDevice(<Controller />, { status, control: makeDeviceControl({ serial: { connected } }), wrapper: panels });
    return within(screen.getByRole('dialog', { name: 'More' }));
  };

  beforeEach(() => {
    resetBridgeStore();
    Object.defineProperty(navigator, 'userAgentData', { value: { mobile: false }, configurable: true });
  });
  afterEach(() => {
    delete navigator.userAgentData;
  });

  it('without a radio, "Share radio" stays focusable, says why, and does nothing', async () => {
    const opened = vi.fn();
    eventBus.on('bridge:open', opened);
    const sheet = sheetWith({ status: makeDeviceStatus({ version: 242 }), connected: false });
    const tile = sheet.getByRole('button', { name: 'Share radio' });
    expect(tile).toHaveAttribute('aria-disabled', 'true');
    expect(tile).not.toBeDisabled();
    expect(tile).toHaveAccessibleDescription('Connect a radio first');
    expect(tile).toHaveTextContent('Connect a radio first');
    tile.click();
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(opened).not.toHaveBeenCalled();
  });

  it('with a radio that can share, it opens the Share dialog', async () => {
    const opened = vi.fn();
    eventBus.on('bridge:open', opened);
    const sheet = sheetWith({ status: ready(), connected: true });
    const tile = sheet.getByRole('button', { name: 'Share radio' });
    expect(tile).not.toHaveAttribute('aria-disabled');
    tile.click();
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  });

  it('while sharing it names the guests and opens the sharing panel', async () => {
    const toggled = vi.fn();
    eventBus.on('bridge:togglePanel', toggled);
    act(() => setBridgeState({ active: true, guests: 2 }));
    const sheet = sheetWith({ status: ready(), connected: true });
    expect(sheet.queryByRole('button', { name: 'Share radio' })).toBeNull();
    sheet.getByRole('button', { name: 'Sharing · 2 guests' }).click();
    await vi.waitFor(() => expect(toggled).toHaveBeenCalledWith(true));
  });

  it('is not offered on a phone (no share entry there)', () => {
    Object.defineProperty(navigator, 'userAgentData', { value: { mobile: true }, configurable: true });
    const sheet = sheetWith({ status: ready(), connected: true });
    expect(sheet.queryByRole('button', { name: /Share radio|Sharing/ })).toBeNull();
  });

  it('on a content page a running share still has its tile (the header chip is hidden there)', async () => {
    const toggled = vi.fn();
    eventBus.on('bridge:togglePanel', toggled);
    const { unmount } = renderWithIntl(<MoreSheet open onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: /Sharing/ })).toBeNull();
    unmount();
    act(() => setBridgeState({ active: true, guests: 1 }));
    renderWithIntl(<MoreSheet open onClose={() => {}} />);
    screen.getByRole('button', { name: 'Sharing · 1 guest' }).click();
    await vi.waitFor(() => expect(toggled).toHaveBeenCalledWith(true));
  });
});
