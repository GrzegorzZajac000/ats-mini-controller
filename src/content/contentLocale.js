// src/content/ ships English and Polish only; every other locale renders the
// English text. That makes the visible content a different language than the
// document, so those parts need a `lang` attribute (WCAG 2.2 SC 3.1.2,
// Language of Parts). Pages/components mark ONLY the content-derived elements —
// the surrounding chrome (headings, back links, CTAs) comes from
// src/i18n/messages and is genuinely in the page's locale.

/** The locale whose content module actually gets rendered for `locale`. */
export function contentLocale(locale) {
  return locale === 'pl' ? 'pl' : 'en';
}

/**
 * `lang` value for content-derived markup: the content's own locale when it
 * differs from the page's, `undefined` (no attribute) when they match.
 */
export function contentLang(locale) {
  const content = contentLocale(locale);
  return content === locale ? undefined : content;
}
