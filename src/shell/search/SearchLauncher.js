'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';

// The palette's code and index load on the first ⌘K, not with the page.
const SearchPalette = dynamic(() => import('./SearchPalette'), { ssr: false });

const isPaletteKey = event => (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === 'k';

/**
 * Opens the search palette from the header's search button (EventBus
 * 'search:open') and from ⌘K / Ctrl+K anywhere, even in a text field. K on
 * its own stays the radio's backlight shortcut: useKeyboardShortcuts ignores
 * modified keys, and this handles only modified ones.
 */
export default function SearchLauncher() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    const show = () => { track('feature_use', { feature: 'search' }); setOpen(true); };
    const onKeyDown = event => {
      if (!isPaletteKey(event)) return;
      event.preventDefault();
      track('feature_use', { feature: 'search' });
      setOpen(true);
    };
    eventBus.on('search:open', show);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      eventBus.off('search:open', show);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return mounted ? <SearchPalette open={open} onClose={() => setOpen(false)} /> : null;
}
