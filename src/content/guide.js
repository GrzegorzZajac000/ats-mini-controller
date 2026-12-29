// Content is per-locale. The bare exports stay pinned to English for callers
// that need a locale-independent view (generateStaticParams; the sitemap reads
// src/content/slugs.js so no guide text reaches its route chunks —
// slugs are identical across locales); pages resolve their locale's module
// via getGuideContent().
import * as en from './en/guide.js';
import * as pl from './pl/guide.js';
import { contentLocale } from './contentLocale.js';
import { GUIDE_TRANSLATIONS } from './de/guide.js';

export * from './en/guide.js';

export function getGuideContent(locale) {
  return contentLocale(locale) === 'pl' ? pl : en;
}

// The article page's text. The high-traffic guides have German text; the hub,
// the pager and search list those by their German titles.
export function getLocalizedArticle(locale, slug) {
  const article = getGuideContent(locale).getArticle(slug);
  const translation = locale === 'de' ? GUIDE_TRANSLATIONS[slug] : undefined;
  return article && translation ? { ...article, ...translation } : article;
}

// Every guide of the locale in order, translated ones in the page's language.
export function getLocalizedArticles(locale) {
  return getGuideContent(locale).GUIDE_ARTICLES.map(article => getLocalizedArticle(locale, article.slug));
}
