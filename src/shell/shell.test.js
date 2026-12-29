import { act, screen, waitFor, within } from '@testing-library/react';
import { useInsertionEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { setDeviceBusyPhase } from '@/functions/firmwareWriteLock';
import { resetSponsorsAccess } from '@/hooks/useSponsorsAccess';
import { openView } from '@/features/controller/viewStore';
import { usePathname, useRouter } from '@/i18n/navigation';
import { renderWithIntl } from '../../tests/utils/render';
import AppHeader from './AppHeader/AppHeader';
import BottomBar from './BottomBar/BottomBar';
import DeviceSwitcher from './DeviceSwitcher/DeviceSwitcher';
import { publishDeviceIdentity, resetDeviceIdentity } from './deviceIdentityStore';
import LanguageMenu from './LanguageMenu/LanguageMenu';
import MegaMenu from './MegaMenu/MegaMenu';
import MoreSheet from './MoreSheet/MoreSheet';
import { useMorePanelsHeading, useRegisterMorePanels } from './morePanelsStore';
import { LEARN, PRIMARY, TOOLS } from './navConfig';

const TILES = [{ id: 'recordings', label: 'Recordings', icon: () => null, onSelect: () => {} }];

const allowSponsors = ok => vi.stubGlobal('fetch', vi.fn(async () => ({ ok })));

beforeEach(() => {
  allowSponsors(false);
  vi.mocked(usePathname).mockReturnValue('/');
});
afterEach(() => {
  resetDeviceIdentity();
  resetSponsorsAccess();
  setDeviceBusyPhase(null);
});

describe('AppHeader', () => {
  it('has one Main navigation with three sections (no Controller item: the brand link goes home), the current one marked', () => {
    vi.mocked(usePathname).mockReturnValue('/guides/rds');
    renderWithIntl(<AppHeader />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Controller' })).toBeNull();
    expect(within(nav).getAllByRole('listitem')).toHaveLength(3);
    expect(within(nav).getByRole('button', { name: 'Tools' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).getByRole('button', { name: 'Learn' }).className).toMatch(/current/);
    expect(within(nav).getByRole('link', { name: 'Gear' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ATS Mini Controller home' })).toHaveAttribute('href', '/en');
  });

  it('shows the Sponsor button only when the probe allows it', async () => {
    renderWithIntl(<AppHeader />);
    await act(() => Promise.resolve());
    expect(screen.queryByRole('link', { name: 'Sponsor' })).toBeNull();
  });

  it('the menu button opens the navigation drawer', async () => {
    const { user } = renderWithIntl(<AppHeader />);
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    const drawer = screen.getByRole('dialog', { name: 'Menu' });
    expect(within(drawer).getByRole('link', { name: 'Firmware installer' })).toBeInTheDocument();
    expect(within(drawer).getByRole('radiogroup', { name: 'Appearance' })).toBeInTheDocument();
  });

  // Same trap as the phone More sheet: the drawer's sponsor card link has no
  // onClose of its own, and the header outlives the navigation.
  it('the navigation drawer closes when the route changes', async () => {
    const { user, rerender } = renderWithIntl(<AppHeader />);
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.getByRole('dialog', { name: 'Menu' })).toBeInTheDocument();
    vi.mocked(usePathname).mockReturnValue('/sponsors');
    rerender(<AppHeader />);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull());
  });

  it('the search button announces the dialog it opens and this system’s shortcut', async () => {
    const onSearch = vi.fn();
    eventBus.on('search:open', onSearch);
    const { user } = renderWithIntl(<AppHeader />);
    // The desktop field is named by its visible text (label in name, SC 2.5.3),
    // the key caps left out of the name.
    const search = screen.getByRole('button', { name: 'Search pages & stations…' });
    // jsdom reports no platform: not Apple, so Ctrl.
    expect(search).toHaveAttribute('aria-keyshortcuts', 'Control+K');
    expect(search).toHaveAttribute('aria-haspopup', 'dialog');
    // Both key caps are in the markup; CSS keeps the one <html data-platform> names.
    expect(search).toHaveTextContent('⌘K');
    expect(search).toHaveTextContent('Ctrl K');
    await user.click(search);
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it('on Apple systems the shortcut is Meta+K', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    renderWithIntl(<AppHeader />);
    const search = screen.getByRole('button', { name: 'Search pages & stations…' });
    expect(search).toHaveAttribute('aria-keyshortcuts', 'Meta+K');
    platform.mockRestore();
  });
});

describe('BottomBar', () => {
  afterEach(() => window.history.replaceState(null, '', '/en'));
  const sections = () => screen.getByRole('navigation', { name: 'Sections' });
  const button = name => within(sections()).getByRole('button', { name });

  it('on the controller without a radio: Radio is current, the three sheets are disabled buttons', () => {
    renderWithIntl(<BottomBar />);
    expect(within(sections()).getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page');
    for (const name of ['Tune', 'Memory', 'Stations']) expect(button(name)).toBeDisabled();
    expect(button('More')).toBeEnabled();
  });

  it('on the controller with a radio: each opens its sheet, which it reports as expanded', async () => {
    const { user } = renderWithIntl(<BottomBar />);
    act(() => eventBus.emit('connectionChange', true));
    expect(button('Tune')).toHaveAttribute('aria-haspopup', 'dialog');
    expect(button('Tune')).toHaveAttribute('aria-expanded', 'false');
    await user.click(button('Tune'));
    expect(window.location.hash).toBe('#tune');
    expect(button('Tune')).toHaveAttribute('aria-expanded', 'true');
    expect(within(sections()).getByRole('link', { name: 'Radio' })).not.toHaveAttribute('aria-current');
  });

  it('an SDR hash (#bookmarks) left over in ATS mode leaves Radio current', () => {
    window.history.replaceState(null, '', '/en#bookmarks');
    renderWithIntl(<BottomBar />);
    act(() => eventBus.emit('connectionChange', true));
    expect(within(sections()).getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page');
    for (const name of ['Tune', 'Memory', 'Stations']) expect(button(name)).toHaveAttribute('aria-expanded', 'false');
  });

  it('a sheet this firmware does not have (Berndt: no memory list) is disabled, here and on other pages', () => {
    const { unmount } = renderWithIntl(<BottomBar />);
    act(() => {
      eventBus.emit('connectionChange', true);
      publishDeviceIdentity({ sheets: ['tune'] });
    });
    expect(button('Tune')).toBeEnabled();
    expect(button('Memory')).toBeDisabled();
    expect(button('Stations')).toBeDisabled();
    unmount();
    vi.mocked(usePathname).mockReturnValue('/guides');
    renderWithIntl(<BottomBar />);
    expect(within(sections()).getByRole('link', { name: 'Memory' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(sections()).getByRole('link', { name: 'Tune' })).toHaveAttribute('href');
  });

  // A link inside the More sheet that has no onClose of its own (the sponsor
  // card's "Why support" → /sponsors) navigated with the sheet still up: the
  // BottomBar lives in the layout and keeps its state across routes.
  it('the More sheet closes when the route changes', async () => {
    const { user, rerender } = renderWithIntl(<BottomBar />);
    await user.click(button('More'));
    expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument();
    expect(button('More')).toHaveAttribute('aria-expanded', 'true');
    vi.mocked(usePathname).mockReturnValue('/sponsors');
    rerender(<BottomBar />);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull());
    expect(button('More')).toHaveAttribute('aria-expanded', 'false');
  });

  it('on a content page: links to the controller, greyed out without a radio', () => {
    vi.mocked(usePathname).mockReturnValue('/guides');
    renderWithIntl(<BottomBar />);
    for (const name of ['Tune', 'Memory', 'Stations']) {
      const link = within(sections()).getByRole('link', { name });
      expect(link).toHaveAttribute('aria-disabled', 'true');
      expect(link).not.toHaveAttribute('href');
    }
    act(() => eventBus.emit('connectionChange', true));
    // (The test double for Link drops the hash, so only the href's presence is checked.)
    for (const name of ['Tune', 'Memory', 'Stations']) expect(within(sections()).getByRole('link', { name })).toHaveAttribute('href');
  });
});

// In RTL-SDR mode the bar is Radio · Tune · Bookmarks · Scanner · More,
// usable while the stick streams (useSdrChrome); the ATS set is untouched.
describe('BottomBar in RTL-SDR mode', () => {
  let sdrService;
  let SDR_STATUS;
  let family;
  let saved;
  beforeEach(async () => {
    ({ default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService'));
    family = await import('./deviceFamilyStore');
    saved = { status: sdrService.status, error: sdrService.error };
    act(() => family.setDeviceFamily(family.DEVICE_FAMILY_RTL_SDR));
  });
  afterEach(() => {
    act(() => {
      sdrService.setStatus(saved.status, saved.error);
      family.setDeviceFamily(family.DEVICE_FAMILY_ATS);
    });
    window.history.replaceState(null, '', '/en');
  });
  const sections = () => screen.getByRole('navigation', { name: 'Sections' });
  const names = () => within(sections()).getAllByRole('listitem').map(el => el.textContent);
  const button = name => within(sections()).getByRole('button', { name });
  const stream = () => act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));

  it('on the controller without a stick: Radio · Tune · Bookmarks · Scanner · More, the three disabled', () => {
    renderWithIntl(<BottomBar />);
    expect(names()).toEqual(['Radio', 'Tune', 'Bookmarks', 'Scanner', 'More']);
    expect(within(sections()).getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page');
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) {
      expect(button(name)).toBeDisabled();
      expect(button(name)).toHaveAttribute('aria-haspopup', 'dialog');
    }
    expect(button('More')).toBeEnabled();
    // An open ATS port is not a stick.
    act(() => eventBus.emit('connectionChange', true));
    expect(button('Bookmarks')).toBeDisabled();
  });

  it('streaming: the three work; Bookmarks opens #bookmarks and reports it as expanded', async () => {
    const { user } = renderWithIntl(<BottomBar />);
    stream();
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) expect(button(name)).toBeEnabled();
    expect(button('Bookmarks')).toHaveAttribute('aria-expanded', 'false');
    await user.click(button('Bookmarks'));
    expect(window.location.hash).toBe('#bookmarks');
    expect(button('Bookmarks')).toHaveAttribute('aria-expanded', 'true');
    expect(button('Scanner')).toHaveAttribute('aria-expanded', 'false');
    expect(within(sections()).getByRole('link', { name: 'Radio' })).not.toHaveAttribute('aria-current');
    await user.click(button('Scanner'));
    expect(window.location.hash).toBe('#scanner');
    expect(button('Scanner')).toHaveAttribute('aria-expanded', 'true');
  });

  it('a lost stick turns them off again', () => {
    renderWithIntl(<BottomBar />);
    stream();
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-15T12:00:00Z', recordingSaved: false }));
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) expect(button(name)).toBeDisabled();
  });

  it('on a content page: links to the controller with the sheet open, greyed out without a streaming stick', () => {
    vi.mocked(usePathname).mockReturnValue('/guides');
    renderWithIntl(<BottomBar />);
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) {
      const link = within(sections()).getByRole('link', { name });
      expect(link).toHaveAttribute('aria-disabled', 'true');
      expect(link).not.toHaveAttribute('href');
    }
    stream();
    // (The test double for Link drops the hash; the e2e checks /en#bookmarks.)
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) {
      const link = within(sections()).getByRole('link', { name });
      expect(link).toHaveAttribute('href', '/en');
      expect(link).not.toHaveAttribute('aria-disabled');
    }
  });

  it('arriving from a guide through a link to /#bookmarks: the button reports the sheet open', () => {
    // Next's client navigation renders the new page first and writes its URL
    // afterwards, in an insertion effect (HistoryUpdater): no hashchange, no
    // popstate. This stand-in does the same in the same commit.
    function HistoryUpdater({ url }) {
      useInsertionEffect(() => { window.history.pushState(window.history.state, '', url); }, [url]);
      return null;
    }
    vi.mocked(usePathname).mockReturnValue('/guides');
    window.history.replaceState(null, '', '/en/guides');
    stream();
    const { rerender } = renderWithIntl(<><HistoryUpdater url="/en/guides" /><BottomBar /></>);
    vi.mocked(usePathname).mockReturnValue('/');
    rerender(<><HistoryUpdater url="/en#bookmarks" /><BottomBar /></>);
    expect(window.location.hash).toBe('#bookmarks');
    expect(button('Bookmarks')).toHaveAttribute('aria-expanded', 'true');
  });

  it('a hash that is not one of this family\'s sheets (an ATS #memory) leaves Radio current, nothing expanded', () => {
    window.history.replaceState(null, '', '/en#memory');
    renderWithIntl(<BottomBar />);
    stream();
    expect(within(sections()).getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page');
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) expect(button(name)).toHaveAttribute('aria-expanded', 'false');
    // One of its own sheets that has no item here (Receiver settings, from the
    // Radio view): a sheet is open, so Radio is not current.
    act(() => openView('settings'));
    expect(within(sections()).getByRole('link', { name: 'Radio' })).not.toHaveAttribute('aria-current');
  });

  it('the ATS family keeps its own items, whatever the stick does', () => {
    act(() => family.setDeviceFamily(family.DEVICE_FAMILY_ATS));
    stream();
    renderWithIntl(<BottomBar />);
    expect(names()).toEqual(['Radio', 'Tune', 'Memory', 'Stations', 'More']);
    for (const name of ['Tune', 'Memory', 'Stations']) expect(button(name)).toBeDisabled();
  });
});

describe('MoreSheet: Explore', () => {
  // Every page the menus offer, except the controller (the BottomBar has it).
  // Picked by position once, a page added to LEARN pushed "About & FAQ" out.
  it('links every Tools and Learn page and Gear, each once', () => {
    renderWithIntl(<MoreSheet open onClose={() => {}} />);
    const sheet = screen.getByRole('dialog', { name: 'More' });
    const hrefs = within(sheet).getAllByRole('link').map(link => link.getAttribute('href').replace(/^\/en(?=\/|$)/, '') || '/');
    for (const item of [...LEARN, ...TOOLS, PRIMARY.find(entry => entry.key === 'gear')]) {
      expect(hrefs.filter(href => href === item.href), item.key).toHaveLength(1);
    }
  });
});

describe('MoreSheet: the Panels heading', () => {
  function Registered({ heading }) {
    useRegisterMorePanels(TILES, heading ? { heading } : undefined);
    return <MoreSheet open onClose={() => {}} />;
  }

  it('is "Panels" unless the page registered a heading of its own ("Radio tools" in RTL-SDR mode)', () => {
    const { unmount } = renderWithIntl(<Registered />);
    const sheet = within(screen.getByRole('dialog', { name: 'More' }));
    expect(sheet.getByRole('heading', { name: 'Panels' })).toBeInTheDocument();
    unmount();
    renderWithIntl(<Registered heading="Radio tools" />);
    const next = within(screen.getByRole('dialog', { name: 'More' }));
    expect(next.getByRole('heading', { name: 'Radio tools' })).toBeInTheDocument();
    expect(next.queryByRole('heading', { name: 'Panels' })).toBeNull();
    expect(next.getByRole('region', { name: 'Radio tools' })).toContainElement(next.getByRole('button', { name: 'Recordings' }));
  });

  it('the heading goes with the tiles when the page unregisters them', () => {
    let read = null;
    function Heading() { read = useMorePanelsHeading(); return null; }
    const { unmount } = renderWithIntl(<><Registered heading="Radio tools" /><Heading /></>);
    expect(read).toBe('Radio tools');
    unmount();
    renderWithIntl(<Heading />);
    expect(read).toBeNull();
  });
});

describe('MegaMenu', () => {
  it('is a disclosure of described links; Escape closes it back to the trigger', async () => {
    vi.mocked(usePathname).mockReturnValue('/resources');
    const { user } = renderWithIntl(<MegaMenu label="Learn" items={LEARN} />);
    const trigger = screen.getByRole('button', { name: 'Learn' });
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(trigger.getAttribute('aria-controls'));
    expect(within(panel).getByRole('link', { name: /Guides/ })).toHaveTextContent('Step-by-step how-tos for your ATS Mini');
    expect(within(panel).getByRole('link', { name: /Resources/ })).toHaveAttribute('aria-current', 'page');
    expect(within(panel).queryByRole('menu')).toBeNull();
    await user.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('shows the support strip only where sponsoring is available', async () => {
    allowSponsors(true);
    const { user } = renderWithIntl(<MegaMenu label="Learn" items={LEARN} withSupport />);
    await user.click(screen.getByRole('button', { name: 'Learn' }));
    await waitFor(() => expect(screen.getByRole('link', { name: /Buy me a coffee/ })).toBeInTheDocument());
  });

  it('Tools says where the in-controller tools are, and the link closes the menu', async () => {
    const { user } = renderWithIntl(<MegaMenu label="Tools" items={TOOLS} withControllerHint />);
    const trigger = screen.getByRole('button', { name: 'Tools' });
    await user.click(trigger);
    expect(screen.getByText(/Scanner, seek, decoder and the logbook/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Open the Controller' });
    expect(link).toHaveAttribute('href', expect.stringMatching(/\/en$|^\/$/));
    await user.click(link);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('DeviceSwitcher', () => {
  it('names the firmware only once detection has confirmed it', () => {
    renderWithIntl(<DeviceSwitcher />);
    expect(screen.getByRole('button', { name: 'Device: ATS Mini' })).toBeInTheDocument();
    act(() => {
      eventBus.emit('connectionChange', true);
      eventBus.emit('serialLog', { version: 238, profileId: 'official' });
    });
    expect(screen.getByRole('button', { name: 'Device: ATS Mini' })).toBeInTheDocument();
    act(() => publishDeviceIdentity({ identityConfirmed: true }));
    expect(screen.getByRole('button', { name: 'Device: ATS Mini, Official 2.38' })).toBeInTheDocument();
  });

  it('offers ATS Mini (checked) and RTL-SDR, and choosing RTL-SDR checks it', async () => {
    const { user } = renderWithIntl(<DeviceSwitcher />);
    await user.click(screen.getByRole('button', { name: /Device: ATS Mini/ }));
    const group = screen.getByRole('radiogroup', { name: 'Device' });
    const ats = within(group).getByRole('radio', { name: 'ATS Mini', checked: true });
    const rtl = within(group).getByRole('radio', { name: 'RTL-SDR Experimental' });
    expect(rtl).toHaveAttribute('aria-checked', 'false');
    expect(rtl).toHaveAccessibleDescription('USB software-defined radio');
    expect(ats).toHaveAccessibleDescription('Si4732 receiver · serial or Bluetooth');
    ats.focus();
    await user.keyboard('{ArrowDown}');
    expect(rtl).toHaveFocus();
    await user.keyboard(' ');
    await waitFor(() => expect(rtl).toHaveAttribute('aria-checked', 'true'));
    // The switch flips singleton state (family store + connection profile):
    // hand ATS back so later tests keep their device.
    const { DEVICE_FAMILY_ATS, setDeviceFamily } = await import('./deviceFamilyStore');
    const { default: connectionService } = await import('@/services/ConnectionService');
    const { DEFAULT_DEVICE_ID } = await import('@/devices/registry');
    act(() => {
      setDeviceFamily(DEVICE_FAMILY_ATS);
      connectionService.setProfile(DEFAULT_DEVICE_ID, { silent: true });
    });
  });
});

describe('DeviceSwitcher with a stick', () => {
  const restore = async () => {
    const { DEVICE_FAMILY_ATS, setDeviceFamily } = await import('./deviceFamilyStore');
    const { default: connectionService } = await import('@/services/ConnectionService');
    const { DEFAULT_DEVICE_ID } = await import('@/devices/registry');
    act(() => {
      setDeviceFamily(DEVICE_FAMILY_ATS);
      connectionService.setProfile(DEFAULT_DEVICE_ID, { silent: true });
    });
  };

  it('names the stick on the trigger and in the RTL-SDR option; without one, the generic lines', async () => {
    const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
    const { DEVICE_FAMILY_RTL_SDR, setDeviceFamily } = await import('./deviceFamilyStore');
    const saved = { status: sdrService.status, deviceInfo: sdrService.deviceInfo };
    try {
      act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
      const first = renderWithIntl(<DeviceSwitcher />);
      expect(screen.getByRole('button', { name: 'Device: RTL-SDR' })).toBeInTheDocument();
      first.unmount();

      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.deviceInfo = { label: 'RTL-SDR Blog V4', tuner: 'R828D' };
      const view = renderWithIntl(<DeviceSwitcher />);
      const trigger = screen.getByRole('button', { name: 'Device: RTL-SDR, Blog V4 · R828D' });
      // The trigger shows the family only; the stick is in its
      // name, the chip menu, Source and Device info, not repeated here.
      expect(trigger).toHaveTextContent(/^RTL-SDR$/);
      expect(trigger.querySelector('[data-device-firmware]')).toBeNull();
      await view.user.click(trigger);
      expect(screen.getByRole('radio', { name: 'RTL-SDR Experimental' })).toHaveAccessibleDescription('Blog V4 · R828D · WebUSB');
      view.unmount();

      // Tuner not known yet (the stick is still opening): the name alone.
      sdrService.deviceInfo = { label: 'RTL-SDR Blog V4', tuner: null };
      renderWithIntl(<DeviceSwitcher />);
      expect(screen.getByRole('button', { name: 'Device: RTL-SDR, Blog V4' })).toBeInTheDocument();
    } finally {
      Object.assign(sdrService, saved);
      await restore();
    }
  });
});

describe('useDeviceSummary and the SDR session', () => {
  it('re-renders the header only when the stick it names changes, not on every session change', async () => {
    const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
    const { default: useDeviceSummary } = await import('./useDeviceSummary');
    const { DEVICE_FAMILY_ATS, DEVICE_FAMILY_RTL_SDR, setDeviceFamily } = await import('./deviceFamilyStore');
    const saved = { status: sdrService.status, deviceInfo: sdrService.deviceInfo };
    let renders = 0;
    let last = null;
    function Probe() {
      renders += 1;
      last = useDeviceSummary().short;
      return null;
    }
    try {
      act(() => setDeviceFamily(DEVICE_FAMILY_RTL_SDR));
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.deviceInfo = { label: 'RTL-SDR Blog V4', tuner: 'R828D' };
      renderWithIntl(<Probe />);
      expect(last).toBe('Blog V4 · R828D');
      const before = renders;
      // Settings, VFOs and RDS move at user-action (or decoder) rate: none names the stick.
      act(() => {
        for (let i = 0; i < 5; i++) eventBus.emit('sdrSettings', sdrService.snapshotSettings());
        eventBus.emit('sdrVfos', { vfos: sdrService.getVfos(), activeVfoId: sdrService.activeVfoId });
        sdrService.setStatus(SDR_STATUS.RUNNING, null);
      });
      expect(renders).toBe(before);
      act(() => {
        sdrService.deviceInfo = { label: 'RTL-SDR Blog V3', tuner: 'R820T' };
        sdrService.setStatus(SDR_STATUS.RUNNING, null);
      });
      expect(last).toBe('Blog V3 · R820T');
    } finally {
      Object.assign(sdrService, saved);
      act(() => setDeviceFamily(DEVICE_FAMILY_ATS));
    }
  });
});

describe('LanguageMenu', () => {
  it('lists every language as a link with its own lang, the current one marked', async () => {
    const { user } = renderWithIntl(<LanguageMenu />);
    await user.click(screen.getByRole('button', { name: 'Language: English, EN' }));
    const polski = screen.getByRole('link', { name: 'Polski' });
    expect(polski).toHaveAttribute('lang', 'pl');
    expect(polski).toHaveAttribute('hreflang', 'pl');
    expect(screen.getByRole('link', { name: 'English' })).toHaveAttribute('aria-current', 'true');
  });

  it('switches locale in place, keeping the query string', async () => {
    window.history.replaceState(null, '', '/en?f=9580');
    const { user } = renderWithIntl(<LanguageMenu />);
    await user.click(screen.getByRole('button', { name: 'Language: English, EN' }));
    await user.click(screen.getByRole('link', { name: 'Deutsch' }));
    expect(vi.mocked(useRouter)().replace).toHaveBeenCalledWith('/?f=9580', { locale: 'de' });
    window.history.replaceState(null, '', '/en');
  });

  it('asks before leaving while the installer writes to the radio', async () => {
    setDeviceBusyPhase('write');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    vi.mocked(useRouter)().replace.mockClear();
    const { user } = renderWithIntl(<LanguageMenu />);
    await user.click(screen.getByRole('button', { name: 'Language: English, EN' }));
    await user.click(screen.getByRole('link', { name: 'Italiano' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/firmware is being written/));
    expect(vi.mocked(useRouter)().replace).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole('link', { name: 'Italiano' }));
    expect(vi.mocked(useRouter)().replace).toHaveBeenCalledWith('/', { locale: 'it' });
  });
});

describe('ATS-only menu items with RTL-SDR selected', () => {
  let family;
  beforeEach(async () => {
    family = await import('./deviceFamilyStore');
  });
  afterEach(() => {
    act(() => family.setDeviceFamily(family.DEVICE_FAMILY_ATS));
  });
  const toolsLinks = async user => {
    const nav = screen.getByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('button', { name: 'Tools' }));
    return within(nav).getAllByRole('link').map(link => link.textContent);
  };

  it('the header Tools menu offers the firmware installer only for the ATS Mini, and the SDR hint names no seek', async () => {
    const { user, unmount } = renderWithIntl(<AppHeader />);
    expect((await toolsLinks(user)).join('|')).toMatch(/Firmware installer/);
    expect(screen.getByText(/seek/)).toBeInTheDocument();
    unmount();
    act(() => family.setDeviceFamily(family.DEVICE_FAMILY_RTL_SDR));
    const second = renderWithIntl(<AppHeader />);
    const links = await toolsLinks(second.user);
    expect(links.join('|')).not.toMatch(/Firmware installer/);
    expect(screen.getByText('Scanner, decoders and the logbook are on the Controller page.')).toBeInTheDocument();
  });

  it('the tablet drawer and the More sheet leave the installer out with RTL-SDR', async () => {
    act(() => family.setDeviceFamily(family.DEVICE_FAMILY_RTL_SDR));
    const { user, unmount } = renderWithIntl(<AppHeader />);
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    const drawer = screen.getByRole('dialog', { name: 'Menu' });
    expect(within(drawer).queryByRole('link', { name: 'Firmware installer' })).toBeNull();
    expect(within(drawer).getByRole('link', { name: 'On air now' })).toBeInTheDocument();
    unmount();
    renderWithIntl(<MoreSheet open onClose={() => {}} />);
    const sheet = screen.getByRole('dialog', { name: 'More' });
    expect(within(sheet).queryByRole('link', { name: 'Firmware installer' })).toBeNull();
  });

  it('forFamily keeps items without a family and those of the selected one', async () => {
    const { forFamily, familyOnlyHrefs } = await import('./navConfig');
    expect(forFamily(TOOLS, 'ats').map(i => i.key)).toEqual(TOOLS.map(i => i.key));
    expect(forFamily(TOOLS, 'rtlsdr').map(i => i.key)).not.toContain('firmware');
    expect(familyOnlyHrefs('rtlsdr')).toContain('/firmware');
    expect(familyOnlyHrefs('ats')).toEqual([]);
  });
});

describe('DeviceSwitcher: the RTL-SDR option is marked experimental', () => {
  it('"Experimental" is part of the RTL-SDR radio\'s name, not the ATS one\'s', async () => {
    const { user } = renderWithIntl(<DeviceSwitcher />);
    await user.click(screen.getAllByRole('button', { name: /^Device:/ })[0]);
    expect(screen.getByRole('radio', { name: 'RTL-SDR Experimental' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'ATS Mini' })).toBeInTheDocument();
  });
});
