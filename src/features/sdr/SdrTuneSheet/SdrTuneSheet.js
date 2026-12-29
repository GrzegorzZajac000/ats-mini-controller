'use client';

// App code (not a port).

import { ArrowRight, Delete, History } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import MobileSheet from '@/features/controller/MobileSheet/MobileSheet';
import useView from '@/features/controller/useView';
import { parseFrequencyEntry, sdrFormatter } from '@/functions/sdrFormat';
import { QUICK_BANDS } from '@/sdr/quickBands';
import { SDR_STATUS } from '@/sdr/status';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import Button from '@/ui/Button/Button';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import ListRow from '@/ui/ListRow/ListRowButton';
import Segmented from '@/ui/Segmented/Segmented';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useTuneGuard } from '../tuneFailure';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { useSdrFormat } from '../useSdrFormat';
import S from './SdrTuneSheet.module.scss';

const VIEWS = Object.freeze(['tune']);
// The keypad in reading order, three to a row: 1–9, then
// ". 0 ⌫" on the last row.
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'];
const UNITS = [{ value: 'kHz', label: 'kHz' }, { value: 'MHz', label: 'MHz' }];
// The keypad's echo waits for a pause: one announcement per burst of
// presses, never one per key (the spectrum keys' rule).
const ECHO_MS = 400;

/**
 * The entry as parseFrequencyEntry reads it, with the unit switch applied:
 * bare digits are MHz there (the VFO field's ham shorthand), so in kHz a
 * frequency without a suffix of its own gets "k" ("7074" → "7074k",
 * "7074/2.7" → "7074k/2.7"). A typed k, M or G wins over the switch.
 */
export function entryInUnit(text, unit) {
  const compact = String(text).replace(/\s+/g, '');
  return unit === 'kHz' ? compact.replace(/^([\d.,]+)(?=\/|$)/, '$1k') : compact;
}

/**
 * The field's placeholder: the active VFO's frequency in the
 * unit the switch shows, in the spelling the entry reads back to the same
 * Hz (entryInUnit + parseFrequencyEntry). MHz keeps the three decimals the
 * strip and the Recent rows use and grows to six only for Hz the entry can
 * say (446.00625); kHz is plain ("7074", "446006.25"). No unit in the
 * placeholder: the switch beside the field names it. The page's decimal
 * sign (de "145,500"), which the entry reads as well. A hint, never a value:
 * the field stays empty and Tune on it reads nothing.
 */
export function placeholderFor(freqHz, unit, fmt = sdrFormatter()) {
  if (unit === 'kHz') return fmt.number(freqHz / 1000, 0, 3);
  return fmt.freqMhzExact(freqHz);
}

// A press on a key must not move focus: on a phone, focus in the field is
// what opens the system keyboard, and the keypad is the way that keeps it
// shut. Cancelling pointerdown drops the compatibility mousedown, which is
// what would focus the button; the click still comes.
const keepFocus = event => event.preventDefault();

/**
 * The phone's Tune sheet: the `tune` view, a
 * modal sheet over the Radio view opened by the BottomBar's Tune, open while
 * the stick streams (MobileSheet: scrim, Escape, X, the page inert, focus in
 * and back to the opener). Mounted by the phone Radio view only: tablet and
 * desktop tune in the VFO field.
 */
export default function SdrTuneSheet() {
  const t = useTranslations('SdrTuneSheet');
  const { status } = useSdr();
  const open = useView() === 'tune';
  return (
    <MobileSheet views={VIEWS} title={t('title')} connected={status === SDR_STATUS.RUNNING}>
      <TuneKeypad open={open} />
    </MobileSheet>
  );
}

