'use client';

// App code (not a port). The squelch level in whole dB, in the
// VFO bar's mode row: an on/off toggle, the threshold as a spinbutton with
// − and + beside it, and Auto. SDR-local on purpose: the controller's
// Stepper (src/ui/Stepper) sits in the ATS initial chunk, and importing it
// from a lazy SDR chunk would re-partition the shared chunks.

import { Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { memo, useId, useState } from 'react';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SQUELCH_DBFS_MAX, SQUELCH_DBFS_MIN, SQUELCH_SNR_MAX_DB } from '@/sdr/tuning';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { showOnce } from '../failureToast';
import { useScanStatus } from '../useScan';
import S from './SquelchField.module.scss';

// Typographic minus for the readout ("−62 dBFS"), as the meter and the
// rail write negative dB. Typing accepts either sign.
const signed = v => (v < 0 ? `−${-v}` : `${v}`);

/**
 * The range and the text of the threshold the VFO opens on: dBFS for
 * "Open on: level", dB over the channel's own floor for "Open on: SNR".
 */
export function squelchScale(vfo) {
  const snr = vfo.squelchOpenOn === 'snr';
  return snr
    ? { snr, min: 0, max: SQUELCH_SNR_MAX_DB, value: vfo.squelchSnrDb ?? 0 }
    : { snr, min: SQUELCH_DBFS_MIN, max: SQUELCH_DBFS_MAX, value: vfo.squelchDbfs ?? SQUELCH_DBFS_MIN };
}

/** "−62", "+8": a typed entry's whole number, or null ("−", U+2212, and "-" both read as minus; a unit may follow). */
export function parseSquelchEntry(text) {
  const match = /^\s*([+\-−]?)\s*(\d{1,3})\s*(?:db(?:fs)?(?:\s*snr)?)?\s*$/i.exec(String(text ?? ''));
  if (!match) return null;
  const value = Number(match[2]);
  return match[1] === '-' || match[1] === '−' ? -value : value;
}

/**
 * The field (`layout` 'card': in the mode row, its label the overline
 * group name "Squelch"; 'split': the phone's own row, the design).
 * The readout IS the stored integer ("−62 dBFS", "+8 dB SNR"): ±1 dB per
 * press, so two presses never show the same number. Keys on
 * the spinbutton: ↑/↓ 1 dB, PageUp/PageDown 5 dB, Home/End the range ends;
 * typing a number commits on Enter, Escape puts the value back; a number
 * out of range or not whole keeps the stored value, marks the field
 * invalid and says why (3.3.1, 3.3.3). − and + are pointer twins of the
 * arrows (not tab stops: the arrows are the keyboard's way). Auto measures
 * the channel's noise and parks the threshold 6 dB over it (10 dB SNR);
 * where it cannot (no stream, outside the capture, a hopping sweep) it
 * stays focusable, aria-disabled, its reason the description and a press
 * says it (visible-reason rule). Memoised on the VFO object, which changes
 * only on 'sdrVfos': a 10 Hz level tick never renders it.
 */
