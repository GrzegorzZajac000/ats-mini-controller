'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import CookieSettingsLink from '@/consent/ui/CookieSettingsLink';
import { analyticsAvailable } from '@/consent/vendors';
import ReportLink from '@/reporting/ui/ReportLink';
import { registerSecretSource } from '@/reporting/secretSources';
import GuestBar from './GuestBar';
import GuestToasts from './GuestToasts';
import JoinScreen from './JoinScreen';
import ListenerView from './ListenerView';
import StateScreen from './StateScreen';
import S from './GuestPage.module.scss';

const SCREENS = { password: 'join', connecting: 'join', listening: 'listener', reconnecting: 'listener' };
const screenOf = phase => SCREENS[phase] ?? 'state';

/**
 * The page for every phase: the bar, the phase's screen, the guest's toasts
 * and the two audio elements. `session` is null on the pending page
 * (RemoteGuestView, before GuestApp runs), which keeps the form inert.
 */
export default function GuestPage({ snapshot, session }) {
  const tc = useTranslations('Consent');
  const trp = useTranslations('Report');
  const audioRef = useRef(null);
  const keepAliveRef = useRef(null);
  const mainRef = useRef(null);
  // The typed password, kept in page memory for "Connect" after a Disconnect.
  const [password, setPassword] = useState('');
  // What the person typed counts as a secret when a report is built.
  useEffect(() => registerSecretSource(() => [password]), [password]);
  const screen = screenOf(snapshot.phase);
  // Listening and reconnecting are one screen: losing the link must not move focus.
  const screenKey = screen === 'listener' ? screen : `${screen}:${snapshot.phase === 'error' ? snapshot.error.kind : snapshot.phase}:${snapshot.error?.retryAt ?? ''}`;
  const shownKey = useRef(screenKey);

  useEffect(() => {
    if (!session) return undefined;
    session.bindMedia({ audio: audioRef.current, keepAlive: keepAliveRef.current });
    const onHide = () => session.dispose();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      session.dispose();
    };
  }, [session]);

  // WCAG 2.4.3: every change of screen moves focus to the new screen's
  // target (its heading, or the password field after a wrong password).
  // Not on page load, and not between listening and reconnecting.
  useEffect(() => {
    if (shownKey.current === screenKey) return;
    shownKey.current = screenKey;
    mainRef.current?.querySelector('[data-focus-target]')?.focus();
  }, [screenKey]);

  return (
    <div className={S.page} data-testid="remote-guest" data-phase={snapshot.phase}>
      <GuestBar snapshot={snapshot} onDisconnect={session ? session.disconnect : null} />
      <main id="main-content" ref={mainRef} tabIndex={-1} className={screen === 'listener' ? S.mainWide : S.main}>
        {screen === 'join' && <JoinScreen snapshot={snapshot} session={session} password={password} onPassword={setPassword} />}
        {screen === 'state' && <StateScreen snapshot={snapshot} session={session} />}
        {screen === 'listener' && <ListenerView snapshot={snapshot} session={session} />}
      </main>
      {/* The guest page has no site footer, so the way back to the cookie
          choice and the report sit at the end of the page, in the style of its
          privacy links. The report is there for everyone, the cookie choice
          only with a measurement ID. */}
      <footer className={S.footer}>
        <ReportLink className={S.cookieLink} label={trp('footerLink')} source="footer" />
        {analyticsAvailable() && <CookieSettingsLink className={S.cookieLink} label={tc('settingsLink')} />}
      </footer>
      <GuestToasts announcement={snapshot.announcement} />
      {/* The remote stream plays here (srcObject); the keep-alive loops silence on Android. */}
      <audio ref={audioRef} playsInline data-testid="remote-audio" />
      <audio ref={keepAliveRef} loop preload="none" playsInline data-testid="remote-keepalive" />
    </div>
  );
}
