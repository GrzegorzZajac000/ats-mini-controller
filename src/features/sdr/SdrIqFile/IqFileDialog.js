'use client';

// App code (not a port).
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { FileAudio, FolderOpen, Play } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { formatDuration, parseFrequencyEntry } from '@/functions/sdrFormat';
import { IQFILE_MAX_RATE, IQFILE_MIN_RATE } from '@/sdr/sources/file/iqFileCapabilities.js';
import { bytesPerSample } from '@/sdr/sources/formats';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import { useSdrFormat } from '../useSdrFormat';
import IqFileInput from './IqFileInput';
import S from './IqFileDialog.module.scss';

const DATATYPES = ['cu8', 'cs8', 'cs16', 'cf32'];
const RATE_TEXT = /^\d+(?:[.,]\d+)?$/;
// The highest centre the dialog takes: the receiver's typed-entry
// ceiling (parseFrequencyEntry's 2 GHz, the frequency field's and ⌘K's). A
// centre a file name or metadata states outside 0 < Hz ≤ this counts as
// missing: the field starts empty and asks, never prefilled with nonsense.
const MAX_CENTRE_HZ = 2e9;
export const usableCentre = hz => Number.isFinite(hz) && hz > 0 && hz <= MAX_CENTRE_HZ;

/**
 * The text of a refusal (a probe's, or an open's): `refusal` is
 * { reason, detail?, datatype?, sampleRate?, limitHz?, name }.
 */
export function refusalText(t, fmt, refusal) {
  const name = refusal.name ?? '';
  const { reason } = refusal;
  if (reason === 'unsupported') {
    const key = t.has(`refused.unsupported.${refusal.detail}`) ? refusal.detail : 'other';
    return t(`refused.unsupported.${key}`, { name, datatype: refusal.datatype ?? '' });
  }
  if (reason === 'tooFast' || reason === 'tooSlow') {
    return t(`refused.${reason}`, {
      name,
      rate: Number.isFinite(refusal.sampleRate) ? fmt.rate(refusal.sampleRate) : '?',
      limit: fmt.rate(refusal.limitHz ?? (reason === 'tooFast' ? IQFILE_MAX_RATE : IQFILE_MIN_RATE)),
    });
  }
  const key = t.has(`refused.${reason}`) && reason !== 'chooseAgain' ? reason : 'failed';
  return t(`refused.${key}`, { name });
}

/**
 * One refusal, said once (role="alert"): the reason in words, and
 * "Choose again" beside it, outside the alert so it is not read with it.
 * The connect card shows it in place; anywhere else it sits in the dialog.
 */
export function IqFileRefusal({ refusal, onChooseAgain, buttonRef }) {
  const t = useTranslations('SdrIqFile');
  const fmt = useSdrFormat();
  return (
    <div className={S.refusal} data-testid="sdr-iq-refusal">
      <p key={refusal.seq} role="alert" className={S.refusalText}>{refusalText(t, fmt, refusal)}</p>
      <Button ref={buttonRef} variant="secondary" size="sm" icon={FolderOpen} onClick={onChooseAgain}>
        {t('refused.chooseAgain')}
      </Button>
    </div>
  );
}

function startText(t, iso) {
  if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return t('unknown');
  const at = new Date(iso).toISOString();
  return t('startUtc', { date: at.slice(0, 10), time: at.slice(11, 19) });
}

/** A file's rate to the S/s it states ("1.024 MS/s", not fmt.rate's "1.02"). */
function exactRate(fmt, hz) {
  if (hz >= 1e6) return `${fmt.number(hz / 1e6, 0, 6)} MS/s`;
  if (hz >= 1e3) return `${fmt.number(hz / 1e3, 0, 3)} kS/s`;
  return `${Math.round(hz)} S/s`;
}

