'use client';

import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { useTranslations } from 'next-intl';
import useInertOthers from '@/hooks/useInertOthers';
import useMediaQuery, { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import IconButton from '@/ui/IconButton/IconButton';
import cx from '@/ui/cx';
import { panelDomId, useOpenPanel, usePanelActions } from '../PanelsContext';
import S from './SidePanel.module.scss';

/**
 * Frame for one side panel:
 * raised, 64 px header with icon, title, optional badge and
 * close, scrolling body.
 *
 * Desktop and tablet: a non-modal complementary region beside the page.
 * Mobile: a modal sheet (role=dialog, aria-modal, everything else inert,
 * scrim). Deliberately ONE element in both cases, and the body stays mounted
 * while closed (hidden): a remount would stop a running audio recording or
 * reset a half-edited logbook note when a phone rotates across the breakpoint.
 *
 * Focus moves into the panel when it opens and back to whatever opened it
 * when it closes; Escape closes it when focus is inside.
 */
export default function SidePanel({ id, title, icon: Icon, badge, className, children }) {
  const t = useTranslations('UI');
  const openPanel = useOpenPanel();
  const { close } = usePanelActions();
  const mobile = useMediaQuery(MOBILE_QUERY);
  const open = openPanel === id;
  const titleId = useId();
  const ref = useRef(null);
  const openerRef = useRef(null);

  useInertOthers(ref, open && mobile);

  useEffect(() => {
    if (!open) return undefined;
    const panel = ref.current;
    openerRef.current = document.activeElement;
    // After the panel is displayed (it was hidden), move focus onto it.
    const frame = requestAnimationFrame(() => panel?.focus({ preventScroll: true }));
    return () => {
      cancelAnimationFrame(frame);
      // Only if focus is still inside (or was lost with the panel): a close
      // caused by clicking elsewhere must not steal focus back.
      const active = document.activeElement;
      if (!active || active === document.body || panel?.contains(active)) {
        const opener = openerRef.current;
        if (opener instanceof HTMLElement && document.contains(opener)) opener.focus({ preventScroll: true });
      }
    };
  }, [open]);

  const onKeyDown = event => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.stopPropagation();
      close();
    }
  };

  return (
    <>
      {open && mobile && <div className={S.scrim} aria-hidden="true" onClick={close} data-motion="" data-inert-exempt="" />}
      <aside
        ref={ref}
        id={panelDomId(id)}
        role={mobile ? 'dialog' : 'complementary'}
        aria-modal={mobile && open ? true : undefined}
        aria-labelledby={titleId}
        tabIndex={-1}
        hidden={!open}
        className={cx(S.panel, mobile && S.sheet, className)}
        data-motion=""
        onKeyDown={onKeyDown}
      >
        <header className={S.header}>
          {Icon && <Icon className={S.icon} aria-hidden="true" />}
          <h2 id={titleId} className={S.title}>{title}</h2>
          {badge}
          <IconButton icon={X} label={t('close')} className={S.close} onClick={close} />
        </header>
        <div className={S.body}>{children}</div>
      </aside>
    </>
  );
}
