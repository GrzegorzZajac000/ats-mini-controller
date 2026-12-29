'use client';

import { useSyncExternalStore } from 'react';
import S from './ConsentSlot.module.scss';

// Where the cookie banner sits in the DOM. Tab order is DOM order, and the
// binding rule is "the banner right after the skip link",
// but the skip link lives inside AppHeader / GuestBar, deep in the page. Each
// of them renders <ConsentSlot /> straight after its skip link(s) and
// ConsentRoot portals the banner into it. Without a slot (no header on the
// route, or a viewport too short to float the banner) the banner renders
// where ConsentRoot is.
let slot = null;
const listeners = new Set();

function register(node) {
  slot = node;
  listeners.forEach(listener => listener());
  return () => {
    if (slot === node) {
      slot = null;
      listeners.forEach(listener => listener());
    }
  };
}

const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useConsentSlot = () => useSyncExternalStore(subscribe, () => slot, () => null);

/** Empty and without a box of its own (display: contents): a banner portalled in is `position: fixed`. */
export default function ConsentSlot() {
  return <div ref={register} className={S.slot} />;
}
