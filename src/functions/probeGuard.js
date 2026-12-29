// Answers vulnerability-scanner probes in worker.ts, before OpenNext starts.
//
// Scanners walk lists like /…/phpinfo.php and /…/.env. The site has no such
// files, but each probe still went through OpenNext to render the 404 page:
// one burst on 2026-12-04 gave 176 "Worker exceeded CPU time limit" errors in
// an hour. A bare 404 costs next to nothing. Server Action POSTs are refused
// the same way: the app has no Server Actions, so a `Next-Action` header is
// always a probe. Imported by worker.ts: no imports.

const PROBE_PATH = new RegExp([
  // Server-side scripts of other stacks.
  String.raw`\.(php\d?|aspx?|jsp|cgi)$`,
  String.raw`(^|/)cgi-bin(/|$)`,
  // Dot files and folders holding secrets.
  String.raw`(^|/)\.(env|git|svn|hg|aws|ssh|htaccess|htpasswd|DS_Store)([./]|$)`,
  // WordPress.
  String.raw`(^|/)wp-(admin|content|includes|login|json)([./]|$)`,
].join('|'), 'i');

/** A bare 404 for a probe, else null. */
export function probeResponse(request) {
  const { pathname } = new URL(request.url);
  if (PROBE_PATH.test(pathname)) {
    return new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=86400' } });
  }
  // A real page's URL: never cacheable, since nothing varies on the header.
  if (request.headers.has('next-action')) {
    return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
  }
  return null;
}
