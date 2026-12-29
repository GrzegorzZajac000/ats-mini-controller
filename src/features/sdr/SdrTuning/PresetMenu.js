'use client';

// App code (not a port). The VFO bar's Preset menu:
// the built-ins, then the user's saved presets, then
// "Save current settings as a preset…" and "Manage presets…". A disclosure
// like MenuButton (Tab moves through the items, Escape or a press outside
// closes it and focus goes back to the button), with the two groups named
// by their overlines, which MenuButton has no room for.

import { ChevronDown, Check, Plus, SlidersHorizontal } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { memo, useEffect, useId, useLayoutEffect, useReducer, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { MAX_PRESETS, presetDemodFor } from '@/sdr/presets';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import Button from '@/ui/Button/Button';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { showOnce } from '../failureToast';
import SavePresetDialog, { ManagePresetsDialog } from './PresetDialog';
import { useSdrFormat } from '../useSdrFormat';
import S from './PresetMenu.module.scss';

const BUILTIN_PREFIX = 'builtin:';

/** A preset's name in this locale: a built-in by its id (SdrPresets `names.*`), a saved one as the user typed it. */
export function presetLabel(tp, preset) {
  if (preset?.builtIn && preset.id.startsWith(BUILTIN_PREFIX)) {
    const key = `names.${preset.id.slice(BUILTIN_PREFIX.length)}`;
    return tp.has(key) ? tp(key) : preset.name;
  }
  return preset?.name ?? '';
}

const minus = v => (v < 0 ? `−${-v}` : `${v}`);

/**
 * What a preset sets, in a line ("AM · 6 kHz · 8.33 kHz step · squelch
 * Auto"): the mode, the width, the step, the squelch, stereo and the CW
 * pitch when it sets them, then which other parts it holds. Read from the
 * preset as stored, so a built-in's per-VFO values (de-emphasis by region)
 * do not show as numbers.
 */
export function presetSummary(tp, preset, fmt) {
  const demod = preset?.parts?.demod;
  const bits = [];
  if (demod) {
    if (demod.mode) bits.push(VFO_MODE_LABELS[demod.mode] ?? demod.mode);
    if (Number.isFinite(demod.bandwidth)) bits.push(fmt.compactHz(demod.bandwidth));
    if (Number.isFinite(demod.stepHz)) bits.push(tp('summary.step', { step: fmt.compactHz(demod.stepHz) }));
    if (demod.squelchAuto) bits.push(tp('summary.squelchAuto'));
    else if (demod.squelchEnabled === false) bits.push(tp('summary.squelchOff'));
    else if (demod.squelchEnabled === true && demod.squelchOpenOn === 'snr' && Number.isFinite(demod.squelchSnrDb)) {
      bits.push(tp('summary.squelchSnr', { v: demod.squelchSnrDb }));
    } else if (demod.squelchEnabled === true && Number.isFinite(demod.squelchDbfs)) {
      bits.push(tp('summary.squelchDbfs', { v: minus(demod.squelchDbfs) }));
    }
    if (demod.stereo === true && demod.mode === 'wfm') bits.push(tp('summary.stereo'));
    if (Number.isFinite(demod.cwPitchHz) && (demod.mode === 'cw' || demod.mode === 'cwr')) {
      bits.push(tp('summary.pitch', { pitch: fmt.compactHz(demod.cwPitchHz) }));
    }
  }
  if (preset?.parts?.audio) bits.push(tp('summary.audio'));
  if (preset?.parts?.display) bits.push(tp('summary.display'));
  return bits.join(' · ');
}

// The preset last applied to each VFO (`sdrPresetApplied`), by VFO id. Module
// state: the language switch's remount keeps the label. Session only, never
// stored: the label is computed from the VFO, this only says which preset to
// compare it with.
const appliedByVfo = new Map();

/** Test seam: forget what was applied. */
export function resetAppliedPresets() {
  appliedByVfo.clear();
}

/**
 * The preset this VFO still follows: the last one applied to it, while
 * every field that preset set still holds the value it set (a later change
 * of any of them makes it "Custom"); else null.
 */
export function appliedPreset(vfo, presets, settings) {
  const preset = presets?.find(p => p.id === appliedByVfo.get(vfo?.id));
  if (!preset) return null;
  const demod = presetDemodFor(preset, vfo);
  if (demod && Object.entries(demod).some(([key, value]) => vfo[key] !== value)) return null;
  for (const part of ['audio', 'display']) {
    const fields = preset.parts?.[part];
    if (fields && Object.entries(fields).some(([key, value]) => settings?.[key] !== value)) return null;
  }
  return preset;
}

/**
 * The trigger and its list. `layout` 'card': an overline "Preset" over a
 * select-like button showing the preset ("Custom"), named "Preset Custom"
 * (2.5.3: what shows is the name); 'split' (the phone's
 * actions row): one button "Preset · Custom". Choosing a preset applies it to
 * this VFO in one service call (applyPreset never rejects; a refusal is a
 * polite toast, once while it repeats) and the toast "Airband applied to
 * VFO A" follows the service's `sdrPresetApplied`. At MAX_PRESETS saved,
 * Save stays focusable and says why (aria-disabled + the reason). Memoised
 * on the VFO object: the meter's 10 Hz ticks never render it.
 */
function PresetMenu({ vfo, layout = 'card' }) {
  const tp = useTranslations('SdrPresets');
  const fmt = useSdrFormat();
  const { service, settings } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const { close, rootRef, triggerProps, panelProps, open } = useDisclosure({ dismissOnOutside: true });
  const baseId = useId();
  const [dialog, setDialog] = useState(null);
  // The label reads the module map: an apply re-renders it.
  const [, rerender] = useReducer(n => n + 1, 0);
  const split = layout === 'split';
  const presets = settings?.presets ?? [];
  const builtIns = presets.filter(p => p.builtIn);
  const saved = presets.filter(p => !p.builtIn);
  const full = saved.length >= MAX_PRESETS;
  const current = appliedPreset(vfo, presets, settings);
  const name = current ? presetLabel(tp, current) : tp('custom');

  // The list inside the window (end-aligned to a button near the
  // start edge it ran 79 px past the window at 640 px and cut every name):
  // measured on open and on a resize, shifted by as much as it sticks out,
  // 8 px from either edge.
  const panelRef = useRef(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return undefined;
    const place = () => {
      panel.style.translate = '';
      const box = panel.getBoundingClientRect();
      const edge = 8;
      const room = document.documentElement.clientWidth;
      let dx = 0;
      if (box.right > room - edge) dx = room - edge - box.right;
      if (box.left + dx < edge) dx = edge - box.left;
      if (dx !== 0) panel.style.translate = `${dx}px 0`;
    };
    place();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      panel.style.translate = '';
    };
  }, [open]);

  useEffect(() => {
    const onApplied = ({ presetId, vfoId }) => {
      appliedByVfo.set(vfoId, presetId);
      rerender();
    };
    eventBus.on('sdrPresetApplied', onApplied);
    return () => eventBus.off('sdrPresetApplied', onApplied);
  }, []);

  const apply = async preset => {
    let result = null;
    try {
      result = await service.applyPreset(preset.id, vfo.id);
    } catch {
      result = null;
    }
    if (result?.ok) {
      // One polite toast per apply (4.1.3); the label changes with it.
      showToast(tp('applied', { name: presetLabel(tp, preset), id: vfo.id }), 'info', 6000, null, { live: 'polite' });
    } else {
      showOnce(showToast, `preset:${vfo.id}`, tp('failed', { name: presetLabel(tp, preset), id: vfo.id }));
    }
  };

  // Back on the trigger first (the list goes away with the choice), then the
  // action: a dialog it opens returns focus to whatever had it (2.4.3).
  const choose = action => () => {
    close({ restoreFocus: true });
    action();
  };
  // The trigger is the root's first button (the list's are inside the panel).
  const focusTrigger = () => rootRef.current?.querySelector(':scope > button')?.focus();
  const labelId = `${baseId}-label`;
  const valueId = `${baseId}-value`;
  const fullId = `${baseId}-full`;

  const item = preset => {
    const selected = current?.id === preset.id;
    const descId = `${baseId}-${preset.id}-desc`;
    const summary = presetSummary(tp, preset, fmt);
    return (
      <li key={preset.id}>
        <button
          type="button"
          className={S.item}
          aria-current={selected ? 'true' : undefined}
          aria-describedby={summary ? descId : undefined}
          onClick={choose(() => apply(preset))}
          data-sdr-preset={preset.id}
        >
          <span className={S.check} aria-hidden="true">{selected && <Check className={S.icon} />}</span>
          <span className={S.text}>
            <span className={S.label} title={presetLabel(tp, preset)}>{presetLabel(tp, preset)}</span>
            {/* Shown here, kept out of the name, read as the description. */}
            {summary && <span className={S.description} aria-hidden="true">{summary}</span>}
          </span>
        </button>
        {summary && <VisuallyHidden id={descId}>{summary}</VisuallyHidden>}
      </li>
    );
  };

  return (
    <div className={cx(S.field, split && S.fieldSplit)}>
      {!split && <span id={labelId} className={S.overline}>{tp('button')}</span>}
      <div ref={rootRef} className={S.root} data-sdr-preset-menu="">
        <Button
          variant="secondary"
          iconEnd={ChevronDown}
          {...triggerProps}
          className={cx(S.trigger, open && S.open)}
          {...(split ? {} : { 'aria-labelledby': `${labelId} ${valueId}` })}
        >
          {split
            ? <span id={valueId} className={S.value}>{tp('triggerShort', { name })}</span>
            : <span id={valueId} className={S.value}>{name}</span>}
        </Button>
        <div {...panelProps} ref={panelRef} className={cx(S.panel, split ? S.start : S.end)} data-motion="">
          {/* Each group named by its overline (a group, not a heading:
              the popover is no part of the page's outline). */}
          <div role="group" aria-labelledby={`${baseId}-builtin`}>
            <span id={`${baseId}-builtin`} className={S.heading}>{tp('builtIn')}</span>
            <ul className={S.list}>{builtIns.map(item)}</ul>
          </div>
          {saved.length > 0 && (
            <div role="group" aria-labelledby={`${baseId}-saved`}>
              <span id={`${baseId}-saved`} className={S.heading}>{tp('saved')}</span>
              <ul className={S.list}>{saved.map(item)}</ul>
            </div>
          )}
          <ul className={cx(S.list, S.actions)}>
            <li>
              <button
                type="button"
                className={cx(S.item, full && S.unavailable)}
                aria-disabled={full ? 'true' : undefined}
                aria-describedby={full ? fullId : undefined}
                onClick={full ? undefined : choose(() => setDialog('save'))}
                data-sdr-preset-save=""
              >
                <Plus className={S.icon} aria-hidden="true" />
                <span className={S.text}>
                  <span className={cx(S.label, S.wrap)}>{tp('save')}</span>
                  {full && <span className={cx(S.description, S.reason)} aria-hidden="true">{tp('full')}</span>}
                </span>
              </button>
              {full && <VisuallyHidden id={fullId}>{tp('full')}</VisuallyHidden>}
            </li>
            <li>
              <button type="button" className={S.item} onClick={choose(() => setDialog('manage'))}>
                <SlidersHorizontal className={S.icon} aria-hidden="true" />
                <span className={S.text}>
                  <span className={cx(S.label, S.wrap)}>{tp('manage')}</span>
                </span>
              </button>
            </li>
          </ul>
        </div>
      </div>
      {dialog === 'save' && (
        <SavePresetDialog
          open
          vfo={vfo}
          onClose={() => {
            setDialog(null);
            focusTrigger();
          }}
        />
      )}
      {dialog === 'manage' && (
        <ManagePresetsDialog
          open
          onClose={() => {
            setDialog(null);
            focusTrigger();
          }}
        />
      )}
    </div>
  );
}

export default memo(PresetMenu);
