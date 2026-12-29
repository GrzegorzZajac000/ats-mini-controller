import createMiddleware from 'next-intl/middleware';
import { NextResponse } from 'next/server';
import { routing } from '@/i18n/routing';

// Locale negotiation + redirect to the locale prefix (/en, /pl, /it, /de).
// Order: NEXT_LOCALE cookie (set by the language switcher) → Accept-Language
// → defaultLocale.
const intlMiddleware = createMiddleware(routing);

// A path without a locale prefix (/about, /guides/rds, kept alive by old links)
// has moved for good, so tell crawlers with a 308. The target still depends on
// the visitor's language, hence no-store: a browser must not keep one answer.
// `/` stays a temporary redirect: it is the language-negotiating entry point.
export default function middleware(request) {
  const response = intlMiddleware(request);
  if (response.status !== 307 || request.nextUrl.pathname === '/') return response;
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'no-store');
  return new NextResponse(null, { status: 308, headers });
}

export const config = {
  // Skip /api, Next internals and anything with a file extension (static
  // assets, sitemap.xml, llms.txt, sw.js, manifest.webmanifest, icons…).
  matcher: '/((?!api|_next|.*\\..*).*)',
};
