import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { sdrFormatter } from '@/functions/sdrFormat';
import { useSdrFormat } from './useSdrFormat';

function inLocale(locale) {
  return function InLocale({ children }) {
    return <NextIntlClientProvider locale={locale} messages={{}} timeZone="UTC">{children}</NextIntlClientProvider>;
  };
}

describe('useSdrFormat', () => {
  it.each([['en', '12.5 kHz'], ['pl', '12,5 kHz'], ['de', '12,5 kHz'], ['it', '12,5 kHz']])(
    'should format in the page locale (%s → %j)',
    (locale, text) => {
      const { result } = renderHook(() => useSdrFormat(), { wrapper: inLocale(locale) });
      expect(result.current.compactHz(12_500)).toBe(text);
    },
  );

  it('should hand back the shared formatter of that locale', () => {
    const { result, rerender } = renderHook(() => useSdrFormat(), { wrapper: inLocale('de') });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    expect(first).toBe(sdrFormatter('de'));
  });
});
