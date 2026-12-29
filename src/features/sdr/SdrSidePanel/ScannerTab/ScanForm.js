'use client';

// App code (not a port).

import { useId, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { parseFrequencyEntry, sdrFormatter } from '@/functions/sdrFormat';
import { MAX_SCAN_CHANNELS, buildChannels, planWindows, scanUsableFraction } from '@/sdr/scan/scanPlan';
import { SCAN_DWELL_OPTIONS_MS, SCAN_RESUME_OPTIONS_MS } from '@/sdr/SdrService';
import { MAX_TUNE_HZ, MIN_TUNE_HZ, STEP_OPTIONS_HZ } from '@/sdr/tuning';
import Input from '@/ui/Input/Input';
import useMediaQuery from '@/hooks/useMediaQuery';
import Segmented from '@/ui/Segmented/Segmented';
import Select from '@/ui/Select/Select';
import cx from '@/ui/cx';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { isFileCaps, useFileSession } from '../../sdrFile';
import { useSdrCapabilities } from '../../useSdrCapabilities';
import { useScanStatus } from '../../useScan';
import { useSdrFormat } from '../../useSdrFormat';
import S from './ScannerTab.module.scss';

// Segmented's `sm` keeps 26 px segments on touch as well: on a coarse
// pointer the tab's choices take its md size, 48 px with the track.
export const COARSE_POINTER_QUERY = '(pointer: coarse)';

// Why a running scan's "squelch" threshold fell back to Auto (the scan VFO's
// squelch is off, or opens on SNR): `thresholdNote` of useScanStatus, which
// changes on transitions only, so the form never re-renders for a tick.
const THRESHOLD_NOTES = { squelchOff: 'threshold.noteSquelchOff', squelchSnr: 'threshold.noteSquelchSnr' };

// What the receiver tunes (the service's own check, isTunableHz): above the
// floor, up to the source's top (capabilities.maxTuneHz). A
// typed value outside is "out of range", not "not a frequency".
const isTunable = (hz, maxHz) => Number.isFinite(hz) && hz > MIN_TUNE_HZ && hz <= maxHz;
const mhzOf = maxHz => Math.floor(maxHz / 1e6);
// The entry is read with no top of its own: the source's top
// (capabilities.maxTuneHz) is judged right after by isTunable, so a value
// past it is "out of range, up to N MHz", not "not a frequency".
const READ_ANY = Object.freeze({ maxHz: Infinity });
// The manual threshold's range (the service clamps to it; the field says so instead).
const LEVEL_MIN_DBFS = -120;
const LEVEL_MAX_DBFS = 0;

// A list entry as typed back: "145.5M" or "162.4/12.5k" (de "145,5M",
// "162,4/12,5k": the page's decimal sign, which the parser reads back).
const listLine = ({ freqHz, bandwidthHz }, fmt) => `${fmt.number(freqHz / 1e6, 0, 6)}M${bandwidthHz ? `/${fmt.number(bandwidthHz / 1000, 0, 3)}k` : ''}`;

/**
 * A frequency typed in MHz (From, To): parsed with the frequency field's
 * own rule (parseFrequencyEntry) on Enter and on blur. A value that is not
 * one stays in the field, marked and explained, and the stored value does
 * not change. While a scan runs it is read-only and aria-disabled, with
 * the shared reason.
 */
function FreqField({ id, label, hz, onCommit, lockId, rangeErrorId }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const { maxTuneHz } = useSdrCapabilities();
  const [draft, setDraft] = useState(null);
  // null, 'notFreq' (it does not read) or 'outOfRange' (past the tuner).
  const [error, setError] = useState(null);
  const errorId = `${id}-error`;
  const commit = () => {
    if (draft === null) return;
    const parsed = parseFrequencyEntry(draft, READ_ANY);
    if (!parsed) {
      setError('notFreq');
    } else if (!isTunable(parsed.freqHz, maxTuneHz) || !onCommit(parsed.freqHz)) {
      setError('outOfRange');
    } else {
      setDraft(null);
      setError(null);
    }
  };
  // Its own error first, else the plan line's (To below From marks both).
  const describedBy = [error ? errorId : rangeErrorId, lockId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={S.field}>
      <label htmlFor={id} className={S.label}>{label}</label>
      <Input
        id={id}
        value={draft ?? fmt.freqMhz(hz)}
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        readOnly={Boolean(lockId)}
        aria-disabled={lockId ? 'true' : undefined}
        aria-invalid={Boolean(error || rangeErrorId) || undefined}
        aria-describedby={describedBy}
        end={<span className={S.unit}>{t('range.unit')}</span>}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
        }}
      />
      {error && (
        <p id={errorId} className={S.error}>
          {error === 'notFreq' ? t('range.invalid') : t('range.outOfRange', { max: mhzOf(maxTuneHz) })}
        </p>
      )}
    </div>
  );
}

