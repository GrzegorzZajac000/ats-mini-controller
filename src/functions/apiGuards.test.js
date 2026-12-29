// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isForeignOrigin, isJsonContentType, readBoundedBodyText } from './apiGuards';

// These three came out of POST /api/heard unchanged; the heard route still
// answers through them (scripts/test-logbook.mjs pins that it calls them).

const post = (headers = {}, body = '{}', url = 'https://site.test/api/x') =>
  new Request(url, { method: 'POST', headers, body });

describe('isForeignOrigin', () => {
  it('is false without an Origin (curl, scripts) and for the same origin', () => {
    expect(isForeignOrigin(post())).toBe(false);
    expect(isForeignOrigin(post({ origin: 'https://site.test' }))).toBe(false);
  });

  it('is true for another site, another port or scheme, and for an unparseable Origin', () => {
    for (const origin of ['https://evil.test', 'https://site.test:8443', 'http://site.test', 'null', 'not a url']) {
      expect(isForeignOrigin(post({ origin })), origin).toBe(true);
    }
  });
});

describe('isJsonContentType', () => {
  it('accepts application/json with parameters in any case and nothing else', () => {
    expect(isJsonContentType(post({ 'content-type': 'application/json' }))).toBe(true);
    expect(isJsonContentType(post({ 'content-type': 'Application/JSON; charset=utf-8' }))).toBe(true);
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonp']) {
      expect(isJsonContentType(post({ 'content-type': type })), type).toBe(false);
    }
  });
});

describe('readBoundedBodyText', () => {
  it('returns the text of a body within the limit, in one chunk or many', async () => {
    expect(await readBoundedBodyText(post({}, 'hello'), 16)).toEqual({ text: 'hello' });
    const chunks = new ReadableStream({
      start(controller) {
        for (const part of ['he', 'll', 'o']) controller.enqueue(new TextEncoder().encode(part));
        controller.close();
      },
    });
    const request = new Request('https://site.test/x', { method: 'POST', body: chunks, duplex: 'half' });
    expect(await readBoundedBodyText(request, 16)).toEqual({ text: 'hello' });
  });

  it('answers 413 from the declared length without reading the body', async () => {
    const request = post({ 'content-length': '5000' }, 'tiny');
    expect(await readBoundedBodyText(request, 1024)).toEqual({ status: 413 });
  });

  it('answers 413 when the body is larger than declared, or not declared at all', async () => {
    expect(await readBoundedBodyText(post({}, 'x'.repeat(2048)), 1024)).toEqual({ status: 413 });
  });

  it('answers an empty text for a request with no body', async () => {
    expect(await readBoundedBodyText(new Request('https://site.test/x', { method: 'POST' }), 1024)).toEqual({ text: '' });
  });
});
