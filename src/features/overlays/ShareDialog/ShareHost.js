'use client';

import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';
import { t as translate } from '@/i18n/t';

// ONE inline ssr:false dynamic(), no named loader, no prefetch: the dialog and
// the drawing code load on the first press and stay out of the Worker.
const ShareDialog = dynamic(() => import('./ShareDialog'), { ssr: false });

/**
 * Opens "Share reception" for `share:open { image?, freqHz, mode, bandName,
 * rssi, snr, utc, station?, demo? }`: from the gallery, the display card and a
 * logbook row. One host, so a row scrolled out of the logbook's virtual list
 * does not take the dialog with it. A reception of the simulated radio is
 * refused here, whoever asks: made-up stations never leave the app.
 */
export default function ShareHost({ showToast }) {
  const [request, setRequest] = useState(null);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const handler = item => {
      if (item?.demo) {
        showToast(translate('Controller.status.demoUnavailable'), 'info');
        return;
      }
      seq.current += 1;
      setRequest({ item, id: seq.current });
      setOpen(true);
      track('feature_use', { feature: 'share_open' });
    };
    eventBus.on('share:open', handler);
    return () => eventBus.off('share:open', handler);
  }, [showToast]);

  if (!request) return null;
  return <ShareDialog key={request.id} item={request.item} open={open} onClose={() => setOpen(false)} />;
}
