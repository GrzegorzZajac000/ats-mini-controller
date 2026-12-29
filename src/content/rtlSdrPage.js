// The text of /rtl-sdr. A content module, not a message namespace: every
// namespace in src/i18n/messages travels to the browser in the HTML of every
// page (+2.1 KB gzip measured), and only this server-rendered page reads these.
import en from './rtlSdr/en.json';
import pl from './rtlSdr/pl.json';
import it from './rtlSdr/it.json';
import de from './rtlSdr/de.json';

const PAGES = { en, pl, it, de };

export function getRtlSdrPage(locale) {
  return PAGES[locale] ?? en;
}
