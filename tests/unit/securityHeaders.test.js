// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config.mjs';
import { SECURITY_HEADERS, withSecurityHeaders } from '@/const/securityHeaders';

describe('security headers', () => {
  it('every answer of the app carries them', async () => {
    const rules = await nextConfig.headers();
    const all = rules.find(rule => rule.source === '/:path*');
    expect(all).toBeDefined();
    const headers = Object.fromEntries(all.headers.map(h => [h.key.toLowerCase(), h.value]));
    expect(headers['strict-transport-security']).toMatch(/^max-age=(\d+)$/);
    expect(Number(headers['strict-transport-security'].split('=')[1])).toBeGreaterThanOrEqual(15_552_000);
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'self'");
  });

  it('the discovery links stay on the start pages', async () => {
    const rules = await nextConfig.headers();
    for (const source of ['/', '/en', '/pl']) {
      expect(rules.find(rule => rule.source === source)?.headers.map(h => h.key)).toEqual(['Link']);
    }
  });

  it('nothing names the framework, and static files are not sniffed', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(readFileSync('public/_headers', 'utf8')).toMatch(/^\/\*\n {2}X-Content-Type-Options: nosniff$/m);
  });
});

describe('withSecurityHeaders (the Worker\'s last step)', () => {
  const names = SECURITY_HEADERS.map(h => h.key);

  it('adds every header to an answer that has none, and keeps status, headers and body', async () => {
    const res = withSecurityHeaders(Response.json({ ok: true }, { status: 404, headers: { 'X-Edge-Cache': 'HIT' } }));
    for (const { key, value } of SECURITY_HEADERS) expect(res.headers.get(key)).toBe(value);
    expect(res.status).toBe(404);
    expect(res.headers.get('x-edge-cache')).toBe('HIT');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('covers a redirect and a bodyless answer', () => {
    for (const res of [new Response(null, { status: 308, headers: { Location: '/en/about' } }), new Response(null, { status: 204 })]) {
      const out = withSecurityHeaders(res);
      expect(names.every(name => out.headers.has(name))).toBe(true);
      expect(out.status).toBe(res.status);
    }
    expect(withSecurityHeaders(new Response(null, { status: 308, headers: { Location: '/en/about' } })).headers.get('location')).toBe('/en/about');
  });

  it('leaves a stricter value an answer already set', () => {
    const res = withSecurityHeaders(new Response('x', { headers: { 'X-Frame-Options': 'DENY' } }));
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('hands a WebSocket upgrade back untouched', () => {
    const upgrade = { status: 101, webSocket: {}, headers: new Headers() };
    expect(withSecurityHeaders(upgrade)).toBe(upgrade);
  });

  it('worker.ts passes every answer through it', () => {
    const source = readFileSync('worker.ts', 'utf8');
    const fetchBody = source.slice(source.indexOf('async fetch('), source.indexOf('async answer('));
    expect(fetchBody).toContain('return withSecurityHeaders(await handler.answer(incoming, env, ctx));');
    // One way out of fetch: no branch answers past the wrapper.
    expect(fetchBody.match(/return /g)).toHaveLength(1);
  });

  it('next.config.mjs serves the same list', async () => {
    const all = (await nextConfig.headers()).find(rule => rule.source === '/:path*');
    expect(all.headers).toEqual(SECURITY_HEADERS.map(({ key, value }) => ({ key, value })));
  });
});
