'use client';

import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useWelcomeOpen } from '@/shell/welcomeGate';
import Toast from '@/ui/Toast/Toast';
import { allowNewVendors, bannerMode, dismissNewVendors, newVendors, readConsent, saveChoice, subscribeConsent } from '../consentStore';
import { flushConsentQueue, pendingConsentLogs, sendConsentLog } from '../consentLog';
import { analyticsAvailable } from '../vendors';
import CookieBanner from './CookieBanner';
import CookieSettingsDialog from './CookieSettingsDialog';
import { useConsentSlot } from './ConsentSlot';
import UpdateBanner from './UpdateBanner';
import S from './ConsentRoot.module.scss';

const TOAST_MS = 6000;
const BANNER_HEIGHT = '--consent-banner-height';

// The stored choice as a stable string, so useSyncExternalStore does not see
// a new object on every read.
const readRaw = () => JSON.stringify(readConsent());
const serverRaw = () => 'null';

// The text a person agrees to, for the hash that goes into the log (the log
// keeps proof of WHICH text, never the text).
const consentText = t => [t('banner.body'), t('dialog.intro'), t('dialog.necessary.description'), t('dialog.analytics.description'), t('dialog.retention')].join('\n');

// While the banner is fixed, the page gets padding and scroll padding equal
// to its height (base.css reads the property), so the banner never covers
// the last lines or the focused control (WCAG 2.4.11). Static, it adds none.
//
// `container` (the slot it is portalled into, or null) and `mode` (which banner
// it is) say WHERE and WHAT is mounted: when either changes the banner is a new DOM
// node, and the observer and the measurements must follow it, or they keep
// reading the detached one (height 0) and the page loses its padding.
function useBannerSpace(ref, active, container, mode) {
  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return undefined;
    const root = document.documentElement;
    const update = () => {
      const fixed = getComputedStyle(el).position === 'fixed';
      root.style.setProperty(BANNER_HEIGHT, `${fixed ? Math.ceil(el.getBoundingClientRect().height) : 0}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener('resize', update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      root.style.removeProperty(BANNER_HEIGHT);
    };
  }, [ref, active, container, mode]);
}

// A viewport under 480 px tall shows the banner in the flow at the top of the
// content (ConsentBanner.module.scss), not floating. The slot is inside the
// sticky header, so there the banner stays where ConsentRoot is.
const SHORT = '(max-height: 479.98px)';
const subscribeShort = listener => {
  const query = window.matchMedia(SHORT);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
};
const useShortViewport = () => useSyncExternalStore(subscribeShort, () => window.matchMedia(SHORT).matches, () => false);

// After a choice the banner is gone, so focus would fall to the document:
// <main> takes it (tabindex -1 on every page's main).
const focusMain = () => (document.getElementById('main-content') ?? document.querySelector('main'))?.focus();

function ConsentUi() {
  const t = useTranslations('Consent');
  const locale = useLocale();
  const raw = useSyncExternalStore(subscribeConsent, readRaw, serverRaw);
  const state = useMemo(() => JSON.parse(raw), [raw]);
  const mode = useSyncExternalStore(subscribeConsent, () => bannerMode(), () => 'none');
  const welcomeOpen = useWelcomeOpen();
  const slot = useConsentSlot();
  const short = useShortViewport();
  // Welcome writes its gate in an effect of the same commit; this renders
  // only after every effect has run, so a banner never flashes before it.
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState({ open: false, session: 0, idShown: false });
  const [toast, setToast] = useState(0);
  const [toastPaused, setToastPaused] = useState(false);
  const bannerRef = useRef(null);
  const wasShowing = useRef(false);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setReady(true);
    flushConsentQueue().catch(() => {});
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const openSettings = useCallback(() => {
    setSettings(s => ({ open: true, session: s.session + 1, idShown: pendingConsentLogs() === 0 }));
  }, []);
  useEffect(() => {
    eventBus.on('cookie-settings:open', openSettings);
    return () => eventBus.off('cookie-settings:open', openSettings);
  }, [openSettings]);
  const closeSettings = useCallback(() => setSettings(s => ({ ...s, open: false })), []);

  const showBanner = ready && !welcomeOpen && (mode === 'first' || mode === 'update');
  const container = slot && !short ? slot : null;
  useBannerSpace(bannerRef, showBanner, container, mode);
  useEffect(() => {
    wasShowing.current = showBanner;
  }, [showBanner]);

  // The toast stays at least 6 s and holds still while hovered or focused (2.2.1).
  useEffect(() => {
    if (!toast || toastPaused) return undefined;
    const timer = setTimeout(() => setToast(0), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, toastPaused]);

  // A change goes to the log, never the first refusal (no action), and the
  // choice has already been applied by the time this runs.
  const log = useCallback((result, source) => {
    sendConsentLog({ action: result.action, source, state: result.state, locale, text: consentText(t) }).catch(() => {});
  }, [locale, t]);

  const done = useCallback((result, source, { moveFocus }) => {
    log(result, source);
    setToast(n => n + 1);
    if (moveFocus) focusMain();
  }, [log]);

  const chooseInBanner = useCallback(analytics => done(saveChoice({ analytics }), 'banner', { moveFocus: true }), [done]);

  const chooseInDialog = useCallback(analytics => {
    const bannerWasUp = wasShowing.current;
    closeSettings();
    const result = saveChoice({ analytics });
    log(result, 'dialog');
    setToast(n => n + 1);
    // The opener (a banner button) is gone once the choice is stored.
    if (bannerWasUp) requestAnimationFrame(focusMain);
  }, [closeSettings, log]);

  const allow = useCallback(() => done(allowNewVendors(), 'update_banner', { moveFocus: true }), [done]);
  const deny = useCallback(() => {
    dismissNewVendors();
    setToast(n => n + 1);
    focusMain();
  }, []);

  const place = banner => (container ? createPortal(banner, container) : banner);

  return (
    <>
      {showBanner && mode === 'first' && place(
        <CookieBanner
          ref={bannerRef}
          onReject={() => chooseInBanner(false)}
          onAccept={() => chooseInBanner(true)}
          onSettings={openSettings}
        />,
      )}
      {showBanner && mode === 'update' && place(
        <UpdateBanner
          ref={bannerRef}
          vendors={newVendors()}
          decidedAt={state.decidedAt}
          onDeny={deny}
          onAllow={allow}
          onSettings={openSettings}
        />,
      )}
      <CookieSettingsDialog
        key={settings.session}
        open={settings.open}
        onClose={closeSettings}
        state={state}
        idShown={settings.idShown && Boolean(state?.consentId)}
        onSave={chooseInDialog}
        onReject={() => chooseInDialog(false)}
        onAccept={() => chooseInDialog(true)}
      />
      {/* Always mounted and empty until a choice is made, so the message is announced (4.1.3). */}
      <div className={S.stack} role="status" data-inert-exempt="">
        {toast > 0 && (
          <Toast
            key={toast}
            tone="success"
            className={S.toast}
            message={t('toast.saved')}
            onMouseEnter={() => setToastPaused(true)}
            onMouseLeave={() => setToastPaused(false)}
            onFocus={() => setToastPaused(true)}
            onBlur={() => setToastPaused(false)}
            onDismiss={() => setToast(0)}
          />
        )}
      </div>
    </>
  );
}

/**
 * The cookie banner, the update banner, the settings dialog and the
 * confirmation toast, mounted once in the locale layout OUTSIDE ShellChrome,
 * so they exist on every route, including the bare /remote guest page.
 * Without a measurement ID (NEXT_PUBLIC_GA_ID) there is nothing to ask about:
 * it renders nothing at all.
 */
export default function ConsentRoot() {
  return analyticsAvailable() ? <ConsentUi /> : null;
}
