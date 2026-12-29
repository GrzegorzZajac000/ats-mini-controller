'use client';

import { Pencil, Play, Plus } from 'lucide-react';
import { memo } from 'react';
import { useTranslations } from 'next-intl';
import Badge from '@/ui/Badge/Badge';
import IconButton from '@/ui/IconButton/IconButton';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { frequencyText } from '../format';
import S from './MemorySlotRow.module.scss';

export const slotLabel = number => String(number).padStart(2, '0');

/**
 * One memory slot (filled or empty). The title is the
 * slot's name (`name`: stored on the radio, 2.42+, or the EiBi station on
 * that frequency, then `nameFromEibi`; see slotTitle), otherwise the
 * frequency. Filled: tune and
 * edit. Empty: "+" stores the radio's current frequency here (the edit
 * dialog opens pre-filled from the live radio, as Edit always does).
 *
 * The last button keeps its place in both states (tune is the one that comes
 * and goes), so after a delete the element focus returns to is still there.
 * Without `onEdit` (the radio dock's short list) the row only tunes.
 */
function MemorySlotRow({ number, slot, name, nameFromEibi = true, empty, canTune, canEdit, onTune, onEdit }) {
  const t = useTranslations('Controller.memory');
  const freq = empty ? '' : frequencyText(slot.frequency, slot.mode);
  // Named (on the radio or from the EiBi schedule): the name is the title
  // and the frequency joins the meta line, as in a one-line row.
  const where = empty ? '' : [name && freq, slot.mode, slot.band].filter(Boolean).join(' · ');
  return (
    <li className={cx(S.row, empty && S.empty)} data-track="memory-row">
      <span className={S.number}><VisuallyHidden>{t('slot')} </VisuallyHidden>{slotLabel(number)}</span>
      <div className={S.text}>
        <span className={S.name} title={name && nameFromEibi ? t('nameFromEibi') : undefined}>{empty ? t('emptyName') : name || freq}</span>
        <span className={S.meta}>
          {empty ? t('emptyHint') : where}
          {slot?.modified && <Badge tone="info" className={S.badge}>{t('modified')}</Badge>}
        </span>
      </div>
      {!empty && (
        <IconButton
          icon={Play}
          label={name ? t('tuneSlotNamed', { number, name, freq, mode: slot.mode }) : t('tuneSlot', { number, freq, mode: slot.mode })}
          disabled={!canTune}
          onClick={onTune}
        />
      )}
      {onEdit && (
        <IconButton
          icon={empty ? Plus : Pencil}
          label={empty ? t('storeHere', { number }) : t('editSlot', { number })}
          disabled={!canEdit}
          onClick={onEdit}
        />
      )}
    </li>
  );
}

export default memo(MemorySlotRow);
