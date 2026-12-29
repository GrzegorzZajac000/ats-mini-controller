'use client';

import { RadioTower } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import useDemo from '@/demo/useDemo';
import { isBroadcastFm, nextGate } from '@/functions/heardShare';
import Button from '@/ui/Button/Button';
// Not a module of its own: one more on the first load re-split the shared CSS
// (+5.5 KB gzip on /en, measured 2026-12-27).
import S from '../RadioDisplayCard/RadioDisplayCard.module.scss';

/**
 * "Share in recently heard": one press publishes this reception
 * (HeardShareHost). Not shown in the FM broadcast band. The button stays in
 * place whatever the signal does; too weak a signal makes it aria-disabled
 * with the reason beside it, so nothing jumps and focus is never lost.
 *
 * `found` (Seek): `{ status, utc }` of the station just found, live at once.
 * `sparse`: the radio sends no steady stream of frames to wait for.
 */
export default function HeardShareButton({ status, found = null, sparse = false }) {
  if (!status || isBroadcastFm(status.frequencyHz)) return null;
  return <ShareControl found={found} sparse={sparse} />;
}

function ShareControl({ found, sparse }) {
  const t = useTranslations('Controller');
  const hintId = useId();
  const demo = useDemo();
  // Null until the first frame.
  const [gate, setGate] = useState(() => (found ? nextGate(null, found.status, found.utc, { immediate: true }) : null));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onFrame = frame => {
      const now = Date.now();
      setGate(current => nextGate(current, frame, now, { immediate: sparse }));
    };
    eventBus.on('serialLog', onFrame);
    eventBus.on('heard:busy', setBusy);
    return () => {
      eventBus.off('serialLog', onFrame);
      eventBus.off('heard:busy', setBusy);
    };
  }, [sparse]);

  const live = gate?.on === true;
  const press = () => {
    // The demo's press is answered by the host with the reason.
    if (demo) eventBus.emit('heard:share', { demo: true });
    else if (live) eventBus.emit('heard:share', gate.sample);
  };
  // Good so far, not held long enough yet: not "too weak".
  const waiting = !live && gate?.since != null;
  const hint = demo ? t('status.demoUnavailable') : t(`heard.${live ? 'hint' : (waiting ? 'waiting' : 'weak')}`);

  return (
    <div className={S.share} data-track="heard-share">
      <Button
        icon={RadioTower}
        className={S.shareButton}
        loading={busy}
        aria-disabled={busy || demo || !live || undefined}
        aria-describedby={hintId}
        onClick={busy ? undefined : press}
      >
        <span>{t('heard.share')}</span>
      </Button>
      {/* Follows the signal, so never a live region. */}
      <p id={hintId} className={S.shareHint}>{hint}</p>
    </div>
  );
}
