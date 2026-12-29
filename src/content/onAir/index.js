// The text of /on-air and /on-air/<band>. A content module, not a message
// namespace: every namespace in src/i18n/messages travels in the HTML of every
// page, and only these pages read this.
import en from './en.json';
import pl from './pl.json';
import de from './de.json';
import it from './it.json';
import { ON_AIR_BANDS } from './bands';

const TEXT = { en, pl, de, it };

export function getOnAirContent(locale) {
  return TEXT[locale] ?? en;
}

/** One band's range and text, or null for a slug without a page. */
export function getOnAirBand(locale, slug) {
  const band = ON_AIR_BANDS.find(b => b.slug === slug);
  return band ? { ...band, ...getOnAirContent(locale).bands[slug] } : null;
}
