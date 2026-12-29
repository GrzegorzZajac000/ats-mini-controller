import { useState, useEffect, useRef } from 'react';
import config from '@/const/config';

/**
 * Live PSK Reporter spots for the 4-char Maidenhead grid. The MQTT session
 * lives in src/services/pskLiveClient.js, which this hook reaches only
 * through import(): the session code and u8-mqtt load when the PSK source is
 * first shown, never with the page.
 *
 * Incoming spots are buffered in a ref and flushed to state on an interval:
 * FT8 arrives in 15 s bursts and per-message setState would render-thrash.
 *
 * @param {string|null} grid4 4-char Maidenhead locator (e.g. "JO91")
 * @param {boolean} enabled Connect only while the PSK source is visible
 * @param {number} retryKey Bump to force a fresh connection after an error
 * @returns {{spots: Array, status: 'idle'|'connecting'|'live'|'error'}}
 */
export default function usePskLive(grid4, enabled, retryKey = 0) {
  const [spots, setSpots] = useState([]);
  const [status, setStatus] = useState('idle');
  const bufferRef = useRef([]);

  useEffect(() => {
    if (!enabled || !grid4) {
      // Synchronizing with an external system (the MQTT connection) — same
      // pattern as the polling hooks (usePropagation et al.).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStatus('idle');
      setSpots([]);
      return;
    }

    let cancelled = false;
    let session = null;
    let flushId = null;

    setStatus('connecting');
    setSpots([]);

    const flush = () => {
      if (cancelled || bufferRef.current.length === 0) return;
      const fresh = bufferRef.current;
      bufferRef.current = [];
      setSpots(prev => {
        // Newest first, dedupe on the feed's sequence number, hard cap.
        const merged = [...fresh.reverse(), ...prev];
        const seen = new Set();
        const out = [];
        for (const s of merged) {
          if (seen.has(s.sq)) continue;
          seen.add(s.sq);
          out.push(s);
          if (out.length >= config.spots.pskMaxRows) break;
        }
        return out;
      });
    };

    import('@/services/pskLiveClient').then(
      ({ connectPskLive }) => {
        if (cancelled) return;
        session = connectPskLive({
          grid4,
          reconnectMs: config.spots.pskReconnectMs,
          onSpots: list => {
            if (!cancelled) bufferRef.current.push(...list);
          },
          onStatus: next => {
            if (cancelled) return;
            setStatus(next);
            // The flush starts with the first live connection, as before.
            if (next === 'live' && !flushId) flushId = setInterval(flush, config.spots.pskFlushMs);
          },
        });
      },
      () => {
        if (!cancelled) setStatus('error');
      },
    );

    return () => {
      cancelled = true;
      if (flushId) clearInterval(flushId);
      bufferRef.current = [];
      session?.close();
    };
  }, [grid4, enabled, retryKey]);

  return { spots, status };
}
