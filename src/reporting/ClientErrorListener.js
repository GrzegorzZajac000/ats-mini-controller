'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { isVendorAllowed, subscribeConsent } from '@/consent/consentStore';
import { GA_VENDOR_ID, analyticsAvailable } from '@/consent/vendors';
import { GUARD_CODES, guardHits, subscribeGuardHits } from '@/shell/translateGuard';
import { reportClientError, reportDomGuard } from './clientErrors';

const snapshot = () => analyticsAvailable() && isVendorAllowed(GA_VENDOR_ID);

// Renders nothing. Listens for uncaught errors and unhandled rejections only
// while analytics consent is on (this tab or another); reportClientError
// checks consent again for every report. The same goes for the translate
// guard's count: subscribed only with consent, and reportDomGuard checks again.
// And for the layout islands' boundaries (src/shell/IslandBoundary), which
// report over EventBus so that they do not import the reporter themselves.
export default function ClientErrorListener() {
  const allowed = useSyncExternalStore(subscribeConsent, snapshot, () => false);
  // Whether this page ran without consent at some point: hits counted then
  // belong to that time and are never sent, even once consent comes.
  const ranWithoutConsent = useRef(false);

  useEffect(() => {
    if (!snapshot()) {
      ranWithoutConsent.current = true;
      return undefined;
    }
    // `error` also fires on a failed <img>/<script> (target is the element,
    // no `error`): those are not exceptions. An event without an error object
    // (a muted cross-origin script, a ResizeObserver loop, a Worker's uncaught
    // error) still has the browser's message and the script's URL, which pick
    // its source class; a thrown 0 or '' keeps the message as well.
    const onError = event => {
      if (event.target?.nodeType) return;
      const thrown = event.error;
      const error = thrown !== null && typeof thrown === 'object' ? thrown : event.message || thrown;
      reportClientError(error, { kind: 'error', filename: event.filename ?? '', hasError: thrown != null });
    };
    const onRejection = event => reportClientError(event.reason, { kind: 'rejection' });
    // The zone becomes the kind only when it is one of the two fixed words.
    const onIsland = ({ error, zone } = {}) => {
      reportClientError(error, { kind: zone === 'header' || zone === 'footer' ? `render_${zone}` : 'render' });
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    eventBus.on('island:error', onIsland);
    // Out of the DOM call that hit the guard (React's commit), then once per kind.
    const onGuard = code => queueMicrotask(() => reportDomGuard(code));
    const offGuard = subscribeGuardHits(onGuard);
    // Hits from before this mount count too, but only on a page that had
    // consent from its start; reportDomGuard sends each kind once.
    if (!ranWithoutConsent.current) for (const code of GUARD_CODES) if (guardHits(code) > 0) onGuard(code);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      eventBus.off('island:error', onIsland);
      offGuard();
    };
  }, [allowed]);

  return null;
}
