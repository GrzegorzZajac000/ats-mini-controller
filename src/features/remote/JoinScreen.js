'use client';

import { CircleCheck, CircleDot, Eye, Radio, RefreshCw } from 'lucide-react';
import { useId, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { validatePassword } from '@/bridge/password';
import { MAX_ATTEMPTS } from '@/bridge/guest/guestState';
import Button from '@/ui/Button/Button';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import Field from '@/ui/Field/Field';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import { secondsLeft } from './guestFormat';
import useSecondClock from './useSecondClock';
import S from './JoinScreen.module.scss';

const STEPS = ['server', 'password', 'radio'];
const ICONS = { done: CircleCheck, busy: RefreshCw, todo: CircleDot };

/**
 * The password form and, once Connect is pressed, the connecting steps in
 * its place.
 * The password field takes focus after a
 * wrong password (announced once, politely); the steps take it while connecting (GuestPage).
 */
export default function JoinScreen({ snapshot, session, password, onPassword }) {
  const t = useTranslations('RemoteGuest');
  const locale = useLocale();
  const ids = useId();
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState(null);
  const { phase, step, error, attempt, retryAt, busySince } = snapshot;
  const waitUntil = error?.kind === 'password' ? error.retryAt : null;
  const now = useSecondClock(waitUntil !== null);
  const left = waitUntil !== null && now ? secondsLeft(waitUntil, now) : 0;
  // The clock is rounded UP, so the true time may be up to 1 s below `now`:
  // the wait ends only once `now` is a full second past the deadline, never early.
  const waiting = waitUntil !== null && now > 0 && now < waitUntil + 1000;

  const retrying = retryAt !== null && step === null && attempt > 0;
  const busy = busySince !== null && (step === null || step === 'server');
  let progressLine = '';
  if (retrying) progressLine = t('steps.retry', { attempt: Math.min(attempt + 1, MAX_ATTEMPTS), max: MAX_ATTEMPTS });
  else if (busy) progressLine = t('join.busyWait');

  const submit = event => {
    event.preventDefault();
    if (!session || waiting || (waitUntil !== null && Date.now() < waitUntil)) return;
    // A pre-check for a clear message; the host decides.
    if (!password) { setProblem('empty'); return; }
    const check = validatePassword(password);
    if (!check.ok) { setProblem(check.reason === 'tooShort' ? 'tooShort' : 'notShared'); return; }
    setProblem(null);
    // Synchronous: connect() starts audio inside this gesture (iOS, Android keep-alive).
    session.connect(password);
  };

  let fieldError = problem ? t(`join.${problem}`) : null;
  if (!fieldError && error?.kind === 'password') fieldError = error.seconds ? t('join.wrongWait', { seconds: error.seconds }) : t('join.wrong');
  // When the wait is over the field says so, and the polite status below announces it.
  if (error?.kind === 'password' && error.seconds && waitUntil !== null && now && !waiting && !problem) fieldError = t('join.canRetry');
  // The server's answer is shown in the field (static) and announced ONCE by a
  // polite status: not an alert, because focus moves into the field it describes.
  const serverMessage = !problem && error?.kind === 'password' ? fieldError : null;

  return (
    <section className={S.screen} aria-labelledby={`${ids}-title`}>
      <div className={S.intro}>
        <span className={S.badge} aria-hidden="true"><Radio className={S.badgeIcon} /></span>
        <h1 id={`${ids}-title`} className={S.title}>{t('join.title')}</h1>
        <p className={S.text}>{t('join.intro')}</p>
      </div>

      {phase === 'connecting' ? (
        <>
          <div className={S.steps} tabIndex={-1} data-focus-target="" role="group" aria-labelledby={`${ids}-steps`}>
            <h2 id={`${ids}-steps`} className={S.srOnly}>{t('steps.label')}</h2>
            <ol className={S.stepList} aria-live="polite">
              {STEPS.map((name, i) => {
                const at = STEPS.indexOf(step);
                const state = step === null ? 'todo' : i < at ? 'done' : i === at ? 'busy' : 'todo';
                const Icon = ICONS[state];
                return (
                  <li key={name} className={S[state]} aria-atomic="true">
                    <Icon className={S.stepIcon} aria-hidden="true" />
                    <span>{t(`steps.${name}`)}<span className={S.srOnly}>{` — ${t(`steps.${state}`)}`}</span></span>
                  </li>
                );
              })}
            </ol>
            <p className={S.retry} aria-live="polite">{progressLine}</p>
          </div>
          <Button variant="secondary" fullWidth onClick={() => session?.cancel()}>{t('steps.cancel')}</Button>
        </>
      ) : (
        <form className={S.form} onSubmit={submit} noValidate>
          <Field label={t('join.password')} error={fieldError} errorLive={Boolean(problem)}>
            {props => (
              <Input
                {...props}
                data-focus-target=""
                type={shown ? 'text' : 'password'}
                value={password}
                placeholder={t('join.placeholder')}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={!session}
                onChange={event => { onPassword(event.target.value); setProblem(null); }}
                end={<IconButton icon={Eye} size="sm" label={t('join.show')} pressed={shown} onClick={() => setShown(v => !v)} />}
              />
            )}
          </Field>
          <p role="status" className={S.srOnly}>{serverMessage}</p>
          <Button type="submit" variant="primary" icon={Radio} fullWidth disabled={!session || waiting}>
            {waiting ? t('join.tryAgainIn', { seconds: Math.max(1, left) }) : t('join.connect')}
          </Button>
        </form>
      )}

      <p className={S.fine}>{t('join.fine')}</p>
      {/* A bare route has no footer: the page names what connecting reveals and links the policy itself (new tab). */}
      <p className={S.fine}>{t.rich('join.privacy', { link: chunks => <ExternalLink href={`/${locale}/privacy-policy`}>{chunks}</ExternalLink> })}</p>
    </section>
  );
}
