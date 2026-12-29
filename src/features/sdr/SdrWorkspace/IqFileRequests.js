'use client';

// App code (not a port). The status strip's chip menu asks for "Open another
// file" through `sdrOpenIqFile { from }` instead of running the open flow
// itself: the strip's entry is a lazy group that StatusBar
// (initial load) mounts, and the open dialog in it re-partitioned the CSS
// chunks /en references (one more stylesheet link, +62 B of /en HTML gzip,
// about +8.6 KB gzip of CSS). The workspace, mounted wherever the strip
// shows a recording's chip (the controller page with the receiver grid),
// answers: the browser's picker, then the open-file flow (useOpenIqFile) with its
// input and dialog rendered here. The emit runs inside the menu item's
// click, so the picker still opens on that user gesture. `from` is the
// element focus goes back to on a cancel or a refusal (the chip's trigger).
// Pinned by tests/unit/sdrStripNoIqDialog.test.js.
import { useEffect, useLayoutEffect, useRef } from 'react';
import eventBus from '@/class/EventBus';
import { useOpenIqFile } from '../SdrIqFile/useOpenIqFile';

export const OPEN_IQ_FILE_EVENT = 'sdrOpenIqFile';

export default function IqFileRequests() {
  const openIq = useOpenIqFile();
  const latest = useRef(openIq.openPicker);
  useLayoutEffect(() => {
    latest.current = openIq.openPicker;
  });
  useEffect(() => {
    const onOpen = payload => latest.current?.(payload?.from ?? null);
    eventBus.on(OPEN_IQ_FILE_EVENT, onOpen);
    return () => eventBus.off(OPEN_IQ_FILE_EVENT, onOpen);
  }, []);
  // A hidden input and a closed (or absent) dialog: no box in the grid.
  return (
    <>
      {openIq.input}
      {openIq.dialog}
    </>
  );
}
