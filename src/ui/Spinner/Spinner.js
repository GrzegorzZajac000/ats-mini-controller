import cx from '../cx';
import S from './Spinner.module.scss';

/**
 * Decorative progress ring. Always aria-hidden: the busy state is announced
 * by whoever shows it (aria-busy on the control, a status line).
 */
export default function Spinner({ size = 'md', className }) {
  return (
    <svg className={cx(S.spinner, S[size], className)} viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-motion="">
      <circle className={S.track} cx="12" cy="12" r="9" />
      <path className={S.arc} d="M12 3a9 9 0 0 1 9 9" />
    </svg>
  );
}
