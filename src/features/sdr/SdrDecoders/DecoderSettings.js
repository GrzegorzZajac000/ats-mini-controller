'use client';

// App code (not a port).
// The settings form of a running decoder:
// one row per entry setting, native controls only (a <select>, a text
// field with inputmode="decimal", a checkbox: no @/ui/MenuButton or
// @/ui/Segmented in decoder UI). Nothing here is stored.

import { memo, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSdrFormat } from '../useSdrFormat';

/** "1,5" or "1.5" → 1.5 (either decimal sign in every locale); NaN when it is not a number. */
const parseNumber = text => {
  const clean = String(text).trim().replace(/\s/g, '').replace(',', '.');
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : NaN;
};

/** A number field: commits on Enter or blur, Escape puts the value back; an invalid entry keeps the value. */
function NumberSetting({ S, row, value, label, onChange }) {
  const t = useTranslations('SdrDecoders');
  const fmt = useSdrFormat();
  const id = useId();
  const decimals = Number.isInteger(row.step ?? 1) ? 0 : 2;
  const shown = fmt.number(value, 0, decimals);
  const [text, setText] = useState(null); // null: not editing
  const [invalid, setInvalid] = useState(false);
  const range = t('settings.range', { min: fmt.number(row.min, 0, decimals), max: fmt.number(row.max, 0, decimals) });

  const commit = () => {
    if (text === null) return;
    const n = parseNumber(text);
    if (!Number.isFinite(n) || n < row.min || n > row.max) {
      setInvalid(true);
      return;
    }
    const step = row.step > 0 ? row.step : null;
    // The nearest step inside the range (a max off the step grid must not
    // round up past it).
    const snapped = step ? Math.min(Math.round((n - row.min) / step), Math.floor((row.max - row.min) / step + 1e-9)) * step + row.min : n;
    const clean = Math.round(snapped * 1e6) / 1e6;
    setText(null);
    setInvalid(false);
    if (clean !== value) onChange(row.key, clean);
  };

  return (
    <div className={S.setting}>
      <label htmlFor={id} className={S.settingLabel}>{label}</label>
      <input
        id={id}
        className={S.settingInput}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={text ?? shown}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-hint`}
        onChange={event => {
          setText(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape' && text !== null) {
            event.preventDefault();
            setText(null);
            setInvalid(false);
          }
        }}
      />
      <span id={`${id}-hint`} className={invalid ? S.settingError : S.settingHint}>
        {invalid ? t('settings.invalid', { range }) : range}
      </span>
    </div>
  );
}

/**
 * Props: `rows` (the entry's frozen `settings`; `hidden` ones are left out), `values` ({ key: value }),
 * `onChange(key, value)` (stable), `name` (the decoder's title, for the
 * group's name). Memoised: a decoder publish re-renders the card, never this.
 */
function DecoderSettings({ S, labelOf, isRootLabel, rows, values, onChange, name }) {
  const t = useTranslations('SdrDecoders');
  const tRoot = useTranslations();
  const tViews = useTranslations('SdrDecoderViews');
  const fmt = useSdrFormat();
  const uid = useId();
  // A hidden setting (DAB's service, set by a table row's action) is never a form row.
  const shown = rows?.some(r => r.hidden) ? rows.filter(r => !r.hidden) : rows;
  if (!shown || shown.length === 0) return null;
  return (
    <details className={S.settings}>
      <summary id={`${uid}-sum`} className={S.settingsSummary}>{t('settings.title')}</summary>
      <div role="group" aria-label={t('settings.group', { name })} className={S.settingsBody}>
        {shown.map(row => {
          const label = labelOf(row.labelKey, tRoot, tViews);
          const value = values?.[row.key] ?? row.default;
          if (row.kind === 'bool') {
            const id = `${uid}-${row.key}`;
            return (
              <div key={row.key} className={S.settingCheck}>
                <input
                  id={id}
                  type="checkbox"
                  className={S.checkbox}
                  checked={Boolean(value)}
                  onChange={event => onChange(row.key, event.target.checked)}
                />
                <label htmlFor={id} className={S.settingLabel}>{label}</label>
              </div>
            );
          }
          if (row.kind === 'enum') {
            const id = `${uid}-${row.key}`;
            // A value with no message of its own (a NAVTEX station letter) shows as itself.
            const optionText = v => {
              if (typeof v === 'number') return fmt.number(v, 0, 2);
              const key = `${row.labelKey}Values.${v}`;
              return isRootLabel(key) && !tRoot.has(key) ? String(v) : labelOf(key, tRoot, tViews);
            };
            return (
              <div key={row.key} className={S.setting}>
                <label htmlFor={id} className={S.settingLabel}>{label}</label>
                <select
                  id={id}
                  className={S.settingInput}
                  value={String(value)}
                  onChange={event => {
                    const picked = row.values.find(v => String(v) === event.target.value);
                    if (picked !== undefined) onChange(row.key, picked);
                  }}
                >
                  {row.values.map(v => <option key={String(v)} value={String(v)}>{optionText(v)}</option>)}
                </select>
              </div>
            );
          }
          return <NumberSetting S={S} key={row.key} row={row} value={value} label={label} onChange={onChange} />;
        })}
      </div>
    </details>
  );
}

export default memo(DecoderSettings);
