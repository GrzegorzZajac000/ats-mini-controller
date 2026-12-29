'use client';

// App code (not a port).

import { TriangleAlert, SlidersHorizontal } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useLayoutEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import Button from '@/ui/Button/Button';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { getOverloadPoll, isOverloadNews, useOverload } from '../useOverload';
import S from './OverloadBadge.module.scss';

/**
 * The strip's ADC overload indicator (next to a
 * strong FM station 70 % of the samples clipped and nothing said so). While
 * the stick streams and useOverload() says the input is overloaded, a
 * warning-toned button "Overload" (a word and an icon, never colour alone,
 * 1.4.1; on a desktop strip from 1600 px "Overload · lower the gain") opens a small
 * non-modal panel: what is wrong and what to do, and "Gain settings…", which
 * opens the receiver settings at Source (`sdrOpenSettings { section:
 * 'source' }`: the rail on desktop, the overlay on tablets, the sheet on
 * phones). The panel opens on a press only (no hover content), stays until
 * Escape, a press outside or focus leaving (useDisclosure's popover rules),
 * and Escape puts focus back on the button.
 *
 * Announced once, politely (an aria-live region of its own, apart from the
 * strip's REC status), when the overload starts; nothing when it ends
 * or while it lasts (the verdict is a boolean: this renders on transitions
 * only, never on the 2 Hz polls between them). The status region is always
 * mounted, so its text change is heard; one found already overloaded at
 * mount (the language switch's remount) is not news and is not said.
 *
 * The badge going away with focus inside (the overload cleared, the stream
 * stopped) hands focus to `rescueFocus` (the strip's Radio tools or the
 * frequency field), never to <body>.
 */
/**
 * The badge and its panel, mounted only while the badge shows: the panel's
 * open state and its document listeners (Escape, the outside press) go with
 * it, so a loss with the panel open neither swallows the next Escape nor
 * reopens the panel when the stream comes back.
 */
function BadgeButton({ className, onFocusIn, onFocusOut }) {
  const t = useTranslations('SdrStatus');
  const { close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });
  const openSettings = () => {
    close();
    eventBus.emit('sdrOpenSettings', { section: 'source' });
  };
  return (
    <div
      ref={rootRef}
      className={cx(S.root, className)}
      data-testid="sdr-overload"
      onFocus={onFocusIn}
      onBlur={onFocusOut}
    >
      <button type="button" className={S.badge} {...triggerProps}>
        <TriangleAlert className={S.icon} aria-hidden="true" />
        {/* The word: on a narrow tablet strip with REC or a stream problem
            it is read, not shown (SdrStatusBar.module.scss), the icon and
            the warning outline stay. */}
        <span data-overload-word="">{t('overload.label')}</span>
        <span className={S.hint} data-overload-hint="">{` · ${t('overload.hint')}`}</span>
      </button>
      <div {...panelProps} className={S.panel} data-motion="">
        <p className={S.text}>{t('overload.tip')}</p>
        <Button variant="secondary" size="sm" icon={SlidersHorizontal} onClick={openSettings}>
          {t('overload.settings')}
        </Button>
      </div>
    </div>
  );
}

export default function OverloadBadge({ live, rescueFocus, className }) {
  const t = useTranslations('SdrStatus');
  const overloaded = useOverload();
  const shown = live && overloaded;

  // The announcement, adjusted during render on a transition (no tick is
  // missed between a render and an effect, as in RecAnnouncer).
  const [mountPoll] = useState(getOverloadPoll);
  const [seen, setSeen] = useState(shown);
  const [message, setMessage] = useState('');
  if (seen !== shown) {
    setSeen(shown);
    setMessage(shown && isOverloadNews(mountPoll) ? t('overload.announce') : '');
  }

  // Focus inside the badge when it goes: handed on only if it fell to
  // nothing (a focus that already lives elsewhere is left alone).
  const focusInside = useRef(false);
  useLayoutEffect(() => {
    if (shown || !focusInside.current) return;
    focusInside.current = false;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    rescueFocus?.();
  }, [shown, rescueFocus]);
  const onFocusIn = () => { focusInside.current = true; };
  const onFocusOut = event => {
    // Focus moving to a known place outside is the user's. One with no
    // target while the window keeps focus and the badge stays went nowhere
    // on purpose (a press on plain text): forgotten too. Switching apps (the
    // window loses focus) keeps it, as BandPlanList's toggle does.
    if (event.relatedTarget) {
      if (!event.currentTarget.contains(event.relatedTarget)) focusInside.current = false;
    } else if (document.hasFocus() && event.currentTarget.isConnected) {
      focusInside.current = false;
    }
  };

  return (
    <>
      {shown && <BadgeButton className={className} onFocusIn={onFocusIn} onFocusOut={onFocusOut} />}
      <VisuallyHidden aria-live="polite" data-overload-announcer="">{message}</VisuallyHidden>
    </>
  );
}
