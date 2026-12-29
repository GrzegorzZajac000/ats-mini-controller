'use client';

import { useId } from 'react';
import cx from '../cx';
import S from './Field.module.scss';

/**
 * Label + control + hint + error, wired for assistive technology: the
 * control gets the id, aria-describedby (hint and error) and aria-invalid.
 * `children` is a function receiving those props:
 *   <Field label="Frequency" hint="…">{p => <Input {...p} />}</Field>
 * The error is a role="alert" only while it is the result of something the
 * user just did; pass `errorLive={false}` for a static validation message.
 */
export default function Field({ label, hint, error, errorLive = true, labelHidden = false, className, children }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : null;
  const errorId = error ? `${id}-error` : null;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cx(S.field, className)}>
      <label htmlFor={id} className={cx(S.label, labelHidden && S.hidden)}>{label}</label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {error && <p id={errorId} className={S.error} role={errorLive ? 'alert' : undefined}>{error}</p>}
      {hint && <p id={hintId} className={S.hint}>{hint}</p>}
    </div>
  );
}
