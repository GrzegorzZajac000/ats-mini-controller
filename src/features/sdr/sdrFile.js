'use client';

// App code (not a port). A recording as the source, as the SDR panels see it.
// The session is a file
// when the source's capabilities say `transport: 'file'` (the service's
// own rule: not `!tunable`, which a basic-mode RTL stick is too), and
// what the panels show of it comes from the identity's `file` record
// (`deviceInfo.file`: container, sample format, rate, centre, whether the
// centre was guessed, start, length, size). Nothing here reaches the file
// driver: the UI knows the file only through the service.

import { formatDuration } from '@/functions/sdrFormat';
import { useSdrCapabilities } from './useSdrCapabilities';

/** A file session: the source is a recording. */
export const isFileCaps = caps => caps?.transport === 'file';

/** Whether the open source is a recording (capabilities, a stable read). */
export function useFileSession() {
  return isFileCaps(useSdrCapabilities());
}

/** "2026-10-24 12:10:42 UTC" for an ISO time, or null when there is none. */
export function utcStamp(iso) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const text = new Date(ms).toISOString();
  return `${text.slice(0, 10)} ${text.slice(11, 19)} UTC`;
}

/** The recording's start in ms (its metadata), or null when it names none. */
export function fileStartMs(file) {
  const ms = typeof file?.startedAt === 'string' ? Date.parse(file.startedAt) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** A place in the file, "m:ss" ("1:05:09" past an hour). */
export function filePosition(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = String(s % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

/**
 * A time IN the recording (a frame's or a mark's `fileMs`) as the
 * waterfall shows it: its UTC clock time, "12:10:42", when the
 * recording names its start (`startMs`), else the place in the file,
 * "1:23" (`fileMs` is 0-based then). `place` is that place either way.
 */
export function fileClock(fileMs, startMs) {
  const place = filePosition((fileMs - (startMs ?? 0)) / 1000);
  const time = startMs === null || startMs === undefined ? null : new Date(fileMs).toISOString().slice(11, 19);
  return { time, place };
}

/**
 * The file's facts as label-value pairs (the Source panel's list and File
 * info): format, sample rate, length, start, size. `t` is the SdrSource
 * translator, `fmt` the page's formatters.
 */
export function fileFacts(file, { t, fmt }) {
  if (!file) return [];
  const container = ['wav', 'rf64', 'sigmf', 'raw'].includes(file.container) ? t(`file.container.${file.container}`) : String(file.container ?? '');
  const facts = [
    { id: 'format', label: t('file.format'), value: t('file.formatValue', { container, datatype: file.sampleFormat ?? '' }) },
    { id: 'rate', label: t('file.rate'), value: fmt.rate(file.sampleRate) },
  ];
  if (Number.isFinite(file.durationSec)) facts.push({ id: 'length', label: t('file.length'), value: formatDuration(file.durationSec) });
  facts.push({ id: 'start', label: t('file.start'), value: utcStamp(file.startedAt) ?? t('file.startUnknown') });
  if (Number.isFinite(file.sizeBytes)) facts.push({ id: 'size', label: t('file.size'), value: fmt.bytes(file.sizeBytes) });
  return facts;
}
