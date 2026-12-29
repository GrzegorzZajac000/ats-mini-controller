'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

/**
 * State and wiring for the WAI-ARIA disclosure pattern (show/hide a region
 * with a button): mega menus, the device switcher, accordion sections. Not a
 * menu: no role="menu", no arrow-key capture, links inside stay links.
 *
 * - `dismissOnOutside` (popover behaviour): Escape closes and puts focus back
 *   on the trigger, and a pointer press or focus move outside `rootRef`
 *   closes it. Off for in-flow accordions, which must NOT listen for Escape:
 *   an always-open accordion would swallow every Escape on the page,
 *   including the one a native <dialog> needs to close (a real bug the
 *   tablet drawer's open sections caused).
 */
export default function useDisclosure({ defaultOpen = false, dismissOnOutside = false } = {}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const triggerRef = useRef(null);
  const rootRef = useRef(null);

  const close = useCallback(({ restoreFocus = false } = {}) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);
  const toggle = useCallback(() => setOpen(v => !v), []);

  useEffect(() => {
    if (!open || !dismissOnOutside) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        close({ restoreFocus: true });
      }
    };
    const outside = target => rootRef.current && target instanceof Node && !rootRef.current.contains(target);
    const onPointerDown = event => { if (outside(event.target)) close(); };
    const onFocusIn = event => { if (outside(event.target)) close(); };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open, dismissOnOutside, close]);

  return {
    open,
    setOpen,
    toggle,
    close,
    rootRef,
    triggerProps: {
      ref: triggerRef,
      'aria-expanded': open,
      'aria-controls': panelId,
      onClick: toggle,
    },
    panelProps: {
      id: panelId,
      hidden: !open,
    },
  };
}
