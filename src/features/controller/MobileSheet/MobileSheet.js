'use client';

import { X } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import useInertOthers from '@/hooks/useInertOthers';
import useMediaQuery, { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import IconButton from '@/ui/IconButton/IconButton';
import cx from '@/ui/cx';
import useView from '../useView';
import { closeView } from '../viewStore';
import S from './MobileSheet.module.scss';

const InSheet = createContext(false);

/** True inside a phone sheet: a panel drops the card chrome and title the sheet already has. */
export function useInMobileSheet() {
  return useContext(InSheet);
}

/**
 * Phones: Tune, Memory and Stations as bottom sheets over the Radio view,
 * opened from the BottomBar (viewStore). A modal dialog named by its title,
 * with a close button, Escape, a scrim and the rest of the page inert
 * (useInertOthers, as SidePanel), focus into the sheet on open and back to
 * the opener on close (WCAG 2.4.3). Tablet and desktop: no element of its own
 * in the layout (display: contents), the children where they always were.
 *
 * Deliberately the same element at every width and open or closed, so the
 * children never remount: a typed frequency, a memory search or the chosen
 * station source survive closing the sheet and rotating the phone.
 */
export default function MobileSheet({ views, title, connected, className, children }) {
  const t = useTranslations('UI');
  const phone = useMediaQuery(MOBILE_QUERY);
  // Becoming a phone's sheet (a rotation, a resize from 640 px up): the
  // element was `display: contents`, and the sheet's closed state animates
  // `display` (allow-discrete), which holds the old value until the closing
  // transition ends. For those 200 ms the children showed in the page and a
  // sheet opened meanwhile, still `display: contents`, could not take focus.
  // The first frame of the phone's box has no transitions.
  const [entering, setEntering] = useState(false);
  const [wasPhone, setWasPhone] = useState(phone);
  if (phone !== wasPhone) {
    setWasPhone(phone);
    setEntering(phone);
  }
  useEffect(() => {
    if (!entering) return undefined;
    const frame = requestAnimationFrame(() => setEntering(false));
    return () => cancelAnimationFrame(frame);
  }, [entering]);
  const view = useView();
  const open = phone && connected && views.includes(view);
  const titleId = useId();
  const ref = useRef(null);
  const openerRef = useRef(null);

  useInertOthers(ref, open);

  useEffect(() => {
    if (!open) return undefined;
    const sheet = ref.current;
    openerRef.current = document.activeElement;
    const frame = requestAnimationFrame(() => sheet?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(frame);
      const active = document.activeElement;
      if (!active || active === document.body || sheet?.contains(active)) {
        const opener = openerRef.current;
        if (opener instanceof HTMLElement && document.contains(opener)) opener.focus({ preventScroll: true });
      }
    };
  }, [open]);

  // Escape closes the sheet. A native listener on the sheet itself: it runs
  // before React's, so a field that stops its keys from reaching the page's
  // shortcuts (the frequency input) does not swallow it. An Escape inside a
  // dialog within the sheet (Edit slot, Delete) belongs to that dialog, and
  // one an open menu or popover takes (it prevents the default, on the
  // document) is theirs: the sheet decides once the event has gone round.
  useEffect(() => {
    const sheet = ref.current;
    if (!open || !sheet) return undefined;
    const onKeyDown = event => {
      if (event.key !== 'Escape') return;
      const owner = event.target instanceof Element ? event.target.closest('dialog, [role="dialog"]') : null;
      if (owner && owner !== sheet) return;
      setTimeout(() => {
        if (!event.defaultPrevented) closeView();
      }, 0);
    };
    sheet.addEventListener('keydown', onKeyDown);
    return () => sheet.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <>
      {open && <div className={S.scrim} aria-hidden="true" onClick={closeView} data-motion="" data-inert-exempt="" />}
      <div
        ref={ref}
        className={cx(phone ? S.sheet : S.inline, className)}
        role={phone ? 'dialog' : undefined}
        aria-modal={open || undefined}
        aria-labelledby={phone ? titleId : undefined}
        tabIndex={phone ? -1 : undefined}
        hidden={phone && !open}
        data-motion={phone ? '' : undefined}
        style={entering ? { transition: 'none' } : undefined}
      >
        {phone && (
          <header className={S.header}>
            <h2 id={titleId} className={S.title}>{title}</h2>
            <IconButton icon={X} label={t('close')} variant="secondary" size="lg" className={S.close} onClick={closeView} />
          </header>
        )}
        <div className={phone ? S.body : S.inline}>
          <InSheet.Provider value={phone}>{children}</InSheet.Provider>
        </div>
      </div>
    </>
  );
}
