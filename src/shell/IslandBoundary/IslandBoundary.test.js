import { readFileSync } from 'node:fs';
import { act, render, screen } from '@testing-library/react';
import { Component, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { resetConsentForTests, saveChoice } from '@/consent/consentStore';
import { startAnalytics } from '@/analytics/track';
import { usePathname } from '@/i18n/navigation';
import ClientErrorListener from '@/reporting/ClientErrorListener';
import { resetClientErrorsForTests } from '@/reporting/clientErrors';
import { renderWithIntl } from '../../../tests/utils/render';
import IslandBoundary, { ISLAND_ZONES } from './IslandBoundary';

// An error in the header or the footer degrades that island only: the page
// (and the radio session in it) stays, the skip link and the way home stay,
// and the footer keeps the only button that withdraws consent. The report goes
// over EventBus to ClientErrorListener, which sits earlier in the layout.

const appErrors = () => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === 'app_error').map(a => a[2]);

function Boom() {
  throw new TypeError('island boom');
}

function Page() {
  return <main id="main-content"><h1>Page content</h1></main>;
}

let consoleError;
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  resetConsentForTests(); resetClientErrorsForTests();
  window.dataLayer = undefined; window.gtag = undefined;
  // React logs every error a boundary catches.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  consoleError.mockRestore();
  vi.unstubAllEnvs();
  vi.mocked(usePathname).mockReturnValue('/');
});
const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };

