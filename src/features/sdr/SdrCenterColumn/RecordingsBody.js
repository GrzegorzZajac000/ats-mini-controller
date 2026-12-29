'use client';

import { CircleStop, Disc, Download, File, Play, Square, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { formatDuration } from '@/functions/sdrFormat';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import { tabId } from '@/ui/Tabs/Tabs';
import { useSdr } from '../SdrProvider/SdrProvider';
import { showOnce } from '../failureToast';
import { showStillSaving } from '../recordingToast';
import { useSdrFormat } from '../useSdrFormat';
import { useOpenIqFile } from '../SdrIqFile/useOpenIqFile';
import S from './RecordingsBody.module.scss';

function subline(rec, t, fmt) {
  // A file that could not be finished has no size or length worth showing.
  if (rec.status === 'failed') return `${rec.format} · ${t('recordings.notSaved')}`;
  const parts = [formatDuration(rec.durationSec), fmt.bytes(rec.bytes)];
  if (rec.status !== 'active') return `${rec.format} · ${parts.join(' · ')}`;
  let state = t('recordings.now');
  if (rec.saving) state = t('recordings.saving');
  else if (rec.paused) state = t('recordings.paused');
  return `${state} · ${rec.format} · ${parts.join(' · ')}`;
}

/**
 * Calls `onLost()` when the element behind `ref` leaves the DOM while it
 * holds focus. A layout clean-up: React runs it before it removes the
 * element, so the focus is still there to see (its own document's: the
 * body may be mirrored in the pop-out window).
 */
function useFocusLoss(ref, onLost) {
  const lost = useRef(onLost);
  useEffect(() => {
    lost.current = onLost;
  });
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (el && el.contains(el.ownerDocument.activeElement)) lost.current();
    };
  }, [ref]);
}

/**
 * A running capture's Stop: it gives way to Play/Download/Delete once the
 * file is finished. Stopped, its file still being finished, it stays (and
 * keeps focus), aria-disabled with the row's "Saving…" line as its reason.
 */
function StopButton({ onPress, onFocusLost, blockedBy, children }) {
  const ref = useRef(null);
  useFocusLoss(ref, onFocusLost);
  return (
    <Button
      ref={ref}
      variant="danger"
      icon={CircleStop}
      {...(blockedBy ? { 'aria-disabled': 'true', 'aria-describedby': blockedBy } : {})}
      onClick={onPress}
    >
      {children}
    </Button>
  );
}

function RecordingRow({ rec, index, service, t, attempt, play, openAsSource, stillSaving, onFocusLost }) {
  const fmt = useSdrFormat();
  const rowRef = useRef(null);
  const subId = useId();
  const active = rec.status === 'active';
  const saving = active && rec.saving === true;
  // Deleted (or dropped from the list) while focus was in the row.
  useFocusLoss(rowRef, () => onFocusLost({ id: null, index }));
  return (
    <li ref={rowRef} data-rec-row={rec.id} className={active ? `${S.row} ${S.active}` : S.row}>
      {active
        ? <Disc className={`${S.icon} ${S.iconLive}`} aria-hidden="true" />
        : <File className={S.icon} aria-hidden="true" />}
      <span className={S.text}>
        <span className={S.name}>{rec.fileName}</span>
        <span id={subId} className={active ? `${S.sub} ${S.subLive}` : S.sub}>
          {subline(rec, t, fmt)}
        </span>
      </span>
      {active ? (
        <StopButton
          onPress={saving
            ? stillSaving
            : () => attempt('stop', t('recordings.stopFailed'), () => service.stopRecording(rec.id))}
          blockedBy={saving ? subId : undefined}
          onFocusLost={() => onFocusLost({ id: rec.id, index })}
        >
          {t('recordings.stop')}
        </StopButton>
      ) : rec.status === 'failed' ? (
        // Nothing to play or download: Delete clears the row.
        <IconButton
          icon={Trash2}
          label={t('recordings.delete', { file: rec.fileName })}
          onClick={() => service.removeRecording(rec.id)}
        />
      ) : (
        <>
          {rec.kind === 'iq' ? (
            // A finished IQ capture reopens as the source: the
            // engine knows its rate and centre, so no dialog asks. The
            // button stays through the session change it starts.
            <IconButton
              icon={Play}
              label={t('recordings.openAsSource', { file: rec.fileName })}
              onClick={event => openAsSource(rec, event.currentTarget)}
            />
          ) : <IconButton
            icon={rec.playing ? Square : Play}
            label={rec.playing
              ? t('recordings.stopPlay', { file: rec.fileName })
              : t('recordings.play', { file: rec.fileName })}
            onClick={() => play(rec)}
          />}
          <IconButton
            icon={Download}
            label={t('recordings.download', { file: rec.fileName })}
            onClick={() => service.downloadRecording(rec.id)}
          />
          <IconButton
            icon={Trash2}
            label={t('recordings.delete', { file: rec.fileName })}
            onClick={() => service.removeRecording(rec.id)}
          />
        </>
      )}
    </li>
  );
}

