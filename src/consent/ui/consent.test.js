import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { usePathname } from '@/i18n/navigation';
import ShellDialogs from '@/shell/ShellDialogs/ShellDialogs';
import { renderWithIntl } from '../../../tests/utils/render';
import { setMedia } from '../../../tests/setup/browserStubs';
import { CONSENT_KEY, readConsent } from '../consentStore';
import { QUEUE_KEY } from '../consentLog';
import { VENDORS } from '../vendors';
import ConsentRoot from './ConsentRoot';
import ConsentSlot from './ConsentSlot';

// The banner and the dialog are judged by what a person and a screen reader
// get, so most queries are by role and name. A closed <dialog> hides its
// content from those queries, which is itself part of what is asserted.

const BODY_TEXT = /Necessary cookies and browser storage keep the app working/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const WIRE_KEYS = ['action', 'analytics', 'build', 'consent_id', 'locale', 'source', 'text_sha256', 'version'];

const banner = () => screen.queryByRole('region', { name: 'Cookies and your privacy' });
const openSettings = () => act(() => eventBus.emit('cookie-settings:open'));
const settingsDialog = () => screen.getByRole('dialog', { name: 'Cookie settings' });
const store = state => localStorage.setItem(CONSENT_KEY, JSON.stringify({
  analytics: false, vendors: [], consentId: null, version: 1, decidedAt: Date.now(), seenVersion: 1, ...state,
}));
const sentBodies = fetchMock => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));

let fetchMock;
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  vi.mocked(usePathname).mockReturnValue('/guides');
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.useRealTimers());

function renderRoot() {
  return renderWithIntl(<><ConsentRoot /><main id="main-content" tabIndex={-1}>page</main></>);
}

describe('the first-visit banner', () => {
  it('is a labelled region, not a dialog, and cannot be closed without choosing', () => {
    renderRoot();
    const region = banner();
    expect(region).toBeInTheDocument();
    expect(region).toHaveAccessibleDescription(BODY_TEXT);
    expect(region.closest('dialog')).toBeNull();
    expect(region).not.toHaveAttribute('aria-modal');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(region).queryByRole('button', { name: /close|dismiss/i })).toBeNull();
    // Only the two equal choices and the two links.
    expect(within(region).getAllByRole('button').map(b => b.textContent)).toEqual(['Cookie settings', 'Reject all', 'Accept all']);
    expect(within(region).getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/en/privacy-policy');
  });

  it('gives "Reject all" and "Accept all" the same class and variant, and says nothing about marketing', () => {
    renderRoot();
    const reject = screen.getByRole('button', { name: 'Reject all' });
    const accept = screen.getByRole('button', { name: 'Accept all' });
    expect(reject.className).toBe(accept.className);
    expect(banner().textContent).not.toMatch(/marketing|advertis/i);
  });

  it('renders nothing at all when no measurement ID is configured', () => {
    vi.stubEnv('NEXT_PUBLIC_GA_ID', '');
    const { container } = renderRoot();
    expect(container.querySelector('[role="region"], dialog')).toBeNull();
    act(() => eventBus.emit('cookie-settings:open'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends nothing at all without a measurement ID, not even a log entry an earlier visit left in the queue', async () => {
    vi.stubEnv('NEXT_PUBLIC_GA_ID', '');
    localStorage.setItem(QUEUE_KEY, JSON.stringify([{ qid: 'a', body: { consent_id: 'x' } }]));
    renderRoot();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY))).toHaveLength(1);
  });

  it('is not shown to someone whose choice is stored', () => {
    store({ analytics: false });
    renderRoot();
    expect(banner()).toBeNull();
  });
});

describe('where the banner sits in the tab order', () => {
  it('is portalled into the slot behind the skip link, so Tab reaches the skip link first and the banner second', async () => {
    const { user } = renderWithIntl(
      <>
        <header><a href="#main-content">Skip to content</a><ConsentSlot /><a href="#other">Other</a></header>
        <ConsentRoot />
        <main id="main-content" tabIndex={-1}>page</main>
      </>,
    );
    const region = banner();
    expect(region.parentElement.parentElement.tagName).toBe('HEADER');
    await user.tab();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Cookie settings' })).toHaveFocus();
    expect(region).toContainElement(document.activeElement);
  });

  it('stays where ConsentRoot is on a route with no header, and still shows', () => {
    renderRoot();
    expect(banner()).toBeInTheDocument();
  });
});

