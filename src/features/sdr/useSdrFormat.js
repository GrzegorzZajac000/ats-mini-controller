'use client';

// App code (not a port). The SDR number formatters bound to the page's
// locale: `const fmt = useSdrFormat(); fmt.compactHz(12500)`
// is "12.5 kHz" in English and "12,5 kHz" in Polish, German and Italian.
// The object is shared per locale (sdrFormatter), so it changes only when
// the language does and is safe in dependency lists and memo comparators.
// Code outside a component takes `fmt` (or a locale) as an argument.

import { useLocale } from 'next-intl';
import { sdrFormatter } from '@/functions/sdrFormat';

export function useSdrFormat() {
  return sdrFormatter(useLocale());
}

export default useSdrFormat;
