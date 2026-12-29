'use client';

// App code (not a port). The presets' two dialogs: "Save a
// preset" and "Presets", where saved ones are renamed and
// deleted. Built-ins are read-only: no Rename, no Delete.

import { Check, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { MAX_PRESETS, MAX_PRESET_NAME } from '@/sdr/presets';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Switch from '@/ui/Switch/Switch';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrFormat } from '../useSdrFormat';
import { presetLabel, presetSummary } from './PresetMenu';
import S from './PresetDialog.module.scss';

const PARTS = ['demod', 'audio', 'display'];

const nameKey = name => String(name ?? '').trim().toLocaleLowerCase();

/**
 * Whether `name` is taken (case and outer spaces aside) by another preset:
 * a saved one other than `exceptId`, or a built-in under its name in this
 * locale. Only a hint: two presets may share a name, the list tells them
 * apart by their summaries.
 */
function nameTaken(tp, presets, name, exceptId = null) {
  const key = nameKey(name);
  if (key === '') return false;
  return presets.some(p => p.id !== exceptId && nameKey(presetLabel(tp, p)) === key);
}

/**
 * Save the receiver's settings as a preset: a name (required) and what it
 * holds (the demodulator of `vfo` by default; audio and display on
 * request). A press on Save with no name, or with no part, keeps the dialog
 * open, marks what is missing and says it (3.3.1), focus on the field to
 * fix. Saving closes it; the caller puts focus back on the Preset button.
 */
export default function SavePresetDialog({ open, onClose, vfo }) {
  const tp = useTranslations('SdrPresets');
  const { service, settings } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const ids = useId();
  const nameRef = useRef(null);
  const [name, setName] = useState('');
  const [parts, setParts] = useState({ demod: true, audio: false, display: false });
  const [problem, setProblem] = useState(null);
  const savedCount = (settings?.presets ?? []).filter(p => !p.builtIn).length;
  const taken = nameTaken(tp, settings?.presets ?? [], name);
  const takenId = `${ids}-taken`;

  const save = () => {
    if (name.trim() === '') {
      setProblem('name');
      nameRef.current?.focus();
      return;
    }
    if (!PARTS.some(part => parts[part])) {
      setProblem('parts');
      return;
    }
    if (savedCount >= MAX_PRESETS) {
      setProblem('full');
      return;
    }
    const id = service.savePreset({ name, parts, fromVfoId: vfo.id });
    if (id == null) {
      setProblem('failed');
      return;
    }
    showToast(tp('dialog.savedToast', { name: name.trim() }), 'info', 6000, null, { live: 'polite' });
    onClose();
  };

  const problemText = {
    name: tp('dialog.nameRequired'),
    parts: tp('dialog.partRequired'),
    full: tp('full'),
    failed: tp('dialog.saveFailed'),
  }[problem];
  const problemId = `${ids}-problem`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tp('dialog.saveTitle')}
      titleIcon={SlidersHorizontal}
      size="sm"
      initialFocusRef={nameRef}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{tp('dialog.cancel')}</Button>
          <Button variant="primary" icon={Check} onClick={save} data-sdr-preset-dialog-save="">
            {tp('dialog.saveButton')}
          </Button>
        </>
      )}
    >
      <form
        className={S.form}
        onSubmit={event => {
          event.preventDefault();
          save();
        }}
      >
        <div className={S.field}>
          <label htmlFor={`${ids}-name`} className={S.label}>{tp('dialog.name')}</label>
          <Input
            ref={nameRef}
            id={`${ids}-name`}
            value={name}
            maxLength={MAX_PRESET_NAME}
            autoComplete="off"
            required
            aria-required="true"
            aria-invalid={problem === 'name' ? 'true' : undefined}
            aria-describedby={problem === 'name' ? problemId : taken ? takenId : undefined}
            onChange={event => {
              setName(event.target.value);
              if (problem === 'name') setProblem(null);
            }}
          />
          {/* A hint, not an error: Save still saves. */}
          {taken && <p id={takenId} className={S.hint}>{tp('dialog.duplicate')}</p>}
        </div>
        <fieldset
          className={S.parts}
          aria-describedby={problem === 'parts' ? problemId : undefined}
        >
          <legend className={S.label}>{tp('dialog.parts')}</legend>
          {PARTS.map(part => (
            <Switch
              key={part}
              checked={parts[part]}
              onChange={value => {
                setParts(prev => ({ ...prev, [part]: value }));
                if (problem === 'parts') setProblem(null);
              }}
              label={tp(`parts.${part}`)}
            />
          ))}
        </fieldset>
        <p className={S.hint}>{tp('dialog.from', { id: vfo.id })}</p>
        {problemText && (
          <p id={problemId} className={S.problem} role="alert">{problemText}</p>
        )}
      </form>
    </Dialog>
  );
}