/**
 * The Recordings tab: the running capture (danger row, Stop; "Saving…"
 * once stopped, until its file is finished) over the finished files (Play,
 * Download, Delete; Delete only for one that could not be finished). The list mirrors settings
 * and follows the fast progress channel between structural changes;
 * the row actions drive the recording engine live (Stop finalizes,
 * Play toggles audio/IQ playback, Download re-saves the bytes).
 *
 * A row action can remove the control that has focus: Delete takes its
 * row, and a finished capture swaps Stop for Play/Download/Delete. Focus
 * never falls to <body> then (WCAG 2.4.3): it goes to the same row's first
 * action (a stopped capture), else the row now in that place (the next
 * one), else the one before, else the Recordings tab (an empty list).
 */
export default function RecordingsBody() {
  const t = useTranslations('SdrOutput');
  const tr = useTranslations('SdrRecording');
  const { service, settings } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  // Structural changes (add, finish, remove) and progress ticks all
  // travel the recordings channel; settings only feeds the tab count.
  const [list, setList] = useState(settings.recordings);
  const listRef = useRef(null);
  const emptyRef = useRef(null);
  // Where focus was lost ({ id, index }), resolved after the commit below.
  const lostFocus = useRef(null);

  useEffect(() => {
    const onTick = next => setList(next);
    eventBus.on('sdrRecordings', onTick);
    return () => eventBus.off('sdrRecordings', onTick);
  }, []);

  useLayoutEffect(() => {
    const lost = lostFocus.current;
    if (!lost) return;
    lostFocus.current = null;
    const doc = (listRef.current ?? emptyRef.current)?.ownerDocument ?? document;
    // Only when it is really gone: a press elsewhere since has its focus.
    if (doc.activeElement && doc.activeElement !== doc.body) return;
    const rows = [...(listRef.current?.querySelectorAll('[data-rec-row]') ?? [])];
    const row = rows.find(r => r.dataset.recRow === lost.id) ?? rows[lost.index] ?? rows[lost.index - 1];
    const button = row?.querySelector('button');
    if (button) {
      button.focus();
      return;
    }
    // The tab lives in the page: not from the pop-out window's copy.
    if (doc === document) document.getElementById(tabId('sdr-output', 'recordings'))?.focus();
  });

  const onFocusLost = where => {
    lostFocus.current ??= where;
  };

  // Stop and Play reach the engine (a file to finish, a file to read): a
  // rejection is one polite toast, not an unhandled rejection
  // (failureToast.js; one per action while it repeats).
  const attempt = async (key, message, work) => {
    try {
      await work();
    } catch {
      showOnce(showToast, `recordings:${key}`, message);
    }
  };
  // "Open as source": the open-file flow, which says a refusal and
  // moves focus on success; its dialog is rendered here (a refusal of our
  // own row is shown in it).
  const openIq = useOpenIqFile();
  const openAsSource = (rec, fromEl) => {
    openIq.openRecording(rec.id, fromEl, { name: rec.fileName }).catch(() => {
      showOnce(showToast, `recordings:open:${rec.id}`, t('recordings.playFailed', { file: rec.fileName }));
    });
  };
  // Stop on a capture whose file is still being finished: a note, not a dead press.
  const stillSaving = () => showStillSaving(showToast, tr);
  // Play (audio rows; an IQ row opens as the source instead): a
  // rejection names the file (one toast per row while it repeats).
  const play = async rec => {
    try {
      await service.playRecording(rec.id);
    } catch {
      showOnce(showToast, `recordings:play:${rec.id}`, t('recordings.playFailed', { file: rec.fileName }));
    }
  };

  if (list.length === 0) {
    return <p ref={emptyRef} className={S.empty}>{t('recordings.empty')}</p>;
  }
  return (
    <>
      <ul ref={listRef} className={S.list}>
        {list.map((rec, index) => (
          <RecordingRow
            key={rec.id}
            rec={rec}
            index={index}
            service={service}
            t={t}
            attempt={attempt}
            play={play}
            openAsSource={openAsSource}
            stillSaving={stillSaving}
            onFocusLost={onFocusLost}
          />
        ))}
      </ul>
      {openIq.input}
      {openIq.dialog}
    </>
  );
}
