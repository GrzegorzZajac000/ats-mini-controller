import cx from '../cx';
import Spinner from '../Spinner/Spinner';
import S from './Button.module.scss';

const block = event => {
  event.preventDefault();
  event.stopPropagation();
};

/**
 * Text button (Primary, Secondary, Ghost, Danger, Support × Default/Hover/Focus/Disabled).
 *
 * - `disabled` is the native attribute: the button leaves the tab order.
 * - `loading` keeps the button focusable (focus must not vanish mid-action),
 *   sets aria-busy + aria-disabled, ignores clicks and keeps its width.
 * - `as` renders another element or component (e.g. the locale-aware Link)
 *   with the same look; it gets `type` only when it is a <button>.
 * - `icon` / `iconEnd`: a lucide-react component, decorative.
 * - `pressed` (boolean) makes it a toggle: aria-pressed, as on IconButton.
 *   Taken out of `rest` so it never reaches the DOM as an unknown attribute
 *   (React warned "Received `false` for a non-boolean attribute `pressed`").
 */
export default function Button({
  variant = 'secondary',
  size = 'md',
  icon: Icon,
  iconEnd: IconEnd,
  loading = false,
  disabled = false,
  fullWidth = false,
  as: Component = 'button',
  type,
  className,
  children,
  onClick,
  pressed,
  ...rest
}) {
  const isButton = Component === 'button';
  return (
    <Component
      className={cx(S.button, S[variant], S[size], fullWidth && S.full, loading && S.loading, className)}
      {...(isButton ? { type: type ?? 'button', disabled: disabled || undefined } : {})}
      aria-disabled={loading || (!isButton && disabled) || undefined}
      aria-busy={loading || undefined}
      aria-pressed={typeof pressed === 'boolean' ? pressed : undefined}
      onClick={loading || (!isButton && disabled) ? block : onClick}
      {...rest}
    >
      <span className={S.content}>
        {Icon && <Icon className={S.icon} aria-hidden="true" />}
        {children}
        {IconEnd && <IconEnd className={S.icon} aria-hidden="true" />}
      </span>
      {loading && <Spinner className={S.spinner} />}
    </Component>
  );
}
