'use client';

import { Check } from 'lucide-react';
import { useRef } from 'react';
import cx from '../cx';
import { nextIndex } from '../rovingFocus';
import S from './FilterChips.module.scss';

/**
 * Single-choice filter chips ("Topic: All · Getting started · …"). A
 * radiogroup; the selected chip shows a check glyph as well as the fill, so
 * the state is not colour alone (WCAG 1.4.1).
 */
export default function FilterChips({ label, options, value, onChange, className }) {
  const refs = useRef([]);
  const current = Math.max(0, options.findIndex(o => o.value === value));

  const onKeyDown = event => {
    const to = nextIndex(event.key, current, options.map(() => true));
    if (to === null) return;
    event.preventDefault();
    onChange(options[to].value);
    refs.current[to]?.focus();
  };

  return (
    <div role="radiogroup" aria-label={label} className={cx(S.chips, className)} onKeyDown={onKeyDown}>
      {options.map((option, i) => {
        const checked = i === current;
        return (
          <button
            key={option.value}
            ref={el => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={cx(S.chip, checked && S.checked)}
            onClick={() => onChange(option.value)}
          >
            {checked && <Check className={S.icon} aria-hidden="true" />}
            {option.label}
            {option.count != null && <>{' '}<span className={S.count}>{option.count}</span></>}
          </button>
        );
      })}
    </div>
  );
}
