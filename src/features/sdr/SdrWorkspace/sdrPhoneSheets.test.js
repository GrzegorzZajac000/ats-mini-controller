/* Contract: the RTL-SDR workspace on a phone. The receiver
 * settings and the side panel are modal bottom sheets over the Radio view,
 * opened by their views (`settings`; `bookmarks`, `stations`, `scanner`):
 * the settings sheet titled "Receiver settings" with its five sections as a
 * tablist, the side panel titled by its tab with no tab row and each body a
 * region named by its tab. The sheets close by themselves on a tune and when
 * the stick stops streaming (a loss: focus on Reconnect, never <body>). The
 * More sheet's Panels section is "Radio tools" with the five SDR tiles. */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { openView } from '@/features/controller/viewStore';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { useMorePanels, useMorePanelsHeading } from '@/shell/morePanelsStore';
import { useSdrChrome } from '@/shell/sdrChrome';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { useSidePanelOpen } from '../sidePanelStore';
import { resetStationsTab } from '../SdrSidePanel/StationsTab/StationsTab';
import { resetLostStore } from '../useReconnectLost';
import SdrWorkspace from './SdrWorkspace';

const LOST = { code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: false };
const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
// The phone sheet's equal tabs carry the short labels
// (SdrWorkspace.rail.short.*); three since Display and Recording left the
// rail.
const SECTION_NAMES = ['Source', 'Radio', 'Audio'];

const saved = {
  status: sdrService.status,
  error: sdrService.error,
  deviceInfo: sdrService.deviceInfo,
};
const START = window.location.href;

// What the More sheet and the status strip read from outside the workspace.
function Probe() {
  const tiles = useMorePanels();
  const heading = useMorePanelsHeading();
  return (
    <>
      <output data-testid="side-open">{String(useSidePanelOpen())}</output>
      <output data-testid="more-heading">{heading ?? ''}</output>
      <ul data-testid="more-tiles">
        {tiles.map(tile => (
          <li key={tile.id} data-id={tile.id} data-reason={tile.disabledReason ?? ''}>
            <button type="button" onClick={tile.onSelect}>{tile.label}</button>
          </li>
        ))}
      </ul>
    </>
  );
}

const frame = () => act(() => new Promise(requestAnimationFrame));

async function renderPhone(status = SDR_STATUS.RUNNING, error = null) {
  setMedia({ [MOBILE_QUERY]: true });
  Object.assign(sdrService, { status, error, deviceInfo: STICK });
  const view = renderWithDevice(
    <>
      {/* The control that opens a sheet (the Radio view's button, the BottomBar's). */}
      <button type="button">Opener</button>
      <SdrWorkspace />
      <Probe />
    </>,
    { wrapper: SdrProvider },
  );
  await screen.findByTestId(status === SDR_STATUS.RUNNING || error ? 'sdr-workspace' : 'sdr-connect');
  return view;
}

const opener = () => screen.getByRole('button', { name: 'Opener' });
const settingsSheet = () => screen.getByRole('dialog', { name: 'Receiver settings' });

beforeEach(() => {
  // A fresh, unmarked entry: a sheet's Back lands here, never on an earlier test's.
  window.history.pushState(null, '', START);
});

afterEach(() => {
  resetStationsTab();
  Object.assign(sdrService, saved);
  sdrService.connecting = null;
  resetLostStore();
  window.history.replaceState(null, '', START);
  vi.restoreAllMocks();
});

