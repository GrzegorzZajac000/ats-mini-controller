'use client';

import { useEffect, useRef } from 'react';

/**
 * Drives an always-mounted native <dialog> from React state. Staying mounted
 * is what lets it animate out (the overlay-motion mixin needs the element to
 * lose [open], not disappear), and it means every close runs the browser's
 * own close steps, which return focus to the opener (WCAG 2.4.3), for the X,
 * Escape, the backdrop and a programmatic close alike.
 *
 * - open → showModal(): focus trap, inert page, Escape; initial focus goes to
 *   `initialFocusRef`, else the first [autofocus], else the browser's pick.
 * - Escape / form[method=dialog] / close() → 'close' event → onClose(), so
 *   state never disagrees with the element.
 * - Unmounted while open: focus is put back on the opener by hand, because
 *   removing an open dialog skips the close steps.
 * - `onBackdropPointerDown` + `onBackdropClick`: a click closes only when it
 *   both started and ended on the backdrop, so a text selection dragged out
 *   of the dialog does not close it.
 */
export default function useDialog(open, onClose, { initialFocusRef } = {}) {
  const dialogRef = useRef(null);
  const openerRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const openRef = useRef(open);
  const pressedOnBackdrop = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
    openRef.current = open;
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      openerRef.current = document.activeElement;
      dialog.showModal();
      initialFocusRef?.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, initialFocusRef]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const handleClose = () => {
      if (openRef.current) onCloseRef.current?.();
    };
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('close', handleClose);
      if (dialog.open && !dialog.isConnected) {
        const opener = openerRef.current;
        if (opener instanceof HTMLElement && document.contains(opener)) opener.focus();
      }
    };
  }, []);

  const onBackdropPointerDown = event => {
    pressedOnBackdrop.current = event.target === dialogRef.current;
  };
  const onBackdropClick = event => {
    const onBackdrop = event.target === dialogRef.current && pressedOnBackdrop.current;
    pressedOnBackdrop.current = false;
    if (onBackdrop) onCloseRef.current?.();
  };

  return { dialogRef, onBackdropPointerDown, onBackdropClick };
}
