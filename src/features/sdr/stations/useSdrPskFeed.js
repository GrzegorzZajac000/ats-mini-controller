import { useEffect, useRef, useState } from 'react';
import config from '@/const/config';

// App code (not a port). A copy of the shape of src/hooks/usePskLive.js, on
// purpose, like useSdrSpotsFeed: that hook sits in the ATS controller page's
// initial load, and importing it from lazy SDR code re-partitions the page's
// shared chunks (the shared-chunk re-split trap; `@/hooks/usePskLive` is in FORBIDDEN of
// tests/unit/sdrInitialChunkImports.test.js). Both reach the MQTT session in
// src/services/pskLiveClient.js through an import() of their own, so the
// session code and u8-mqtt load only when PSK is first shown. A
// change to the ATS hook's buffering, flush or statuses must be mirrored here.

// One load of the client module, shared by every mount (StrictMode's double
// effect and a remount ask for it in the same tick; vitest 5.0.2 then hands
// the second concurrent import() of a mocked module the real one). A failed
// load (a chunk gone after a deploy) is forgotten, so Try again loads afresh.
let clientLoad = null;
function loadClient() {
  clientLoad ??= import('@/services/pskLiveClient').catch(error => {
    clientLoad = null;
    throw error;
  });
  return clientLoad;
}

/**
 * Live PSK Reporter spots heard in a 4-character Maidenhead grid.
 *
 * Spots are buffered in a ref and flushed to state every
 * `config.spots.pskFlushMs` (FT8 arrives in 15 s bursts: one setState per
 * message would render every row again for each), newest first, deduped on
 * the feed's sequence number, at most `config.spots.pskMaxRows`.
 *
 * @param {string|null} grid4 the grid ("JO91"); null connects nothing
 * @param {boolean} enabled connect only while the PSK feed is shown
 * @param {number} retryKey bump for a fresh connection after an error
 * @param {number} [maxFreqHz] the highest spot frequency to list: the
 *   receiver's `capabilities.maxTuneHz` (the client's default is the
 *   ATS radio's 30 MHz)
 * @returns {{ spots: Array<object>, status: 'idle'|'connecting'|'live'|'error' }}
 */
export default function useSdrPskFeed(grid4, enabled, retryKey = 0, maxFreqHz) {
  const [spots, setSpots] = useState([]);
  const [status, setStatus] = useState('idle');
  const bufferRef = useRef([]);

  useEffect(() => {
    if (!enabled || !grid4) {
      // Synchronising with an external system (the MQTT session).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStatus('idle');
      setSpots([]);
      return undefined;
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

    loadClient().then(
      ({ connectPskLive }) => {
        if (cancelled) return;
        session = connectPskLive({
          grid4,
          maxFreqHz,
          reconnectMs: config.spots.pskReconnectMs,
          onSpots: list => {
            if (!cancelled) bufferRef.current.push(...list);
          },
          onStatus: next => {
            if (cancelled) return;
            setStatus(next);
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
  }, [grid4, enabled, retryKey, maxFreqHz]);

  return { spots, status };
}