describe('phone: the receiver settings sheet', () => {
  it('sdrOpenSettings opens a modal dialog "Receiver settings": three tabs, the Source body, no rail header, the rest of the page inert', async () => {
    await renderPhone();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => opener().focus());
    act(() => eventBus.emit('sdrOpenSettings', {}));
    expect(window.location.hash).toBe('#settings');
    const sheet = settingsSheet();
    expect(sheet).toBeVisible();
    expect(sheet).toHaveAttribute('aria-modal', 'true');
    const tabs = within(sheet).getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent)).toEqual(SECTION_NAMES);
    expect(within(sheet).getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true');
    const body = within(sheet).getByRole('tabpanel', { name: 'Source' });
    expect(within(body).getByRole('combobox', { name: 'Sample rate' })).toBeInTheDocument();
    // The sheet has its own title: no "Receiver" header, no collapse button,
    // no disclosure triggers.
    expect(within(sheet).queryByRole('heading', { name: 'Receiver' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: 'Settings panel' })).toBeNull();
    expect(sheet.querySelector('[data-sdr-rail-trigger]')).toBeNull();
    expect(screen.getByTestId('sdr-settings-rail')).toHaveAttribute('data-presentation', 'sheet');
    // Modal: the Radio view under it is inert.
    expect(screen.getByTestId('sdr-spectrum-section').closest('[inert]')).not.toBeNull();
    expect(opener()).toHaveAttribute('inert');
  });

  it('the Radio tab shows the Radio body in the same element; the section asked for opens its tab', async () => {
    const { user } = await renderPhone();
    act(() => eventBus.emit('sdrOpenSettings', {}));
    const rail = screen.getByTestId('sdr-settings-rail');
    await user.click(within(settingsSheet()).getByRole('tab', { name: 'Radio' }));
    expect(within(settingsSheet()).getByRole('tab', { name: 'Radio' })).toHaveAttribute('aria-selected', 'true');
    const body = within(settingsSheet()).getByRole('tabpanel', { name: 'Radio' });
    expect(within(body).getByRole('combobox', { name: 'Tail' })).toBeInTheDocument();
    expect(within(settingsSheet()).queryByRole('tabpanel', { name: 'Source' })).toBeNull();
    expect(screen.getByTestId('sdr-settings-rail')).toBe(rail);
    act(() => eventBus.emit('sdrOpenSettings', { section: 'audio' }));
    expect(within(settingsSheet()).getByRole('tab', { name: 'Audio' })).toHaveAttribute('aria-selected', 'true');
  });

  it('Escape closes it and focus goes back to the control that opened it', async () => {
    const { user } = await renderPhone();
    act(() => opener().focus());
    act(() => eventBus.emit('sdrOpenSettings', {}));
    await frame();
    expect(settingsSheet()).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener()).toHaveFocus();
    expect(opener()).not.toHaveAttribute('inert');
  });
});

