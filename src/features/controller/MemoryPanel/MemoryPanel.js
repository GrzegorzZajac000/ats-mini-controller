'use client';

import { Download, Save, Search, Upload } from 'lucide-react';
import { useDeferredValue, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Input from '@/ui/Input/Input';
import { indexEibiByKHz, slotTitle } from '@/functions/eibiSlotName';
import useUtcMinute from '@/hooks/useUtcMinute';
import { frequencyText } from '../format';
import MemorySlotRow, { slotLabel } from '../MemorySlotRow/MemorySlotRow';
import S from './MemoryPanel.module.scss';

const isEmptySlot = slot => !slot || !slot.band || !slot.mode || !slot.frequency || slot.frequency <= 0;

// What a search matches: the slot number (7 or 07), the station name, the
// frequency as shown and as typed (9580, 9.58), band and mode.
function haystack(number, slot, name) {
  const parts = [String(number), slotLabel(number), name];
  if (!isEmptySlot(slot)) {
    const khz = slot.frequency / 1000;
    parts.push(frequencyText(slot.frequency, slot.mode), String(khz), String(khz / 1000), slot.band, slot.mode);
  }
  return parts.join(' ').toLowerCase().replace(/\u202f/g, ' ');
}

/**
 * The Memory tab: Save / Load / Upload, a search over the slots, a one-line
 * summary and every slot the firmware has, each
 * named after its EiBi station when the schedule has one on that frequency.
 * Same memory domain as the current UI's MemorySidebar; edits stay local
 * until Upload writes them to the radio.
 */
export default function MemoryPanel({ memory, capacity, connected, canTune, onPlaySlot, onEditSlot, eibiStations }) {
  const t = useTranslations('Controller.memory');
  const ids = useId();
  const fileRef = useRef(null);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const { memorySlots, isUploading, uploadProgress, handleSave, handleLoad, handleUpload } = memory;

  // memorySlots is not positional (EiBi "Save" and "add new" append): match
  // by slotNumber, once per change instead of a find per row.
  const bySlot = useMemo(() => {
    const map = new Map();
    memorySlots.forEach((slot, arrayIndex) => {
      if (slot?.slotNumber != null) map.set(slot.slotNumber, { slot, arrayIndex });
    });
    return map;
  }, [memorySlots]);

  const eibiIndex = useMemo(() => indexEibiByKHz(eibiStations), [eibiStations]);
  const minute = useUtcMinute(eibiIndex.size > 0);
  const rows = useMemo(() => Array.from({ length: capacity }, (_, i) => {
    const number = i + 1;
    const entry = bySlot.get(number);
    const empty = isEmptySlot(entry?.slot);
    const { name, fromEibi } = empty ? { name: '', fromEibi: false } : slotTitle(eibiIndex, entry.slot, minute * 60000);
    return { number, slot: entry?.slot, name, fromEibi, arrayIndex: entry ? entry.arrayIndex : -1, empty };
  }), [bySlot, capacity, eibiIndex, minute]);

  const used = rows.filter(row => !row.empty).length;
  const modified = memorySlots.filter(slot => slot?.modified).length;
  const needle = deferredQuery.trim().toLowerCase();
  const shown = needle ? rows.filter(row => !row.empty && haystack(row.number, row.slot, row.name).includes(needle)) : rows;

  return (
    <div className={S.panel}>
      <div className={S.toolbar}>
        <Button icon={Save} className={S.action} disabled={memorySlots.length === 0} title={t('saveTitle')} onClick={handleSave}>
          {t('save')}
        </Button>
        <Button icon={Download} className={S.action} disabled={!connected} title={t('loadTitle')} onClick={() => fileRef.current?.click()}>
          {t('load')}
        </Button>
        <Button icon={Upload} className={S.action} disabled={!connected} loading={isUploading} title={t('uploadTitle')} onClick={handleUpload}>
          {t('upload')}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          onChange={event => {
            const file = event.target.files?.[0];
            if (file) handleLoad(file);
            event.target.value = '';
          }}
        />
      </div>

      <div className={S.search}>
        <label htmlFor={`${ids}-q`} className={S.srOnly}>{t('searchLabel')}</label>
        <Input
          id={`${ids}-q`}
          type="search"
          icon={Search}
          autoComplete="off"
          placeholder={t('searchPlaceholder')}
          value={query}
          onChange={event => setQuery(event.target.value)}
          // The controller's single-key shortcuts must not fire while typing.
          onKeyDown={event => event.stopPropagation()}
        />
      </div>

      <p className={S.summary}>
        {t('summary', { used, total: capacity })}
        {modified > 0 && <> · <span className={S.pending}>{t('pending', { count: modified })}</span></>}
      </p>
      {/* One polite region: the upload's start (once, not per slot) and the
          search result count. The progress itself is visible text only. */}
      <p className={S.srOnly} role="status">
        {isUploading ? t('uploading') : needle ? t('matches', { count: shown.length }) : ''}
      </p>
      {isUploading && uploadProgress && (
        <p className={S.progress}>{t('uploadProgress', { current: uploadProgress.current, total: uploadProgress.total })}</p>
      )}

      {shown.length === 0 ? (
        <p className={S.noMatch}>{t('noMatch', { query: deferredQuery.trim() })}</p>
      ) : (
        <ul className={S.list} aria-label={t('listLabel')}>
          {shown.map(row => (
            <MemorySlotRow
              key={row.number}
              number={row.number}
              slot={row.slot}
              name={row.name}
              nameFromEibi={row.fromEibi}
              empty={row.empty}
              canTune={canTune}
              canEdit={connected}
              onTune={() => onPlaySlot(row.slot)}
              onEdit={() => onEditSlot(row)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
