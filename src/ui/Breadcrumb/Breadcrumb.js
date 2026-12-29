import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import cx from '../cx';
import S from './Breadcrumb.module.scss';

/**
 * Breadcrumb trail: nav landmark + ordered list, the last item is the current
 * page (aria-current, not a link). Items: [{ label, href }]; an item without
 * href (a section with no page of its own) is plain text.
 */
export default function Breadcrumb({ items, className }) {
  const t = useTranslations('UI');
  return (
    <nav aria-label={t('breadcrumb')} className={cx(S.nav, className)}>
      <ol className={S.list}>
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <li key={item.href ?? item.label} className={S.item}>
              {last && <span aria-current="page" className={S.current}>{item.label}</span>}
              {!last && item.href && <Link href={item.href} className={S.link}>{item.label}</Link>}
              {/* A grouping with no page of its own ("Learn"). */}
              {!last && !item.href && <span className={S.group}>{item.label}</span>}
              {!last && <ChevronRight className={S.separator} aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
