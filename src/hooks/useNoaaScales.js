import { useState, useEffect, useCallback, useRef } from 'react';

const REFRESH_INTERVAL = 10 * 60 * 1000;

// NOAA SWPC space-weather scales (R/S/G) — current conditions plus a 3-day
// forecast with probabilities. Public-domain US government data, CORS `*`,
// ~1.1 KB payload: fetched straight from the browser, no Worker involved.
const SCALES_URL = 'https://services.swpc.noaa.gov/products/noaa-scales.json';

// `enabled` gates the fetch + polling — the panel is always mounted, so
// without it every visitor would poll NOAA with the panel closed.
export default function useNoaaScales(enabled = true) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const abortRef = useRef(null);

  const fetchData = useCallback(async () => {
    // A late response from a previous poll must not overwrite newer state.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch(SCALES_URL, { signal: controller.signal });
      if (!res.ok) throw new Error('fetch failed');
      const json = await res.json();
      setData(parseScales(json));
      setError(false);
    } catch (err) {
      if (err?.name !== 'AbortError') setError(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // Fetch when enabled and refresh on an interval — fetching from an
    // external system is the canonical use case for an effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchData();
    const id = setInterval(fetchData, REFRESH_INTERVAL);
    return () => {
      clearInterval(id);
      abortRef.current?.abort();
    };
  }, [fetchData, enabled]);

  return { data, error, refresh: fetchData };
}

// Response is a dict keyed "-1" (yesterday), "0" (current), "1".."3" (forecast
// days), each { DateStamp, TimeStamp, R: {Scale, Text, MinorProb, MajorProb},
// S: {Scale, Text, Prob}, G: {Scale, Text} }. Scale values arrive as strings.
function parseScales(json) {
  const day = key => {
    const d = json?.[key];
    if (!d) return null;
    const num = v => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) ? n : null;
    };
    return {
      date: d.DateStamp || null,
      r: { scale: num(d.R?.Scale), minorProb: num(d.R?.MinorProb), majorProb: num(d.R?.MajorProb) },
      s: { scale: num(d.S?.Scale), prob: num(d.S?.Prob) },
      g: { scale: num(d.G?.Scale) },
    };
  };
  const current = day('0');
  const forecast = [day('1'), day('2'), day('3')].filter(Boolean);
  if (!current && forecast.length === 0) return null;
  return { current, forecast };
}
