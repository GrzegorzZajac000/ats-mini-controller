'use client';

// App code (not a port). The VFO's bandwidth as a number in kHz
// (not a select, 2026-11-03), in the VFO bar's mode row and the dock: a
// spinbutton with − and + beside it, like the squelch field. SDR-local on
// purpose, for the same reason as SquelchField: the controller's Stepper
// (src/ui/Stepper) sits in the ATS initial chunk. It wears the
// squelch field's styles; the few that differ are inline. A stylesheet of
// its own re-split the pages' shared CSS (measured 2026-11-03: +2.5 KB gzip
// of initial CSS on /en), so it has none.

import { Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { memo, useId, useState } from 'react';
import { bandwidthForMode } from '@/sdr/tuning';
import cx from '@/ui/cx';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useSdr } from '../SdrProvider/SdrProvider';
import { showTuneFailure } from '../tuneFailure';
import { useSdrFormat } from '../useSdrFormat';
import SQ from './SquelchField.module.scss';

// What differs from the squelch field. The readout is as wide as "500 kHz"
// and "8,333 kHz", so a step never reflows the row. The phone and the dock
// (`split`): Mode, this and Step share one line down to a 360 px phone,
// so the box is about as wide as the select it replaced
// ("BW 12.5k ▾"): the short readout, − and + 28 px wide (48 px tall on a
// touch screen, still over WCAG 2.5.8's 24 px). Measured at 360 px: Mode 69,
// this 133, Step 107 and two 8 px gaps fill 325 of 328 px.
const INPUT = { width: '9ch' };
const SPLIT = {
  field: { flex: '1 1 auto' },
  stepper: { flex: '1 1 auto' },
  input: { flex: '1 1 auto', padding: 0, width: '5ch' },
  button: { minWidth: 28 },
  short: { alignSelf: 'center', color: 'var(--color-fg-muted)', paddingInlineStart: 'var(--space-1)' },
};

// The widths a typed entry may set: the frequency field's "/width" range
// (parseFrequencyEntry), 50 Hz to 500 kHz.
export const BANDWIDTH_MIN_HZ = 50;
export const BANDWIDTH_MAX_HZ = 500_000;

/**
 * A typed width in Hz, or null: a number in kHz ("12.5", "12,5", "12.5k",
 * "12.5 kHz"), or with its unit in Hz or MHz ("500 Hz", "0.2 MHz"). Either
 * decimal sign, in every locale. Range is the caller's check.
 */
export function parseBandwidthEntry(text) {
  const match = /^\s*(\d+(?:[.,]\d+)?|[.,]\d+)\s*(k|khz|hz|m|mhz)?\s*$/i.exec(String(text ?? ''));
  if (!match) return null;
  const value = Number.parseFloat(match[1].replace(',', '.'));
  const unit = (match[2] ?? 'k').toLowerCase();
  const hz = Math.round(value * (unit === 'hz' ? 1 : unit.startsWith('m') ? 1e6 : 1e3));
  return Number.isFinite(hz) ? hz : null;
}

/**
 * The mode's preset widths a step moves to: from `hz`, the next one up
 * (+1) or down (−1), or null past the last one. The presets stay one press
 * away (they were the select's options); any width between them is typed.
 */
export function steppedBandwidth(mode, hz, direction) {
  const presets = bandwidthForMode(mode).optionsHz;
  if (direction > 0) return presets.find(p => p > hz) ?? null;
  return [...presets].reverse().find(p => p < hz) ?? null;
}

/**
 * The field. The readout is the stored width in kHz in the page's locale
 * ("12,5 kHz"). Keys on the spinbutton: ↑/↓ the mode's next wider or
 * narrower preset width, Home/End its narrowest and widest; typing a width
 * commits on Enter or on leaving the field, Escape puts the value back; a
 * width that does not read as one or lies outside 0.05–500 kHz keeps the
 * stored value, marks the field invalid and says why under it (3.3.1,
 * 3.3.3). − and + are pointer twins of the arrows (not tab stops: the
 * arrows are the keyboard's way), aria-disabled past the last preset.
 * `labelledBy`: the visible label's id (2.5.3); the split layout passes
 * none and names it "Bandwidth (BW)" like the select it replaced. Memoised
 * on the VFO object: a 10 Hz level tick never renders it.
 */