/** "2.048" or "2,048" MS/s as S/s, or null. */
function parseRate(text) {
  const trimmed = text.trim();
  if (!RATE_TEXT.test(trimmed)) return null;
  return Math.round(Number.parseFloat(trimmed.replace(',', '.')) * 1e6);
}

/**
 * The form for one probe (its own component, keyed by the probe, so a new
 * file starts from its own facts). The centre is always shown: prefilled
 * from the metadata or a name hint (and saying which), required when the
 * file does not say. The rate only when the file does not state it, the
 * datatype only for a raw file. Errors show under their fields, named by
 * aria-describedby (static, not alerts: focus moves to the first invalid
 * field and the reader reads its description there).
 */
function ProbeForm({ probe, formId, centreRef, onSubmit }) {
  const t = useTranslations('SdrIqFile');
  const fmt = useSdrFormat();
  const rateRef = useRef(null);
  const hinted = usableCentre(probe.centreHz);
  const [centreText, setCentreText] = useState(() => (hinted ? fmt.freqMhzExact(probe.centreHz) : ''));
  const [rateText, setRateText] = useState('');
  const [datatype, setDatatype] = useState(probe.sampleFormat ?? 'cu8');
  const [errors, setErrors] = useState({});
  const raw = probe.container === 'raw';
  const needsRate = !Number.isFinite(probe.sampleRate);
  const minMs = fmt.number(IQFILE_MIN_RATE / 1e6, 0, 3);
  const maxMs = fmt.number(IQFILE_MAX_RATE / 1e6, 0, 3);

  const typedRate = needsRate ? parseRate(rateText) : probe.sampleRate;
  const rateOk = Number.isFinite(typedRate) && typedRate >= IQFILE_MIN_RATE && typedRate <= IQFILE_MAX_RATE;
  // A raw file read as another datatype has another number of frames.
  const frames = raw && Number.isFinite(probe.data?.bytes)
    ? Math.floor(probe.data.bytes / bytesPerSample(datatype))
    : probe.frames;
  let seconds = null;
  if (!raw && Number.isFinite(probe.durationSec)) seconds = probe.durationSec;
  else if (Number.isFinite(frames) && rateOk) seconds = frames / typedRate;
  const format = raw || probe.sampleFormat ? `${t(`containers.${probe.container}`)} · ${raw ? datatype : probe.sampleFormat}` : t(`containers.${probe.container}`);

  let centreHint = t('centreHint');
  if (hinted && probe.centreApprox) centreHint = t('centreApprox');
  else if (hinted && (probe.centreFrom === 'name' || probe.centreFrom === 'gqrx')) centreHint = t('centreFromName');

  const submit = event => {
    event.preventDefault();
    const next = {};
    const choices = {};
    const centre = centreText.trim();
    // Parsed without the ceiling first, so a number too high is told apart
    // from text that is not a frequency.
    const parsed = centre ? parseFrequencyEntry(centre, { maxHz: Number.MAX_SAFE_INTEGER }) : null;
    if (!centre) next.centre = t('errors.centreRequired');
    else if (!parsed || parsed.bandwidthHz !== null) next.centre = t('errors.centreInvalid', { example: fmt.number(145.5, 1, 1) });
    else if (!usableCentre(parsed.freqHz)) next.centre = t('errors.centreRange', { max: fmt.number(MAX_CENTRE_HZ / 1e6, 0, 0) });
    else choices.centreHz = parsed.freqHz;
    if (needsRate) {
      if (!rateText.trim()) next.rate = t('errors.rateRequired', { min: minMs, max: maxMs });
      else if (!rateOk) next.rate = t('errors.rateRange', { min: minMs, max: maxMs });
      else choices.sampleRate = typedRate;
    }
    if (raw) choices.sampleFormat = datatype;
    setErrors(next);
    if (next.centre) centreRef.current?.focus();
    else if (next.rate) rateRef.current?.focus();
    else onSubmit(choices);
  };

  return (
    <form id={formId} className={S.form} onSubmit={submit} noValidate>
      <dl className={S.summary} aria-label={t('summary')}>
        <div className={S.row}><dt>{t('name')}</dt><dd className={S.fileName}>{probe.name}</dd></div>
        <div className={S.row}><dt>{t('format')}</dt><dd>{format}</dd></div>
        <div className={S.row}><dt>{t('rate')}</dt><dd>{Number.isFinite(probe.sampleRate) ? exactRate(fmt, probe.sampleRate) : t('unknown')}</dd></div>
        <div className={S.row}><dt>{t('length')}</dt><dd>{seconds === null ? t('unknown') : formatDuration(seconds)}</dd></div>
        <div className={S.row}><dt>{t('start')}</dt><dd>{startText(t, probe.startedAt)}</dd></div>
      </dl>
      {probe.centreChanges && <p className={S.note}>{t('centreChanges')}</p>}
      <Field label={t('centre')} hint={centreHint} error={errors.centre} errorLive={false}>
        {props => (
          <Input
            {...props}
            ref={centreRef}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={centreText}
            onChange={event => setCentreText(event.target.value)}
          />
        )}
      </Field>
      {needsRate && (
        <Field label={t('rateField')} hint={t('rateHint', { min: minMs, max: maxMs })} error={errors.rate} errorLive={false}>
          {props => (
            <Input
              {...props}
              ref={rateRef}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              value={rateText}
              onChange={event => setRateText(event.target.value)}
            />
          )}
        </Field>
      )}
      {raw && (
        <Field label={t('datatype')} hint={t('datatypeHint')}>
          {props => (
            <Select {...props} value={datatype} onChange={event => setDatatype(event.target.value)}>
              {DATATYPES.map(type => <option key={type} value={type}>{t(`datatypes.${type}`)}</option>)}
            </Select>
          )}
        </Field>
      )}
    </form>
  );
}