describe('a throwing header', () => {
  it('keeps the page, the skip link and the way home', () => {
    renderWithIntl(<><IslandBoundary zone="header"><Boom /></IslandBoundary><Page /></>);
    expect(screen.getByRole('heading', { name: 'Page content' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    const banner = screen.getByRole('banner');
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(banner.firstElementChild).toBe(skip);
    expect(screen.getByRole('link', { name: 'ATS Mini Controller home' })).toHaveAttribute('href', '/en');
  });

  it('keeps the cookie banner\'s slot right behind the skip link(s), before the way home', () => {
    renderWithIntl(<IslandBoundary zone="header"><Boom /></IslandBoundary>);
    const banner = screen.getByRole('banner');
    const children = [...banner.children];
    const lastSkip = children.findLastIndex(el => el.matches('a[href^="#"]'));
    const home = screen.getByRole('link', { name: 'ATS Mini Controller home' });
    // The slot is the one empty element; nothing but skip links comes before it.
    const slot = children.findIndex(el => el.tagName === 'DIV' && el.childElementCount === 0 && !el.textContent);
    expect(slot).toBe(lastSkip + 1);
    expect(children.slice(0, slot).every(el => el.matches('a[href^="#"]'))).toBe(true);
    expect(children[slot].compareDocumentPosition(home) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reports one app_error naming the header, through the layout\'s listener and only with consent', () => {
    renderWithIntl(<><ClientErrorListener /><IslandBoundary zone="header"><Boom /></IslandBoundary></>);
    expect(window.dataLayer).toBeUndefined();
    resetClientErrorsForTests();
    consent();
    // Listener first, as in the layout: its subscription is in place when the
    // island fails on its very first render.
    renderWithIntl(<><ClientErrorListener /><IslandBoundary zone="header"><Boom /></IslandBoundary></>);
    const events = appErrors();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'render_header', code: 'TypeError', error_source: expect.stringMatching(/^other\./) });
    expect(JSON.stringify(window.dataLayer.map(a => [...a]))).not.toContain('island boom');
  });

  it('the boundary itself sends nothing: it only says which island failed, over EventBus', () => {
    consent();
    const heard = vi.fn();
    eventBus.on('island:error', heard);
    renderWithIntl(<IslandBoundary zone="header"><Boom /></IslandBoundary>);
    expect(heard).toHaveBeenCalledWith({ error: expect.any(TypeError), zone: 'header' });
    expect(appErrors()).toEqual([]);
  });
});

describe('a throwing footer', () => {
  it('keeps "Report a problem" and "Cookie settings", which still opens the settings', async () => {
    consent();
    const { user } = renderWithIntl(<><Page /><IslandBoundary zone="footer"><Boom /></IslandBoundary></>);
    expect(screen.getByRole('heading', { name: 'Page content' })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Report a problem' })).toBeInTheDocument();
    const opened = vi.fn();
    eventBus.on('cookie-settings:open', opened);
    await user.click(screen.getByRole('button', { name: 'Cookie settings' }));
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('reports kind render_footer', () => {
    consent();
    renderWithIntl(<><ClientErrorListener /><IslandBoundary zone="footer"><Boom /></IslandBoundary></>);
    expect(appErrors().map(e => e.kind)).toEqual(['render_footer']);
  });
});

describe('the boundary itself', () => {
  it('positive control: without it, the same error takes the whole tree down', () => {
    expect(() => render(<><Boom /><Page /></>)).toThrow('island boom');
  });

  it('renders its children untouched when nothing throws, and reports nothing', () => {
    consent();
    renderWithIntl(<IslandBoundary zone="header"><p>real header</p></IslandBoundary>);
    expect(screen.getByText('real header')).toBeInTheDocument();
    expect(screen.queryByRole('banner')).toBeNull();
    expect(appErrors()).toEqual([]);
  });

  it('on a bare route (the guest page) the fallback is empty, as the chrome is', () => {
    vi.mocked(usePathname).mockReturnValue('/remote');
    const { container } = renderWithIntl(<IslandBoundary zone="footer"><Boom /></IslandBoundary>);
    expect(container).toBeEmptyDOMElement();
  });

  it('names exactly two zones', () => {
    expect(ISLAND_ZONES).toEqual(['header', 'footer']);
  });

  // Next's own navigation signals belong to Next's boundaries, as with
  // catchError. The real functions (the setup file mocks next/navigation).
  class Outer extends Component {
    state = { caught: null };
    static getDerivedStateFromError(caught) { return { caught }; }
    render() { return this.state.caught ? <p>outer caught {String(this.state.caught.digest)}</p> : this.props.children; }
  }
  it.each(['notFound', 'redirect'])('%s() passes through to the boundary above, and is not reported', async name => {
    const real = await vi.importActual('next/navigation');
    function Signal() { real[name]('/elsewhere'); return null; }
    consent();
    const heard = vi.fn();
    eventBus.on('island:error', heard);
    renderWithIntl(<Outer><IslandBoundary zone="header"><Signal /></IslandBoundary></Outer>);
    expect(screen.getByText(/^outer caught NEXT_/)).toBeInTheDocument();
    expect(screen.queryByRole('banner')).toBeNull();
    expect(heard).not.toHaveBeenCalled();
  });

  it('a client navigation tries the real island again', () => {
    function Header({ broken }) {
      if (broken) throw new TypeError('only on the first page');
      return <p>real header</p>;
    }
    vi.mocked(usePathname).mockReturnValue('/');
    const { rerender } = renderWithIntl(<IslandBoundary zone="header"><Header broken /></IslandBoundary>);
    expect(screen.getByRole('link', { name: 'ATS Mini Controller home' })).toBeInTheDocument();
    // Same page: the fallback stays even though the island would render now.
    rerender(<IslandBoundary zone="header"><Header broken={false} /></IslandBoundary>);
    expect(screen.queryByText('real header')).toBeNull();
    vi.mocked(usePathname).mockReturnValue('/guides');
    rerender(<IslandBoundary zone="header"><Header broken={false} /></IslandBoundary>);
    expect(screen.getByText('real header')).toBeInTheDocument();
    expect(screen.queryByRole('banner')).toBeNull();
  });
});

describe('focus', () => {
  function Breaks() {
    const [broken, setBroken] = useState(false);
    if (broken) throw new TypeError('broke on press');
    return <button type="button" onClick={() => setBroken(true)}>Open menu</button>;
  }

  // Each test starts with focus last on a control that is still there, then on <body>.
  let outside;
  beforeEach(() => {
    outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    outside.blur();
  });
  afterEach(() => outside.remove());

  it('a control that vanished with the header leaves focus on the way home, not on <body>', async () => {
    const { user } = renderWithIntl(<IslandBoundary zone="header"><Breaks /></IslandBoundary>);
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'ATS Mini Controller home' }));
  });

  it('a crash while the page loads moves no focus, even after the person has used the page', () => {
    renderWithIntl(<IslandBoundary zone="footer"><Boom /></IslandBoundary>);
    expect(document.activeElement).toBe(document.body);
  });

  it('a crash while focus is elsewhere leaves it there', async () => {
    function BreaksLater({ broken }) {
      if (broken) throw new TypeError('later');
      return <p>footer</p>;
    }
    const { rerender } = renderWithIntl(<IslandBoundary zone="footer"><BreaksLater broken={false} /></IslandBoundary>);
    outside.focus();
    rerender(<IslandBoundary zone="footer"><BreaksLater broken /></IslandBoundary>);
    expect(screen.getByRole('button', { name: 'Report a problem' })).toBeInTheDocument();
    expect(document.activeElement).toBe(outside);
  });

  it('focus that was already lost before the crash is not moved (only the island\'s own control counts)', () => {
    function BreaksLater({ broken }) {
      if (broken) throw new TypeError('later');
      return <p>header</p>;
    }
    const { rerender } = renderWithIntl(<IslandBoundary zone="header"><BreaksLater broken={false} /></IslandBoundary>);
    // A client navigation removed the link that had focus: focus is on <body>.
    const link = document.createElement('a');
    link.href = '/en/guides';
    document.body.append(link);
    link.focus();
    link.remove();
    expect(document.activeElement).toBe(document.body);
    rerender(<IslandBoundary zone="header"><BreaksLater broken /></IslandBoundary>);
    expect(screen.getByRole('link', { name: 'ATS Mini Controller home' })).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it('a footer that took the focused control leaves focus on its first button', async () => {
    const { user } = renderWithIntl(<IslandBoundary zone="footer"><Breaks /></IslandBoundary>);
    await act(() => user.click(screen.getByRole('button', { name: 'Open menu' })));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Report a problem' }));
  });
});

describe('the locale layout', () => {
  const layout = readFileSync('src/app/[locale]/layout.js', 'utf8');
  it('wraps the header and the footer, each in its own zone', () => {
    expect(layout).toMatch(/import IslandBoundary from '@\/shell\/IslandBoundary\/IslandBoundary'/);
    expect(layout).toContain('<IslandBoundary zone="header"><ShellChrome><SiteHeader /></ShellChrome></IslandBoundary>');
    expect(layout).toContain('<IslandBoundary zone="footer"><ShellChrome><SiteFooter /></ShellChrome></IslandBoundary>');
    expect(layout.match(/<IslandBoundary\b/g)).toHaveLength(2);
  });

  it('never wraps the radio session or the consent root', () => {
    expect(layout).not.toMatch(/<IslandBoundary[^>]*>\s*<(DeviceSession|ConsentRoot|AnalyticsRoot)/);
  });
});
