'use client';

import { Pencil, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import BAND_FREQUENCY_RANGES, { formatMHz, getBandRange, toDeviceBandName } from '@/const/bands';
import { hasCwMode } from '@/const/radioTraits';
import { MEMORY_NAME_MAX } from '@/functions/memoryNames';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import Segmented from '@/ui/Segmented/Segmented';
import Select from '@/ui/Select/Select';
import { slotLabel } from '../MemorySlotRow/MemorySlotRow';
import S from './EditSlotDialog.module.scss';

const MODES = ['AM', 'LSB', 'USB', 'FM'].map(mode => ({ value: mode, label: mode }));
// Offered only once the radio has shown the mode (RESONIK), or for a slot already in it.
const MODES_WITH_CW = [...MODES.slice(0, 3), { value: 'CW', label: 'CW' }, MODES[3]];
const UNITS = ['Hz', 'kHz', 'MHz'].map(unit => ({ value: unit, label: unit }));

/**
 * Edit one memory slot: band, mode, frequency, and on firmware 2.42+
 * (`names`, capabilities.memory.names) a name. It opens pre-filled from the
 * live radio (useMemorySlots.handleEditSlot, "VFO → memory"), validates
 * against the band this firmware enforces, and changes only the local list:
 * Upload writes it. An existing slot can be deleted from here (a confirmation
 * stacks on top; see DeleteSlotDialog).
 */
export default function EditSlotDialog({ memory, firmwareType, connected, names = false, onDelete }) {
  const t = useTranslations('Controller.memory');
  const tm = useTranslations('MemorySidebar.editModal');
  const ids = useId();
  const frequencyRef = useRef(null);
  const {
    memorySlots, editingSlot, setEditingSlot, frequencyUnit, selectedBand, setSelectedBand,
    selectedMode, setSelectedMode, frequencyValue, setFrequencyValue, validationError,
    slotName, setSlotName, nameError, handleUnitChange, validateAndSave,
  } = memory;

  const open = editingSlot !== null;
  const slot = open ? memorySlots[editingSlot] : null;
  const number = slot?.slotNumber ?? (open ? editingSlot + 1 : null);
  // What the dialog shows is kept while it animates out, when editingSlot
  // is already null.
  const [shown, setShown] = useState({ number: null, existing: false });
  const existing = Boolean(slot?.frequency > 0 && slot?.band && slot?.mode);
  if (open && (shown.number !== number || shown.existing !== existing)) setShown({ number, existing });

  const close = () => setEditingSlot(null);
  const submit = event => {
    event.preventDefault();
    validateAndSave({
      frequency: frequencyValue, unit: frequencyUnit, band: selectedBand, mode: selectedMode,
      ...(names ? { name: slotName } : {}),
    });
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      titleIcon={Pencil}
      title={t('editTitle', { number: slotLabel(shown.number ?? 0) })}
      description={t('editDescription')}
      initialFocusRef={frequencyRef}
      footer={(
        <>
          {shown.existing && (
            <Button variant="danger" icon={Trash2} className={S.delete} disabled={!connected} onClick={onDelete}>
              {t('delete')}
            </Button>
          )}
          <Button onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" form={`${ids}-form`}>{t('saveSlot')}</Button>
        </>
      )}
    >
      <form id={`${ids}-form`} className={S.form} onSubmit={submit} noValidate>
        <Field label={tm('band')}>
          {props => (
            <Select {...props} value={selectedBand} onChange={event => setSelectedBand(event.target.value)}>
              <option value="">{tm('selectBand')}</option>
              {/* value = table key, label = the name the radio shows ('15M_SW'
                  is ours, not the radio's); the range is this firmware's. */}
              {Object.keys(BAND_FREQUENCY_RANGES).map(key => {
                const range = getBandRange(key, firmwareType);
                return (
                  <option key={key} value={key}>
                    {toDeviceBandName(key)} {tm('bandRange', { min: formatMHz(range.min), max: formatMHz(range.max) })}
                  </option>
                );
              })}
            </Select>
          )}
        </Field>

        <div className={S.group}>
          <span id={`${ids}-mode`} className={S.label}>{tm('mode')}</span>
          <Segmented labelledBy={`${ids}-mode`} options={hasCwMode() || selectedMode === 'CW' ? MODES_WITH_CW : MODES} value={selectedMode} onChange={setSelectedMode} />
        </div>

        <Field label={tm('frequency')} error={validationError || undefined}>
          {props => (
            <Input
              {...props}
              ref={frequencyRef}
              inputMode="decimal"
              autoComplete="off"
              value={frequencyValue}
              onChange={event => setFrequencyValue(event.target.value)}
              onKeyDown={event => event.stopPropagation()}
              placeholder={frequencyUnit === 'MHz' ? tm('freqPlaceholderMHz') : frequencyUnit === 'kHz' ? tm('freqPlaceholderKHz') : tm('freqPlaceholderHz')}
              end={<Segmented size="sm" label={tm('frequencyUnit')} options={UNITS} value={frequencyUnit} onChange={handleUnitChange} />}
            />
          )}
        </Field>

        {names && (
          <Field label={tm('name')} hint={tm('nameHint', { max: MEMORY_NAME_MAX })} error={nameError || undefined}>
            {props => (
              <Input
                {...props}
                autoComplete="off"
                spellCheck={false}
                maxLength={MEMORY_NAME_MAX}
                value={slotName}
                onChange={event => setSlotName(event.target.value)}
                onKeyDown={event => event.stopPropagation()}
              />
            )}
          </Field>
        )}
      </form>
    </Dialog>
  );
}
