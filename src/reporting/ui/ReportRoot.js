'use client';

import { useCallback, useEffect, useState } from 'react';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';
import ReportDialog from './ReportDialog';

const SOURCES = ['error_view', 'connect_failed', 'footer', 'radio_tools'];

/**
 * The report dialog, mounted once in the locale layout OUTSIDE ShellChrome so
 * it exists on every route, the bare /remote guest page included. It listens
 * for EventBus 'report:open' ({ source, error }) and renders nothing until
 * then. Not gated on analytics or on a measurement ID: a report is something
 * the person does on purpose (the one channel for people who said no to
 * analytics). `report_open` goes to GA4 only with consent (track decides).
 */
export default function ReportRoot() {
  const [shown, setShown] = useState({ session: 0, open: false, source: 'footer', error: undefined });

  useEffect(() => {
    const onOpen = ({ source, error } = {}) => {
      const known = SOURCES.includes(source) ? source : 'footer';
      track('report_open', { placement: known });
      setShown(s => ({ session: s.session + 1, open: true, source: known, error }));
    };
    eventBus.on('report:open', onOpen);
    return () => eventBus.off('report:open', onOpen);
  }, []);

  const close = useCallback(() => setShown(s => ({ ...s, open: false })), []);

  if (shown.session === 0) return null;
  return <ReportDialog key={shown.session} open={shown.open} onClose={close} source={shown.source} error={shown.error} />;
}
