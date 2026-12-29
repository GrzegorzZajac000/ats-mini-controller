'use client';

import { Check, Globe } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { routing } from '@/i18n/routing';
import { Link, usePathname } from '@/i18n/navigation';
import Button from '@/ui/Button/Button';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import cx from '@/ui/cx';
import useLocaleSwitch, { LOCALE_LABELS } from '../useLocaleSwitch';
import S from './LanguageMenu.module.scss';

/**
 * Language picker: a disclosure listing each language as a real link to the
 * same page in that language (works without JavaScript; hreflang/lang for
 * search engines and screen-reader pronunciation, SC 3.1.2). With JavaScript
 * the click goes through useLocaleSwitch, which keeps the query string and
 * asks first while the firmware installer is writing to the radio.
 * `variant`: 'code' (header, "EN") or 'name' (footer/drawer, "English").
 */
export default function LanguageMenu({ variant = 'code', align = 'end', placement = 'below', className }) {
  const t = useTranslations('AppShell');
  const pathname = usePathname();
  const { locale, switchTo } = useLocaleSwitch();
  const { open, close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });
  const current = LOCALE_LABELS[locale] ?? locale;

  return (
    <div ref={rootRef} className={cx(S.root, className)}>
      <Button
        variant="ghost"
        icon={Globe}
        {...triggerProps}
        // The name holds the visible "EN" too (label in name, SC 2.5.3).
        aria-label={variant === 'code'
          ? t('language.buttonCode', { language: current, code: locale.toUpperCase() })
          : t('language.button', { language: current })}
      >
        <span lang={locale}>{variant === 'code' ? locale.toUpperCase() : current}</span>
      </Button>
      <div {...panelProps} className={cx(S.panel, S[align], S[placement])} data-motion="" data-open={open || undefined}>
        <ul className={S.list} aria-label={t('language.label')}>
          {routing.locales.map(code => (
            <li key={code}>
              <Link
                href={pathname}
                locale={code}
                lang={code}
                hrefLang={code}
                aria-current={code === locale ? 'true' : undefined}
                className={cx(S.option, code === locale && S.current)}
                onClick={event => {
                  event.preventDefault();
                  if (code === locale || switchTo(code)) close();
                }}
              >
                <span className={S.name}>{LOCALE_LABELS[code] ?? code}</span>
                {code === locale && <Check className={S.check} aria-hidden="true" />}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