/**
 * Why a typed list cannot be kept, or null: more lines than a scan takes,
 * else the first line that does not read (a frequency, its "/width" between
 * 50 Hz and 500 kHz: parseFrequencyEntry's own bounds), or one past the
 * source's top (`maxHz`). Line numbers count every line of the field, blank
 * ones too.
 */
export function listProblem(text, maxHz = MAX_TUNE_HZ, fmt = sdrFormatter()) {
  const rows = text.split('\n');
  const filled = rows.filter(row => row.trim() !== '');
  if (filled.length > MAX_SCAN_CHANNELS) return { key: 'list.tooMany', values: { count: filled.length, max: MAX_SCAN_CHANNELS } };
  const entries = [];
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i].trim();
    if (line === '') continue;
    const parsed = parseFrequencyEntry(line, READ_ANY);
    if (!parsed) {
      // The frequency reads on its own: the width is what is wrong.
      const widthIsWrong = line.includes('/') && parseFrequencyEntry(line.slice(0, line.indexOf('/')), READ_ANY) !== null;
      return { key: widthIsWrong ? 'list.badWidth' : 'list.bad', values: { line: i + 1 } };
    }
    if (!isTunable(parsed.freqHz, maxHz)) {
      return { key: 'list.untunable', values: { line: i + 1, freq: fmt.freqMhz(parsed.freqHz), max: mhzOf(maxHz) } };
    }
    entries.push(parsed);
  }
  return { key: null, entries };
}

/**
 * The typed list: one frequency per line ("145.5M", "7074k",
 * "162.4/12.5k"), kept on blur when every line reads. Otherwise the field
 * names what is wrong (listProblem) and the stored list stays as it was.
 */
function ListField({ id, list, onCommit, lockId }) {
  const t = useTranslations('SdrScanner');
  const fmt = useSdrFormat();
  const { maxTuneHz } = useSdrCapabilities();
  const [draft, setDraft] = useState(null);
  const [problem, setProblem] = useState(null);
  const text = draft ?? list.map(entry => listLine(entry, fmt)).join('\n');
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const commit = () => {
    if (draft === null) return;
    const checked = listProblem(draft, maxTuneHz, fmt);
    if (checked.key) {
      setProblem(checked);
    } else if (onCommit(checked.entries)) {
      setDraft(null);
      setProblem(null);
    } else {
      setProblem({ key: 'list.bad', values: { line: 1 } });
    }
  };
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  return (
    <div className={S.field}>
      <label htmlFor={id} className={S.label}>{t('list.label')}</label>
      <textarea
        id={id}
        className={S.textarea}
        rows={4}
        value={text}
        spellCheck={false}
        readOnly={Boolean(lockId)}
        aria-disabled={lockId ? 'true' : undefined}
        aria-invalid={problem !== null || undefined}
        aria-describedby={[problem !== null ? errorId : null, hintId, lockId].filter(Boolean).join(' ')}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
      />
      <p id={hintId} className={S.hint}>{t('list.hint')} {t('list.count', { count: lines.length })}</p>
      {problem && <p id={errorId} className={S.error}>{t(problem.key, problem.values)}</p>}
    </div>
  );
}

/**
 * The band a recording scans: its capture never moves, so
 * the service plans one window round the file's centre, and a channel's
 * edges must sit inside the usable share of the rate there (the engine's
 * planWindows with `fixedCentreHz`). Whole Hz, `{ fromHz, toHz }`; null
 * when the band is unknown (no rate or centre).
 */