/**
 * A saved preset's name while it is renamed: the field with Save and
 * Cancel (Enter and Escape do the same; Escape here never closes the
 * dialog). Mounted for the rename only, so it starts from the stored name.
 */
function RenameLine({ preset, label, onDone }) {
  const tp = useTranslations('SdrPresets');
  const { service, settings } = useSdr();
  const ids = useId();
  const [draft, setDraft] = useState(preset.name);
  const [invalid, setInvalid] = useState(false);
  const taken = !invalid && nameTaken(tp, settings?.presets ?? [], draft, preset.id);
  const inputRef = useRef(null);
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  });
  useEffect(() => {
    const input = inputRef.current;
    input?.focus();
    input?.select();
    // Escape ends the rename and never reaches the dialog, which would
    // close (a native listener: React's own runs after the dialog's).
    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      doneRef.current(preset.id);
    };
    input?.addEventListener('keydown', onKey);
    return () => input?.removeEventListener('keydown', onKey);
  }, [preset.id]);
  const commit = () => {
    if (draft.trim() === '') {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    if (draft.trim() !== preset.name) service.renamePreset(preset.id, draft);
    onDone(preset.id);
  };
  return (
    <>
      <div className={S.renameLine}>
        <Input
          ref={inputRef}
          className={S.renameInput}
          aria-label={tp('dialog.renameField', { name: label })}
          value={draft}
          maxLength={MAX_PRESET_NAME}
          autoComplete="off"
          aria-invalid={invalid ? 'true' : undefined}
          aria-describedby={invalid ? `${ids}-invalid` : taken ? `${ids}-taken` : undefined}
          onChange={event => {
            setDraft(event.target.value);
            if (invalid) setInvalid(false);
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
          }}
        />
        <IconButton icon={Check} label={tp('dialog.renameSave')} onClick={commit} />
        <IconButton icon={X} label={tp('dialog.renameCancel')} onClick={() => onDone(preset.id)} />
      </div>
      {invalid && <p id={`${ids}-invalid`} className={S.problem} role="alert">{tp('dialog.nameRequired')}</p>}
      {taken && <p id={`${ids}-taken`} className={S.hint}>{tp('dialog.duplicate')}</p>}
    </>
  );
}

/**
 * One saved preset's row: its name and summary, Rename and Delete, or the
 * rename line while it is renamed. After a rename, focus goes back to the
 * row's Rename button.
 */
