import { ChevronDown } from 'lucide-react';
import cx from '../cx';
import S from './Select.module.scss';

/** Native <select> styled like Input. Keeps native keyboard and mobile pickers. */
export default function Select({ className, children, ref, ...rest }) {
  return (
    <div className={cx(S.box, rest['aria-invalid'] && S.invalid, className)}>
      <select ref={ref} className={S.select} {...rest}>{children}</select>
      <ChevronDown className={S.chevron} aria-hidden="true" />
    </div>
  );
}
