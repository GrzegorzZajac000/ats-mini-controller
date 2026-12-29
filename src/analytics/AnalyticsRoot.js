'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { isVendorAllowed, subscribeConsent } from '@/consent/consentStore';
import { GA_VENDOR_ID, analyticsAvailable } from '@/consent/vendors';
import { startConnectionTracker } from './connectionTracker';
import { startFrictionTracker } from './frictionTracker';
import { startSdrTracker } from './sdrTracker';
import { removeLeftoverCookies, startAnalytics, stopAnalytics, trackPageView } from './track';

const snapshot = () => analyticsAvailable() && isVendorAllowed(GA_VENDOR_ID);

// Renders nothing. Starts the tag when consent is on (this tab or another one,
// no reload) and stops it when consent is withdrawn.
export default function AnalyticsRoot() {
  const allowed = useSyncExternalStore(subscribeConsent, snapshot, () => false);
  const pathname = usePathname();
  const lastSent = useRef(null);
  const wasAllowed = useRef(false);

  useEffect(() => {
    // The live state, not `allowed`: the first committed render of a hydrated
    // page has the server snapshot (false) even when consent is on, and
    // acting on that would delete the visitor's _ga cookie on every load.
    const live = snapshot();
    if (live) startAnalytics();
    // Stop only on a real withdrawal. A page that never had consent touches
    // nothing but old _ga cookies a closed tab or blocked storage left behind.
    else if (wasAllowed.current) stopAnalytics();
    else removeLeftoverCookies();
    if (!allowed) lastSent.current = null;
    wasAllowed.current = live;
  }, [allowed]);

  // Connection (ATS Mini and RTL-SDR) and friction listeners exist only while consent is on.
  useEffect(() => {
    if (!snapshot()) return undefined;
    const stops = [startConnectionTracker(), startSdrTracker(), startFrictionTracker()];
    return () => stops.forEach(stop => stop());
  }, [allowed]);

  // Once per route, and once for the page where consent was given.
  useEffect(() => {
    if (!allowed || lastSent.current === pathname) return;
    lastSent.current = pathname;
    trackPageView();
  }, [allowed, pathname]);

  return null;
}
