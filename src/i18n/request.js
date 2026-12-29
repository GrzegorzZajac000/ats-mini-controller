import { getRequestConfig } from 'next-intl/server';
import { hasLocale } from 'next-intl';
import { routing } from './routing';

// Resolves the active locale from the [locale] URL segment. Metadata routes
// outside [locale] (manifest.js) have no segment and fall back to the default.
export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested) ? requested : routing.defaultLocale;

  return {
    locale,
    // One file per locale, not the directory: a template import of the whole
    // directory pulled every JSON of every locale into the Worker (~300 KiB).
    messages: (await import(`./messages/${locale}/index.js`)).default,
  };
});
