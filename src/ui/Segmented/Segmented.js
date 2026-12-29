'use client';

import { useRef } from 'react';
import cx from '../cx';
import { nextIndex } from '../rovingFocus';
import S from './Segmented.module.scss';

/**
 * Segmented control (sunken track, 3 px inset,
 * selected segment raised). A radiogroup: Tab reaches the selected segment,
 * arrows move AND select, Home/End jump. Name it with `label` (aria-label)
 * or `labelledBy`. `ariaDisabled` marks the group and every segment
 * aria-disabled (still focusable; arrows and clicks neither select nor move
 * focus) and `describedBy` points the group, once, at the reason.
 */
export default function Segmented({ label, labelledBy, options, value, onChange, size = 'md', embedded = false, ariaDisabled = false, describedBy, className }) {
  const refs = useRef([]);
  const current = Math.max(0, options.findIndex(o => o.value === value));
  const enabled = options.map(o => !o.disabled);

  const onKeyDown = event => {
    const to = nextIndex(event.key, current, enabled);
    if (to === null) return;
    event.preventDefault();
    if (ariaDisabled) return; // still focusable, but arrows neither select nor move
    onChange(options[to].value);
    refs.current[to]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-disabled={ariaDisabled || undefined}
      aria-describedby={describedBy}
      className={cx(S.track, S[size], embedded && S.embedded, className)}
      onKeyDown={onKeyDown}
    >
      {options.map((option, i) => {
        const checked = i === current && option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            ref={el => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={i === current ? 0 : -1}
            disabled={option.disabled || undefined}
            aria-disabled={ariaDisabled || undefined}
            className={cx(S.segment, checked && S.selected)}
            onClick={() => { if (!ariaDisabled) onChange(option.value); }}
          >
            {Icon && <Icon className={S.icon} aria-hidden="true" />}
            <span className={option.iconOnly ? S.srOnly : undefined}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
