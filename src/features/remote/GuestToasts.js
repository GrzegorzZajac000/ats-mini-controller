'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import useToast from '@/hooks/useToast';
import Toast from '@/ui/Toast/Toast';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { frequencyLabel, slotLabel, valueText } from './guestFormat';
import S from './GuestToasts.module.scss';

const FIELD_LABELS = { bandName: 'band', mode: 'mode', stepIdx: 'step', bandwidthIdx: 'bandwidth', agcIdx: 'agc' };
const ZERO_WIDTH = '\u200b';
const WARNINGS = new Set(['radioLost', 'audioLost']);

/** The text and tone of one announcement from the session, or null. */
export function describeAnnouncement(t, a) {
  switch (a?.key) {
    case 'tuned': return [t('announce.tuned', { frequency: frequencyLabel(a.hz, a.mode) }), 'success'];
    case 'recalled': return [t('announce.recalled', { slot: slotLabel(a.slotNumber), frequency: frequencyLabel(a.hz, a.mode) }), 'success'];
    case 'changed':
      if (a.field === 'frequencyHz') return [t('announce.changed', { label: t('control.frequency'), value: frequencyLabel(a.value, a.mode) }), 'success'];
      return Object.hasOwn(FIELD_LABELS, a.field)
        ? [t('announce.changed', { label: t(`display.${FIELD_LABELS[a.field]}`), value: valueText(a.value) }), 'success']
        : null;
    case 'notice':
      return t.has(`announce.notice.${a.kind}`) ? [t(`announce.notice.${a.kind}`), WARNINGS.has(a.kind) ? 'warning' : 'info'] : null;
    default: return null;
  }
}

/**
 * The guest's notifications:
 * the outcome of the guest's own actions and the host's notices, never the
 * 2 Hz stream. All live regions are always in the page (WCAG 4.1.3);
 * useToast keeps each for at least 6 s and pauses on hover or focus. A
 * "changed" announcement (the guest's own stepper press) shows no toast, the
 * stepper shows the value; it goes to a visually hidden polite region only.
 */
export default function GuestToasts({ announcement }) {
  const t = useTranslations('RemoteGuest');
  const tToast = useTranslations('Toast');
  const { toasts, showToast, dismissToast, pauseToast, resumeToast } = useToast();
  const shown = useRef(null);
  const [spoken, setSpoken] = useState('');
  const [heard, setHeard] = useState(null);

  // The hidden status text is derived while rendering (React's "adjust state
  // when a prop changes"): the same text as the one spoken last gets a
  // zero-width space added (or dropped), so it is a change again and pressing
  // twice is announced twice, whatever came in between.
  if (announcement && announcement.seq !== heard) {
    setHeard(announcement.seq);
    const described = announcement.key === 'changed' ? describeAnnouncement(t, announcement) : null;
    if (described) setSpoken(described[0] === spoken ? described[0] + ZERO_WIDTH : described[0]);
  }

  useEffect(() => {
    if (!announcement || announcement.key === 'changed' || shown.current === announcement.seq) return;
    shown.current = announcement.seq;
    const described = describeAnnouncement(t, announcement);
    if (described) showToast(described[0], described[1], 6000);
  }, [announcement, showToast, t]);

  const render = item => {
    const leave = event => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || !event.currentTarget.contains(next)) resumeToast(item.id);
    };
    return (
      <Toast
        key={item.id}
        tone={item.type}
        message={item.message}
        className={S.toast}
        onMouseEnter={() => pauseToast(item.id)}
        onMouseLeave={leave}
        onFocus={() => pauseToast(item.id)}
        onBlur={leave}
        onDismiss={() => dismissToast(item.id)}
        dismissLabel={tToast('dismiss')}
      />
    );
  };

  return (
    <div className={S.stack}>
      <div role="status" className={S.region}>{toasts.filter(item => item.type !== 'warning').map(render)}</div>
      <div role="alert" className={S.region}>{toasts.filter(item => item.type === 'warning').map(render)}</div>
      <VisuallyHidden role="status" data-testid="guest-changes">{spoken}</VisuallyHidden>
    </div>
  );
}
