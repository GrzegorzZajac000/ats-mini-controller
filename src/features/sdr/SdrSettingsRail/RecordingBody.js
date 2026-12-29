'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { CalendarClock, CircleStop, Disc, FileAudio, FolderOpen, Play, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { formatDuration } from '@/functions/sdrFormat';
import { SDR_STATUS } from '@/sdr/SdrService';
import { planFileNames, renderFileName, sanitizeTemplate } from '@/sdr/recording/fileNames';
import { bytesPerFrame, defaultIqFormatFor, iqFormatsFor } from '@/sdr/sources/formats';
import {
  AUDIO_FORMATS,
  RECORD_MODES,
  SCHEDULE_MINUTES_OPTIONS,
  STOP_AFTER_OPTIONS_MIN,
} from '@/sdr/tuning';
import Button from '@/ui/Button/Button';
import Disclosure from '@/ui/Disclosure/Disclosure';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useOpenIqFile } from '../SdrIqFile/useOpenIqFile';
import { toastStartRefusal } from '../recordingToast';
import { ReadWhileShown } from '../surfaceShown';
import { useRecordingsLive } from '../useRecordingsLive';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { RailChoice, RailGroup, RailRow, RailSwitch } from './RailRow';
import { useSdrFormat } from '../useSdrFormat';
import S from './RecordingBody.module.scss';

// Chunk-split pin (the shared-chunk re-split trap): the removed IQ Play
// button was the only `Play` icon the SDR dock's lazy group (SdrDock ->
// VfoBar -> RecordingBody, on every content page) reached. Without it the set
// of chunk groups using lucide's Play changed and Turbopack re-split /en's
// shared controller chunks: +180 B gzip of initial JS for no new code. Keep
// this reference until a real `Play` use returns here (then drop it) or the
// dock stops reaching this file; re-measure sumgz on /en if you remove it.
void Play;

