import cx from '../cx';
import S from './StatusChip.module.scss';

/**
 * Connection state pill. The dot SHAPE differs per state
 * (filled / half / ring) and the label says it in words, so the state never
 * rests on colour (WCAG 1.4.1). Not a live region: the owner decides what is
 * announced.
 */
export default function StatusChip({ state = 'disconnected', className, children, ...rest }) {
  return (
    <span className={cx(S.chip, S[state], className)} data-state={state} {...rest}>
      <span className={S.dot} aria-hidden="true" />
      <span className={S.label}>{children}</span>
    </span>
  );
}
