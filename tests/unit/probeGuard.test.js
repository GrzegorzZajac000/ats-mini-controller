import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { probeResponse } from '@/functions/probeGuard';

// 176 "Worker exceeded CPU time limit" errors on 2026-12-04, all in one hour,
// every one a vulnerability scanner asking for /…/phpinfo.php or /…/.env:
// each went through OpenNext to render the 404 page. worker.ts now answers
// them before OpenNext starts.

const req = (path, init) => new Request(`https://atsminiradio.com${path}`, init);

describe('probeResponse', () => {
  it.each([
    '/site/phpinfo.php', '/wp-admin/phpinfo.php', '/index.php', '/xmlrpc.php',
    '/.env', '/postgres/.env', '/config/app/.env', '/.env.production', '/api/.env.local',
    '/.git/config', '/.git/HEAD', '/.aws/credentials', '/.htaccess', '/.svn/entries',
    '/wp-login.php', '/wp-admin/', '/wp-content/plugins/x/readme.txt', '/wp-includes/wlwmanifest.xml',
    '/cgi-bin/luci', '/login.aspx', '/en/x.jsp',
  ])('answers the probe %s with a bare 404', async path => {
    const out = probeResponse(req(path));
    expect(out).toBeInstanceOf(Response);
    expect(out.status).toBe(404);
    expect(await out.text()).toBe('');
  });

  it('answers a Server Action POST (the app has none) with a 404', () => {
    const out = probeResponse(req('/en', { method: 'POST', headers: { 'Next-Action': 'x' } }));
    expect(out?.status).toBe(404);
    // /en is a real page: a shared cache must not keep this 404 for it.
    expect(out.headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    '/', '/en', '/pl/guides', '/en/guides/firmware-update', '/api/solar', '/api/eibi',
    '/.well-known/assetlinks.json', '/sw.js', '/_next/static/chunks/a.js', '/llms.txt',
    '/third-party-licenses.txt', '/data/aviation/v1/index.json', '/en/gear',
    // Look-alikes that are not probes.
    '/en/guides/environment', '/en/guides/wp-something-else', '/envelope', '/en/.environment',
  ])('lets %s through', path => {
    expect(probeResponse(req(path))).toBeNull();
  });

  it('lets an ordinary POST through', () => {
    expect(probeResponse(req('/api/report', { method: 'POST', body: '{}' }))).toBeNull();
  });

  it('never matches a file the site serves', () => {
    // Read from disk, not from git: the test also runs in a copy without .git.
    const files = ['public', 'src/app'].flatMap(dir => readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => `${entry.parentPath}/${entry.name}`));
    expect(files.length).toBeGreaterThan(100);
    const served = files.map(f => '/' + f.replace(/^public\//, ''));
    expect(served.filter(p => probeResponse(req(p)))).toEqual([]);
  });

  it('runs in worker.ts before OpenNext', () => {
    const src = readFileSync('worker.ts', 'utf8').replace(/\/\/.*$/gm, '');
    const fetchBody = src.slice(src.indexOf('async fetch('));
    expect(fetchBody.indexOf('probeResponse(request)')).toBeGreaterThan(-1);
    expect(fetchBody.indexOf('probeResponse(request)')).toBeLessThan(fetchBody.indexOf('openNextHandler.fetch'));
  });
});
