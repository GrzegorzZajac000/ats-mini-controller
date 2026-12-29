import { SITE_NAME } from '@/const/site';
import { routing } from '@/i18n/routing';

// Site-wide OG image, a plain static asset (public/opengraph-image.png). It is
// deliberately NOT the `app/opengraph-image.png` file convention: that file sits
// above the [locale] root layout, so the root-level `_not-found` route inherited
// it without a metadataBase — `next build` warned and the built 404 page shipped
// `og:image` pointing at http://localhost:3000. It also never reached the home
// page, whose layout `openGraph` object replaced it. Every page references this
// path explicitly instead (the layout and pageSocialMetadata).
export const OG_IMAGE = '/opengraph-image.png';

// next-intl locale → og:locale value.
export const OG_LOCALES = { en: 'en_US', pl: 'pl_PL', it: 'it_IT', de: 'de_DE' };

/**
 * Canonical + hreflang alternates for a locale-prefixed page.
 *
 * @param {string} locale active locale (one of routing.locales)
 * @param {string} [path] path WITHOUT the locale prefix (e.g. '/guides'); '' = home
 */
export function localeAlternates(locale, path = '') {
  const languages = Object.fromEntries(
    routing.locales.map((code) => [code, `/${code}${path}`])
  );
  languages['x-default'] = `/${routing.defaultLocale}${path}`;
  return {
    canonical: `/${locale}${path}`,
    languages,
  };
}

/**
 * Build the `openGraph` + `twitter` metadata for a content sub-page.
 *
 * Next.js REPLACES (does not deep-merge) the root layout's `openGraph`/`twitter`
 * when a page declares its own. A page that set `openGraph` without `images`
 * therefore dropped the site-wide og:image entirely, and a `twitter` without
 * `card` fell back to the small `summary` card — exactly on the pages built for
 * social/search visibility. Centralising the full object here keeps siteName,
 * locale, the OG image and the large Twitter card on every sub-page.
 *
 * @param {{ type?: string, url: string, title: string, description: string, locale?: string }} opts
 *        `title` is the exact og/twitter title (already including any suffix);
 *        `url` includes the locale prefix; `locale` is the next-intl locale.
 */
export function pageSocialMetadata({ type = 'website', url, title, description, locale = 'en' }) {
  return {
    openGraph: {
      type,
      url,
      siteName: SITE_NAME,
      locale: OG_LOCALES[locale] || OG_LOCALES.en,
      title,
      description,
      images: [OG_IMAGE],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [OG_IMAGE],
    },
  };
}
