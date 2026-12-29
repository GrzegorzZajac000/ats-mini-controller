import { useState, useEffect, useCallback } from 'react';
import { t } from '@/i18n/t';
import { roundCoord } from '@/functions/metNorway';

const REFRESH_INTERVAL = 30 * 60 * 1000;

// `enabled` gates the fetch + polling — the panel is always mounted, so
// without it the weather would be polled even with the panel closed.
export default function useWeather(location, enabled = true) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchData = useCallback(async () => {
    if (!location) return;
    setLoading(true);
    try {
      // Our own proxy to MET Norway (src/app/api/weather/route.js). Rounded
      // here as well as on the server: a manually typed location is stored
      // unrounded, and the unrounded value must not reach the request URL,
      // which Cloudflare logs.
      const params = new URLSearchParams({
        lat: roundCoord(location.latitude),
        lon: roundCoord(location.longitude),
      });
      const res = await fetch(`/api/weather?${params}`);
      if (!res.ok) throw new Error(t('propagation.weatherFetchFailed'));
      const json = await res.json();
      setData({
        temperature: json.temperature,
        feelsLike: json.feelsLike,
        humidity: json.humidity,
        pressure: json.pressure,
        windSpeed: json.windSpeed,
        cloudCover: json.cloudCover,
      });
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [location]);

  useEffect(() => {
    if (!enabled) return;
    // Fetch weather when enabled / on location change and refresh on an
    // interval — external-system fetch, the canonical use case for an effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
    const id = setInterval(fetchData, REFRESH_INTERVAL);
    return () => clearInterval(id);
  }, [fetchData, enabled]);

  return { data, loading, error, refresh: fetchData };
}
