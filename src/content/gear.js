// Content is per-locale. The bare exports stay pinned to English for callers
// that need a locale-independent view (sitemap slugs, the AliExpress sync —
// product ids/slugs are identical across locales); pages resolve their
// locale's module via getGearContent().
// Explicit `.js` extensions: this module is also imported by the plain-node
// scripts in scripts/ (node ESM does not resolve extensionless specifiers).
import * as en from './en/gear.js';
import * as pl from './pl/gear.js';
import { contentLocale } from './contentLocale.js';
import { GEAR_TRANSLATIONS } from './de/gear.js';

export * from './en/gear.js';

export function getGearContent(locale) {
  return contentLocale(locale) === 'pl' ? pl : en;
}

// The gear page's text. A high-traffic page has German text; the hub and the
// guides' recommendation cards keep reading the locale's content module.
export function getLocalizedGearItem(locale, slug) {
  const item = getGearContent(locale).getGearItem(slug);
  const translation = locale === 'de' ? GEAR_TRANSLATIONS[slug] : undefined;
  if (!item || !translation) return item;
  const { productDescriptions, ...fields } = translation;
  return {
    ...item,
    ...fields,
    products: item.products.map(product => ({
      ...product,
      description: productDescriptions[product.productId] ?? product.description,
    })),
  };
}
