import { useState, useEffect, useCallback } from 'react';
import { t } from '@/i18n/t';

const REFRESH_INTERVAL = 15 * 60 * 1000;

// `enabled` gates the fetch + polling — the panel is always mounted, so
// without it every visitor polls /api/solar even with the panel closed.
export default function usePropagation(enabled = true) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch('/api/solar');
      if (!res.ok) throw new Error(t('propagation.solarFetchFailed'));
      const json = await res.json();
      setData(json);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // Fetch solar data when enabled and refresh on an interval — fetching
    // from an external system is the canonical use case for an effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
    const id = setInterval(fetchData, REFRESH_INTERVAL);
    return () => clearInterval(id);
  }, [fetchData, enabled]);

  return { data, loading, error, refresh: fetchData };
}