function stopLabel(t, minutes) {
  if (minutes === 0) return t('stop.never');
  if (minutes < 60) return t('stop.min', { n: minutes });
  return t('stop.hour', { n: minutes / 60 });
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** A Date as the datetime-local value the browser expects (local zone). */
function toLocalInputValue(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** "2026-09-28 · 18:00–18:30 UTC" for a schedule entry. */
function entryRange(entry) {
  const start = new Date(entry.startUtc);
  const end = new Date(Date.parse(entry.startUtc) + entry.minutes * 60000);
  const day = `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())}`;
  const span = `${pad(start.getUTCHours())}:${pad(start.getUTCMinutes())}`
    + `–${pad(end.getUTCHours())}:${pad(end.getUTCMinutes())}`;
  return `${day} · ${span} UTC`;
}

/**
 * The schedule's add form (system-styled rows inside the panel). Captures the active VFO into the
 * entry; firing arrives with the recording engine.
 */
function ScheduleForm({ service, vfo, onDone }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrRecording');
  const [when, setWhen] = useState(() => toLocalInputValue(new Date(Date.now() + 3600000)));
  const [minutes, setMinutes] = useState(SCHEDULE_MINUTES_OPTIONS[1]);
  // Render stays pure (react-hooks/purity): "now" lives in state, refreshed
  // on a slow tick while the form is open (past-check only).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const past = Date.parse(when) <= now;
  return (
    <div className={S.schedForm}>
      <RailRow id="sdr-sched-when" label={t('sched.when')}>
        {({ id }) => (
          <Input
            id={id}
            type="datetime-local"
            value={when}
            min={toLocalInputValue(new Date(now))}
            onChange={event => setWhen(event.target.value)}
          />
        )}
      </RailRow>
      <RailRow id="sdr-sched-min" label={t('sched.duration')}>
        {({ id }) => (
          <Select id={id} value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
            {SCHEDULE_MINUTES_OPTIONS.map(m => (
              <option key={m} value={m}>{stopLabel(t, m)}</option>
            ))}
          </Select>
        )}
      </RailRow>
      <p className={S.note}>{t('sched.vfo', { id: vfo.id, freq: fmt.freqMhz(vfo.freqHz), mode: vfo.mode.toUpperCase() })}</p>
      <div className={S.formButtons}>
        <Button
          size="sm"
          disabled={past || !Number.isFinite(Date.parse(when))}
          onClick={() => {
            if (service.addScheduleEntry({ startUtc: new Date(when).toISOString(), minutes })) onDone();
          }}
        >
          {t('sched.confirm')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone}>
          {t('sched.cancel')}
        </Button>
      </div>
    </div>
  );
}

/**
 * The running capture
 * ("Recording · 02:13", the size, the gate's pause and the file names). A
 * group named by its title, not a live region: the title ticks once a
 * second, and the strip announces the start and the save. The files hold
 * the session's mix (every audible VFO, the whole capture for IQ), so the
 * card names files, not a VFO. Stopped, with its files still being
 * finished (seconds for a big IQ file), the title says "Saving…" instead
 * of a timer that no longer moves.
 */
function LiveCard({ live, titleId }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrRecording');
  const files = live.active.map(rec => rec.fileName).join(', ');
  return (
    <div role="group" aria-labelledby={titleId} className={S.live}>
      <p className={S.liveLine}>
        <span className={S.liveDot} aria-hidden="true" />
        <span id={titleId} className={S.liveTitle}>
          {live.saving ? t('live.saving') : t('live.title', { time: formatDuration(live.durationSec) })}
        </span>
        <span className={S.liveBytes}>{fmt.bytes(live.bytes)}</span>
      </p>
      <p className={S.liveNote}>{live.paused ? `${t('live.paused')} ${files}` : files}</p>
    </div>
  );
}

/**
 * The live card over Start ↔ "Stop recording", plus the section's other
 * actions (children). One button element that changes its face, so the
 * focus a press put on it stays on it when Start becomes Stop and back
 * (WCAG 2.4.3). Both faces go through the service's single-flight toggle,
 * the one the R key and the VFO bar's Record use: a double press is one
 * action, and a stop ends the whole session, whichever file is in hand.
 * Without a live stick Start stays focusable (aria-disabled, the reason
 * shown and read as its description): a stick lost mid-capture turns Stop
 * into Start under the user's focus, and a natively disabled button would
 * drop it on <body>. A press then toasts the same reason (polite; only a
 * failed write is an alert: recordingToast.js). While a stopped capture's
 * files are still being finished Stop has nothing left to do: it stays
 * (focus too), aria-disabled with the card's "Saving…" as its reason, and
 * a press is told "Still saving the recording…" (the service answers it
 * so). Its own component: the progress ticks re-render this, not the
 * whole section.
 */
// What RecordControls shows before its reader first reports (before paint).
const NO_RECORDING = Object.freeze({
  list: Object.freeze([]), active: Object.freeze([]), recording: false, durationSec: 0, bytes: 0, paused: false, saving: false,
});

function RecordControls({ service, running, showToast, children }) {
  const t = useTranslations('SdrRecording');
  // The capture's progress ticks once a second: read while the rail shows
  // (surfaceShown.js); hidden, this keeps the last reading and its buttons
  // stay the same elements.
  const [live, setLive] = useState(NO_RECORDING);
  const reasonId = useId();
  const titleId = useId();
  const pressing = useRef(false);
  const unavailable = !running && !live.recording;
  let blockedBy = null;
  if (unavailable) blockedBy = reasonId;
  else if (live.saving) blockedBy = titleId;

  const press = async () => {
    if (pressing.current) return;
    pressing.current = true;
    try {
      toastStartRefusal(showToast, t, await service.toggleRecording());
    } catch {
      toastStartRefusal(showToast, t, null);
    } finally {
      pressing.current = false;
    }
  };

  return (
    <>
      <ReadWhileShown useValue={useRecordingsLive} onValue={setLive} />
      {live.recording && <LiveCard live={live} titleId={titleId} />}
      <div className={S.actions}>
        <Button
          variant={live.recording ? 'danger' : 'primary'}
          icon={live.recording ? CircleStop : Disc}
          className={S.action}
          {...(blockedBy ? { 'aria-disabled': 'true', 'aria-describedby': blockedBy } : {})}
          onClick={press}
        >
          {live.recording ? t('stopRec') : t('start')}
        </Button>
        {unavailable && <p id={reasonId} className={S.note}>{t('startError.notRunning')}</p>}
        {children}
      </div>
    </>
  );
}

/**
 * The Recording section body on the rail's grid, in
 * three groups: the capture (mode, the audio and IQ containers), the file
 * (the name template with a live preview, the folder) and when (the squelch
 * gate, the stop timer, the schedule), then Start/Stop. The IQ
 * containers and the size hint follow the receiver's native sample format
 * (useSdrCapabilities, formats.js). The rail renders only its open section,
 * so this body comes and goes: the engine's async toasts (auto-stops,
 * schedule misses) live in the workspace body (SdrWorkspace's
 * useRecordingToasts).
 */
export default function RecordingBody() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrRecording');
  const tf = useTranslations('SdrIqFile');
  const { activeVfo, service, settings, status } = useSdr();
  // "Open an IQ file…", the connect card's flow (a refusal shows
  // in its dialog here). It ends the stick's session like Disconnect; no
  // stick is needed.
  const iq = useOpenIqFile();
  const openIqHintId = useId();
  const caps = useSdrCapabilities();
  const { toast: { showToast } } = useDeviceControlContext();
  const [adding, setAdding] = useState(false);
  const running = status === SDR_STATUS.RUNNING;

  // The template edits locally (live preview, no per-keystroke persist)
  // and commits to the service on blur/Enter.
  const [draft, setDraft] = useState(null);
  const template = draft ?? settings.nameTemplate;
  const commitTemplate = () => {
    if (draft === null) return;
    service.setNameTemplate(sanitizeTemplate(draft));
    setDraft(null);
  };
  const folderSupported = service.isFolderPickSupported();
  const next = service.nextScheduleEntry();
  const entries = [...settings.schedule].sort((a, b) => Date.parse(a.startUtc) - Date.parse(b.startUtc));
  // An entry already running has no "next" start; the summary then names it.
  const nextShown = next ?? entries[0] ?? null;
  // The files the engine will create, from the same helper it uses
  // (a SigMF pair, or audio + IQ in 'both' mode, is more than one).
  const preview = planFileNames(
    renderFileName(template, { freqHz: activeVfo.freqHz, mode: activeVfo.mode }),
    { recordMode: settings.recordMode, iqFormat: settings.iqFormat },
  ).join(', ');
  // The containers offered for the receiver's sample format (the u8 WAV
  // only for cu8), and the bytes a second of the chosen one takes: its own
  // layout for the WAVs and RF64, the source's samples for SigMF. A stored
  // one the format does not offer counts as the format's default.
  const iqFormats = iqFormatsFor(caps.sampleFormat);
  const iqShown = iqFormats.includes(settings.iqFormat) ? settings.iqFormat : defaultIqFormatFor(caps.sampleFormat);
  const iqMb = fmt.number(bytesPerFrame(iqShown, caps.sampleFormat) * settings.sampleRate / 1e6, 1);

  return (
    <div className={S.body}>
      <RailGroup caption={t('group.capture')}>
        <RailChoice
          id="sdr-rec-mode"
          label={t('mode.label')}
          tip={t('mode.tip')}
          options={RECORD_MODES.map(mode => ({ value: mode, label: t(`mode.${mode}`) }))}
          value={settings.recordMode}
          onChange={mode => service.setRecordMode(mode)}
        />
        {/* Each container shows only while its kind is recorded:
            the other one would be a setting that does nothing. The
            choice stays stored for when it comes back. */}
        {settings.recordMode !== 'iq' && (
          <RailRow id="sdr-rec-audio" label={t('audio.label')} tip={t('audio.tip')}>
            {({ id, describedBy }) => (
              <Select id={id} value={settings.audioFormat} aria-describedby={describedBy} onChange={event => service.setAudioFormat(event.target.value)}>
                {AUDIO_FORMATS.map(format => (
                  <option key={format} value={format}>{t(`audio.${format}`)}</option>
                ))}
              </Select>
            )}
          </RailRow>
        )}
        {settings.recordMode !== 'audio' && (
          <RailRow
            id="sdr-rec-iq"
            label={t('iq.label')}
            tip={t('iq.tip')}
            state={t('iq.rate', { rate: fmt.rate(settings.sampleRate), mb: iqMb })}
          >
            {({ id, describedBy }) => (
              <Select
                id={id}
                value={settings.iqFormat}
                aria-describedby={describedBy}
                onChange={event => service.setIqFormat(event.target.value)}
              >
                {iqFormats.map(format => (
                  <option key={format} value={format}>{t(`iq.${format}`)}</option>
                ))}
              </Select>
            )}
          </RailRow>
        )}
      </RailGroup>

      <RailGroup caption={t('group.file')}>
        {/* The preview is the template's result: said politely as it
            changes (it changes only as the user types or tunes). */}
        <RailRow
          id="sdr-rec-name"
          label={t('name.label')}
          tip={t('name.tip')}
          state={<span aria-live="polite">{preview}</span>}
        >
          {({ id, describedBy }) => (
            <Input
              id={id}
              value={template}
              aria-describedby={describedBy}
              onChange={event => setDraft(event.target.value)}
              onBlur={commitTemplate}
              onKeyDown={event => {
                if (event.key === 'Enter') commitTemplate();
                else if (event.key === 'Escape' && draft !== null) {
                  // The revert is this Escape's whole job: not the overlay's too.
                  event.preventDefault();
                  setDraft(null);
                }
              }}
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </RailRow>
        <RailRow
          id="sdr-rec-folder"
          label={t('folder.label')}
          kind="group"
          tip={t('folder.tip')}
          state={!folderSupported
            ? t('folder.unsupported')
            : settings.folderName ? t('folder.saving', { name: settings.folderName }) : t('folder.downloads')}
        >
          {({ labelId, describedBy }) => (
            // Unavailable in a browser without the File System Access API:
            // focusable, aria-disabled, the reason as its state line.
            <Button
              icon={FolderOpen}
              aria-labelledby={`${labelId} sdr-rec-folder-btn`}
              aria-describedby={describedBy}
              aria-disabled={folderSupported ? undefined : 'true'}
              onClick={() => { if (folderSupported) service.chooseFolder(); }}
            >
              <span id="sdr-rec-folder-btn">{t('folder.choose')}</span>
            </Button>
          )}
        </RailRow>
      </RailGroup>

      <RailGroup caption={t('group.when')}>
        <RailSwitch
          id="sdr-rec-gate"
          label={t('gate.label')}
          tip={t('gate.note')}
          checked={settings.squelchGate}
          onChange={value => service.setSquelchGate(value)}
        />
        <RailRow id="sdr-rec-stop" label={t('stop.label')} tip={t('stop.tip')}>
          {({ id, describedBy }) => (
            <Select id={id} value={settings.stopAfterMin} aria-describedby={describedBy} onChange={event => service.setStopAfterMin(Number(event.target.value))}>
              {STOP_AFTER_OPTIONS_MIN.map(minutes => (
                <option key={minutes} value={minutes}>{stopLabel(t, minutes)}</option>
              ))}
            </Select>
          )}
        </RailRow>

        <Disclosure
          label={(
            <span className={S.schedLabel}>
              <CalendarClock className={S.schedIcon} aria-hidden="true" />
              <span className={S.schedTitle}>{t('sched.label')}</span>
              <span className={S.schedSummary}>
                {entries.length === 0
                  ? t('sched.none')
                  : t('sched.next', {
                    n: entries.length,
                    time: `${pad(new Date(nextShown.startUtc).getUTCHours())}:${pad(new Date(nextShown.startUtc).getUTCMinutes())} UTC`,
                  })}
              </span>
            </span>
          )}
          className={S.schedule}
          panelClassName={S.schedPanel}
        >
          {entries.length === 0 && !adding && <p className={S.note}>{t('sched.empty')}</p>}
          {entries.length > 0 && (
            <ul className={S.schedList}>
              {entries.map(entry => (
                <li key={entry.id} className={S.schedRow}>
                  <span className={S.schedText}>
                    {entryRange(entry)}
                    <span className={S.schedVfo}>
                      {`VFO · ${fmt.freqMhz(entry.freqHz)} ${entry.mode.toUpperCase()}`}
                    </span>
                  </span>
                  <IconButton
                    icon={Trash2}
                    label={t('sched.delete')}
                    onClick={() => service.removeScheduleEntry(entry.id)}
                  />
                </li>
              ))}
            </ul>
          )}
          {adding
            ? <ScheduleForm service={service} vfo={activeVfo} onDone={() => setAdding(false)} />
            : (
              <Button variant="ghost" size="sm" icon={Plus} onClick={() => setAdding(true)}>
                {t('sched.add')}
              </Button>
            )}
        </Disclosure>
      </RailGroup>

      {/* The old "Play an IQ file" through the connected stick is
          gone; a file opens as the source instead. */}
      <RecordControls service={service} running={running} showToast={showToast}>
        <Button
          variant="secondary"
          icon={FileAudio}
          className={S.action}
          loading={iq.opening}
          aria-describedby={openIqHintId}
          onClick={event => { if (!iq.opening) iq.openPicker(event.currentTarget); }}
        >
          {t('openIq')}
        </Button>
        <p id={openIqHintId} className={S.note}>{tf('openHint')}</p>
        {iq.input}
        {iq.dialog}
      </RecordControls>
    </div>
  );
}