function SquelchField({ vfo, layout = 'card' }) {
  const t = useTranslations('SdrTune');
  // The session context: a capture, stream or sweep change re-renders the
  // field, which re-reads Auto's verdict from the service below.
  const { service } = useSdr();
  // A scan's transitions too (a hopping sweep refuses Auto): useScanStatus
  // changes on a transition only, never on the scan's progress ticks.
  useScanStatus();
  const { toast: { showToast } } = useDeviceControlContext();
  const id = vfo.id;
  const { snr, min, max, value } = squelchScale(vfo);
  const text = snr ? t('sql.snr', { v: value }) : t('sql.dbfs', { v: signed(value) });
  const baseId = useId();
  const errorId = `${baseId}-error`;
  const autoWhyId = `${baseId}-auto-why`;
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(false);
  const editing = draft !== null;

  // A VFO switch (the bar shows another VFO) or a new value from anywhere
  // ends a half-typed entry: it belonged to the old number. Adjusted while
  // rendering (React's pattern for state that follows a prop).
  const shown = `${id}:${snr}:${value}`;
  const [lastShown, setLastShown] = useState(shown);
  if (lastShown !== shown) {
    setLastShown(shown);
    setDraft(null);
    setError(false);
  }

  const write = next => {
    const clamped = Math.min(max, Math.max(min, Math.round(next)));
    try {
      if (snr) service.setVfoSquelchSnrDb(id, clamped);
      else service.setVfoSquelchDb(id, clamped);
    } catch {
      showOnce(showToast, `squelch:${id}`, t('sql.failed', { id }));
    }
  };
  const step = delta => {
    setDraft(null);
    setError(false);
    write(value + delta);
  };
  const commit = () => {
    const parsed = parseSquelchEntry(draft);
    if (parsed === null || parsed < min || parsed > max) {
      setError(true);
      return false;
    }
    setDraft(null);
    setError(false);
    if (parsed !== value) write(parsed);
    return true;
  };

  const onKeyDown = event => {
    const deltas = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 };
    if (event.key in deltas) {
      event.preventDefault();
      step(deltas[event.key]);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      step((event.key === 'Home' ? min : max) - value);
    } else if (event.key === 'Enter') {
      if (editing) {
        event.preventDefault();
        commit();
      }
    } else if (event.key === 'Escape') {
      if (editing || error) {
        // Only the field's own entry: an Escape with nothing typed belongs
        // to whatever holds the bar (a sheet, the fullscreen card).
        event.preventDefault();
        event.stopPropagation();
        setDraft(null);
        setError(false);
      }
    }
  };
  // Leaving the field: a valid entry counts (it was typed to be used), an
  // invalid one goes back to the stored value; the reason was said on Enter.
  const onBlur = () => {
    if (!editing) return;
    if (!commit()) {
      setDraft(null);
      setError(false);
    }
  };

  // The service's own verdict and order (no stream, a sweep, outside).
  const reasonFor = refusal => (refusal === null
    ? null
    : refusal === 'sweeping'
      ? t('sql.autoSweeping')
      : refusal === 'outside' ? t('sql.autoOutside', { id }) : t('sql.autoIdle'));
  const autoReason = reasonFor(service.autoSquelchRefusal(id));
  const onAuto = () => {
    // Asked again at the press: the verdict may have moved since the render.
    const refusal = service.autoSquelchRefusal(id);
    if (refusal !== null) {
      showOnce(showToast, `squelchAuto:${id}:${refusal}`, reasonFor(refusal), 'info');
      return;
    }
    if (!service.autoSquelch(id)) return;
    // What Auto set, said once (4.1.3) in a polite toast (the app's one
    // place for news; a status region of the bar's own would be one more in
    // the section): the field shows the same number.
    const after = squelchScale(service.vfos.find(v => v.id === id) ?? vfo);
    const said = after.snr ? t('sql.snr', { v: after.value }) : t('sql.dbfs', { v: signed(after.value) });
    showToast(t('sql.autoSet', { v: said }), 'info', 6000, null, { live: 'polite' });
  };
  const split = layout === 'split';
  const enabled = vfo.squelchEnabled === true;
  return (
    <div
      role="group"
      aria-label={t('sql.label')}
      className={cx(S.field, split && S.split)}
      data-sdr-squelch=""
    >
      <button
        type="button"
        className={cx(S.toggle, enabled && S.on)}
        aria-pressed={enabled}
        aria-label={t('sql.toggle')}
        onClick={() => {
          try {
            service.setVfoSquelchEnabled(id, !enabled);
          } catch {
            showOnce(showToast, `squelch:${id}`, t('sql.failed', { id }));
          }
        }}
      >
        {t('sql.short')}
      </button>
      <div className={cx(S.stepper, error && S.invalid)}>
        <button
          type="button"
          tabIndex={-1}
          className={S.stepButton}
          aria-label={t('sql.down')}
          aria-disabled={value <= min ? 'true' : undefined}
          onClick={() => { if (value > min) step(-1); }}
        >
          <Minus className={S.icon} aria-hidden="true" />
        </button>
        <input
          type="text"
          inputMode="numeric"
          role="spinbutton"
          autoComplete="off"
          spellCheck={false}
          className={S.input}
          aria-label={t('sql.label')}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={text}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          value={editing ? draft : text}
          onFocus={event => event.target.select()}
          onChange={event => {
            setDraft(event.target.value);
            if (error) setError(false);
          }}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          data-sdr-squelch-value=""
        />
        <button
          type="button"
          tabIndex={-1}
          className={S.stepButton}
          aria-label={t('sql.up')}
          aria-disabled={value >= max ? 'true' : undefined}
          onClick={() => { if (value < max) step(1); }}
        >
          <Plus className={S.icon} aria-hidden="true" />
        </button>
      </div>
      <button
        type="button"
        className={cx(S.auto, autoReason && S.unavailable)}
        aria-disabled={autoReason ? 'true' : undefined}
        aria-describedby={autoReason ? autoWhyId : undefined}
        onClick={onAuto}
      >
        {t('sql.auto')}
      </button>
      {autoReason && <VisuallyHidden id={autoWhyId}>{autoReason}</VisuallyHidden>}
      {/* The reason sits under the row, out of its flow (the bar's height
          is budgeted): shown while the entry is invalid. */}
      {error && (
        <p id={errorId} className={S.error} data-sdr-squelch-error="">
          {t('sql.invalid', { min: signed(min), max: signed(max) })}
        </p>
      )}
    </div>
  );
}

export default memo(SquelchField);
