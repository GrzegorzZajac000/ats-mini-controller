import { defineRouting } from 'next-intl/routing';

// Locale-prefixed routing: every page lives under a locale prefix (/en, /pl,
// /it, /de). English is the default locale; the middleware redirects
// unprefixed URLs (including the old pre-i18n ones) to the negotiated locale.
export const routing = defineRouting({
  locales: ['en', 'pl', 'it', 'de'],
  defaultLocale: 'en',
  localePrefix: 'always',
  // No hreflang `Link` header from the middleware: it is built from the
  // request's X-Forwarded-Host, which any client can set, and page answers are
  // kept in a shared cache (src/functions/edgePageCache.js). Every page states
  // its alternates in the HTML instead (src/functions/pageMetadata.js).
  alternateLinks: false,
});
