'use client';

import { Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import { slotLabel } from '../MemorySlotRow/MemorySlotRow';

/**
 * "Delete slot NN?" — an alertdialog over the edit dialog. Cancel has the
 * initial focus (the safe choice). Deleting empties the slot in the local
 * list; the radio keeps it until the next Upload, and the text says so.
 */
export default function DeleteSlotDialog({ number, onConfirm, onCancel }) {
  const t = useTranslations('Controller.memory');
  const cancelRef = useRef(null);
  const open = number != null;
  const [shown, setShown] = useState(null);
  if (open && shown !== number) setShown(number);

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      role="alertdialog"
      size="sm"
      titleIcon={Trash2}
      titleIconTone="danger"
      title={t('deleteTitle', { number: slotLabel(shown ?? 0) })}
      description={t('deleteDescription')}
      initialFocusRef={cancelRef}
      footer={(
        <>
          <Button ref={cancelRef} onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="danger" onClick={onConfirm}>{t('delete')}</Button>
        </>
      )}
    />
  );
}