// The page keeps room for the banner while it floats: the banner's height goes
// into --consent-banner-height (base.css pads the page and its scroll
// padding with it, WCAG 2.4.11). jsdom has no layout, so the measurement is
// stubbed the way a browser answers it: a banner that is in the document is
// 120 px tall and fixed, unless the viewport is under 480 px tall (then it is
// in the flow, static); a node that has left the document measures 0.
describe('the room kept for the floating banner', () => {
  const SHORT = '(max-height: 479.98px)';
  const HEIGHT = '--consent-banner-height';
  const room = () => document.documentElement.style.getPropertyValue(HEIGHT);
  const resize = () => act(() => { window.dispatchEvent(new Event('resize')); });
  const inSlot = tag => {
    const Tag = tag;
    return <><Tag><ConsentSlot /></Tag><ConsentRoot /><main id="main-content" tabIndex={-1}>page</main></>;
  };

  beforeEach(() => {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(el => (el.hasAttribute?.('data-consent-banner')
      ? { position: el.isConnected && !window.matchMedia(SHORT).matches ? 'fixed' : 'static' }
      : real(el)));
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure() {
      return { height: this.hasAttribute('data-consent-banner') && this.isConnected ? 120 : 0, width: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 };
    });
  });
  afterEach(() => document.documentElement.style.removeProperty(HEIGHT));

  it('is the banner’s height while it floats, and gone with it', async () => {
    const { user } = renderWithIntl(inSlot('header'));
    expect(room()).toBe('120px');
    await user.click(screen.getByRole('button', { name: 'Reject all' }));
    expect(room()).toBe('');
  });

  it('is not left at 0 when a short viewport grows tall again and the banner moves back into the slot', () => {
    renderWithIntl(inSlot('header'));
    expect(room()).toBe('120px');
    act(() => setMedia({ [SHORT]: true }));
    // In the flow, the banner needs no room of its own.
    resize();
    expect(room()).toBe('0px');
    act(() => setMedia({ [SHORT]: false }));
    resize();
    expect(room()).toBe('120px');
  });

  it('follows the banner when navigation gives it another slot, or none', () => {
    const { rerender } = renderWithIntl(inSlot('header'));
    expect(room()).toBe('120px');
    rerender(inSlot('footer'));
    resize();
    expect(room()).toBe('120px');
    rerender(<><ConsentRoot /><main id="main-content" tabIndex={-1}>page</main></>);
    resize();
    expect(room()).toBe('120px');
  });
});

describe('waiting for the Welcome dialog', () => {
  it('is absent while Welcome is open and appears when it closes', async () => {
    vi.mocked(usePathname).mockReturnValue('/');
    const { user } = renderWithIntl(<><ShellDialogs /><ConsentRoot /></>);
    const welcome = screen.getByRole('dialog', { name: 'Welcome to ATS Mini Controller' });
    expect(welcome).toHaveAttribute('open');
    expect(banner()).toBeNull();
    await user.click(within(welcome).getByRole('button', { name: /Get started/ }));
    expect(banner()).toBeInTheDocument();
  });

  it('is there at once where Welcome does not open', () => {
    vi.mocked(usePathname).mockReturnValue('/');
    localStorage.setItem('ats-mini-welcome-dismissed', 'true');
    renderWithIntl(<><ShellDialogs /><ConsentRoot /></>);
    expect(banner()).toBeInTheDocument();
  });
});

