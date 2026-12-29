'use client';

import { Clock, Link2Off, RefreshCw, Square, Unplug, Users, WifiOff } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { HOST_WAIT_MS } from '@/bridge/guest/guestState';
import Button from '@/ui/Button/Button';
import { clockText } from './guestFormat';
import useSecondClock from './useSecondClock';
import S from './StateScreen.module.scss';

// screen → [icon, tone, action]; action: 'retry' (same password), 'cancel', or none.
const SCREENS = {
  invalid: [Link2Off, 'danger', null],
  waitingHost: [Clock, 'warning', 'cancel'],
  ended: [Square, 'muted', null],
  stopped: [Unplug, 'muted', null],
  kicked: [Unplug, 'warning', 'join'],
  full: [Users, 'warning', 'retry'],
  version: [RefreshCw, 'warning', 'retry'],
  failed: [WifiOff, 'danger', 'retry'],
  busy: [Users, 'warning', 'retry'],
  server: [WifiOff, 'danger', 'retry'],
};

/**
 * Every screen that is a message rather than a form or the radio ("Invalid link", "Host temporarily unavailable", "Session ended", "No free place",
 * "Different versions", "Could not connect", "Host stopped sharing", "Can't reach the sharing
 * server", "The host disconnected you"). The heading takes focus.
 */
export default function StateScreen({ snapshot, session }) {
  const t = useTranslations('RemoteGuest');
  const ids = useId();
  const name = snapshot.phase === 'error' ? snapshot.error.kind : snapshot.phase;
  const key = SCREENS[name] ? name : 'failed';
  const [Icon, tone, action] = SCREENS[key];
  const waiting = name === 'waitingHost';
  const now = useSecondClock(waiting);
  const remaining = waiting && now && snapshot.hostAwaySince !== null ? snapshot.hostAwaySince + HOST_WAIT_MS - now : null;

  return (
    <section className={S.screen} aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-text`}>
      <span className={S.badge} aria-hidden="true"><Icon className={`${S.icon} ${S[tone]}`} /></span>
      <h1 id={`${ids}-title`} className={S.title} tabIndex={-1} data-focus-target="">{t(`screen.${key}.title`)}</h1>
      <p id={`${ids}-text`} className={S.text}>{t(`screen.${key}.text`)}</p>
      {waiting && (
        <div className={S.step}>
          <RefreshCw className={S.stepIcon} aria-hidden="true" />
          <span className={S.stepLabel}>{t('screen.waitingStep')}</span>
          {remaining !== null && (
            <span className={S.meta}>
              <span aria-hidden="true">{clockText(remaining)}</span>
              <span className={S.srOnly}>{t('screen.timeLeft', { time: clockText(remaining) })}</span>
            </span>
          )}
        </div>
      )}
      {action === 'cancel' && <Button variant="secondary" fullWidth onClick={() => session?.cancel()}>{t('steps.cancel')}</Button>}
      {(action === 'retry' || action === 'join') && (
        <Button variant="primary" icon={RefreshCw} fullWidth onClick={() => session?.retry()}>
          {action === 'join' ? t('screen.joinAgain') : t('screen.tryAgain')}
        </Button>
      )}
    </section>
  );
}
