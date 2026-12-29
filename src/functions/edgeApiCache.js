// Answers the cached /api routes in worker.ts, before OpenNext starts.
//
// Their answers already sit in caches.default (each route writes its own
// entry), but reaching the route meant starting OpenNext, and on a fresh
// isolate that start-up is what costs: ~140 ms locally against ~6 ms warm.
// /api/eibi, /api/dxc and /api/pota were 23 of the Worker's "exceeded CPU"
// errors in four days of November 2026. A hit is now served from here; a
// miss, and every failure path (including the last-good copies), stays the
// route's. Imported by worker.ts: relative imports only.

import { API_CACHE_KEYS } from '../const/apiCacheKeys.js';
import { conditionalResponse } from './conditionalResponse.js';

const ROUTES = new Map([
  ['/api/dxc', { key: API_CACHE_KEYS.dxc }],
  ['/api/pota', { key: API_CACHE_KEYS.pota }],
  ['/api/solar', { key: API_CACHE_KEYS.solar }],
  ['/api/firmware-releases', { key: API_CACHE_KEYS.firmwareReleases }],
  ['/api/eibi', { key: API_CACHE_KEYS.eibi, conditional: true }],
]);

// Marks an answer served here (scripts/verify-deploy.sh checks for it).
function tagged(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Edge-Cache', 'HIT');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** The cached answer for `request` when there is one, else `render()`. */
export async function cachedApi(request, render, { cache } = {}) {
  if (!cache || request.method !== 'GET') return render();
  const url = new URL(request.url);
  const route = url.search ? null : ROUTES.get(url.pathname);
  if (!route) return render();
  try {
    const hit = await cache.match(new Request(route.key));
    if (hit) return tagged(route.conditional ? conditionalResponse(request, hit) : hit);
  } catch {
    /* a broken cache is a miss */
  }
  return render();
}
