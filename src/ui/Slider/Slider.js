'use client';

import { Minus, Plus } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import cx from '../cx';
import S from './Slider.module.scss';

/**
 * Range with −/+ buttons: the buttons are the single-pointer alternative to
 * dragging (WCAG 2.5.7) and give touch users a 48 px target. The native
 * range keeps arrow-key, Page and Home/End support. `valueText` feeds
 * aria-valuetext; the default reads "35 of 63".
 *
 * onChange(value, source): source is 'decrease' | 'increase' (the buttons)
 * or 'range' (drag or keys on the range), for owners that must treat a
 * single step differently from a drag. `buttonProps` go on both buttons,
 * `rangeProps` on the range (e.g. onPointerDown to track a drag).
 *
 * At an end its button is aria-disabled and a press does nothing, but it
 * stays focusable: a native disabled one dropped focus on <body> under the
 * press that reached the end (WCAG 2.4.3). The look is the disabled one
 * (the styles read both). A caller's own aria-disabled (the shared radio's
 * volume lock) still reaches onChange, which refuses and says why; only
 * `disabled` (the whole slider) is native.
 *
 * `labelledOutside`: the caller labels the range itself (a <label for> on
 * the id it passes in `rangeProps`), so the slider renders no label of its
 * own; `label` still names the −/+ buttons. A hidden label of its own would
 * point at nothing and be read as stray text next to the caller's.
 */
export default function Slider({
  label, labelHidden = false, labelledOutside = false, min = 0, max, step = 1, value, onChange, valueText, showValue = false,
  disabled = false, buttonProps, rangeProps, className,
}) {
  const t = useTranslations('UI');
  const id = useId();
  const clamp = v => Math.min(max, Math.max(min, v));
  const text = valueText ?? t('valueOf', { value, max });
  const atMin = value <= min;
  const atMax = value >= max;
  return (
    <div className={cx(S.slider, className)}>
      {!labelledOutside && <label htmlFor={id} className={labelHidden ? S.hidden : S.label}>{label}</label>}
      <div className={S.row}>
        <button
          type="button"
          className={S.button}
          aria-label={t('decrease', { label })}
          disabled={disabled || undefined}
          aria-disabled={atMin ? 'true' : undefined}
          data-repeatable=""
          {...buttonProps}
          onClick={() => { if (!atMin) onChange(clamp(value - step), 'decrease'); }}
        >
          <Minus className={S.icon} aria-hidden="true" />
        </button>
        <input
          id={id}
          type="range"
          className={S.range}
          min={min}
          max={max}
          step={step}
          value={value}
          aria-valuetext={text}
          disabled={disabled || undefined}
          style={{ '--fill': `${((value - min) / (max - min)) * 100}%` }}
          {...rangeProps}
          onChange={event => onChange(Number(event.target.value), 'range')}
        />
        <button
          type="button"
          className={S.button}
          aria-label={t('increase', { label })}
          disabled={disabled || undefined}
          aria-disabled={atMax ? 'true' : undefined}
          data-repeatable=""
          {...buttonProps}
          onClick={() => { if (!atMax) onChange(clamp(value + step), 'increase'); }}
        >
          <Plus className={S.icon} aria-hidden="true" />
        </button>
        {showValue && <span className={S.value} aria-hidden="true">{value}</span>}
      </div>
    </div>
  );
}