export function scanBandAround(centreHz, rateHz) {
  if (!Number.isFinite(centreHz) || !(rateHz > 0)) return null;
  const half = (rateHz * scanUsableFraction(rateHz)) / 2;
  return { fromHz: Math.round(centreHz - half), toHz: Math.round(centreHz + half) };
}

/** The band a running recording scans (scanBandAround), or null for a stick. */
export function recordingScanBand(service) {
  if (!service || !isFileCaps(service.capabilities)) return null;
  return scanBandAround(service.captureCenterHz, service.effectiveRate?.());
}

/**
 * The plan line under the form: how many channels, and
 * whether they fit the capture, need one move, or hop window to window;
 * else what is wrong with the plan. Worked out with the engine's own
 * buildChannels + planWindows, on settings changes only. A recording
 * (`file`) never moves its capture: the plan is the service's one window
 * round the file's centre, and the line says the scan stays inside the
 * recording's band, or names that band when the range leaves it.
 */
function usePlanLine(scanner, bookmarks, settings, service, file) {
  const fmt = useSdrFormat();
  // The bookmark source says its count under the group select instead.
  const t = useTranslations('SdrScanner');
  const rateHz = service?.effectiveRate?.() ?? settings.sampleRate;
  const centre = settings.captureCenterHz;
  return useMemo(() => {
    const built = buildChannels(scanner, bookmarks);
    if (built.error === 'tooMany') return t('plan.tooMany', { count: built.count, max: MAX_SCAN_CHANNELS });
    if (built.error === 'invalid') return scanner.source === 'range' ? t('plan.invalid') : null;
    if (built.error === 'empty') return null;
    const plan = planWindows(built.channels, {
      rateHz,
      captureCentreHz: centre,
      candidateRates: service?.scanCandidateRates?.() ?? null,
      ...(file ? { fixedCentreHz: centre } : {}),
    });
    const band = file ? scanBandAround(centre, rateHz) : null;
    const bandText = band ? { from: fmt.freqMhz(band.fromHz), to: fmt.freqMhz(band.toHz) } : null;
    if (!plan.ok) {
      if (plan.reason === 'outsideRecording' && bandText) return t('plan.outsideRecording', bandText);
      return plan.suggestRate ? t('plan.stepTooFine', { rate: fmt.rate(plan.suggestRate) }) : t('plan.stepTooFineWider');
    }
    if (bandText) return t('plan.fileFits', { count: built.count, ...bandText });
    if (plan.hops) return t('plan.hops', { count: built.count, windows: plan.windows.length });
    if (plan.recentre) return t('plan.recentre', { count: built.count });
    return t('plan.fits', { count: built.count });
  }, [scanner, bookmarks, rateHz, centre, service, file, t, fmt]);
}

/**
 * The scan plan and options: what to scan (Range: From –
 * To in MHz, Bookmarks: a group, List: typed frequencies), the step, dwell,
 * resume, threshold (with a level for Manual) and what a signal does, then
 * the plan line. Reads the scan only through useScanStatus (transitions),
 * never the ticking snapshot: a running scan's progress never re-renders
 * the form. While a scan runs the plan fields (what it scans, the step)
 * are aria-disabled, read-only, with "Stop the scan to change what it
 * scans" shown; the other options reach the running scan at once.
 */
