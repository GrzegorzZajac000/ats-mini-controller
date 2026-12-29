/* Contract: the workspace's receiver settings and side panel by presentation.
 * Tablet: a 56 px strip whose buttons open the settings overlay
 * at a section (the view `settings`), the side panel as a drawer from the end
 * edge (the views `bookmarks` / `stations` / `scanner`), both non-modal, one
 * at a time, closing by the overlay rules with focus back on the control that
 * opened them. Desktop: a collapsed rail is its strip, whose shortcuts reopen
 * it at that section or tab with focus there. The rail and the panel stay
 * the same elements whether open, closed or collapsed. */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { openView } from '@/features/controller/viewStore';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { SIDE_PANEL_ID, useSidePanelOpen } from '../sidePanelStore';
import SdrWorkspace from './SdrWorkspace';

const strip = () => screen.getByTestId('sdr-settings-strip');
const rail = () => screen.getByTestId('sdr-settings-rail');
const panel = () => screen.getByTestId('sdr-side-panel');
// Display and Recording left the rail.
const SECTION_IDS = ['source', 'radio', 'audio'];

// What the status strip's drawer button reads.
function OpenProbe() {
  return <output data-testid="side-open">{String(useSidePanelOpen())}</output>;
}

const saved = {
  status: sdrService.status,
  error: sdrService.error,
  deviceInfo: sdrService.deviceInfo,
  radio: sdrService.radio,
  armed: sdrService.armed,
};
const START = window.location.href;

async function renderRunning() {
  Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
  const view = renderWithDevice(<><SdrWorkspace /><OpenProbe /></>, { wrapper: SdrProvider });
  await screen.findByTestId('sdr-workspace');
  return view;
}

afterEach(() => {
  Object.assign(sdrService, saved);
  window.history.replaceState(null, '', START);
  vi.restoreAllMocks();
});

// A stick the Source panel can measure (as tests/unit/sdrTunerFilterUi.test.js seeds one).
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