function SavedRow({ preset, renaming, onRename, onRenameEnd, onDelete }) {
  const tp = useTranslations('SdrPresets');
  const fmt = useSdrFormat();
  const label = presetLabel(tp, preset);
  const summary = presetSummary(tp, preset, fmt);
  if (renaming) {
    return (
      <li className={cx(S.row, S.rowRenaming)}>
        <RenameLine preset={preset} label={label} onDone={onRenameEnd} />
      </li>
    );
  }
  return (
    <li className={S.row}>
      <div className={S.rowText}>
        <span className={S.rowName}>{label}</span>
        {summary && <span className={S.rowSummary}>{summary}</span>}
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onRename(preset.id)}
        aria-label={tp('dialog.renameNamed', { name: label })}
        data-sdr-preset-rename={preset.id}
      >
        {tp('rename')}
      </Button>
      <IconButton
        icon={Trash2}
        label={tp('dialog.deleteNamed', { name: label })}
        onClick={() => onDelete(preset)}
        data-sdr-preset-delete={preset.id}
      />
    </li>
  );
}

/**
 * The Presets dialog: the saved presets (rename, delete) and the built-ins
 * (read-only, marked "Built-in"). Deleting keeps focus in the list: on the
 * next row's Delete, else the previous one's, else the list itself (2.4.3).
 */
export function ManagePresetsDialog({ open, onClose }) {
  const tp = useTranslations('SdrPresets');
  const fmt = useSdrFormat();
  const { service, settings } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const ids = useId();
  const listRef = useRef(null);
  const [renaming, setRenaming] = useState(null);
  const presets = settings?.presets ?? [];
  const saved = presets.filter(p => !p.builtIn);
  const builtIns = presets.filter(p => p.builtIn);

  const focusIn = (selector, fallback) => {
    // After React has drawn the new list.
    setTimeout(() => {
      const target = listRef.current?.querySelector(selector) ?? fallback?.();
      target?.focus();
    }, 0);
  };

  const remove = preset => {
    const at = saved.findIndex(p => p.id === preset.id);
    if (!service.deletePreset(preset.id)) return;
    showToast(tp('dialog.deleted', { name: presetLabel(tp, preset) }), 'info', 6000, null, { live: 'polite' });
    const next = saved[at + 1] ?? saved[at - 1] ?? null;
    focusIn(next ? `[data-sdr-preset-delete="${CSS.escape(next.id)}"]` : '[data-sdr-preset-list]', () => listRef.current);
  };

  const endRename = id => {
    setRenaming(null);
    focusIn(`[data-sdr-preset-rename="${CSS.escape(id)}"]`, () => listRef.current);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tp('dialog.manageTitle')}
      titleIcon={SlidersHorizontal}
      size="md"
      footer={(
        <>
          <p className={S.stored}>{tp('dialog.stored', { count: saved.length, max: MAX_PRESETS })}</p>
          <Button variant="secondary" onClick={onClose}>{tp('dialog.close')}</Button>
        </>
      )}
    >
      <div ref={listRef} tabIndex={-1} role="group" aria-label={tp('dialog.manageTitle')} className={S.lists} data-sdr-preset-list="">
        <section aria-labelledby={`${ids}-saved`} className={S.group}>
          <h3 id={`${ids}-saved`} className={S.overline}>{tp('saved')}</h3>
          {saved.length === 0
            ? <p className={S.empty}>{tp('dialog.noneSaved')}</p>
            : (
              <ul className={S.list}>
                {saved.map(preset => (
                  <SavedRow
                    key={preset.id}
                    preset={preset}
                    renaming={renaming === preset.id}
                    onRename={setRenaming}
                    onRenameEnd={endRename}
                    onDelete={remove}
                  />
                ))}
              </ul>
            )}
        </section>
        <section aria-labelledby={`${ids}-builtin`} className={S.group}>
          <h3 id={`${ids}-builtin`} className={S.overline}>{tp('builtIn')}</h3>
          <ul className={S.list}>
            {builtIns.map(preset => (
              <li key={preset.id} className={S.row}>
                <div className={S.rowText}>
                  <span className={S.rowName}>{presetLabel(tp, preset)}</span>
                  <span className={S.rowSummary}>{presetSummary(tp, preset, fmt)}</span>
                </div>
                <Badge tone="neutral" className={S.badge}>{tp('builtIn')}</Badge>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Dialog>
  );
}
