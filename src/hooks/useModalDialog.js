'use client';
import { useEffect, useRef } from 'react';

// Shared wiring for modals built on the native <dialog> element (the app's
// house pattern, see WelcomeModal). Callers keep their `if (!isOpen) return
// null` shape, so the <dialog> mounts only while open — the effect below runs
// on the isOpen flip and calls showModal(), which gives the focus trap,
// Escape-to-close and inert background for free.
//
// Focus return is NOT free here: because callers unmount the open <dialog> to
// close it, only the Escape path runs the native close algorithm that restores
// focus; button/backdrop/programmatic closes would strand focus on <body>, so
// the effect cleanup restores it to the trigger explicitly (WCAG 2.4.3).
//
// The native 'close' event (Escape, form method="dialog", dialog.close()) is
// forwarded to onClose so React state stays in sync with the element. The
// returned onBackdropClick closes on clicks that land on the dialog element
// itself (the dimmed area outside the modal box).
//
// `fallbackFocusRef` (optional): while a <dialog> is open, the browser's own
// modal focus trap silently ignores .focus() calls on anything outside it —
// a caller cannot pre-empt this by focusing an alternative element from its
// own onConfirm/onCancel handler (that runs before the dialog is actually
// removed). So when the trigger itself is no longer a valid focus target —
// e.g. the confirmed action disabled it, like a "Clear log" button once the
// list it clears is empty — fall back to this ref instead, checked here,
// after the dialog has really left the DOM.
export default function useModalDialog(isOpen, onClose, fallbackFocusRef) {
  const dialogRef = useRef(null);
  const triggerRef = useRef(null);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      // Remember what had focus so it can be restored on every close path.
      triggerRef.current = document.activeElement;
      dialog.showModal();
    }
    // Captured now (not read lazily from the ref inside the cleanup below):
    // the fallback is a plain, always-rendered control in the caller (e.g.
    // LogbookPanel's "My log" tab) that outlives the dialog's brief lifetime,
    // so its identity here and at close time are the same node either way.
    const fallback = fallbackFocusRef?.current;
    const handleClose = () => onCloseRef.current();
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('close', handleClose);
      // Escape / dialog.close() restore focus via the native "close the
      // dialog" algorithm, but closing by unmounting the still-open <dialog>
      // (X/Cancel/OK button, backdrop click, or a programmatic onClose) does
      // NOT — the DOM removing steps skip focus restoration. Only run this on
      // the real unmount (dialog leaving the DOM), not on StrictMode's dev
      // remount where the element stays connected, so the trigger regains
      // focus and the keyboard/AT user keeps their place (WCAG 2.4.3).
      if (!dialog.isConnected) {
        const trigger = triggerRef.current;
        if (trigger instanceof HTMLElement && document.contains(trigger) && !trigger.disabled) {
          trigger.focus();
        } else if (fallback instanceof HTMLElement && document.contains(fallback) && !fallback.disabled) {
          fallback.focus();
        }
      }
    };
    // fallbackFocusRef is a ref object handed in by the caller (stable
    // identity across renders, like dialogRef/triggerRef above) — including
    // it here doesn't cause extra runs, it just satisfies exhaustive-deps.
  }, [isOpen, fallbackFocusRef]);

  const onBackdropClick = e => {
    if (e.target === dialogRef.current) onCloseRef.current();
  };

  return { dialogRef, onBackdropClick };
}