/**
 * The sheet's body, top to bottom: the field "Frequency" (inputmode decimal)
 * with kHz | MHz inside it, the keypad, Tune, the quick bands, the recent
 * frequencies.
 *
 * The keypad and the system keyboard edit the same text; the field is not
 * focused when the sheet opens (the keypad is the default path, a tap on the
 * field brings the system keyboard). Tune reads the entry as the VFO field's
 * typed entry does (parseFrequencyEntry: k / M / G, "/width"), bare digits in
 * the chosen unit. An entry that does not read keeps the sheet and the text,
 * marks the field aria-invalid and shows the reason under it (Field: an
 * alert, the result of the press); the next edit clears it.
 *
 * Every tune (Tune, a quick band, a recent row) goes to the active VFO
 * through the tune guard (a refusal is a polite toast, the VFO stays), and
 * the mode, width and step it asked for are set once it has landed. A typed
 * entry is then remembered with its mode (the recent list, stored in
 * the settings key), and a recent row moves to the front; a quick band is
 * not a frequency the user typed and is not remembered.
 * `radio:tuneStarted` goes out right after the ask: the workspace closes
 * the sheet on it, and focus goes back to the BottomBar's Tune.
 *
 * The keys write at the caret when the field has focus (the system keyboard
 * placed it, or selected a stretch the key replaces), else at the end. A
 * screen reader hears the system keyboard's typing on its own but not a
 * key's effect on the field: after a pause the entry is echoed once by a
 * visually hidden status ("145.5 MHz", "Empty").
 */
