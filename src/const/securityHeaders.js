// Headers every answer of the site carries. Other sites may not frame it (the
// CSP directive and the older header, for browsers that know only one); HTTPS
// only for a year, without `includeSubDomains`: the app cannot speak for hosts
// it does not serve.
//
// Read in two places: next.config.mjs (`next dev`, `next start`) and worker.ts,
// which also answers without Next (cached pages and API answers, redirects,
// the bridge's refusals). No imports: both load it relatively.
export const SECURITY_HEADERS = Object.freeze([
  Object.freeze({ key: 'Strict-Transport-Security', value: 'max-age=31536000' }),
  Object.freeze({ key: 'X-Content-Type-Options', value: 'nosniff' }),
  Object.freeze({ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }),
  Object.freeze({ key: 'X-Frame-Options', value: 'SAMEORIGIN' }),
  Object.freeze({ key: 'Content-Security-Policy', value: "frame-ancestors 'self'" }),
]);

/**
 * The same answer with SECURITY_HEADERS added where it has none of that name.
 * A WebSocket upgrade is returned as it is: it has no page to protect, and
 * rebuilding the response would drop its socket.
 */
export function withSecurityHeaders(response) {
  if (response.status === 101 || response.webSocket) return response;
  if (SECURITY_HEADERS.every(({ key }) => response.headers.has(key))) return response;
  const headers = new Headers(response.headers);
  for (const { key, value } of SECURITY_HEADERS) if (!headers.has(key)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
