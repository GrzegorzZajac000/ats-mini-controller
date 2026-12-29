'use client';

// App code (not a port).
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import eventBus from '@/class/EventBus';
import ShortcutsDialog from '../SdrShortcuts/ShortcutsDialog';
import useSdrSearch from '../useSdrSearch';

/**
 * What the dock brings the site chrome on a content page: the
 * palette's "Tune to" with the SDR syntax, the bookmarks and scenes, "Open
 * the receiver" (through the shell's router, `host.useRouter()`) and the
 * SDR "Keyboard shortcuts" (useSdrSearch, scope 'dock'), and the answer to
 * that item: the SDR list, with a note that the keys work on the receiver
 * page. The keys themselves stay there: no SDR key handler runs on a
 * content page, where letter keys belong to the reader and their assistive
 * tech (2.1.4). Its own component, so the dock's frame does not re-render
 * with the palette's state.
 */
export default function DockSearch({ host }) {
  const router = host.useRouter();
  useSdrSearch({ scope: 'dock', push: href => router.push(href) });
  const t = useTranslations('SdrDock');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    eventBus.on('sdrOpenShortcuts', show);
    return () => eventBus.off('sdrOpenShortcuts', show);
  }, []);
  return <ShortcutsDialog open={open} onClose={() => setOpen(false)} note={t('shortcutsNote')} />;
}
