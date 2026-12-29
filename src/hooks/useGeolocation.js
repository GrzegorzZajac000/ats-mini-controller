import { useSyncExternalStore, useState, useCallback, useMemo } from 'react';
import { t } from '@/i18n/t';

const STORAGE_KEY = 'ats-mini-location';
const CHANGE_EVENT = 'ats-location-change';

// At most ONE automatic permission prompt per page load, shared by every hook
// instance (a dozen components call useGeolocation, and both panels that ask
// for the prompt can be opened repeatedly). Module scope, like
// LogbookService.pendingKeys: a ref would be per-component and StrictMode's
// double effect/mount would let a second one through.
//
// Deliberately never reset. Opening Propagation, closing it and opening
// Logbook must not re-ask — a refused prompt stays refused for the session,
// and a location the user CLEARED on purpose must not come straight back on
// the next drawer open.
let autoDetectAttempted = false;

function subscribe(callback) {
  window.addEventListener('storage', callback);
  window.addEventListener(CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(CHANGE_EVENT, callback);
  };
}

function getSnapshot() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function getServerSnapshot() {
  return null;
}

function writeStorage(value) {
  try {
    if (value === null) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {}
}

export default function useGeolocation() {
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const location = useMemo(() => {
    try {
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }, [raw]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const detectLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setError(t('propagation.geolocationNotSupported'));
      return;
    }
    setLoading(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        writeStorage({
          latitude: Math.round(pos.coords.latitude * 100) / 100,
          longitude: Math.round(pos.coords.longitude * 100) / 100,
          source: 'auto',
        });
        setLoading(false);
      },
      (err) => {
        setError(err.message);
        setLoading(false);
      },
      { enableHighAccuracy: false, timeout: 10000 }
    );
  }, []);

  // Fire-and-forget version of detectLocation for the panels that need a
  // locator to be useful (Logbook's sharing block, Propagation's weather and
  // distances): ask the browser once, on the first open, instead of making the
  // user find "Detect my location" first.
  //
  // Call it from an EVENT handler (the drawer toggle), never from an effect —
  // detectLocation sets loading/error state, and the house rule keeps that out
  // of render and effect bodies. It also means the prompt still carries the
  // click's transient activation.
  //
  // Two things it refuses to do:
  //   - Overwrite a stored location. Read from storage rather than from the
  //     `location` snapshot above, so a location set moments earlier by
  //     another panel counts, and a manually entered one is never replaced by
  //     a coarse browser fix.
  //   - Prompt when the answer is already "no". A denied permission makes
  //     getCurrentPosition invoke its error callback immediately, which would
  //     push "User denied Geolocation" into the panels' role='status' regions
  //     on every first open, announcing a failure nobody asked for. Where the
  //     Permissions API is missing (Safari does not answer for geolocation),
  //     fall back to simply asking.
  const autoDetect = useCallback(() => {
    if (autoDetectAttempted) return;
    autoDetectAttempted = true;
    if (getSnapshot()) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) return;
    const query = navigator.permissions?.query;
    if (!query) {
      detectLocation();
      return;
    }
    navigator.permissions
      .query({ name: 'geolocation' })
      .then(status => {
        if (status.state !== 'denied') detectLocation();
      })
      .catch(() => detectLocation());
  }, [detectLocation]);

  const setManualLocation = useCallback((lat, lon) => {
    const latitude = parseFloat(lat);
    const longitude = parseFloat(lon);
    if (
      isNaN(latitude) ||
      isNaN(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      setError(t('propagation.invalidCoordinates'));
      return false;
    }
    setError(null);
    writeStorage({ latitude, longitude, source: 'manual' });
    return true;
  }, []);

  const clearLocation = useCallback(() => {
    setError(null);
    writeStorage(null);
  }, []);

  return {
    location,
    loading,
    error,
    detectLocation,
    autoDetect,
    setManualLocation,
    clearLocation,
  };
}