describe('what a choice does', () => {
  it('first "Reject all": stored, banner gone, focus on <main>, a status says so, nothing sent', async () => {
    const { user } = renderRoot();
    await user.click(screen.getByRole('button', { name: 'Reject all' }));
    expect(readConsent()).toMatchObject({ analytics: false, consentId: null });
    expect(banner()).toBeNull();
    expect(screen.getByRole('main')).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Your choices are saved. Change them any time in Cookie settings in the footer.');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  it('"Accept all": stored with a consent ID, one log request with exactly the wire fields, none is the text itself', async () => {
    const { user } = renderRoot();
    await user.click(screen.getByRole('button', { name: 'Accept all' }));
    expect(readConsent()).toMatchObject({ analytics: true });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/consent');
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    const [body] = sentBodies(fetchMock);
    expect(Object.keys(body).sort()).toEqual(WIRE_KEYS);
    expect(body).toMatchObject({ action: 'grant', source: 'banner', analytics: true, version: 1, locale: 'en' });
    expect(body.consent_id).toMatch(UUID_V4);
    expect(body.consent_id).toBe(readConsent().consentId);
    expect(body.text_sha256).toMatch(/^[0-9a-f]{64}$/);
    // Delivered, so nothing is left to retry.
    await waitFor(() => expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')).toEqual([]));
  });

  it('keeps an entry the server did not take and sends it at the next start', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    const first = renderRoot();
    await first.user.click(screen.getByRole('button', { name: 'Accept all' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // The choice itself never waits for the log.
    expect(readConsent()).toMatchObject({ analytics: true });
    await waitFor(() => expect(JSON.parse(localStorage.getItem(QUEUE_KEY))).toHaveLength(1));
    const [lost] = sentBodies(fetchMock);
    first.unmount();

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    renderRoot();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBodies(fetchMock)[0]).toEqual(lost);
    await waitFor(() => expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')).toEqual([]));
  });

  it('drops an entry the server refuses for good instead of retrying it forever', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 400 }));
    const { user } = renderRoot();
    await user.click(screen.getByRole('button', { name: 'Accept all' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')).toEqual([]));
  });
});

describe('the settings dialog', () => {
  it('opens on the event, names itself, has no marketing and one switch that starts off', async () => {
    renderRoot();
    expect(screen.queryByRole('dialog', { name: 'Cookie settings' })).toBeNull();
    openSettings();
    const dialog = settingsDialog();
    expect(dialog).toHaveAttribute('open');
    expect(dialog.textContent).not.toMatch(/marketing/i);
    const switches = within(dialog).getAllByRole('switch');
    expect(switches).toHaveLength(1);
    expect(switches[0]).toHaveAccessibleName('Analytics');
    expect(switches[0]).toHaveAttribute('aria-checked', 'false');
    expect(switches[0]).toHaveAccessibleDescription(/Count visits, show which features get used/);
    // The title takes focus first, so a screen reader reads from the top.
    expect(within(dialog).getByRole('heading', { level: 2, name: 'Cookie settings' })).toHaveFocus();
  });

  it('shows "Necessary" as text that is always on, not as a control', () => {
    renderRoot();
    openSettings();
    const dialog = settingsDialog();
    const heading = within(dialog).getByRole('heading', { level: 3, name: 'Necessary' });
    const group = heading.closest('section');
    expect(within(group).getByText('Always on')).toBeInTheDocument();
    expect(within(group).queryByRole('switch')).toBeNull();
    expect(within(group).queryByRole('checkbox')).toBeNull();
    // Nothing a person could try to switch off, so nothing disabled either.
    expect(dialog.querySelector(':disabled')).toBeNull();
  });

  it('saves the switch as shown: on is a grant, then off is a withdrawal, each logged from the dialog', async () => {
    store({ analytics: false });
    const { user } = renderRoot();
    openSettings();
    const analytics = within(settingsDialog()).getByRole('switch', { name: 'Analytics' });
    await user.click(analytics);
    expect(analytics).toHaveAttribute('aria-checked', 'true');
    expect(within(settingsDialog()).getByText('On')).toBeInTheDocument();
    await user.click(within(settingsDialog()).getByRole('button', { name: 'Save my choices' }));
    expect(readConsent()).toMatchObject({ analytics: true });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBodies(fetchMock)[0]).toMatchObject({ action: 'grant', source: 'dialog', analytics: true });
    expect(screen.queryByRole('dialog', { name: 'Cookie settings' })).toBeNull();

    openSettings();
    expect(within(settingsDialog()).getByRole('switch', { name: 'Analytics' })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(settingsDialog()).getByRole('button', { name: 'Reject all' }));
    expect(readConsent()).toMatchObject({ analytics: false });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sentBodies(fetchMock)[1]).toMatchObject({ action: 'withdraw', source: 'dialog', analytics: false });
    expect(sentBodies(fetchMock)[1].consent_id).toBe(sentBodies(fetchMock)[0].consent_id);
  });

  it('closes without saving on Close and leaves the banner as it was', async () => {
    const { user } = renderRoot();
    await user.click(screen.getByRole('button', { name: 'Cookie settings' }));
    await user.click(within(settingsDialog()).getByRole('switch', { name: 'Analytics' }));
    await user.click(within(settingsDialog()).getByRole('button', { name: 'Close' }));
    expect(readConsent()).toBeNull();
    expect(banner()).toBeInTheDocument();
  });

  it('discloses the cookies with a named, expandable button and a table', async () => {
    const { user } = renderRoot();
    openSettings();
    const dialog = settingsDialog();
    const toggle = within(dialog).getByRole('button', { name: 'Show details: Analytics' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(within(dialog).getByRole('button', { name: 'Hide details: Analytics' })).toHaveAttribute('aria-expanded', 'true');
    const table = within(dialog).getByRole('table', { name: /Analytics cookies/ });
    for (const name of ['Name', 'Purpose', 'Kept for']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    for (const vendor of VENDORS) {
      for (const cookie of vendor.cookies) expect(within(table).getByText(cookie.name)).toBeInTheDocument();
    }
    expect(dialog.textContent).toMatch(/Google Ireland Limited/);
    expect(dialog.textContent).toMatch(/Transfer(s)? outside the EEA/);
  });

  it('shows the consent ID once a record exists, with a copy button that keeps its name and announces politely', async () => {
    const writeText = vi.fn(async () => {});
    const { user } = renderRoot();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    store({ analytics: true, vendors: ['ga4'], consentId: '7c3e9a41-5b2d-4f8e-9a1c-0d6e2b7fa91f' });
    openSettings();
    const dialog = settingsDialog();
    expect(within(dialog).getByText('7c3e9a41-5b2d-4f8e-9a1c-0d6e2b7fa91f')).toBeInTheDocument();
    const copy = within(dialog).getByRole('button', { name: 'Copy consent ID' });
    await user.click(copy);
    expect(writeText).toHaveBeenCalledWith('7c3e9a41-5b2d-4f8e-9a1c-0d6e2b7fa91f');
    expect(within(dialog).getByRole('button', { name: 'Copy consent ID' })).toBe(copy);
    expect(within(dialog).getByRole('status')).toHaveTextContent('Consent ID copied');
  });

  it('lists the necessary storage from the privacy policy in a table of its own, closed until asked', async () => {
    const { user } = renderRoot();
    openSettings();
    const dialog = settingsDialog();
    const toggle = within(dialog).getByRole('button', { name: 'Show details: Necessary' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(dialog).queryByRole('table', { name: 'Necessary storage' })).toBeNull();
    await user.click(toggle);
    expect(within(dialog).getByRole('button', { name: 'Hide details: Necessary' })).toHaveAttribute('aria-expanded', 'true');
    const table = within(dialog).getByRole('table', { name: 'Necessary storage' });
    for (const name of ['NEXT_LOCALE', /^ats-mini-…, ats-spectrum-labels,/, /ats-mini-device-family, ats-mini-sdr-paired, ats-mini-sdr-settings$/, 'cf_clearance, __cfruid']) {
      expect(within(table).getByText(name)).toBeInTheDocument();
    }
    expect(table.textContent).toMatch(/IndexedDB/);
    // Still no control for it: details are text.
    expect(within(table).queryByRole('switch')).toBeNull();
  });

  it('shows no consent ID to someone who only ever refused', () => {
    store({ analytics: false, consentId: null });
    renderRoot();
    openSettings();
    expect(within(settingsDialog()).queryByText('Consent ID')).toBeNull();
  });
});

describe('the update banner', () => {
  const NEW_VENDOR = {
    id: 'acme', purpose: 'analytics', since: 2, company: 'Acme Analytics Ltd.',
    cookies: [{ name: '_acme', purposeKey: 'gaVisitorPurpose', retentionKey: 'gaVisitorRetention' }],
    transferKey: 'transferUS',
  };
  beforeEach(() => {
    VENDORS.push(NEW_VENDOR);
    store({ analytics: true, vendors: ['ga4'], consentId: '7c3e9a41-5b2d-4f8e-9a1c-0d6e2b7fa91f', seenVersion: 1 });
  });
  afterEach(() => { VENDORS.splice(VENDORS.indexOf(NEW_VENDOR), 1); });

  it('is the same kind of region as the first banner, names the new provider and offers two equal buttons', () => {
    renderRoot();
    const region = screen.getByRole('region', { name: 'A new provider needs your consent' });
    expect(region.closest('dialog')).toBeNull();
    expect(within(region).queryByRole('button', { name: /close|dismiss/i })).toBeNull();
    expect(region.textContent).toMatch(/Acme Analytics Ltd\./);
    const no = within(region).getByRole('button', { name: 'Don’t allow' });
    const yes = within(region).getByRole('button', { name: 'Allow' });
    expect(no.className).toBe(yes.className);
  });

  it('"Allow" logs allow_new; "Don’t allow" logs nothing and is not asked again', async () => {
    const first = renderRoot();
    await first.user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(readConsent().vendors).toContain('acme');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sentBodies(fetchMock)[0]).toMatchObject({ action: 'allow_new', source: 'update_banner', analytics: true });
    first.unmount();

    store({ analytics: true, vendors: ['ga4'], consentId: '7c3e9a41-5b2d-4f8e-9a1c-0d6e2b7fa91f', seenVersion: 1 });
    fetchMock.mockClear();
    const second = renderRoot();
    await second.user.click(screen.getByRole('button', { name: 'Don’t allow' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readConsent().vendors).not.toContain('acme');
    expect(screen.queryByRole('region', { name: 'A new provider needs your consent' })).toBeNull();
  });
});
