import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import cx from '@/ui/cx';
import S from './PrevNext.module.scss';

/**
 * Previous / next article. Each card is one link
 * whose name is the direction plus the title, in reading order.
 */
export default function PrevNext({ label, previous, next, lang }) {
  if (!previous && !next) return null;
  const card = (item, dir) => (
    <Link href={item.href} className={cx(S.card, S[dir])} rel={dir === 'previous' ? 'prev' : 'next'}>
      {dir === 'previous' && <ChevronLeft className={S.icon} aria-hidden="true" />}
      <span className={S.text}>
        <span className={S.kicker}>{item.kicker}</span>
        <span className={S.title} lang={item.lang ?? lang}>{item.title}</span>
      </span>
      {dir === 'next' && <ChevronRight className={S.icon} aria-hidden="true" />}
    </Link>
  );
  return (
    <nav aria-label={label} className={S.nav}>
      {previous ? card(previous, 'previous') : <span />}
      {next ? card(next, 'next') : <span />}
    </nav>
  );
}
