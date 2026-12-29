'use client';

import { useState, useSyncExternalStore } from 'react';
import { DEFAULT_VIEW, readView, subscribeView } from './viewStore';

/** Which phone sheet is open ('radio' = none); see viewStore. */
export default function useView() {
  return useSyncExternalStore(subscribeView, readView, () => DEFAULT_VIEW);
}

/**
 * The open one of `views`, or while none of them is open (the sheet closed,
 * e.g. by a tune, or another sheet open) the one shown last. A closed sheet
 * keeps its content as it was, so the Stations panel stays mounted with its
 * source and filters, and its title stays put while it slides out.
 * @param {readonly string[]} views
 * @param {string} fallback before any of them has been open
 */
export function useLastSheet(views, fallback) {
  const view = useView();
  const open = views.includes(view);
  const [last, setLast] = useState(open ? view : fallback);
  if (open && view !== last) setLast(view);
  return open ? view : last;
}