describe('tablet: the settings strip and its overlay', () => {
  it('the strip holds the toggle and three section buttons named by their short labels; the overlay waits hidden', async () => {
    setMedia({ [TABLET_QUERY]: true });
    await renderRunning();
    const toggle = within(strip()).getByRole('button', { name: 'Settings panel' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'sdr-settings-rail');
    const sections = [...strip().querySelectorAll('[data-sdr-rail-section]')];
    expect(sections.map(b => b.getAttribute('data-sdr-rail-section'))).toEqual(SECTION_IDS);
    // The visible word is the name (2.5.3).
    expect(sections.map(b => b.textContent)).toEqual(['Source', 'Radio', 'Audio']);
    for (const [i, name] of ['Source', 'Radio', 'Audio'].entries()) {
      expect(sections[i]).toHaveAccessibleName(name);
    }
    // Mounted, closed: the same element the overlay will be.
    expect(rail()).toHaveAttribute('data-presentation', 'overlay');
    expect(rail()).not.toBeVisible();
    expect(panel()).toHaveAttribute('data-presentation', 'drawer');
    expect(panel()).toHaveAttribute('id', SIDE_PANEL_ID);
    expect(panel()).not.toBeVisible();
    // The tablet's drawer button is the status strip's, not a side strip.
    expect(screen.queryByTestId('sdr-side-strip')).toBeNull();
  });

  it('Radio opens #settings and the overlay with the Radio disclosure expanded and focused; nothing is modal or inert', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    const before = rail();
    await user.click(within(strip()).getByRole('button', { name: 'Radio' }));
    expect(window.location.hash).toBe('#settings');
    expect(rail()).toBe(before);
    expect(rail()).toBeVisible();
    expect(rail()).toHaveAccessibleName('Receiver settings');
    const trigger = within(rail()).getByRole('button', { name: /^Radio/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(within(strip()).getByRole('button', { name: 'Settings panel' })).toHaveAttribute('aria-expanded', 'true');
    expect(rail()).not.toHaveAttribute('aria-modal');
    expect(document.querySelector('[inert]')).toBeNull();
  });

  it('Escape closes the overlay and puts focus back on the strip button that opened it', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    const display = within(strip()).getByRole('button', { name: 'Audio' });
    await user.click(display);
    await waitFor(() => expect(within(rail()).getByRole('button', { name: /^Audio/ })).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(rail()).not.toBeVisible());
    expect(window.location.hash).toBe('');
    expect(display).toHaveFocus();
  });

  it('the toggle closes an open overlay (the press is not an "outside" press that reopens it)', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    const toggle = within(strip()).getByRole('button', { name: 'Settings panel' });
    await user.click(toggle);
    expect(rail()).toBeVisible();
    // Opened from the toggle, focus goes into the overlay: the open section's trigger.
    await waitFor(() => expect(within(rail()).getByRole('button', { name: /^Source/ })).toHaveFocus());
    await user.click(toggle);
    await waitFor(() => expect(rail()).not.toBeVisible());
    expect(window.location.hash).toBe('');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
  });

  it('another section button while open moves the open overlay to that section', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    await user.click(within(strip()).getByRole('button', { name: 'Source' }));
    await user.click(within(strip()).getByRole('button', { name: 'Audio' }));
    expect(rail()).toBeVisible();
    expect(window.location.hash).toBe('#settings');
    const audio = within(rail()).getByRole('button', { name: /^Audio/ });
    expect(audio).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(audio).toHaveFocus());
  });

  it('sdrOpenSettings { section } opens the overlay at that section', async () => {
    setMedia({ [TABLET_QUERY]: true });
    await renderRunning();
    act(() => eventBus.emit('sdrOpenSettings', { section: 'audio' }));
    expect(window.location.hash).toBe('#settings');
    const trigger = within(rail()).getByRole('button', { name: /^Audio/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe('tablet: the side drawer', () => {
  it('sdrOpenSidePanel { tab: scanner } opens the drawer on Scanner, focuses its tab and closes the settings overlay; Escape → the strip toggle the test pressed', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    const toggle = within(strip()).getByRole('button', { name: 'Settings panel' });
    await user.click(toggle);
    expect(rail()).toBeVisible();
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'scanner' }));
    expect(window.location.hash).toBe('#scanner');
    expect(panel()).toBeVisible();
    expect(rail()).not.toBeVisible();
    expect(panel()).toHaveAccessibleName('Bookmarks, stations and scanner');
    const tab = within(panel()).getByRole('tab', { name: /^Scanner/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(tab).toHaveFocus());
    expect(panel()).not.toHaveAttribute('aria-modal');
    expect(document.querySelector('[inert]')).toBeNull();
    expect(screen.getByTestId('side-open')).toHaveTextContent('true');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(panel()).not.toBeVisible());
    expect(window.location.hash).toBe('');
    expect(toggle).toHaveFocus();
    expect(screen.getByTestId('side-open')).toHaveTextContent('false');
  });

  it('the drawer\'s tabs follow the view; sdrToggleSidePanel opens it on the last tab and closes it', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'bookmarks' }));
    await user.click(within(panel()).getByRole('tab', { name: /^Stations/ }));
    expect(window.location.hash).toBe('#stations');
    expect(within(panel()).getByRole('tab', { name: /^Stations/ })).toHaveAttribute('aria-selected', 'true');

    act(() => eventBus.emit('sdrToggleSidePanel'));
    await waitFor(() => expect(panel()).not.toBeVisible());
    expect(window.location.hash).toBe('');
    act(() => eventBus.emit('sdrToggleSidePanel', { open: true }));
    expect(window.location.hash).toBe('#stations');
    const tab = within(panel()).getByRole('tab', { name: /^Stations/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(tab).toHaveFocus());
    // Asking for an open drawer to be open changes nothing.
    act(() => eventBus.emit('sdrToggleSidePanel', { open: true }));
    expect(window.location.hash).toBe('#stations');
  });

  it('opening the settings overlay replaces an open drawer (one at a time, one history entry)', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'bookmarks' }));
    await user.click(within(strip()).getByRole('button', { name: 'Audio' }));
    await waitFor(() => expect(window.location.hash).toBe('#settings'));
    expect(panel()).not.toBeVisible();
    expect(rail()).toBeVisible();
    // The overlay took the drawer's history entry: one Back is the Radio view.
    act(() => window.history.back());
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(rail()).not.toBeVisible();
    expect(panel()).not.toBeVisible();
  });
});