export default function ScanForm() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const { service, settings, vfos, activeVfoId } = useSdr();
  const status = useScanStatus();
  const coarse = useMediaQuery(COARSE_POINTER_QUERY);
  const ids = useId();
  const scanner = settings.scanner;
  const bookmarks = settings.bookmarks;
  const locked = status.state !== 'idle';
  const lockId = locked ? `${ids}-locked` : undefined;
  const set = (key, value) => service?.setScannerOption(key, value)?.ok ?? false;
  const file = useFileSession();
  const planLine = usePlanLine(scanner, bookmarks, settings, service, file);
  const scanVfo = vfos.find(v => v.id === (status.vfoId ?? activeVfoId)) ?? vfos[0];
  const noteKey = locked ? THRESHOLD_NOTES[status.thresholdNote] : undefined;
  const [levelDraft, setLevelDraft] = useState(null);
  const [levelBad, setLevelBad] = useState(false);
  // To below From: both fields are wrong together, and the plan line says why.
  const planId = `${ids}-plan`;
  const rangeBackwards = scanner.source === 'range' && scanner.toHz < scanner.fromHz;
  const bookmarkCount = useMemo(
    () => (scanner.source === 'bookmarks' ? buildChannels(scanner, bookmarks).count : 0),
    [scanner, bookmarks],
  );
  // The squelch threshold names a level only for a squelch that is on and
  // opens on level: the stored dBFS threshold itself, the number the VFO
  // bar's field shows. One that opens on SNR has no level to scan at, and the
  // service scans with Auto then (thresholdNote 'squelchSnr'): said here
  // before Start, as for a squelch that is off.
  const squelchOn = scanVfo?.squelchEnabled === true;
  const squelchSnr = squelchOn && scanVfo.squelchOpenOn === 'snr';

  const groups = useMemo(
    () => [...new Set(bookmarks.filter(b => b.kind !== 'scene').map(b => b.group))].sort((a, b) => a.localeCompare(b)),
    [bookmarks],
  );
  // A stored group whose bookmarks are all gone: the scan still filters on
  // it, so the select shows it (marked) instead of a false "All groups".
  const goneGroup = scanner.source === 'bookmarks' && scanner.group && !groups.includes(scanner.group)
    ? scanner.group
    : null;
  // A locked select keeps its value: the change is refused before it lands.
  const onSelect = (key, parse = Number) => event => {
    if (locked && key === 'stepHz') return;
    set(key, parse(event.target.value));
  };
  const commitLevel = () => {
    if (levelDraft === null) return;
    const text = levelDraft.trim().replace(',', '.').replace('−', '-');
    const value = /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
    // Not a level: said and kept as typed, never quietly clamped or reverted.
    if (!Number.isFinite(value) || value < LEVEL_MIN_DBFS || value > LEVEL_MAX_DBFS || !set('thresholdDbfs', value)) {
      setLevelBad(true);
      return;
    }
    setLevelBad(false);
    setLevelDraft(null);
  };
  const field = key => `${ids}-${key}`;

  return (
    <div className={S.form}>
      <div className={S.field}>
        <span id={field('source')} className={S.label}>{t('source.label')}</span>
        <Segmented
          size={coarse ? 'md' : 'sm'}
          labelledBy={field('source')}
          value={scanner.source}
          onChange={value => set('source', value)}
          ariaDisabled={locked}
          describedBy={lockId}
          options={['range', 'bookmarks', 'list'].map(value => ({ value, label: t(`source.${value}`) }))}
        />
      </div>

      {scanner.source === 'range' && (
        <div className={cx(S.duo, S.range)}>
          <FreqField id={field('from')} label={t('range.from')} hz={scanner.fromHz} onCommit={hz => set('fromHz', hz)} lockId={lockId} rangeErrorId={rangeBackwards ? planId : undefined} />
          <FreqField id={field('to')} label={t('range.to')} hz={scanner.toHz} onCommit={hz => set('toHz', hz)} lockId={lockId} rangeErrorId={rangeBackwards ? planId : undefined} />
        </div>
      )}
      {scanner.source === 'bookmarks' && (
        <div className={S.field}>
          <label htmlFor={field('group')} className={S.label}>{t('bookmarks.group')}</label>
          <Select
            id={field('group')}
            value={scanner.group ?? ''}
            aria-disabled={locked ? 'true' : undefined}
            aria-describedby={[goneGroup ? field('group-hint') : null, lockId].filter(Boolean).join(' ') || undefined}
            onChange={event => { if (!locked) set('group', event.target.value === '' ? null : event.target.value); }}
          >
            <option value="">{t('bookmarks.all')}</option>
            {groups.map(group => <option key={group} value={group}>{group}</option>)}
            {goneGroup && <option value={goneGroup}>{t('bookmarks.gone', { group: goneGroup })}</option>}
          </Select>
          <p id={field('group-hint')} className={S.hint}>
            {goneGroup
              ? t('bookmarks.goneHint', { group: goneGroup })
              : bookmarkCount > 0 ? t('bookmarks.count', { count: bookmarkCount }) : t('bookmarks.none')}
          </p>
        </div>
      )}
      {scanner.source === 'list' && (
        <ListField id={field('list')} list={scanner.list} onCommit={entries => set('list', entries)} lockId={lockId} />
      )}

      <div className={S.duo}>
        <div className={S.field}>
          <label htmlFor={field('step')} className={S.label}>{t('step')}</label>
          <Select
            id={field('step')}
            value={String(scanner.stepHz)}
            aria-disabled={locked ? 'true' : undefined}
            aria-describedby={lockId}
            onChange={onSelect('stepHz')}
          >
            {STEP_OPTIONS_HZ.map(hz => <option key={hz} value={hz}>{fmt.compactHz(hz)}</option>)}
          </Select>
        </div>
        <div className={S.field}>
          <label htmlFor={field('dwell')} className={S.label}>{t('dwell')}</label>
          <Select id={field('dwell')} value={String(scanner.dwellMs)} onChange={onSelect('dwellMs')}>
            {SCAN_DWELL_OPTIONS_MS.map(ms => <option key={ms} value={ms}>{t('dwellMs', { ms })}</option>)}
          </Select>
        </div>
      </div>
      <div className={S.field}>
        <label htmlFor={field('resume')} className={S.label}>{t('resumeAfter')}</label>
        <Select id={field('resume')} value={String(scanner.resumeMs)} onChange={onSelect('resumeMs')}>
          {SCAN_RESUME_OPTIONS_MS.map(ms => <option key={ms} value={ms}>{t('resumeS', { s: ms / 1000 })}</option>)}
        </Select>
      </div>
      {/* Full width: "Stop until I skip" and the threshold's "Squelch (off on VFO A)" are long in every language. */}
      <div className={S.field}>
        <label htmlFor={field('onSignal')} className={S.label}>{t('onSignal.label')}</label>
        <Select id={field('onSignal')} value={scanner.onSignal} onChange={onSelect('onSignal', String)}>
          {['listen', 'stay', 'log'].map(value => <option key={value} value={value}>{t(`onSignal.${value}`)}</option>)}
        </Select>
      </div>
      <div className={S.field}>
        <label htmlFor={field('threshold')} className={S.label}>{t('threshold.label')}</label>
        <Select
          id={field('threshold')}
          value={scanner.threshold}
          aria-describedby={noteKey ? field('threshold-note') : undefined}
          onChange={onSelect('threshold', String)}
        >
          <option value="auto">{t('threshold.auto')}</option>
          <option value="squelch">
            {squelchSnr
              ? t('threshold.squelchSnr', { id: scanVfo.id })
              : squelchOn
                ? t('threshold.squelch', { db: fmt.signed(scanVfo.squelchDbfs) })
                : t('threshold.squelchOff', { id: scanVfo?.id ?? 'A' })}
          </option>
          <option value="manual">{t('threshold.manual')}</option>
        </Select>
        {noteKey && <p id={field('threshold-note')} className={S.hint}>{t(noteKey, { id: scanVfo?.id ?? 'A' })}</p>}
      </div>
      {scanner.threshold === 'manual' && (
        <div className={S.field}>
          <label htmlFor={field('level')} className={S.label}>{t('threshold.level')}</label>
          <Input
            id={field('level')}
            value={levelDraft ?? fmt.signed(scanner.thresholdDbfs)}
            // "text": a numeric keypad offers no minus sign on some phones.
            inputMode="text"
            autoComplete="off"
            aria-invalid={levelBad || undefined}
            aria-describedby={levelBad ? field('level-error') : undefined}
            onChange={event => setLevelDraft(event.target.value)}
            onBlur={commitLevel}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitLevel();
              }
            }}
          />
          {levelBad && <p id={field('level-error')} className={S.error}>{t('threshold.levelBad')}</p>}
        </div>
      )}

      {planLine && <p id={planId} className={S.plan}>{planLine}</p>}
      {locked && <p id={lockId} className={S.reason}>{t('plan.locked')}</p>}
    </div>
  );
}
