import cx from '../cx';
import S from './Input.module.scss';

/**
 * Text input (sunken fill, border/strong, radius md, 12 px
 * sides, optional leading icon). `end` renders inside the box on the right
 * (a unit toggle, a clear button). The focus ring is drawn around the whole
 * box. `ref` is forwarded to the <input> (React 19 ref-as-prop).
 */
export default function Input({ icon: Icon, end, size = 'md', className, inputClassName, ref, ...rest }) {
  return (
    <div className={cx(S.box, S[size], rest['aria-invalid'] && S.invalid, rest.disabled && S.disabled, className)}>
      {Icon && <Icon className={S.icon} aria-hidden="true" />}
      <input ref={ref} className={cx(S.input, inputClassName)} {...rest} />
      {end && <div className={S.end}>{end}</div>}
    </div>
  );
}