describe('desktop: the collapsed rails are their strips', () => {
  it('collapsing the settings rail shows the strip with three sections; Audio reopens the rail on Audio with focus on it', async () => {
    const { user } = await renderRunning();
    const before = rail();
    expect(screen.queryByTestId('sdr-settings-strip')).toBeNull();
    await user.click(within(rail()).getByRole('button', { name: 'Settings panel' }));
    // Hidden, not unmounted.
    expect(rail()).toBe(before);
    expect(rail()).not.toBeVisible();
    const toggle = within(strip()).getByRole('button', { name: 'Settings panel' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
    expect([...strip().querySelectorAll('[data-sdr-rail-section]')]).toHaveLength(3);
    await user.click(within(strip()).getByRole('button', { name: 'Audio' }));
    expect(rail()).toBe(before);
    expect(rail()).toBeVisible();
    expect(rail()).toHaveAttribute('data-presentation', 'rail');
    expect(screen.queryByTestId('sdr-settings-strip')).toBeNull();
    const trigger = within(rail()).getByRole('button', { name: /^Audio/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(trigger).toHaveFocus());
    // The desktop rails are no views: the hash is untouched.
    expect(window.location.hash).toBe('');
  });

  it('the side strip\'s Scan opens the collapsed panel on Scanner with focus on its tab', async () => {
    const { user } = await renderRunning();
    const before = panel();
    // Collapsed from the start, hidden but mounted.
    expect(panel()).not.toBeVisible();
    expect(screen.getByTestId('side-open')).toHaveTextContent('false');
    const side = screen.getByTestId('sdr-side-strip');
    const toggle = within(side).getByRole('button', { name: 'Side panel' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', SIDE_PANEL_ID);
    const shortcuts = [...side.querySelectorAll('[data-sdr-side-tab]')];
    expect(shortcuts.map(b => b.getAttribute('data-sdr-side-tab'))).toEqual(['bookmarks', 'stations', 'scanner']);
    expect(shortcuts.map(b => b.textContent)).toEqual(['Marks', 'Stations', 'Scan']);
    await user.click(within(side).getByRole('button', { name: 'Scan' }));
    expect(panel()).toBe(before);
    expect(panel()).toBeVisible();
    expect(panel()).toHaveAttribute('data-presentation', 'panel');
    expect(screen.queryByTestId('sdr-side-strip')).toBeNull();
    const tab = within(panel()).getByRole('tab', { name: /^Scanner/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(tab).toHaveFocus());
    expect(screen.getByTestId('side-open')).toHaveTextContent('true');
  });

  it('sdrOpenSettings { section } opens a collapsed rail at that section', async () => {
    const { user } = await renderRunning();
    await user.click(within(rail()).getByRole('button', { name: 'Settings panel' }));
    act(() => eventBus.emit('sdrOpenSettings', { section: 'audio' }));
    expect(rail()).toBeVisible();
    const trigger = within(rail()).getByRole('button', { name: /^Audio/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(window.location.hash).toBe('');
  });

  it('a resize keeps both surfaces\' elements: desktop → tablet → desktop', async () => {
    await renderRunning();
    const before = { rail: rail(), panel: panel() };
    act(() => setMedia({ [TABLET_QUERY]: true }));
    expect(rail()).toBe(before.rail);
    expect(panel()).toBe(before.panel);
    expect(rail()).toHaveAttribute('data-presentation', 'overlay');
    act(() => setMedia({ [TABLET_QUERY]: false }));
    expect(rail()).toBe(before.rail);
    expect(panel()).toBe(before.panel);
    expect(rail()).toHaveAttribute('data-presentation', 'rail');
    expect(rail()).toBeVisible();
  });
});

describe('fixes', () => {
  // Vitest does not inject CSS modules, and jsdom 31 (like a browser) takes
  // focus away from an element that stops being rendered. The rail and side
  // panel keep drawing a surface that holds an open modal dialog
  // (`&[hidden]:has(dialog[open]) { display: flex }` in their SCSS); state
  // that rule here so the dialog stays focusable as it does in the page
  // (e2e/specs/sdr-tablet/layout.spec.mjs checks it in Chromium).
  let keepDialogSurface;
  beforeEach(() => {
    keepDialogSurface = document.createElement('style');
    keepDialogSurface.textContent = '[hidden]:has(dialog[open]) { display: flex; }';
    document.head.append(keepDialogSurface);
  });
  afterEach(() => keepDialogSurface.remove());

  it('a dialog closed inside the hidden overlay (Back while it was open) hands focus to the strip button that opened the overlay, never <body>', async () => {
    setMedia({ [TABLET_QUERY]: true });
    seedStick();
    const { user } = await renderRunning();
    const source = within(strip()).getByRole('button', { name: 'Source' });
    await user.click(source);
    await user.click(within(rail()).getByRole('button', { name: 'Measure tuner filter…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    act(() => window.history.back());
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(rail()).toHaveAttribute('hidden');
    // The dialog still open keeps focus: nothing moves it out under it.
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(source).toHaveFocus());
  });

  it('desktop → tablet with the measure dialog open, then closed: focus goes to the strip, never <body>', async () => {
    seedStick();
    const { user } = await renderRunning();
    await user.click(within(rail()).getByRole('button', { name: 'Measure tuner filter…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Measure tuner filter' });
    act(() => setMedia({ [TABLET_QUERY]: true }));
    expect(rail()).toHaveAttribute('hidden');
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(within(strip()).getByRole('button', { name: 'Settings panel' })).toHaveFocus());
  });

  it('an inline field\'s Escape reverts its text and leaves the overlay open; the next Escape closes it', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    // An inline number field of the rail (the Radio section has none in NFM
    // since the bandwidth moved to the VFO bar).
    const display = within(strip()).getByRole('button', { name: 'Audio' });
    await user.click(display);
    const bw = within(rail()).getByRole('textbox', { name: 'Bass' });
    const before = bw.value;
    await user.clear(bw);
    await user.type(bw, '9');
    await user.keyboard('{Escape}');
    expect(bw).toHaveValue(before);
    expect(rail()).toBeVisible();
    expect(window.location.hash).toBe('#settings');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(rail()).not.toBeVisible());
    expect(display).toHaveFocus();
  });

  it('the overlay\'s Escape is its alone: an armed spectrum placement survives it', async () => {
    setMedia({ [TABLET_QUERY]: true });
    const { user } = await renderRunning();
    act(() => sdrService.setArmed('marker'));
    await user.click(within(strip()).getByRole('button', { name: 'Audio' }));
    await waitFor(() => expect(within(rail()).getByRole('button', { name: /^Audio/ })).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(rail()).not.toBeVisible());
    expect(sdrService.armed).toBe('marker');
  });

  it('a drawer left open when the window widens to desktop becomes the panel open on that tab; the hash goes Back over the drawer\'s own history entry', async () => {
    const { user } = await renderRunning();
    // Collapsed on desktop (its default): the drawer's view must win over that.
    expect(panel()).not.toBeVisible();
    act(() => setMedia({ [TABLET_QUERY]: true }));
    // A fresh entry first: an earlier test's Back left forward entries,
    // which a push drops, so the length would not count this one.
    window.history.pushState(null, '', window.location.href);
    const length = window.history.length;
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'scanner' }));
    expect(window.location.hash).toBe('#scanner');
    expect(window.history.length).toBe(length + 1);
    expect(window.history.state?.atsSheet).toBe(true);
    const back = vi.spyOn(window.history, 'back');
    act(() => setMedia({ [TABLET_QUERY]: false }));
    await waitFor(() => expect(window.location.hash).toBe(''));
    // Back over the entry the drawer pushed, once: the page is on the entry
    // it had before the drawer, so the next Back is a real step back, not a
    // press that only clears a leftover entry.
    expect(back).toHaveBeenCalledOnce();
    expect(window.history.state?.atsSheet).toBeFalsy();
    expect(panel()).toBeVisible();
    expect(panel()).toHaveAttribute('data-presentation', 'panel');
    expect(within(panel()).getByRole('tab', { name: /^Scanner/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('sdr-side-strip')).toBeNull();
  });

  it('a hash a link left on desktop (no entry of the app\'s own) is replaced, never gone Back over', async () => {
    await renderRunning();
    const back = vi.spyOn(window.history, 'back');
    act(() => {
      window.history.replaceState(null, '', '#stations');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(back).not.toHaveBeenCalled();
    expect(panel()).toBeVisible();
    expect(within(panel()).getByRole('tab', { name: /^Stations/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('the settings overlay left open at the same moment becomes the open rail', async () => {
    const { user } = await renderRunning();
    await user.click(within(rail()).getByRole('button', { name: 'Settings panel' }));
    act(() => setMedia({ [TABLET_QUERY]: true }));
    act(() => eventBus.emit('sdrOpenSettings', { section: 'audio' }));
    expect(window.location.hash).toBe('#settings');
    act(() => setMedia({ [TABLET_QUERY]: false }));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(rail()).toBeVisible();
    expect(rail()).toHaveAttribute('data-presentation', 'rail');
    expect(within(rail()).getByRole('button', { name: /^Audio/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByTestId('sdr-settings-strip')).toBeNull();
  });

  it('phone: a collapse remembered from desktop decides nothing, the views do; no strips and no collapse buttons; back on desktop the rail\'s collapse holds and the view opened the panel', async () => {
    const { user } = await renderRunning();
    // The panel is collapsed by default; the rail's collapse is the user's.
    await user.click(within(rail()).getByRole('button', { name: 'Settings panel' }));
    act(() => setMedia({ [MOBILE_QUERY]: true }));
    // Closed sheets: nothing shows, whatever was collapsed or open.
    expect(rail()).not.toBeVisible();
    expect(panel()).not.toBeVisible();
    expect(screen.queryByTestId('sdr-settings-strip')).toBeNull();
    expect(screen.queryByTestId('sdr-side-strip')).toBeNull();
    act(() => openView('settings'));
    expect(rail()).toBeVisible();
    expect(within(rail()).queryByRole('button', { name: 'Settings panel' })).toBeNull();
    act(() => openView('scanner'));
    expect(rail()).not.toBeVisible();
    expect(panel()).toBeVisible();
    expect(within(panel()).queryByRole('button', { name: 'Side panel' })).toBeNull();
    // Desktop again: the open view becomes the panel open on its tab; the
    // rail's collapse is the user's and holds.
    act(() => setMedia({ [MOBILE_QUERY]: false }));
    await waitFor(() => expect(window.location.hash).toBe(''));
    expect(rail()).not.toBeVisible();
    expect(panel()).toBeVisible();
    expect(within(panel()).getByRole('tab', { name: /^Scanner/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('the side panel has one name in every presentation', async () => {
    const { user } = await renderRunning();
    await user.click(screen.getByRole('button', { name: 'Side panel' }));
    expect(panel()).toHaveAccessibleName('Bookmarks, stations and scanner');
    expect(within(panel()).getByRole('tablist')).toHaveAccessibleName('Bookmarks, stations and scanner');
    act(() => setMedia({ [TABLET_QUERY]: true }));
    act(() => eventBus.emit('sdrOpenSidePanel', { tab: 'bookmarks' }));
    expect(panel()).toHaveAccessibleName('Bookmarks, stations and scanner');
  });
});