describe('phone: the side panel\'s sheets', () => {
  it('the scanner view shows the side panel as "Scanner": no tab row, the Scanner body a region named by its tab', async () => {
    await renderPhone();
    expect(screen.getByTestId('side-open')).toHaveTextContent('false');
    act(() => openView('scanner'));
    const sheet = screen.getByRole('dialog', { name: 'Scanner' });
    expect(sheet).toHaveAttribute('aria-modal', 'true');
    expect(within(sheet).queryByRole('tablist')).toBeNull();
    const body = within(sheet).getByRole('region', { name: 'Scanner' });
    expect(within(body).getByRole('textbox', { name: 'From' })).toBeInTheDocument();
    expect(screen.getByTestId('sdr-side-panel')).toHaveAttribute('data-presentation', 'sheet');
    expect(screen.getByTestId('side-open')).toHaveTextContent('true');
  });

  it('switching to Bookmarks replaces the history entry: the same sheet, retitled, and one Back is the Radio view', async () => {
    await renderPhone();
    const length = window.history.length;
    act(() => openView('scanner'));
    expect(window.history.length).toBe(length + 1);
    const panel = screen.getByTestId('sdr-side-panel');
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'bookmarks' }));
    expect(window.location.hash).toBe('#bookmarks');
    expect(window.history.length).toBe(length + 1);
    const sheet = screen.getByRole('dialog', { name: 'Bookmarks' });
    expect(within(sheet).getByRole('region', { name: 'Bookmarks' })).toBeVisible();
    expect(within(sheet).queryByRole('region', { name: 'Scanner' })).toBeNull();
    expect(screen.getByTestId('sdr-side-panel')).toBe(panel);
    act(() => window.history.back());
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('radio:tuneStarted closes an open Bookmarks sheet, focus back on its opener', async () => {
    await renderPhone();
    act(() => opener().focus());
    act(() => openView('bookmarks'));
    await frame();
    expect(screen.getByRole('dialog', { name: 'Bookmarks' })).toHaveFocus();
    act(() => eventBus.emit('radio:tuneStarted'));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener()).toHaveFocus();
  });

  it('a scan action does not close the Scanner sheet (nothing emits radio:tuneStarted for it); the Stations sheet is reached by its view', async () => {
    await renderPhone();
    act(() => openView('stations'));
    expect(screen.getByRole('dialog', { name: 'Stations' })).toBeVisible();
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'scanner' }));
    expect(screen.getByRole('dialog', { name: 'Scanner' })).toBeVisible();
  });

  it('a closed Stations sheet reads as not shown: its Spots feed unmounts, so nothing polls behind it', async () => {
    const sent = [];
    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      await Promise.resolve();
      if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      sent.push(typeof input === 'string' ? input : input?.url);
      return { ok: true, json: async () => ({ spots: [] }) };
    }));
    const { user } = await renderPhone();
    act(() => openView('stations'));
    const sheet = screen.getByRole('dialog', { name: 'Stations' });
    await user.click(within(sheet).getByRole('radio', { name: 'Spots' }));
    await screen.findByTestId('sdr-spots');
    await waitFor(() => expect(sent).toContain('/api/pota'));
    act(() => eventBus.emit('radio:tuneStarted'));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(screen.queryByTestId('sdr-spots')).toBeNull();
    // Opened again, the feed comes back with the choice kept.
    act(() => openView('stations'));
    expect(await screen.findByTestId('sdr-spots')).toBeInTheDocument();
  });

  it('a desktop collapse remembered at module level does not decide a phone: no sheet open, nothing shown, the side panel published closed', async () => {
    setMedia({ [MOBILE_QUERY]: false });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    const { user } = renderWithDevice(<><SdrWorkspace /><Probe /></>, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    await user.click(within(screen.getByTestId('sdr-settings-rail')).getByRole('button', { name: 'Settings panel' }));
    // Desktop: the side panel starts collapsed; opened, it is published so.
    expect(screen.getByTestId('side-open')).toHaveTextContent('false');
    await user.click(screen.getByRole('button', { name: 'Side panel' }));
    expect(screen.getByTestId('side-open')).toHaveTextContent('true');
    act(() => setMedia({ [MOBILE_QUERY]: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('sdr-settings-rail')).not.toBeVisible();
    expect(screen.getByTestId('sdr-side-panel')).not.toBeVisible();
    expect(screen.queryByTestId('sdr-settings-strip')).toBeNull();
    expect(screen.queryByTestId('sdr-side-strip')).toBeNull();
    expect(screen.getByTestId('side-open')).toHaveTextContent('false');
    // The phone's sheets come from their views alone.
    act(() => openView('settings'));
    expect(settingsSheet()).toBeVisible();
    expect(within(settingsSheet()).queryByRole('button', { name: 'Settings panel' })).toBeNull();
  });
});

describe('phone: the sheets close by themselves when the stick stops streaming', () => {
  it('a loss closes the open sheet; the lost alert is in no inert page and focus lands on Reconnect', async () => {
    await renderPhone();
    act(() => opener().focus());
    act(() => openView('bookmarks'));
    await frame();
    const sheet = screen.getByRole('dialog', { name: 'Bookmarks' });
    // Focus somewhere in the sheet's body, as after a press there.
    act(() => within(sheet).getByRole('searchbox', { name: 'Search bookmarks' }).focus());
    // What a loss does to the session (handleStreamLoss): the status says lost.
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('RTL-SDR disconnected');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(alert.closest('[inert]')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus());
    await waitFor(() => expect(window.location.hash).toBe(''));
  });

  it('a loss with focus on the BottomBar\'s Bookmarks, which the same change disables: focus is on Reconnect when that commit ends, never left on the disabled button', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    // The BottomBar's sheet button: off without a streaming stick (useSdrChrome).
    function BarButton() {
      const { streaming } = useSdrChrome();
      return <button type="button" disabled={!streaming}>Bar bookmarks</button>;
    }
    renderWithDevice(<><BarButton /><SdrWorkspace /></>, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    const bar = screen.getByRole('button', { name: 'Bar bookmarks' });
    act(() => bar.focus());
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    expect(bar).toBeDisabled();
    // No frame later: within the commit that disabled it.
    expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus();
  });

  it('while lost the phone opens no sheet: the asks change nothing', async () => {
    await renderPhone(SDR_STATUS.ERROR, LOST);
    await screen.findByRole('alert');
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'scanner' }));
    act(() => eventBus.emit('sdrOpenSettings', {}));
    expect(window.location.hash).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a Disconnect with a sheet open closes it and focus goes to the connect card, never <body>', async () => {
    await renderPhone();
    act(() => opener().focus());
    act(() => openView('scanner'));
    await frame();
    act(() => sdrService.setStatus(SDR_STATUS.IDLE, null));
    const card = await screen.findByTestId('sdr-connect');
    await waitFor(() => expect(card.contains(document.activeElement)).toBe(true));
    await waitFor(() => expect(window.location.hash).toBe(''));
  });

  it('tablet: the drawer stays open on a tune (a non-modal surface, as the desktop panel), and while lost', async () => {
    setMedia({ [TABLET_QUERY]: true });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'bookmarks' }));
    expect(window.location.hash).toBe('#bookmarks');
    act(() => eventBus.emit('radio:tuneStarted'));
    await frame();
    expect(window.location.hash).toBe('#bookmarks');
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    await screen.findByRole('alert');
    expect(window.location.hash).toBe('#bookmarks');
    expect(screen.getByTestId('sdr-side-panel')).toBeVisible();
  });
});

