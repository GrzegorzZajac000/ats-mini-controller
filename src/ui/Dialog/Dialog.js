'use client';

import { X } from 'lucide-react';
import { useId, useRef } from 'react';
import { useTranslations } from 'next-intl';
import cx from '../cx';
import IconButton from '../IconButton/IconButton';
import useDialog from './useDialog';
import S from './Dialog.module.scss';

/**
 * Modal surface on a native <dialog>, always mounted (see useDialog).
 * bg/raised, radius xl, 64 px header with a close
 * button, scrolling body, optional footer; elevation 4.
 *
 * `variant`: 'center' (dialogs), 'sheet' (mobile bottom sheet), 'drawer'
 * (tablet side drawer, from the end edge) — same semantics, different
 * placement and motion. `role="alertdialog"` for confirmations. `size`
 * applies to 'center': sm 440, md 640, lg 880, full. `titleIconTone`:
 * 'accent' (default), 'danger' (a destructive confirmation), 'warning'.
 * `headerExtra` sits after the title (a count or status badge) and stays
 * out of the dialog's accessible name. `focusTitle`: focus starts on the
 * title (tabindex -1) so a screen reader reads from the top, and Tab reaches
 * the close button next; for a dialog that opens with long text first.
 */
export default function Dialog({
  open,
  onClose,
  title,
  titleIcon: TitleIcon,
  titleIconTone = 'accent',
  headerExtra,
  description,
  children,
  footer,
  variant = 'center',
  size = 'md',
  role,
  initialFocusRef,
  focusTitle = false,
  hideTitle = false,
  closeLabel,
  className,
  bodyClassName,
}) {
  const t = useTranslations('UI');
  const titleId = useId();
  const descriptionId = useId();
  const titleRef = useRef(null);
  const { dialogRef, onBackdropPointerDown, onBackdropClick } = useDialog(open, onClose, {
    initialFocusRef: focusTitle ? titleRef : initialFocusRef,
  });
  // Sheets and drawers: H2 title, a 48 px
  // secondary close button, no header rule. No grabber on the sheet: it
  // cannot be dragged or resized, so a handle would promise what it lacks.
  const edge = variant === 'sheet' || variant === 'drawer';

  return (
    // The dialog element IS the backdrop hit area (its ::backdrop); every
    // visible pixel of the panel belongs to .panel, so a pointer down/up on
    // the dialog element itself is outside the panel.
    <dialog
      ref={dialogRef}
      role={role}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className={cx(S.dialog, S[variant], variant === 'center' && S[size], className)}
      data-motion=""
      onPointerDown={onBackdropPointerDown}
      onClick={onBackdropClick}
    >
      <div className={S.panel}>
        <header className={cx(S.header, edge && S.headerEdge, hideTitle && S.headerBare)}>
          {TitleIcon && <TitleIcon className={cx(S.titleIcon, S[`tone-${titleIconTone}`])} aria-hidden="true" />}
          <h2 ref={titleRef} id={titleId} tabIndex={focusTitle ? -1 : undefined} className={cx(S.title, hideTitle && S.hidden)}>{title}</h2>
          {headerExtra}
          <IconButton
            icon={X}
            label={closeLabel ?? t('close')}
            variant={edge ? 'secondary' : 'ghost'}
            size={edge ? 'lg' : 'md'}
            className={S.close}
            data-track="dialog-close"
            onClick={onClose}
          />
        </header>
        <div className={cx(S.body, bodyClassName)}>
          {description && <p id={descriptionId} className={S.description}>{description}</p>}
          {children}
        </div>
        {footer && <footer className={S.footer}>{footer}</footer>}
      </div>
    </dialog>
  );
}

/** Mobile bottom sheet: a Dialog placed at the bottom. */
export function Sheet(props) {
  return <Dialog {...props} variant="sheet" />;
}

/** Tablet navigation drawer: a Dialog sliding in from the end edge. */
export function Drawer(props) {
  return <Dialog {...props} variant="drawer" />;
}
