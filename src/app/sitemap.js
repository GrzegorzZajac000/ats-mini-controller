import { SITE_URL } from '@/const/site';
import { routing } from '@/i18n/routing';
// Slugs only: importing the guide or gear content here put a second copy of
// it in the Worker (route handlers have their own chunks; src/content/slugs.js).
import { GUIDE_SLUGS, GEAR_SLUGS } from '@/content/slugs';
import { ON_AIR_BANDS } from '@/content/onAir/bands';
import { GUIDE_UPDATED } from '@/content/guideUpdated';

// lastModified only where a real date exists (guides, src/content/guideUpdated.js):
// stamping every build date would falsely signal fresh content. URLs match the canonical exactly (no trailing slash).
//
// Every page exists once per locale (/en/…, /pl/…); each entry carries hreflang
// alternates with x-default pointing at English, mirroring localeAlternates().
// Slugs are identical across locales, so the English lists are the source of
// truth for paths.
function localizedEntries(path, extra) {
  const languages = Object.fromEntries(
    routing.locales.map((locale) => [locale, `${SITE_URL}/${locale}${path}`])
  );
  languages['x-default'] = `${SITE_URL}/${routing.defaultLocale}${path}`;
  return routing.locales.map((locale) => ({
    url: `${SITE_URL}/${locale}${path}`,
    ...extra,
    alternates: { languages },
  }));
}

export default function sitemap() {
  const pages = [
    ...localizedEntries('', { changeFrequency: 'monthly', priority: 1 }),
    ...localizedEntries('/about', { changeFrequency: 'monthly', priority: 0.8 }),
    ...localizedEntries('/guides', { changeFrequency: 'monthly', priority: 0.7 }),
    ...localizedEntries('/rtl-sdr', { changeFrequency: 'monthly', priority: 0.7 }),
    ...localizedEntries('/firmware', { changeFrequency: 'monthly', priority: 0.7 }),
    ...localizedEntries('/resources', { changeFrequency: 'monthly', priority: 0.6 }),
    // The page is a static shell; what changes daily is the feed the client
    // fetches into it. `daily` describes the content a reader sees, which is
    // what changeFrequency is a hint about — not the build artefact.
    ...localizedEntries('/recently-heard', { changeFrequency: 'daily', priority: 0.6 }),
    ...localizedEntries('/gear', { changeFrequency: 'weekly', priority: 0.7 }),
    ...localizedEntries('/sponsors', { changeFrequency: 'weekly', priority: 0.4 }),
    ...localizedEntries('/support', { changeFrequency: 'yearly', priority: 0.4 }),
    ...localizedEntries('/privacy-policy', { changeFrequency: 'yearly', priority: 0.3 }),
    ...localizedEntries('/terms-of-service', { changeFrequency: 'yearly', priority: 0.3 }),
  ];

  // The list changes every minute, in the reader's browser.
  const onAir = ['', ...ON_AIR_BANDS.map(band => `/${band.slug}`)].flatMap((path) =>
    localizedEntries(`/on-air${path}`, { changeFrequency: 'daily', priority: path ? 0.6 : 0.8 })
  );

  const articles = GUIDE_SLUGS.flatMap((slug) =>
    localizedEntries(`/guides/${slug}`, { changeFrequency: 'monthly', priority: 0.6, lastModified: GUIDE_UPDATED[slug] })
  );

  const gearItems = GEAR_SLUGS.flatMap((slug) =>
    localizedEntries(`/gear/${slug}`, { changeFrequency: 'weekly', priority: 0.6 })
  );

  return [...pages, ...onAir, ...articles, ...gearItems];
}
