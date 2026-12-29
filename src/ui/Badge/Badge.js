import cx from '../cx';
import S from './Badge.module.scss';

/** Small text label (Neutral, Accent, Support, Danger, Info). Always text, never colour alone. */
export default function Badge({ tone = 'neutral', icon: Icon, className, children, ...rest }) {
  return (
    <span className={cx(S.badge, S[tone], className)} {...rest}>
      {Icon && <Icon className={S.icon} aria-hidden="true" />}
      {children}
    </span>
  );
}