function TuneKeypad({ open }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTuneSheet');
  const { activeVfo: vfo, service, settings } = useSdr();
  const { maxTuneHz } = useSdrCapabilities();
  const guard = useTuneGuard();
  const ids = useId();
  const [text, setText] = useState('');
  const [unit, setUnit] = useState('MHz');
  const [invalid, setInvalid] = useState(false);
  const [echo, setEcho] = useState('');
  const echoTimer = useRef(0);
  const inputRef = useRef(null);
  // Where the caret goes after a key wrote into the focused field (a
  // controlled input puts it at the end on every new value).
  const caret = useRef(null);
  useLayoutEffect(() => {
    const at = caret.current;
    caret.current = null;
    const input = inputRef.current;
    if (at !== null && input && document.activeElement === input) input.setSelectionRange(at, at);
  });
  useEffect(() => () => clearTimeout(echoTimer.current), []);
  // The reason belongs to the press that found it: a sheet closed with it
  // showing opens without it.
  if (!open && invalid) setInvalid(false);

  const edit = next => {
    setText(next);
    setInvalid(false);
  };

  // A key's result, said once the presses pause. A repeated text alternates
  // a zero-width space, so it is heard again.
  const echoLater = next => {
    clearTimeout(echoTimer.current);
    echoTimer.current = setTimeout(() => {
      // A suffix the user typed (k, M, G, "/width") says its own unit.
      const said = next === '' ? t('echo.empty') : /[a-z/]/i.test(next) ? next : t('echo.entry', { text: next, unit });
      setEcho(before => (before === said ? `${said}\u200b` : said));
    }, ECHO_MS);
  };

  // The selection to write over: the field's own while it has focus, else
  // the end of the text.
  const selection = () => {
    const input = inputRef.current;
    if (input && document.activeElement === input && input.selectionStart !== null) {
      return [input.selectionStart, input.selectionEnd ?? input.selectionStart, true];
    }
    return [text.length, text.length, false];
  };
  const keyIn = char => {
    const [from, to, focused] = selection();
    const next = text.slice(0, from) + char + text.slice(to);
    if (focused) caret.current = from + char.length;
    edit(next);
    echoLater(next);
  };
  const keyBack = () => {
    const [from, to, focused] = selection();
    const start = from === to ? Math.max(0, from - 1) : from;
    const next = text.slice(0, start) + text.slice(to);
    if (focused) caret.current = start;
    edit(next);
    echoLater(next);
  };

  const tuneTo = ({ freqHz, mode = null, bandwidthHz = null, stepHz = null, remember = false }) => {
    const { id } = vfo;
    guard(async () => {
      await service.tune(id, freqHz);
      // Only a tune that landed is a frequency the VFO had.
      if (remember) service.rememberRecentTune(freqHz, mode ?? vfo.mode);
      if (mode && (mode !== vfo.mode || (bandwidthHz && bandwidthHz !== vfo.bandwidth))) {
        service.setVfoMode(id, mode, bandwidthHz ?? undefined);
      } else if (bandwidthHz && bandwidthHz !== vfo.bandwidth) {
        service.setVfoBandwidth(id, bandwidthHz);
      }
      if (stepHz && stepHz !== vfo.stepHz) service.setVfoStep(id, stepHz);
    }, id, freqHz);
    eventBus.emit('radio:tuneStarted', { freqHz });
  };

  const submit = () => {
    const entry = parseFrequencyEntry(entryInUnit(text, unit), { maxHz: maxTuneHz });
    if (!entry) {
      setInvalid(true);
      return;
    }
    // The entry is spent; the recent list keeps it.
    setText('');
    setInvalid(false);
    tuneTo({ freqHz: entry.freqHz, bandwidthHz: entry.bandwidthHz, remember: true });
  };

  const recent = settings.recentTunes ?? [];
  const modeLabel = mode => VFO_MODE_LABELS[mode] ?? mode;

  return (
    <div className={S.body}>
      <Field label={t('field')} error={invalid ? t('invalid', { max: fmt.number(maxTuneHz / 1e6, 0, 3) }) : null}>
        {props => (
          <Input
            {...props}
            ref={inputRef}
            size="lg"
            className={S.field}
            inputClassName={S.input}
            placeholder={placeholderFor(vfo.freqHz, unit, fmt)}
            inputMode="decimal"
            enterKeyHint="go"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={text}
            onChange={event => edit(event.target.value)}
            onKeyDown={event => {
              // Typing is not a shortcut. Escape is the sheet's (its own
              // listener on the sheet has already seen it).
              if (event.key === 'Escape') return;
              event.stopPropagation();
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            }}
            end={<Segmented embedded label={t('unit')} value={unit} onChange={setUnit} options={UNITS} />}
          />
        )}
      </Field>

      <div role="group" aria-label={t('keypad')} className={S.keypad}>
        {KEYS.map(char => (
          <button key={char} type="button" className={S.key} onPointerDown={keepFocus} onClick={() => keyIn(char)}>
            {char}
          </button>
        ))}
        <button
          type="button"
          className={S.key}
          aria-label={t('key.delete')}
          onPointerDown={keepFocus}
          onClick={keyBack}
        >
          <Delete className={S.keyIcon} aria-hidden="true" />
        </button>
      </div>
      <VisuallyHidden role="status" data-testid="sdr-tune-echo">{echo}</VisuallyHidden>

      <Button variant="primary" size="lg" fullWidth iconEnd={ArrowRight} onClick={submit}>{t('tune')}</Button>

      <div className={S.group}>
        <h3 id={`${ids}-bands`} className={S.heading}>{t('bands.title')}</h3>
        <ul className={S.chips} aria-labelledby={`${ids}-bands`}>
          {QUICK_BANDS.map(band => (
            <li key={band.id}>
              {/* One-line pill: the band is the drawn
                  text and the name (WCAG 2.5.3); what it tunes (frequency ·
                  mode) is its description (aria-describedby reaches a hidden
                  element, so it is read once, with the name, not again as
                  list text), so a pill stays one line at 320 px. */}
              <button
                type="button"
                className={S.chip}
                aria-describedby={`${ids}-anchor-${band.id}`}
                onClick={() => tuneTo(band)}
              >
                {t(`bands.${band.id}`)}
              </button>
              <span id={`${ids}-anchor-${band.id}`} hidden>
                {t('bands.anchor', { freq: fmt.freqMhz(band.freqHz), mode: modeLabel(band.mode) })}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className={S.group}>
        <h3 id={`${ids}-recent`} className={S.heading}>{t('recent.title')}</h3>
        {recent.length > 0 ? (
          <ul className={S.recent} aria-labelledby={`${ids}-recent`}>
            {recent.map(entry => (
              <li key={entry.freqHz}>
                <ListRow
                  icon={History}
                  label={t('recent.item', { freq: fmt.freqMhz(entry.freqHz), mode: modeLabel(entry.mode) })}
                  className={S.recentRow}
                  onClick={() => tuneTo({ freqHz: entry.freqHz, mode: entry.mode, remember: true })}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className={S.empty}>{t('recent.empty')}</p>
        )}
      </div>
    </div>
  );
}
