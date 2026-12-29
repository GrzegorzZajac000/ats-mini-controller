'use client';

// App code (not a port). The dismissal rules of a NON-modal overlay: the
// tablet's settings overlay and its side drawer, the same rules
// as the radio dock's tablet panel (SideDock in ActiveDock.js, copied here,
// not shared). Nothing else on the page goes inert and focus is never trapped
// (WCAG 2.1.2), so the overlay has to close whenever it would otherwise be
// left covering what the user moved on to (2.4.11):
//   Escape inside it        → closes; focus back on the opener
//   a press outside it      → closes; focus goes where the press put it, and
//                             when that is nowhere (<body>), to the opener
//                             once the press has settled (the next frame)
//   focus moving out of it  → closes; focus stays where it went (Tab past
//                             its end, a click on another control)
//   closed by anything else → (its own close button, Back, another overlay
//   while focus was inside     replacing it) focus that would be left in the
//                             hidden panel, or on <body>, goes to the opener;
//                             not focus inside a dialog still open within it
//                             (the dialog keeps the surface drawn, and its own
//                             close returns focus: the workspace rescues that)
// `openerRef.current` is the control that opened it; when that is gone,
// disabled or hidden, `fallback()` names the control of the task (the strip
// button). `exempt(target)`: elements whose PRESSES are not "outside" — the
// strip buttons that open and toggle this very overlay act themselves, and a
// press there closing it first would make their click reopen it (or, with
// the Back still on its way, undo it). The focus that press moves onto the
// very button pressed is not "leaving" either; any other move is, the
// keyboard's onto the strip included (Tab, Shift+Tab), and a key
// press ends the exemption. An Escape inside a dialog within the overlay
// belongs to that dialog, and one a control inside already handled (an
// inline field reverting its text calls preventDefault) is that control's.
// An Escape the overlay takes stops there (stopPropagation + preventDefault,
// as SideDock does): the page's own Escape listeners (the spectrum's armed
// placement, on the window) must not act on the same press. No popover lives
// in these surfaces; one added inside must take its Escape in React (prevent
// its default), since its document listener would never hear it.
// `onClose` is called once per opening: closing a view goes Back through the
// history, and a second Back before the first lands would leave the page.
//
// Returns the panel's `onKeyDown` and `onBlur`; while open, a capture
// `pointerdown` listener on the document, removed when it closes.

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]';

const usable = (element, panel) => element instanceof HTMLElement
  && element.isConnected
  && !panel?.contains(element)
  && !element.disabled
  && !element.closest('[hidden], [inert]');

export default function useNonModalOverlay({ open, panelRef, openerRef, onClose, fallback, exempt }) {
  // The latest props, for the handlers and listeners (they outlive a render).
  const live = useRef({ open, openerRef, onClose, fallback, exempt });
  // True from the moment this opening asked to close until the next opening.
  const closing = useRef(false);
  // The exempt control a pointer press is on (its focusable element), until
  // the next key press: the focus that press moves there is not a leaving.
  const pressed = useRef(null);
  const wasOpen = useRef(open);

  const focusOpener = useCallback(() => {
    const { openerRef: ref, fallback: back } = live.current;
    const panel = panelRef.current;
    const opener = usable(ref?.current, panel) ? ref.current : back?.();
    if (usable(opener, panel)) opener.focus({ preventScroll: true });
  }, [panelRef]);

  const close = useCallback(() => {
    if (!live.current.open || closing.current) return false;
    closing.current = true;
    live.current.onClose?.();
    return true;
  }, []);

  useLayoutEffect(() => {
    live.current = { open, openerRef, onClose, fallback, exempt };
    const was = wasOpen.current;
    wasOpen.current = open;
    if (open && !was) closing.current = false;
    if (!open && was) {
      // Closed some other way than Escape or a focus move: focus must not
      // stay in the hidden panel (or fall to <body>).
      const active = document.activeElement;
      const panel = panelRef.current;
      const stranded = panel?.contains(active) && active.closest('[hidden]') && !active.closest('dialog[open]');
      if (!active || active === document.body || stranded) focusOpener();
    }
  });

  useEffect(() => {
    if (!open) return undefined;
    let frame = 0;
    const onPointerDown = event => {
      const target = event.target;
      const panel = panelRef.current;
      if (!(target instanceof Node) || panel?.contains(target)) return;
      if (target instanceof Element && live.current.exempt?.(target)) {
        // Only an exempt control itself: a press in the gap between the
        // strip's buttons focuses the closest focusable ancestor, which is
        // <main tabindex="-1"> outside the strip, and focus moving there has
        // left the overlay like any other.
        const control = target.closest(FOCUSABLE);
        pressed.current = control && live.current.exempt(control) ? control : null;
        return;
      }
      if (!close()) return;
      // The press moves focus on its own (a button, the spectrum); a press on
      // blank space leaves it on <body>, which is nowhere.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body) focusOpener();
      });
    };
    const onKey = () => {
      pressed.current = null;
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey, true);
      pressed.current = null;
      // The frame stays: it runs after the close that removed this listener.
    };
  }, [open, panelRef, close, focusOpener]);

  const onKeyDown = useCallback(event => {
    if (event.key !== 'Escape' || !live.current.open) return;
    const target = event.target instanceof Element ? event.target : null;
    const owner = target?.closest('dialog, [role="dialog"], [role="alertdialog"]');
    if (owner && owner !== panelRef.current && panelRef.current?.contains(owner)) return;
    if (event.defaultPrevented) return;
    event.stopPropagation();
    event.preventDefault();
    if (close()) focusOpener();
  }, [panelRef, close, focusOpener]);

  const onBlur = useCallback(event => {
    if (!live.current.open) return;
    const next = event.relatedTarget;
    // Nowhere (the window lost focus, a press on blank space: the press
    // handler decides) or still inside: not leaving.
    if (!(next instanceof Element) || panelRef.current?.contains(next)) return;
    // The focus a press on a strip button moves onto it (a touch focuses
    // only when the tap ends, so no time window): not a leaving.
    if (next === pressed.current) return;
    close();
  }, [panelRef, close]);

  return { onKeyDown, onBlur };
}
