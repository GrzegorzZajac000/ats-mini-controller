'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import cx from '../cx';
import S from './Stepper.module.scss';

/**
 * Previous/next stepper for a setting the radio cycles through (sunken box, 40 px chevron buttons, mono value). A labelled
 * group; the value is an <output> announced politely when it changes. Pass
 * `previousLabel`/`nextLabel` ("Previous band") when the owner can phrase
 * them better than the generic "{label}: previous". `buttonProps` are spread
 * onto both buttons (e.g. a pacing description, aria-disabled).
 * `live={false}` drops the announcement: the value is a plain <span>, not an
 * <output> (whose implicit role is status, a polite live region even
 * without aria-live). For a value other people change too (the remote
 * bridge's guest view), where only the user's own actions are announced.
 */
export default function Stepper({ label, value, onPrevious, onNext, previousLabel, nextLabel, disabled = false, live = true, buttonProps, className }) {
  const t = useTranslations('UI');
  const Value = live ? 'output' : 'span';
  return (
    <div role="group" aria-label={label} className={cx(S.stepper, disabled && S.disabled, className)}>
      <button
        type="button"
        className={S.button}
        aria-label={previousLabel ?? t('previousValue', { label })}
        disabled={disabled || undefined}
        data-repeatable=""
        {...buttonProps}
        onClick={onPrevious}
      >
        <ChevronLeft className={S.icon} aria-hidden="true" />
      </button>
      <Value className={S.value} aria-live={live ? 'polite' : undefined}>{value}</Value>
      <button
        type="button"
        className={S.button}
        aria-label={nextLabel ?? t('nextValue', { label })}
        disabled={disabled || undefined}
        data-repeatable=""
        {...buttonProps}
        onClick={onNext}
      >
        <ChevronRight className={S.icon} aria-hidden="true" />
      </button>
    </div>
  );
}
