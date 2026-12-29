import { useId } from 'react';
import cx from '../cx';
import S from './Tile.module.scss';

/**
 * Square icon + label button (106×88: mobile More sheet, scan tools). `pressed` makes it a toggle; `disabled` is the native attribute
 * (out of the tab order, greyed out). `disabledReason` keeps it focusable but
 * unavailable instead (aria-disabled): drawn like `disabled`, the reason shown
 * under the label and read as its description, never as part of its name;
 * a press does nothing.
 */
export default function Tile({ icon: Icon, label, pressed, disabledReason, className, onClick, ...rest }) {
  const reasonId = useId();
  const unavailable = Boolean(disabledReason);
  const button = (
    <button
      type="button"
      className={cx(S.tile, pressed && S.pressed, unavailable && S.unavailable, className)}
      aria-pressed={typeof pressed === 'boolean' ? pressed : undefined}
      aria-disabled={unavailable || undefined}
      aria-describedby={unavailable ? reasonId : undefined}
      onClick={unavailable ? undefined : onClick}
      {...rest}
    >
      <Icon className={S.icon} aria-hidden="true" />
      <span className={S.label}>{label}</span>
      {unavailable && <span className={S.reason} aria-hidden="true">{disabledReason}</span>}
    </button>
  );
  if (!unavailable) return button;
  // Out of the button so it is not part of its name; position: absolute, so
  // it takes no cell of a grid of tiles.
  return <>{button}<span id={reasonId} className={S.reasonText}>{disabledReason}</span></>;
}
