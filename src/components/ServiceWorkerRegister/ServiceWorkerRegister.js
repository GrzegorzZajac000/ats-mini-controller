'use client';

import { useEffect, useState } from 'react';
import UpdateNotice from '@/components/UpdateNotice/UpdateNotice';

// A deploy is noticed by the browser only when it re-fetches /sw.js, which on
// its own happens on navigation. The control panel is a tab that stays open
// for hours while connected to the radio, so without these checks it would
// keep running the old build with no hint that a new one exists. /sw.js is a
// static asset: each check is served without invoking the Worker.
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const UPDATE_CHECK_MIN_GAP_MS = 60 * 1000;
const BUILD_QUERY_TIMEOUT_MS = 3000;

// Every build asset this page has loaded (initial chunks, CSS, and lazy chunks
// appended since), as same-origin pathnames.
function loadedBuildAssetPaths() {
  const urls = [
    ...Array.from(document.scripts, (script) => script.src),
    ...Array.from(document.querySelectorAll('link[rel="stylesheet"]'), (link) => link.href),
  ];
  return urls
    .filter(Boolean)
    .map((url) => new URL(url, window.location.href))
    .filter((url) => url.origin === window.location.origin && url.pathname.startsWith('/_next/static/'))
    .map((url) => url.pathname);
}

// Asks the worker now in control whether this page runs its build (see the
// `message` handler in scripts/generate-sw.mjs). Resolves true only on an
// explicit "no": a worker that does not answer in time is not evidence of an
// update, and a false alarm would ask the user to drop the radio connection
// for nothing.
function isOutdated(controller) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), BUILD_QUERY_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(event.data?.current === false);
    };
    controller.postMessage({ type: 'is-current-build', paths: loadedBuildAssetPaths() }, [channel.port2]);
  });
}

// Registers the build-generated service worker (public/sw.js, emitted by
// scripts/generate-sw.mjs) so the panel works offline, and shows UpdateNotice
// when a newer build takes over this tab. Production only: the file does not
// exist in `next dev`, and a stale worker there would mask HMR.
export default function ServiceWorkerRegister() {
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return undefined;
    if (!('serviceWorker' in navigator)) return undefined;
    const { serviceWorker } = navigator;
    let cancelled = false;
    let registration = null;
    let lastCheck = Date.now();

    // A page that loaded with no controller is a first visit: the worker that
    // installs and claims it afterwards is not an update.
    let hadController = Boolean(serviceWorker.controller);
    const handleControllerChange = () => {
      const { controller } = serviceWorker;
      const wasControlled = hadController;
      hadController = Boolean(controller);
      if (!wasControlled || !controller) return;
      isOutdated(controller).then((outdated) => {
        if (outdated && !cancelled) setUpdateAvailable(true);
      });
    };

    const checkForUpdate = () => {
      if (!registration || document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheck < UPDATE_CHECK_MIN_GAP_MS) return;
      lastCheck = Date.now();
      registration.update().catch(() => {});
    };

    serviceWorker.addEventListener('controllerchange', handleControllerChange);
    document.addEventListener('visibilitychange', checkForUpdate);
    const interval = setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);

    serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        registration = reg;
      })
      .catch((err) => console.warn('Service worker registration failed:', err));

    return () => {
      cancelled = true;
      serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      document.removeEventListener('visibilitychange', checkForUpdate);
      clearInterval(interval);
    };
  }, []);

  if (!updateAvailable) return null;
  return <UpdateNotice onDismiss={() => setUpdateAvailable(false)} />;
}
