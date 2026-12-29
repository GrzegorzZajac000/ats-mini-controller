'use client';

// App code (not a port).
//
// Error boundaries round the layout's own islands (the header and the footer).
// The [locale]/error.js boundary does not wrap the layout of its segment, so
// without these any error in the header or the footer reached
// app/global-error.js and replaced the whole app with an English page that
// can only reload. Here only that island degrades, the page and the radio
// session stay, and the report names the island as a fixed word (kind
// 'render_header' | 'render_footer', src/reporting/clientErrors.js).
//
// A small class of our own rather than catchError from 'next/error': that
// entry also re-exports the Pages Router's _error page, which then shipped in
// every page's first load (seen in the built chunks). It keeps catchError's
// contract: what Next's redirect(), notFound(), forbidden() and unauthorized()
// throw passes through to Next's own boundaries, and a client navigation
// clears the error, so the next page tries the real island again.
//
// The report travels over EventBus ('island:error'); ClientErrorListener
// sends it, and only while analytics consent is on. Importing the reporter
// here would copy it, with the error-source tables, into a second chunk group.
// The fallbacks reuse the header's and the footer's own strings and styles:
// no new copy, no new CSS.
//
// Never wraps DeviceSession: a boundary there would remount the radio
// providers. ConsentRoot is not wrapped either: hiding it while analytics
// keeps running would take away the only way to withdraw consent.
import { Component, createRef, useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import ConsentSlot from '@/consent/ui/ConsentSlot';
import CookieSettingsLink from '@/consent/ui/CookieSettingsLink';
import { analyticsAvailable } from '@/consent/vendors';
import { SITE_NAME } from '@/const/site';
import { usePathname } from '@/i18n/navigation';
import ReportLink from '@/reporting/ui/ReportLink';
import { isBareRoute } from '../bareRoute';
import Logo from '../Logo/Logo';
import { RADIO_DOCK_ID, useRadioDockPresent } from '../radioDockStore';
import H from '../AppHeader/AppHeader.module.scss';
import F from '../AppFooter/AppFooter.module.scss';

export const ISLAND_ZONES = Object.freeze(['header', 'footer']);

// The digests of Next's navigation signals (pinned against next/navigation's
// own functions in IslandBoundary.test.js).
const isRouterSignal = error => /^NEXT_(REDIRECT|HTTP_ERROR_FALLBACK);/.test(error?.digest);

// The skip links (WCAG 2.4.1), the cookie banner's slot right behind them and
// the way home. A plain <a>: a full page load, the client router may be what broke.
function HeaderFallback({ target }) {
  const t = useTranslations('AppShell');
  const locale = useLocale();
  const dockPresent = useRadioDockPresent();
  return (
    <header className={H.header}>
      <a href="#main-content" className={H.skip}>{t('skipToContent')}</a>
      {dockPresent && <a href={`#${RADIO_DOCK_ID}`} className={H.skip}>{t('skipToRadio')}</a>}
      <ConsentSlot />
      <div className={H.bar}>
        <a ref={target} href={`/${locale}`} className={H.brand} aria-label={t('homeLabel', { siteName: SITE_NAME })}>
          <Logo className={H.logo} />
          <span className={H.wordmark}>{SITE_NAME}</span>
        </a>
      </div>
    </header>
  );
}

// "Report a problem", and "Cookie settings": the footer holds the only button
// that withdraws consent, so it must outlive the footer.
function FooterFallback({ target }) {
  const tc = useTranslations('Consent');
  const tr = useTranslations('Report');
  return (
    <footer ref={target} className={F.footer}>
      <div className={F.inner}>
        <ul className={F.links}>
          <li><ReportLink className={F.link} label={tr('footerLink')} source="footer" /></li>
          {analyticsAvailable() && <li><CookieSettingsLink className={F.link} label={tc('settingsLink')} /></li>}
        </ul>
      </div>
    </footer>
  );
}

function IslandFallback({ zone, pathname, error, target }) {
  // A passive effect: ClientErrorListener sits earlier in the layout, so its
  // subscription is in place even when the island fails on its first render.
  useEffect(() => { eventBus.emit('island:error', { error, zone }); }, [error, zone]);
  // The guest page has no site chrome (ShellChrome renders nothing there).
  if (isBareRoute(pathname)) return null;
  if (zone === 'header') return <HeaderFallback target={target} />;
  if (zone === 'footer') return <FooterFallback target={target} />;
  return null;
}

class Catch extends Component {
  constructor(props) {
    super(props);
    this.state = { caught: null, pathname: props.pathname };
    this.target = createRef();
  }

  static getDerivedStateFromError(error) {
    if (isRouterSignal(error)) throw error;
    // Boxed: `throw null` is caught too.
    return { caught: { error } };
  }

  // A client navigation tries the real island again.
  static getDerivedStateFromProps({ pathname }, state) {
    return pathname === state.pathname ? null : { caught: null, pathname };
  }

  // Read before React removes the crashed island's DOM.
  getSnapshotBeforeUpdate() {
    return document.activeElement;
  }

  // WCAG 2.4.3: when the island took the focused control with it, focus goes
  // to the fallback's first control instead of staying on <body>. Only then: a
  // crash on the first render, or while focus is elsewhere, moves nothing.
  componentDidUpdate(prevProps, prevState, focused) {
    if (prevState.caught || !this.state.caught || focused?.isConnected !== false) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const node = this.target.current;
    (node?.matches('a, button') ? node : node?.querySelector('a, button'))?.focus({ preventScroll: true });
  }

  render() {
    const { caught } = this.state;
    if (!caught) return this.props.children;
    const { zone, pathname } = this.props;
    return <IslandFallback zone={zone} pathname={pathname} error={caught.error} target={this.target} />;
  }
}

/** `<IslandBoundary zone="header|footer">…</IslandBoundary>` */
export default function IslandBoundary({ zone, children }) {
  const pathname = usePathname();
  return <Catch zone={zone} pathname={pathname}>{children}</Catch>;
}
