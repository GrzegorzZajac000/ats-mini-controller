import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withoutForwardedHost } from '@/functions/forwardedHost';
import { routing } from '@/i18n/routing';

const URL_ = 'https://atsminiradio.com/en/guides';

describe('withoutForwardedHost', () => {
  it('returns the same request when no forwarded host is claimed', () => {
    const request = new Request(URL_, { headers: { accept: 'text/html' } });
    expect(withoutForwardedHost(request)).toBe(request);
  });

  it.each(['X-Forwarded-Host', 'x-forwarded-host', 'Forwarded'])('drops %s and keeps the rest', name => {
    const request = new Request(URL_, { headers: { [name]: 'host=evil.example', accept: 'text/html', cookie: 'NEXT_LOCALE=pl' } });
    const clean = withoutForwardedHost(request);
    expect(clean.headers.has('x-forwarded-host')).toBe(false);
    expect(clean.headers.has('forwarded')).toBe(false);
    expect(clean.headers.get('accept')).toBe('text/html');
    expect(clean.headers.get('cookie')).toBe('NEXT_LOCALE=pl');
    expect(clean.url).toBe(URL_);
    expect(clean.method).toBe('GET');
  });

  it('keeps method and body of a POST', async () => {
    const request = new Request('https://atsminiradio.com/api/heard', {
      method: 'POST',
      headers: { 'x-forwarded-host': 'evil.example', 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    const clean = withoutForwardedHost(request);
    expect(clean.method).toBe('POST');
    expect(clean.headers.get('content-type')).toBe('application/json');
    expect(await clean.text()).toBe('{"a":1}');
  });
});

describe('where it is applied', () => {
  it('worker.ts cleans the request before any handler reads it', () => {
    const source = readFileSync('worker.ts', 'utf8');
    const body = source.slice(source.indexOf('async fetch('));
    const cleaned = body.indexOf('withoutForwardedHost(incoming)');
    expect(cleaned).toBeGreaterThan(-1);
    for (const handler of ['probeResponse(', 'handleBridgeRequest(', 'firmwareFileResponse(', 'openNextHandler.fetch(', 'cachedApi(']) {
      expect(body.indexOf(handler)).toBeGreaterThan(cleaned);
    }
    // Nothing in the handler may read the request as it arrived.
    expect(body.slice(cleaned + 30, body.indexOf('async scheduled(')).includes('incoming')).toBe(false);
  });

  it('the middleware writes no hreflang Link header from the request host', () => {
    expect(routing.alternateLinks).toBe(false);
  });
});
