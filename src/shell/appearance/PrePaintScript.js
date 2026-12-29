'use client';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { APPEARANCE_SCRIPT, runPrePaint } from './appearanceScript';

const subscribe = () => () => {};

// First child of <body>. In the server HTML the inline script sets <html>'s
// data-theme, data-platform and data-sponsor-card before
// anything paints (<html> carries suppressHydrationWarning for them).
//
// A client-side mount is different: switching the language remounts the
// [locale] layout, and React (1) never runs a <script> it creates itself
// (dev warns "Encountered a script tag…") and (2) drops every attribute of
// <html> when it takes the element over again, so a Light choice, the ⌘K/
// Ctrl K platform and a hidden sponsor card were lost until a reload. So the
// <script> exists only while React hydrates the server HTML (the server
// snapshot), and a layout effect does the same work on every mount, before
// paint.
export default function PrePaintScript() {
  const fromServer = useSyncExternalStore(subscribe, () => false, () => true);
  useLayoutEffect(() => {
    runPrePaint();
  }, []);
  return fromServer ? <script dangerouslySetInnerHTML={{ __html: APPEARANCE_SCRIPT }} /> : null;
}
