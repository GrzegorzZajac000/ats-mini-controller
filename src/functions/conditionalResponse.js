// 304 when the client already holds this exact body, so a repeat reader pays
// headers instead of the whole file. Shared by /api/eibi and worker.ts
// (src/functions/edgeApiCache.js), which answers the cached copy before the
// app starts. Plain module, no imports.

// Cloudflare weakens strong upstream ETags to `W/"…"` on the way through, so a
// client that received `W/"x"` from us must still match a stored `"x"`.
const normalizeEtag = (value) => value?.replace(/^W\//, '').trim();

export function conditionalResponse(req, res) {
  const etag = res.headers.get('ETag');
  const lastMod = res.headers.get('Last-Modified');

  const ifNone = req.headers.get('if-none-match');
  const ifModified = req.headers.get('if-modified-since');

  const etagMatches =
    ifNone && etag && normalizeEtag(ifNone) === normalizeEtag(etag);
  const notModifiedSince =
    !ifNone && ifModified && lastMod && Date.parse(ifModified) >= Date.parse(lastMod);

  if (etagMatches || notModifiedSince) {
    const headers = new Headers({ 'Cache-Control': res.headers.get('Cache-Control') });
    if (etag) headers.set('ETag', etag);
    if (lastMod) headers.set('Last-Modified', lastMod);
    return new Response(null, { status: 304, headers });
  }

  return res;
}
