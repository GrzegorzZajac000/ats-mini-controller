'use client';

import { Check, Copy, Eye, EyeOff } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import IconButton from '@/ui/IconButton/IconButton';
import S from './parts.module.scss';

/**
 * The share password after sharing started. Hidden by default as a standard
 * read-only password input (the browser's own dots; they show the length,
 * which is accepted); Show is a toggle (aria-pressed, one constant name) and
 * swaps in the text as one continuous string (it is typed without spaces).
 * Copied as is. `copied` (a modal dialog's inline feedback) swaps the Copy button's
 * icon for a check; its name stays "Copy password" (the dialog's live region
 * says "Password copied"). `onCopy(value, shown)` tells the owner whether the password is on screen (the
 * failure text differs). Password managers are told to leave the field alone.
 */
export default function SecretField({ label, value, onCopy, copied = false }) {
  const t = useTranslations('Bridge.dialog');
  const labelId = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className={S.secretField}>
      <p id={labelId} className={S.fieldLabel}>{label}</p>
      <div className={S.secret} role="group" aria-labelledby={labelId}>
        {shown ? (
          <span className={S.plain} data-testid="bridge-password">{value}</span>
        ) : (
          <input
            type="password"
            readOnly
            autoComplete="off"
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            data-form-type="other"
            value={value}
            aria-labelledby={labelId}
            className={S.maskedInput}
            data-testid="bridge-password"
          />
        )}
        <IconButton icon={shown ? EyeOff : Eye} label={t('showPassword')} pressed={shown} onClick={() => setShown(v => !v)} />
        <IconButton icon={copied ? Check : Copy} label={t('copyPassword')} onClick={() => onCopy(value, shown)} />
      </div>
    </div>
  );
}
