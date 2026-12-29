'use client';

import { useEffect } from 'react';

/**
 * While `active`, make everything outside `ref` inert: every sibling of the
 * element and of each of its ancestors up to <body>. This is what a modal
 * <dialog> gets from the browser; it is needed when the modal surface cannot
 * be a <dialog> (a side panel that is a non-modal complementary region on
 * desktop and a modal sheet on mobile, and must stay the same element so its
 * contents, e.g. a running audio recording, survive the switch).
 * Restores exactly the elements it changed. An element marked
 * `data-inert-exempt` is left alone: the sheet's own scrim, which has to take
 * the click that closes the sheet (an inert scrim swallowed it).
 */
export default function useInertOthers(ref, active) {
  useEffect(() => {
    const node = ref.current;
    if (!active || !node) return undefined;
    const changed = [];
    for (let el = node; el && el !== document.body; el = el.parentElement) {
      const parent = el.parentElement;
      if (!parent) break;
      for (const sibling of parent.children) {
        if (sibling === el || sibling.hasAttribute('inert') || sibling.hasAttribute('data-inert-exempt') || sibling.tagName === 'SCRIPT') continue;
        sibling.setAttribute('inert', '');
        changed.push(sibling);
      }
    }
    return () => {
      for (const el of changed) el.removeAttribute('inert');
    };
  }, [ref, active]);
}
