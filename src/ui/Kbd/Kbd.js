import cx from '../cx';
import S from './Kbd.module.scss';

/** A key or key chord as shown to the user. */
export default function Kbd({ className, children, ...rest }) {
  return <kbd className={cx(S.kbd, className)} {...rest}>{children}</kbd>;
}
