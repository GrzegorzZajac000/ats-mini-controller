'use client';

import { useId } from 'react';
import cx from '../cx';
import S from './Switch.module.scss';

/**
 * On/off switch (40×24). A <button role="switch"> labelled by
 * a real <label>, so clicking the text toggles it too. On and Off differ by
 * knob position and fill, plus the aria-checked state. `ariaDisabled` keeps
 * an unavailable switch focusable (aria-disabled + the description as the
 * reason) instead of removing it from the tab order.
 */
export default function Switch({ checked, onChange, label, description, disabled = false, ariaDisabled = false, className }) {
  const id = useId();
  const descriptionId = description ? `${id}-description` : undefined;
  return (
    <div className={cx(S.row, className)}>
      <div className={S.text}>
        <label htmlFor={id} className={S.label}>{label}</label>
        {description && <p id={descriptionId} className={S.description}>{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={descriptionId}
        disabled={disabled || undefined}
        aria-disabled={ariaDisabled || undefined}
        className={cx(S.switch, checked && S.on, ariaDisabled && S.locked)}
        onClick={() => { if (!ariaDisabled) onChange(!checked); }}
      >
        <span className={S.knob} aria-hidden="true" data-motion="" />
      </button>
    </div>
  );
}
