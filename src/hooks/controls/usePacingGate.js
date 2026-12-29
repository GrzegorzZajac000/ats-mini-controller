'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import { PACED_MAX_PENDING } from '@/services/transports/writePacer';
import { t as translate } from '@/i18n/t';

// The effective write gap lives on ConnectionService (profile gap OR the
// floor imposed while the firmware is unidentified) and changes through one
// event. Module-level so the subscribe/snapshot identities are stable.
function subscribeCommandGap(onChange) {
  eventBus.on('commandGapChanged', onChange);
  return () => eventBus.off('commandGapChanged', onChange);
}
function getCommandGapSnapshot() {
  return serialService.commandGapMs || 0;
}
function getCommandGapServerSnapshot() {
  return 0;
}

/**
 * ── Write gate (paced firmwares) ────────────────────────────────────
 * Berndt runs one command per ~5 s window; the transport's pacer spaces
 * the writes and reports each wait on `commandPacing`. Without a visible
 * countdown a 5 s dead UI is indistinguishable from a broken app.
 * The EFFECTIVE gap, not the profile's own: while the firmware is still
 * unidentified the transport imposes a floor no profile declares (see
 * ConnectionService._syncPacingFloor), and reading only
 * `profile.commandGapMs` there reported "not paced" while every write
 * waited — the invisible-wait the countdown exists to prevent.
 * useSyncExternalStore, not an effect: the snapshot is read on every render
 * so a mount landing after the last change still starts correct, and there
 * is no setState-in-effect cascade (the same reason HelpFab uses it for the
 * shortcut kill switch).
 *
 * `regionId` is the id of the element that shows `pacingMessage` (a
 * role="timer", never a live region); every command button points its
 * aria-describedby at it through `gateProps`. `pacingAnnouncement` is for a
 * separate polite region and carries only the gate's state changes.
 */
export default function usePacingGate(regionId) {
  const t = useTranslations('ControlButtons');
  const gapMs = useSyncExternalStore(subscribeCommandGap, getCommandGapSnapshot, getCommandGapServerSnapshot);
  const paced = gapMs > 0;
  const gapSeconds = Math.round(gapMs / 1000);
  const [pacingSeconds, setPacingSeconds] = useState(0);
  const [pacingPending, setPacingPending] = useState(0);
  const [pacingRefused, setPacingRefused] = useState(false);
  // What the screen reader hears, which is NOT what the countdown shows.
  // Written with the imperative translator (as the toasts already are), not
  // the hook's `t`: `t` in the effect's dep array would resubscribe the
  // listener whenever its identity changed, and a resubscribe throws away the
  // effect's own `deadline`/`timer`.
  // The countdown's text changes once a second; a polite region re-announces
  // on every change, so speaking it would mean five utterances per command
  // and twenty across a full queue. SC 4.1.3 is about state changes, so this
  // carries exactly two: the gate closed, and the gate opened again.
  const [pacingAnnouncement, setPacingAnnouncement] = useState('');

  useEffect(() => {
    if (!paced) return undefined;
    let deadline = 0;
    let timer = null;
    const tick = () => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (left > 0) {
        setPacingSeconds(left);
        return;
      }
      clearInterval(timer);
      timer = null;
      setPacingSeconds(0);
      setPacingAnnouncement(translate('ControlButtons.paced.ready'));
    };
    const handlePacing = (info = {}) => {
      setPacingPending(info.pending ?? 0);
      if (info.refused) {
        setPacingRefused(true);
        setPacingAnnouncement(translate('ControlButtons.paced.queueFull'));
        return;
      }
      setPacingRefused(false);
      const waitMs = info.waitMs || 0;
      // Only ever extend: the transport also emits `waitMs: 0` once a write
      // completes, and that must not cut short the countdown of the next
      // write already waiting behind it.
      if (waitMs <= 0 || Date.now() + waitMs <= deadline) return;
      // Announced only on the idle -> waiting transition. A second command
      // queued behind the first extends the deadline without a new
      // utterance: the state ("waiting") has not changed, only the number.
      if (!timer) setPacingAnnouncement(translate('ControlButtons.paced.waiting', { seconds: Math.ceil(waitMs / 1000) }));
      deadline = Date.now() + waitMs;
      tick();
      if (!timer) timer = setInterval(tick, 250);
    };
    eventBus.on('commandPacing', handlePacing);
    return () => {
      eventBus.off('commandPacing', handlePacing);
      clearInterval(timer);
    };
  }, [paced]);

  // The pacer refuses a third waiting write rather than growing a backlog
  // nobody can cancel. The controls stay focusable and keep their reason —
  // `disabled` would drop them out of the tab order mid-interaction and say
  // nothing about why.
  const gateFull = paced && pacingPending >= PACED_MAX_PENDING;

  const pacingMessage = pacingRefused
    ? t('paced.queueFull')
    : pacingSeconds > 0
      ? t('paced.countdown', { seconds: pacingSeconds })
      : '';

  // Shared props for every command button. A closed gate is never expressed
  // as `disabled` — the write is queued, not lost — only as a description
  // pointing at the countdown, plus aria-disabled once the queue is full.
  const gateProps = paced
    ? { 'aria-describedby': regionId, ...(gateFull ? { 'aria-disabled': true } : {}) }
    : null;

  return { paced, gapSeconds, pacingSeconds, pacingMessage, pacingAnnouncement, gateFull, gateProps };
}
