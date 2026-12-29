import cx from '../cx';
import S from './Readout.module.scss';

/**
 * Label over value (Overline + Mono/Default, tabular
 * digits). A term/definition pair: render inside <ReadoutList> (a <dl>).
 * Live readouts are never animated and never live regions.
 */
export default function Readout({ label, value, className }) {
  return (
    <div className={cx(S.readout, className)}>
      <dt className={S.label}>{label}</dt>
      <dd className={S.value}>{value}</dd>
    </div>
  );
}

export function ReadoutList({ className, children, ...rest }) {
  return <dl className={cx(S.list, className)} {...rest}>{children}</dl>;
}
