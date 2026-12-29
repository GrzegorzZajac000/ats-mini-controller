'use client';

import { Info, Play, TriangleAlert, Unplug } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { MAX_ATTEMPTS } from '@/bridge/guest/guestState';
import { leaseOf } from '@/bridge/guest/listenerModel';
import Button from '@/ui/Button/Button';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import ControlCard from './ControlCard';
import GuestDisplay from './GuestDisplay';
import ListenCard, { RECONNECTING_ID } from './ListenCard';
import MemoryCard from './MemoryCard';
import { frequencyLabel } from './guestFormat';
import S from './ListenerView.module.scss';

function Note({ tone, id, children }) {
  const Icon = tone === 'info' ? Info : TriangleAlert;
  return (
    <p className={`${S.note} ${S[tone]}`}>
      <Icon className={S.noteIcon} aria-hidden="true" />
      <span id={id}>{children}</span>
    </p>
  );
}

// How long "Reconnected" stays in the polite status region.
const RECONNECTED_MS = 6000;

/**
 * Listening: the display, Listen, and Control + Memory
 * when the host allows it. Phones: one column, Disconnect at the bottom.
 * Desktop: two columns, Disconnect in the bar. While reconnecting the
 * display's meters are dimmed under a status message, and "Reconnected" is
 * announced politely when the link returns; the page heading (visually
 * hidden) takes focus on arrival (GuestPage), and again when a card that held
 * focus goes away.
 */
export default function ListenerView({ snapshot, session }) {
  const t = useTranslations('RemoteGuest');
  const locale = useLocale();
  // New tab: following it here would end the listening session.
  const privacy = () => t.rich('listen.privacy', { link: chunks => <ExternalLink href={`/${locale}/privacy-policy`}>{chunks}</ExternalLink> });
  const { phase, attempt, listener, playback, guestId } = snapshot;
  const lease = leaseOf(listener, guestId);
  const label = listener.session?.device?.label ?? 'ATS Mini';
  const reconnecting = phase === 'reconnecting';
  const tapRef = useRef(null);
  const viewRef = useRef(null);
  const hadTap = useRef(false);
  // The last element focused inside the view: if it is removed (a card, one
  // slot, one stepper), focus fell to <body> and the heading takes it.
  const lastFocus = useRef(null);
  const trackFocus = useCallback(event => { lastFocus.current = event.target; }, []);
  const releaseFocus = useCallback(event => { if (event.relatedTarget) lastFocus.current = null; }, []);
  // "Reconnected": derived while rendering from the phase change (no effect-set state).
  const [seenPhase, setSeenPhase] = useState(phase);
  const [reconnected, setReconnected] = useState(false);
  if (seenPhase !== phase) {
    setSeenPhase(phase);
    setReconnected(seenPhase === 'reconnecting' && phase === 'listening');
  }
  useEffect(() => {
    if (!reconnected) return undefined;
    const id = setTimeout(() => setReconnected(false), RECONNECTED_MS);
    return () => clearTimeout(id);
  }, [reconnected]);
  const hz = listener.state?.frequencyHz;
  const mode = listener.state?.mode;

  // "Tap to start the sound" takes focus when it appears.
  useEffect(() => {
    if (playback.needsTap) tapRef.current?.focus();
  }, [playback.needsTap]);

  // When the tap card goes away after the tap, focus would fall to <body>:
  // hand it to Play/Pause (or the heading). Only on the true -> false change.
  useEffect(() => {
    const had = hadTap.current;
    hadTap.current = playback.needsTap;
    if (!had || playback.needsTap) return;
    // Only from <body>: focus the guest put anywhere else (the bar) stays.
    if (document.activeElement !== document.body) return;
    const target = viewRef.current?.querySelector('[data-listen-toggle]') ?? viewRef.current?.querySelector('h1');
    target?.focus();
  }, [playback.needsTap]);

  // What held focus is gone: the heading is the next stable target. Only from <body>.
  useLayoutEffect(() => {
    const last = lastFocus.current;
    if (!last || last.isConnected) return;
    lastFocus.current = null;
    if (hadTap.current && !playback.needsTap) return; // the tap card's own hand-off (below) picks Play/Pause
    if (document.activeElement === document.body || !document.activeElement) viewRef.current?.querySelector('h1')?.focus();
  });

  // The lock screen / notification title follows the frequency.
  useEffect(() => {
    if (hz) session?.setMediaTitle(`${label} · ${frequencyLabel(hz, mode)}`, t('listen.mediaArtist'));
  }, [session, label, hz, mode, t]);

  return (
    <div className={S.view} ref={viewRef} onFocus={trackFocus} onBlur={releaseFocus}>
      <h1 className={S.srOnly} tabIndex={-1} data-focus-target={playback.needsTap ? undefined : ''}>{t('listen.heading', { label })}</h1>
      {/* Always present, so the message is announced when it appears. */}
      <div role="status" className={reconnecting ? undefined : S.srOnly}>
        {reconnecting && <Note tone="warning" id={RECONNECTING_ID}>{t('listen.reconnecting', { attempt: Math.max(1, attempt), max: MAX_ATTEMPTS })}</Note>}
        {!reconnecting && reconnected && t('listen.reconnected')}
      </div>
      <div className={S.columns}>
        <div className={S.column}>
          {playback.needsTap && (
            <section className={S.tap} aria-labelledby="remote-tap-title">
              <h2 id="remote-tap-title" className={S.tapTitle}>{t('listen.tapTitle')}</h2>
              <p className={S.tapText}>{t('listen.tapText')}</p>
              <Button
                ref={tapRef}
                data-focus-target=""
                variant="primary"
                icon={Play}
                fullWidth
                aria-disabled={reconnecting || undefined}
                aria-describedby={reconnecting ? RECONNECTING_ID : undefined}
                onClick={() => { if (!reconnecting) session?.play(); }}
              >{t('listen.play')}</Button>
            </section>
          )}
          {listener.radioLost && <Note tone="warning">{t('listen.radioLost')}</Note>}
          {listener.audioLost && <Note tone="warning">{t('listen.audioLost')}</Note>}
          <GuestDisplay state={listener.state} dimmed={reconnecting} />
          <ListenCard snapshot={snapshot} session={session} />
          {lease === 'off' && <Note tone="info">{t('listen.listenOnly')}</Note>}
          <p className={`${S.privacy} ${S.desktopOnly}`}>{privacy()}</p>
        </div>
        {lease !== 'off' && (
          <div className={S.column}>
            <ControlCard snapshot={snapshot} session={session} />
            {lease !== 'other' && <MemoryCard snapshot={snapshot} session={session} />}
          </div>
        )}
      </div>
      <div className={S.footer}>
        <Button variant="secondary" icon={Unplug} fullWidth onClick={() => session?.disconnect()}>{t('listen.disconnect')}</Button>
        <p className={S.privacy}>{privacy()}</p>
      </div>
    </div>
  );
}
