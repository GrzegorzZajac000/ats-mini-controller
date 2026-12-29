import { ChevronRight } from 'lucide-react';
import cx from '../cx';
import S from './ListRow.module.scss';

/**
 * The parts of a ListRow that do not navigate: its content, its classes and
 * the button form. A row that is only ever a button (the RTL-SDR tune sheet's
 * recent list) imports this file, not ListRow, so lazy code does not take the
 * locale Link (next/link + next-intl navigation) with it: a lazy SDR import
 * of that shell code re-partitioned every page's initial chunks (2026-10-15,
 * about +390 B gzip on each page; pinned by
 * tests/unit/sdrInitialChunkImports.test.js).
 */
export function rowContent({ icon: Icon, label, description, trailing }) {
  return (
    <>
      {Icon && <Icon className={S.icon} aria-hidden="true" />}
      <span className={S.text}>
        <span className={S.label}>{label}</span>
        {description && <span className={S.description}>{description}</span>}
      </span>
      {trailing ?? <ChevronRight className={S.chevron} aria-hidden="true" />}
    </>
  );
}

export const rowClasses = (current, className) => cx(S.row, current && S.current, className);

/** ListRow without `href`: a button, with the same markup. */
export default function ListRowButton({ icon, label, description, trailing, current = false, className, ...rest }) {
  return (
    <button type="button" className={rowClasses(current, className)} {...rest}>
      {rowContent({ icon, label, description, trailing })}
    </button>
  );
}
