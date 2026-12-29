'use client';

import { Check, CircleCheck, Copy, Lock } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import QrImage from '../parts/QrImage';
import SecretField from '../parts/SecretField';
import cx from '@/ui/cx';
import S from './ShareDialog.module.scss';

/**
 * The Share dialog while sharing: a status message, the read-only
 * link (selectable text, with Copy: the QR is never the only way to get it),
 * the password hidden by default, the QR code of the link (never of the
 * password) and the lock note.
 */
export default function ActiveView({ link, password, control, copied, onCopyLink, onCopyPassword }) {
  const t = useTranslations('Bridge.dialog');
  const linkId = useId();
  return (
    <>
      <p className={S.status} role="status"><CircleCheck className={S.icon} aria-hidden="true" />{t('activeStatus')}</p>
      <div className={S.linkQr}>
        <div className={S.linkFields}>
          <div className={S.field}>
            <label htmlFor={linkId} className={S.sectionLabel}>{t('link')}</label>
            <Input id={linkId} readOnly value={link} onFocus={e => e.target.select()} end={<IconButton icon={copied === 'link' ? Check : Copy} label={t('copyLink')} size="sm" onClick={() => onCopyLink(link)} />} />
            <p className={S.muted}>{t('linkHint')}</p>
          </div>
        </div>
        <figure className={S.qrColumn}>
          <QrImage link={link} />
          <figcaption className={S.qrCaption}>{t('qrCaption')}</figcaption>
        </figure>
      </div>
      {/* Full dialog width: a long own password wraps anywhere. */}
      <SecretField label={t('password')} value={password} onCopy={onCopyPassword} copied={copied === 'password'} />
      <p className={cx(S.note, S.noteQuiet)}><Lock className={S.icon} aria-hidden="true" />{t(control ? 'activeNoteControl' : 'activeNote')}</p>
    </>
  );
}
