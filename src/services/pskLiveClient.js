// App code (not a port).
import config from '@/const/config';

const MQTT_URL = 'wss://mqtt.pskreporter.info:1886';

/**
 * Live PSK Reporter spot stream over MQTT/WSS (community feed by M0LTE,
 * redistributing pskreporter.info with permission). No polling, no proxy —
 * port 1886 exists exactly for direct browser use from https origins.
 *
 * Reached ONLY through `import('@/services/pskLiveClient')` (the ATS hook
 * usePskLive, and the SDR Spots feed), so neither this session code nor
 * u8-mqtt rides on any page's initial load.
 *
 * Subscribes to reports RECEIVED by monitors in the 4-char Maidenhead grid —
 * "what is hearable at my location right now". The broker-side filter is the
 * raw MQTT topic; the u8-mqtt router route is a permissive catch-all because
 * its `:param` segments require non-empty levels while real topics contain
 * empty ones (unknown tx_grid/rx_dxcc).
 *
 * Buffering and the flush to state are the caller's: this module hands every
 * spot at or below `maxFreqHz` (default `config.spots.maxFreqHz`) to `onSpots([spot])` as it comes.
 *
 * @param {object} options
 * @param {string} options.grid4 4-char Maidenhead locator (e.g. "JO91")
 * @param {(spots: Array<object>) => void} options.onSpots
 * @param {(status: 'connecting'|'live'|'error') => void} options.onStatus
 * @param {number} [options.reconnectMs] u8-mqtt auto-reconnect delay
 * @param {number} [options.maxFreqHz] highest spot frequency passed on
 *   (default `config.spots.maxFreqHz`, the ATS radio's top)
 * @returns {{ close: () => void }} close() is idempotent; nothing is reported after it
 */
export function connectPskLive({ grid4, onSpots, onStatus, reconnectMs = config.spots.pskReconnectMs, maxFreqHz }) {
  let closed = false;
  // The ATS radio's 30 MHz unless the caller receives higher (the SDR passes
  // its capabilities.maxTuneHz).
  const topHz = Number.isFinite(maxFreqHz) && maxFreqHz > 0 ? maxFreqHz : config.spots.maxFreqHz;
  let client = null;
  // Topic grid levels are uppercase 4-char.
  const filter = `pskr/filter/v2/+/+/+/+/+/${grid4.toUpperCase()}/#`;

  (async () => {
    try {
      const { default: mqtt_client } = await import('u8-mqtt/esm/web/index.js');
      if (closed) return;

      client = mqtt_client();
      client.log_conn = () => {}; // silence "[[u8-mqtt conn: …]]" console noise
      client.on_disconnect = (c, intentional) => {
        if (!intentional) {
          if (!closed) onStatus('connecting');
          return c.on_reconnect?.();
        }
      };
      // Broker uses clean sessions — re-subscribe after every reconnect.
      client.on_live = async (c, isReconnect) => {
        if (isReconnect) {
          await c.connect();
          c.subscribe(filter);
          if (!closed) onStatus('live');
        }
      };
      client
        .with_websock(MQTT_URL)
        .with_autoreconnect(reconnectMs);

      // Router route, not an MQTT filter: matches every delivered message
      // (broker-side `filter` already narrows what is delivered).
      client.on_topic('pskr/filter/v2/*', true, pkt => {
        if (closed) return;
        try {
          const s = pkt.json();
          if (typeof s?.f === 'number' && s.f <= topHz) {
            onSpots([s]);
          }
        } catch {
          // Malformed payload — skip.
        }
      });

      await client.connect();
      if (closed) return;
      client.subscribe(filter);
      onStatus('live');
    } catch {
      if (!closed) onStatus('error');
    }
  })();

  return {
    close() {
      if (closed) return;
      closed = true;
      // Swallow sync throws and async rejections — the socket may already be gone.
      try {
        client?.disconnect()?.catch?.(() => {});
      } catch {
        // Already disconnected.
      }
    },
  };
}