function BandwidthField({ vfo, labelledBy = null, inputId, split = false }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const { service } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const id = vfo.id;
  const value = vfo.bandwidth;
  const presets = bandwidthForMode(vfo.mode).optionsHz;
  const kHz = hz => fmt.number(hz / 1000, 0, 3);
  const text = t('bandwidth.value', { v: kHz(value) });
  // The phone's line is shared by Mode, this and Step (all
  // three on one line down to 360 px): the short "12,5k" the select showed.
  const shownText = split ? t('bandwidth.valueShort', { v: kHz(value) }) : text;
  const errorId = `${useId()}-error`;
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(false);
  const editing = draft !== null;

  // Another VFO, mode or width from anywhere ends a half-typed entry.
  const shown = `${id}:${vfo.mode}:${value}`;
  const [lastShown, setLastShown] = useState(shown);
  if (lastShown !== shown) {
    setLastShown(shown);
    setDraft(null);
    setError(false);
  }

  // A refused width is a polite toast keyed on its message (VfoBar's
  // useAttempt rule for widths), never an unhandled rejection.
  const write = async next => {
    try {
      await service.setVfoBandwidth(id, next);
    } catch {
      showTuneFailure(showToast, t('bandwidth.failed', { id, bw: fmt.compactHz(next) }), null);
    }
  };
  const moveTo = next => {
    setDraft(null);
    setError(false);
    if (next !== null && next !== value) write(next);
  };
  const commit = () => {
    const parsed = parseBandwidthEntry(draft);
    if (parsed === null || parsed < BANDWIDTH_MIN_HZ || parsed > BANDWIDTH_MAX_HZ) {
      setError(true);
      return false;
    }
    moveTo(parsed);
    return true;
  };

  const onKeyDown = event => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      moveTo(steppedBandwidth(vfo.mode, value, event.key === 'ArrowUp' ? 1 : -1));
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      moveTo(event.key === 'Home' ? presets[0] : presets[presets.length - 1]);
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
  // Leaving the field: a valid entry counts, an invalid one goes back to
  // the stored value (the reason was said on Enter).
  const onBlur = () => {
    if (!editing) return;
    if (!commit()) {
      setDraft(null);
      setError(false);
    }
  };

  const narrower = steppedBandwidth(vfo.mode, value, -1);
  const wider = steppedBandwidth(vfo.mode, value, 1);
  return (
    <div className={SQ.field} style={split ? SPLIT.field : undefined} data-sdr-bandwidth="">
      <div className={cx(SQ.stepper, error && SQ.invalid)} style={split ? SPLIT.stepper : undefined}>
        {/* The phone's short word, as the select it replaced showed it
            ("BW"); the name says it in full. */}
        {split && <span style={SPLIT.short} aria-hidden="true">{t('bandwidth.short')}</span>}
        <button
          type="button"
          tabIndex={-1}
          className={SQ.stepButton}
          style={split ? SPLIT.button : undefined}
          aria-label={t('bandwidth.down')}
          aria-disabled={narrower === null ? 'true' : undefined}
          onClick={() => moveTo(narrower)}
        >
          <Minus className={SQ.icon} aria-hidden="true" />
        </button>
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          role="spinbutton"
          autoComplete="off"
          spellCheck={false}
          className={SQ.input}
          style={split ? SPLIT.input : INPUT}
          aria-labelledby={labelledBy ?? undefined}
          aria-label={labelledBy ? undefined : t('bandwidth.labelShort')}
          aria-valuemin={BANDWIDTH_MIN_HZ}
          aria-valuemax={BANDWIDTH_MAX_HZ}
          aria-valuenow={value}
          aria-valuetext={text}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          value={editing ? draft : shownText}
          onFocus={event => event.target.select()}
          onChange={event => {
            setDraft(event.target.value);
            if (error) setError(false);
          }}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          data-sdr-bandwidth-value=""
        />
        <button
          type="button"
          tabIndex={-1}
          className={SQ.stepButton}
          style={split ? SPLIT.button : undefined}
          aria-label={t('bandwidth.up')}
          aria-disabled={wider === null ? 'true' : undefined}
          onClick={() => moveTo(wider)}
        >
          <Plus className={SQ.icon} aria-hidden="true" />
        </button>
      </div>
      {error && (
        <p id={errorId} className={SQ.error} data-sdr-bandwidth-error="">
          {t('bandwidth.invalid', { min: kHz(BANDWIDTH_MIN_HZ), max: kHz(BANDWIDTH_MAX_HZ) })}
        </p>
      )}
    </div>
  );
}

export default memo(BandwidthField);
