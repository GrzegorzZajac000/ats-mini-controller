'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';
import useGeolocation from '@/hooks/useGeolocation';
import { shareReception } from '@/hooks/useLogbook';
import useSharingPreference from '@/hooks/useSharingPreference';
import { useRouter } from '@/i18n/navigation';
import { t as translate } from '@/i18n/t';

// ONE inline ssr:false dynamic(), no named loader, no prefetch.
const HeardShareDialog = dynamic(() => import('./HeardShareDialog'), { ssr: false });

const SEEN_KEY = 'ats-mini-heard-share-seen';
// Storage can be blocked: the question is then asked once per visit.
let seenThisVisit = false;
const wasSeen = () => {
  try {
    return seenThisVisit || localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return seenThisVisit;
  }
};
const markSeen = () => {
  seenThisVisit = true;
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {}
};

/** Unit tests only. */
export const resetSeen = () => { seenThisVisit = false; };

/**
 * Answers `heard:share { status, utc }` from every HeardShareButton: publishes
 * the reception as it was at the press. The first time, and whenever no
 * location is set, a dialog says what becomes public before anything is stored
 * or sent. Emits `heard:busy` while a request runs. It lives with the overlays,
 * so a radio unplugged while the dialog is open changes nothing.
 */
export default function HeardShareHost({ stations, showToast }) {
  const { location } = useGeolocation();
  const { sharingEnabled } = useSharingPreference();
  const router = useRouter();
  const [request, setRequest] = useState(null);
  const [open, setOpen] = useState(false);
  const busy = useRef(false);

  const publish = useCallback(async (reception, at) => {
    if (busy.current) return;
    busy.current = true;
    eventBus.emit('heard:busy', true);
    try {
      const { result, reason } = await shareReception({ ...reception, stations, location: at });
      if (result === 'shared') {
        track('feature_use', { feature: 'heard_share_done' });
        showToast(translate('Controller.heard.shared'), 'success', 8000, {
          label: translate('Controller.heard.view'),
          onClick: () => router.push('/recently-heard'),
        });
      } else if (result === 'already') showToast(translate('Controller.heard.already'), 'info');
      else if (result === 'failed') showToast(translate(`LogbookPanel.row.skip.${reason}.title`), 'warning', 8000);
      else showToast(translate(result === 'cleared' ? 'home.loggedCleared' : 'home.loggedDuplicate'), 'warning');
    } catch {
      showToast(translate('home.loggedSaveFailed'), 'error');
    } finally {
      busy.current = false;
      eventBus.emit('heard:busy', false);
    }
  }, [stations, showToast, router]);

  useEffect(() => {
    const onShare = reception => {
      if (reception.demo) {
        showToast(translate('Controller.status.demoUnavailable'), 'info');
        return;
      }
      if (location && (sharingEnabled || wasSeen())) {
        publish(reception, location);
        return;
      }
      setRequest(reception);
      setOpen(true);
      track('feature_use', { feature: 'heard_share_open' });
    };
    eventBus.on('heard:share', onShare);
    return () => eventBus.off('heard:share', onShare);
  }, [location, sharingEnabled, publish, showToast]);

  if (!request) return null;
  return (
    <HeardShareDialog
      key={request.utc}
      open={open}
      reception={request.status}
      onClose={() => setOpen(false)}
      onConfirm={at => {
        markSeen();
        setOpen(false);
        publish(request, at);
      }}
    />
  );
}