describe('phone: a rotation keeps an open surface open', () => {
  it.each([
    ['a tablet', { [MOBILE_QUERY]: false, [TABLET_QUERY]: true }],
    ['a desktop', { [MOBILE_QUERY]: false }],
  ])('the Tune sheet (a phone\'s only) left open on a rotation to %s closes, Back over its own entry, so no later Back closes an invisible view', async (_, media) => {
    await renderPhone();
    act(() => openView('tune'));
    expect(window.history.state?.atsSheet).toBe(true);
    const back = vi.spyOn(window.history, 'back');
    act(() => setMedia(media));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(back).toHaveBeenCalledOnce();
    expect(window.history.state?.atsSheet).toBeFalsy();
  });

  it('the Scanner sheet becomes the tablet drawer on Scanner and back, the same element', async () => {
    await renderPhone();
    act(() => openView('scanner'));
    const panel = screen.getByTestId('sdr-side-panel');
    act(() => setMedia({ [MOBILE_QUERY]: false, [TABLET_QUERY]: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('sdr-side-panel')).toBe(panel);
    expect(panel).toHaveAttribute('data-presentation', 'drawer');
    expect(panel).toBeVisible();
    expect(within(panel).getByRole('tab', { name: /^Scanner/ })).toHaveAttribute('aria-selected', 'true');
    act(() => setMedia({ [MOBILE_QUERY]: true, [TABLET_QUERY]: false }));
    expect(screen.getByRole('dialog', { name: 'Scanner' })).toBeVisible();
    expect(screen.getByTestId('sdr-side-panel')).toBe(panel);
  });
});

describe('a resize or a rotation into the phone presentation', () => {
  // The sheet's element was `display: contents` (the tablet's or desktop's
  // inline box) and its closed state animates `display` (allow-discrete): a
  // change to `none` keeps the old value for the whole closing transition, so
  // for 200 ms the panel's content showed in the page and an opened sheet,
  // still `display: contents`, could not take focus (Escape then did nothing;
  // found after the header's language switch, which a 1440 px window makes).
  it('the closed sheets take their phone box without a transition for one frame', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    // The sheet's own element: MobileSheet's box round its body round the surface.
    const outer = surface => surface.parentElement.parentElement;
    act(() => setMedia({ [MOBILE_QUERY]: true }));
    for (const surface of [screen.getByTestId('sdr-settings-rail'), screen.getByTestId('sdr-side-panel')]) {
      expect(outer(surface)).toHaveAttribute('role', 'dialog');
      expect(outer(surface).style.transition).toBe('none');
    }
    await frame();
    for (const surface of [screen.getByTestId('sdr-settings-rail'), screen.getByTestId('sdr-side-panel')]) {
      expect(outer(surface).style.transition).toBe('');
    }
  });
});

describe('phone: the More sheet\'s "Radio tools"', () => {
  const tiles = () => [...screen.getByTestId('more-tiles').querySelectorAll('li')];
  const tile = id => screen.getByTestId('more-tiles').querySelector(`[data-id="${id}"]`);

  // Wideband survey and Signal history are hidden until they
  // land; the grid closes up (no empty tile). Decoders is built.
  it('registers the seven built SDR tiles in order under "Radio tools", nothing pending, no Share', async () => {
    await renderPhone();
    expect(screen.getByTestId('more-heading')).toHaveTextContent('Radio tools');
    expect(tiles().map(li => li.dataset.id)).toEqual(['decoders', 'recordings', 'calibrate', 'deviceInfo', 'stations', 'preferences', 'logbook']);
    expect(tiles().map(li => li.textContent)).toEqual([
      'Decoders', 'Recordings', 'Calibrate frequency', 'Device info and USB test', 'Stations', 'Preferences', 'Logbook',
    ]);
    for (const id of ['recordings', 'calibrate', 'deviceInfo', 'stations', 'preferences', 'logbook']) expect(tile(id).dataset.reason).toBe('');
  });

  it('without a streaming stick, Calibrate, Device info and Stations say "Connect the receiver first"; Logbook stays', async () => {
    await renderPhone(SDR_STATUS.IDLE);
    for (const id of ['calibrate', 'deviceInfo', 'stations', 'recordings', 'preferences']) expect(tile(id).dataset.reason).toBe('Connect the receiver first');
    expect(tile('logbook').dataset.reason).toBe('');
  });

  it('each tile asks for its tool; Stations opens the Stations sheet', async () => {
    const { user } = await renderPhone();
    const heard = [];
    for (const name of ['sdrOpenOutput', 'sdrOpenTool', 'sdrOpenLogbook', 'sdrOpenPreferences']) eventBus.on(name, payload => heard.push([name, payload]));
    await user.click(within(tile('recordings')).getByRole('button'));
    await user.click(within(tile('calibrate')).getByRole('button'));
    await user.click(within(tile('deviceInfo')).getByRole('button'));
    await user.click(within(tile('preferences')).getByRole('button'));
    await user.click(within(tile('logbook')).getByRole('button'));
    expect(heard).toEqual([
      ['sdrOpenOutput', { tab: 'recordings' }],
      ['sdrOpenTool', { tool: 'calibrate' }],
      ['sdrOpenTool', { tool: 'deviceInfo' }],
      ['sdrOpenPreferences', undefined],
      ['sdrOpenLogbook', undefined],
    ]);
    await user.click(within(tile('stations')).getByRole('button'));
    expect(window.location.hash).toBe('#stations');
    expect(screen.getByRole('dialog', { name: 'Stations' })).toBeVisible();
  });

  it('the tiles and the heading go with the workspace', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    // The More sheet's side, in a root of its own that outlives the workspace.
    renderWithDevice(<MoreProbe />);
    const workspace = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    expect(screen.getByTestId('probe-count')).toHaveTextContent('7');
    expect(screen.getByTestId('probe-heading')).toHaveTextContent('Radio tools');
    workspace.unmount();
    expect(screen.getByTestId('probe-count')).toHaveTextContent('0');
    expect(screen.getByTestId('probe-heading')).toHaveTextContent('');
  });
});

// The registered tiles' count and the heading, as the More sheet reads them.
function MoreProbe() {
  const tiles = useMorePanels();
  const heading = useMorePanelsHeading();
  return (
    <>
      <output data-testid="probe-count">{tiles.length}</output>
      <output data-testid="probe-heading">{heading ?? ''}</output>
    </>
  );
}
