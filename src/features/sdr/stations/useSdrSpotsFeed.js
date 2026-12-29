import { useState, useEffect, useCallback, useRef } from 'react';

// App code. A copy of src/hooks/useSpotsFeed.js, on purpose: that hook is in
// the ATS controller page's initial load, and importing it from lazy SDR code
// split the controller's shared chunk in two (2026-10-15: +1 KB gzip on /en;
// pinned by tests/unit/sdrInitialChunkImports.test.js). A change to the ATS
// hook's request behaviour (abort, polling, error flag, the `spots` field)
// must be mirrored here.

// Generic polling hook for the spot proxies (/api/pota, /api/dxc).
// `enabled` gates the fetch + polling — SpotsTab keeps only the active
// source enabled, so an inactive source generates zero requests.
// Errors are exposed as a flag (no message): the component owns the i18n.
export default function useSpotsFeed(url, intervalMs, enabled) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const abortRef = useRef(null);

  const fetchData = useCallback(async () => {
    // A late response from a previous poll must not overwrite newer state.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error('fetch failed');
      const json = await res.json();
      setData(json.spots || []);
      setError(false);
    } catch (err) {
      if (err?.name !== 'AbortError') setError(true);
    } finally {
      if (abortRef.current === controller) setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    if (!enabled) return;
    // Fetch when enabled and refresh on an interval — fetching from an
    // external system is the canonical use case for an effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
    const id = setInterval(fetchData, intervalMs);
    return () => {
      clearInterval(id);
      abortRef.current?.abort();
    };
  }, [fetchData, intervalMs, enabled]);

  return { data, loading, error, refresh: fetchData };
}
