'use client';

// App code (not a port).
import { SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useStoreWhileShown } from '../surfaceShown';
import { requestSettingsOnArrival } from '../pendingSettings';
import { getOverload, getOverloadPoll, isOverloadNews, subscribeOverload, useOverload } from '../useOverload';
import { dropSheetMark } from './DockBar';
import S from './SdrDock.module.scss';

const notOverloaded = () => false;

const openSourceOnArrival = () => {
  dropSheetMark();
  requestSettingsOnArrival('source');
};

/**
 * The ADC overload in the dock's panel (the strip's badge,
 * OverloadBadge, is its twin on the receiver page). While the stick
 * streams and the input is overloaded: a warning block that says it in a
 * word with an icon (never colour alone, 1.4.1), what to do, and a link to
 * the receiver settings at Source (the link goes to `/` and
 * leaves a one-shot request the workspace takes on arrival, so the rail on
 * desktop, the overlay on tablets and the sheet on phones open at Source). Inline, not a popover: the panel has the
 * room, and there is no hover content to dismiss (1.4.13).
 *
 * Reads the verdict only while the panel is shown (folded, the overlay or
 * the sheet closed, it listens to nothing), and renders on a change of
 * verdict only. Not a live region: DockOverloadNews says it once.
 */
export default function DockOverload({ host, live }) {
  const t = useTranslations('SdrStatus');
  const td = useTranslations('SdrDock');
  const overloaded = useStoreWhileShown(subscribeOverload, getOverload, notOverloaded);
  if (!live || !overloaded) return null;
  const Link = host.Link;
  return (
    <div className={S.overload} data-testid="sdr-dock-overload">
      <p className={S.overloadTitle}>
        <TriangleAlert className={S.overloadIcon} aria-hidden="true" />
        <span>{t('overload.label')}</span>
      </p>
      <p className={S.overloadText}>{t('overload.tip')}</p>
      <Link href="/" className={S.overloadLink} onClick={openSourceOnArrival}>
        <SlidersHorizontal className={S.overloadLinkIcon} aria-hidden="true" />
        {td('overload.settings')}
      </Link>
    </div>
  );
}

/** True while the stick streams and the input is overloaded (renders on transitions only). */
export function useDockOverload(live) {
  const overloaded = useOverload();
  return live && overloaded;
}

/**
 * The one polite announcement of an overload in the dock: when it starts,
 * never while it lasts or when it ends. An overload already found when the
 * dock mounts (the strip on the receiver page said it, or a remount) is not
 * news. Always mounted with the dock, whatever its shape.
 */
export function DockOverloadNews({ live }) {
  const t = useTranslations('SdrStatus');
  const shown = useDockOverload(live);
  const [mountPoll] = useState(getOverloadPoll);
  const [seen, setSeen] = useState(shown);
  const [message, setMessage] = useState('');
  // Adjusted during render on a transition (the OverloadBadge rule).
  if (seen !== shown) {
    setSeen(shown);
    setMessage(shown && isOverloadNews(mountPoll) ? t('overload.announce') : '');
  }
  return <VisuallyHidden aria-live="polite" data-sdr-dock-overload-news="">{message}</VisuallyHidden>;
}