/**
 * "Open an IQ recording": the modal Dialog primitive (focus trapped
 * and given back by the browser), opened when a file's metadata does not
 * give both its rate and its centre, or to say why a file was refused
 * outside the connect card. `probe` (with `probeKey`) is the file to ask
 * about; `refusal` a refusal to show (above the form when an open of the
 * probe was refused). It carries its own file input, so "Choose again"
 * works from inside the modal.
 */
export default function IqFileDialog({
  open, probe, probeKey, refusal, busy, inputRef, onFiles, onSubmit, onClose, onChooseAgain,
}) {
  const t = useTranslations('SdrIqFile');
  const formId = useId();
  const centreRef = useRef(null);
  const chooseRef = useRef(null);
  const focusRef = probe ? centreRef : chooseRef;
  // A control under focus went away while the dialog stays open ("Choose
  // again" when the next file is asked about instead of refused): focus to
  // the dialog's first thing to do, never <body>.
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const target = focusRef.current ?? chooseRef.current ?? centreRef.current;
    // Only inside a dialog already shown: before showModal() the dialog
    // takes its own initial focus, and records <body> as the opener so a
    // close hands focus to the flow's opener (useOpenIqFile).
    if (target?.isConnected && target.closest('dialog')?.open) target.focus();
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={FileAudio}
      size="sm"
      initialFocusRef={focusRef}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
          {probe && (
            <Button type="submit" form={formId} variant="primary" icon={Play} loading={busy}>
              {t('play')}
            </Button>
          )}
        </>
      )}
    >
      <IqFileInput ref={inputRef} onFiles={onFiles} testId="sdr-iq-input-dialog" />
      {refusal && <IqFileRefusal refusal={refusal} onChooseAgain={onChooseAgain} buttonRef={chooseRef} />}
      {probe && (
        <ProbeForm
          key={probeKey}
          probe={probe}
          formId={formId}
          centreRef={centreRef}
          onSubmit={choices => { if (!busy) onSubmit(choices); }}
        />
      )}
    </Dialog>
  );
}
