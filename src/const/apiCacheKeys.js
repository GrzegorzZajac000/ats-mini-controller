// Cache API keys of the routes that keep their answer in caches.default.
// Shared by the routes, which write them, and worker.ts
// (src/functions/edgeApiCache.js), which answers a hit before OpenNext starts:
// a key that drifted apart would turn every request into a miss without a
// sound. Plain module, no imports (worker.ts imports it relatively).
export const API_CACHE_KEYS = Object.freeze({
  dxc: 'https://atsminiradio.com/__cache/dxc',
  pota: 'https://atsminiradio.com/__cache/pota',
  solar: 'https://atsminiradio.com/__cache/solar',
  eibi: 'https://atsminiradio.com/__cache/eibi',
  firmwareReleases: 'https://atsminiradio.com/__cache/firmware-releases',
});
