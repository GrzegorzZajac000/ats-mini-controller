import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const intl = vi.hoisted(() => ({ handler: vi.fn() }));
vi.mock('next-intl/middleware', () => ({ default: () => intl.handler }));

import middleware from './middleware';

const request = path => new NextRequest(`https://atsminiradio.com${path}`);
const redirectTo = (path, status = 307) => NextResponse.redirect(`https://atsminiradio.com${path}`, status);

describe('locale redirects', () => {
  beforeEach(() => intl.handler.mockReset());

  it('moves a path without a locale permanently, uncached', () => {
    intl.handler.mockReturnValue(redirectTo('/pl/about'));
    const response = middleware(request('/about'));
    expect(response.status).toBe(308);
    expect(response.headers.get('location')).toBe('https://atsminiradio.com/pl/about');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps the root a temporary, language-negotiating redirect', () => {
    intl.handler.mockReturnValue(redirectTo('/pl'));
    expect(middleware(request('/')).status).toBe(307);
  });

  it('leaves a page that needs no redirect alone', () => {
    const next = NextResponse.next();
    intl.handler.mockReturnValue(next);
    expect(middleware(request('/en/about'))).toBe(next);
  });
});
