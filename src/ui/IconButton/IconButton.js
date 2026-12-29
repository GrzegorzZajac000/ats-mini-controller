import cx from '../cx';
import S from './IconButton.module.scss';

/**
 * Square icon-only button (Ghost, Secondary, Selected).
 * `label` is required and becomes the accessible name. `pressed` makes it a
 * toggle (aria-pressed) drawn in the Selected style, so state is never
 * conveyed by colour alone to assistive technology.
 */
export default function IconButton({
  icon: Icon,
  label,
  variant = 'ghost',
  size = 'md',
  pressed,
  disabled = false,
  className,
  type = 'button',
  ...rest
}) {
  if (!label) throw new Error('IconButton needs a label');
  const toggle = typeof pressed === 'boolean';
  return (
    <button
      type={type}
      className={cx(S.button, S[toggle && pressed ? 'selected' : variant], S[size], className)}
      aria-label={label}
      aria-pressed={toggle ? pressed : undefined}
      disabled={disabled || undefined}
      {...rest}
    >
      <Icon className={S.icon} aria-hidden="true" />
    </button>
  );
}
