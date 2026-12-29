// Drops the host a client claims to have been forwarded from.
//
// The Worker is the first hop behind Cloudflare, so an `X-Forwarded-Host` or
// `Forwarded` header on an incoming request was written by the client. Next and
// its middleware read them as the site's own address, and page answers are kept
// in a shared cache (edgePageCache.js): one request naming another host would
// leave that host in the stored answer for every later visitor. worker.ts calls
// this first. No imports: worker.ts imports it relatively.

const CLIENT_SET = ['x-forwarded-host', 'forwarded'];

/** The same request without those headers; the request itself when it has none. */
export function withoutForwardedHost(request) {
  if (!CLIENT_SET.some(name => request.headers.has(name))) return request;
  const headers = new Headers(request.headers);
  for (const name of CLIENT_SET) headers.delete(name);
  return new Request(request, { headers });
}
