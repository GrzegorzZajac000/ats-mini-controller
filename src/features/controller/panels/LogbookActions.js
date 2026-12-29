'use client';

import { Download, Ellipsis, FileDown, NotebookPen, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import useDemo from '@/demo/useDemo';
import Button from '@/ui/Button/Button';
import MenuButton from '@/ui/MenuButton/MenuButton';
import S from './LogbookActions.module.scss';

/**
 * The logbook panel's action row in the redesign:
 * Log reception (the H key's twin, same 'logbook:logRequest' event), Export
 * with CSV and ADIF, and a More list holding Clear log. The panel body is the
 * current UI's LogbookPanel, which renders this through `host.Actions`.
 */
export default function LogbookActions({ onCsv, onAdif, onClear, hasEntries }) {
  const t = useTranslations('LogbookPanel');
  const tl = useTranslations('Controller.logbook');
  const { connected } = useDeviceControlContext().serial;
  const demo = useDemo();
  return (
    <div className={S.row}>
      <Button variant="primary" icon={NotebookPen} disabled={!connected} aria-disabled={demo || undefined} className={S.log} onClick={() => eventBus.emit('logbook:logRequest')}>
        {t('logButton')}
      </Button>
      <MenuButton
        label={tl('export')}
        icon={Download}
        align="end"
        disabled={!hasEntries}
        items={[
          { id: 'csv', label: tl('exportCsv'), description: tl('exportCsvHint'), icon: Download, onSelect: onCsv },
          { id: 'adif', label: tl('exportAdif'), description: tl('exportAdifHint'), icon: FileDown, onSelect: onAdif },
        ]}
      />
      <MenuButton
        label={tl('more')}
        icon={Ellipsis}
        iconOnly
        align="end"
        items={[{ id: 'clear', label: `${t('clear.action')}…`, icon: Trash2, tone: 'danger', disabled: !hasEntries, onSelect: onClear }]}
      />
    </div>
  );
}
