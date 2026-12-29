'use client';

import { Pause, Play, Radar, RadioTower, CircleStop } from 'lucide-react';
import { useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { formatFrequency } from '@/const/bands';
import { SEEK_THRESHOLDS } from '@/const/signalThresholds';
import useScannerSources, { SCAN_SOURCES } from '@/hooks/overlays/useScannerSources';
import useScanner from '@/hooks/useScanner';
import { t as translate } from '@/i18n/t';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Field from '@/ui/Field/Field';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import Select from '@/ui/Select/Select';
import cx from '@/ui/cx';
import S from './StationsTab.module.scss';

export const DWELL_MS = 5000;
const QUEUE_ROWS = 4;

// The firmware's seek thresholds for the modes in a list (FM has its own
// row; AM covers LSB/USB), in the order they apply.
function thresholdRules(entries) {
  const families = new Set(entries.map(e => (e.mode === 'FM' ? 'FM' : 'AM')));
  if (!families.size) families.add('AM');
  return [...families].sort().map(family => ({ family, ...SEEK_THRESHOLDS[family] }));
}

/**
 * Stations tab: pick a
 * list (memory, EiBi, POTA, DX cluster, PSK Live), see what it holds, then
 * step through it. A station that passes the firmware's seek thresholds is
 * held for five seconds (Stay pauses there, Stop ends the scan); the find is
 * announced through a live region. Logic in useScanner / useScannerSources,
 * shared with the current UI.
 */
export default function StationsTab({ source, onSourceChange, connected, memorySlots, tuneToFreqHz, showToast, footerEl }) {
  const t = useTranslations('ScannerModal');
  const ts = useTranslations('Controller.overlays.scanner');
  const { entries, hint, counts } = useScannerSources({ active: true, source, connected, memorySlots });
  const scanner = useScanner({ tuneToFreqHz, showToast });
  const { scanning, phase, progress, current, live, found, dwellRemaining, foundCount, stop, start, stay, resume } = scanner;

  // Stop the scan if the device disconnects, and when the tab goes away.
  useEffect(() => {
    if (scanning && !connected) stop();
  }, [connected, scanning, stop]);
  useEffect(() => () => stop(), [stop]);

  const handleStart = useCallback(() => {
    if (entries.length === 0) {
      showToast(translate('scanner.noStations'), 'error', 6000);
      return;
    }
    start(entries, { dwellMs: DWELL_MS });
  }, [entries, start, showToast]);

  const holding = found && (phase === 'dwelling' || phase === 'paused');
  const rules = thresholdRules(entries);
  // One line per mode family; the hold time follows the last one.
  const ruleLines = rules.map(r => (rules.length > 1
    ? ts('ruleForMode', { mode: r.family, rssi: r.rssi, snr: r.snr })
    : ts('rule', { rssi: r.rssi, snr: r.snr })));
  ruleLines[ruleLines.length - 1] += ` · ${ts('holds', { seconds: DWELL_MS / 1000 })}`;

  // While scanning, the queue shows the station being checked and what follows.
  const from = scanning && progress ? progress.index - 1 : 0;
  const queue = entries.slice(from, from + QUEUE_ROWS);
  const rest = Math.max(0, entries.length - from - queue.length);

  const footer = (
    <>
      <p className={S.footerText}>
        {scanning && current ? ts('checking', { label: current.label, sublabel: current.sublabel }) : ts('footerIdle')}
      </p>
      {scanning
        ? <Button variant="secondary" icon={CircleStop} onClick={stop}>{ts('stopScan')}</Button>
        : <Button variant="primary" icon={Radar} disabled={!connected || entries.length === 0} onClick={handleStart}>{ts('startScan')}</Button>}
    </>
  );

  return (
    <div className={S.tab}>
      <p className={S.description}>{ts('stationsDescription')}</p>

      <div className={S.sourceRow}>
        <Field label={t('sourceLabel')} hint={connected && hint ? t(hint) : undefined} className={S.source}>
          {p => (
            <Select {...p} value={source} disabled={scanning} onChange={e => onSourceChange(e.target.value)}>
              {SCAN_SOURCES.map(key => <option key={key} value={key}>{t(`sources.${key}`, { count: counts[key] })}</option>)}
            </Select>
          )}
        </Field>
        <div className={S.rules}>
          <span className={S.rulesLabel}>{ts('stopsWhen')}</span>
          {ruleLines.map(line => <span key={line} className={S.rulesValue}>{line}</span>)}
        </div>
      </div>

      {/* Permanent live region: announces a find once the scan settles on it. */}
      <p className={S.srOnly} role="status">
        {holding ? ts('foundAnnounce', { label: found.label, freq: formatFrequency(found.freqHz) }) : ''}
      </p>

      {holding ? (
        <section className={S.found} aria-labelledby="scanner-found-title">
          <div className={S.foundHead}>
            <RadioTower className={S.foundIcon} aria-hidden="true" />
            <h3 id="scanner-found-title" className={S.foundName}>{found.label}</h3>
            <Badge tone="accent">{ts('foundBadge')}</Badge>
            <span className={S.foundFreq}>{ts('freqMode', { freq: formatFrequency(found.freqHz), mode: found.mode })}</span>
          </div>
          <p className={S.foundMeta}>{ts('foundMeta', { sublabel: found.sublabel, rssi: found.rssi, snr: found.snr })}</p>
          {phase === 'dwelling' ? (
            <div className={S.countdown}>
              <div className={S.bar} role="progressbar" aria-label={ts('holdLabel')} aria-valuemin={0} aria-valuemax={DWELL_MS / 1000} aria-valuenow={dwellRemaining}>
                <span style={{ width: `${(100 * (DWELL_MS / 1000 - dwellRemaining)) / (DWELL_MS / 1000)}%` }} />
              </div>
              <span className={S.countdownText}>{ts('nextIn', { seconds: dwellRemaining })}</span>
            </div>
          ) : (
            <p className={S.countdownText}>{ts('paused')}</p>
          )}
          <div className={S.foundActions}>
            {phase === 'dwelling'
              ? <Button icon={Pause} onClick={stay}>{ts('stay')}</Button>
              : <Button icon={Play} onClick={resume}>{ts('resume')}</Button>}
            <Button variant="ghost" icon={CircleStop} onClick={stop}>{ts('stop')}</Button>
          </div>
        </section>
      ) : (
        <section className={S.queue} aria-labelledby="scanner-queue-title">
          <div className={S.queueHead}>
            <h3 id="scanner-queue-title" className={S.queueTitle}>{ts('inThisList')}</h3>
            <span className={S.queueCount}>{ts('stationCount', { count: entries.length })}</span>
          </div>
          {queue.length === 0 ? (
            <p className={S.queueEmpty}>{ts('emptyList')}</p>
          ) : (
            <ol className={S.queueList} start={from + 1}>
              {queue.map((entry, i) => (
                <li key={`${entry.freqHz}-${entry.label}-${i}`} className={cx(S.queueRow, scanning && i === 0 && S.current)} aria-current={scanning && i === 0 ? 'step' : undefined}>
                  <span className={S.queueLabel}>{entry.label}</span>
                  <span className={S.queueFreq}>{formatFrequency(entry.freqHz)}</span>
                  <span className={S.queueMode}>{entry.mode}</span>
                </li>
              ))}
            </ol>
          )}
          {rest > 0 && <p className={S.queueMore}>{ts('more', { count: rest })}</p>}
        </section>
      )}

      <ReadoutList className={S.readouts}>
        <Readout label={ts('progress')} value={progress ? ts('progressValue', { index: progress.index, total: progress.total }) : '—'} />
        <Readout label={ts('now')} value={current ? formatFrequency(current.freqHz) : '—'} />
        <Readout label={ts('state')} value={ts(`states.${phase}`)} />
        <Readout label={ts('rssi')} value={live ? ts('rssiValue', { value: live.rssi }) : '—'} />
        <Readout label={ts('snr')} value={live ? ts('snrValue', { value: live.snr }) : '—'} />
        <Readout label={ts('found')} value={String(foundCount)} />
      </ReadoutList>
      {footerEl && createPortal(footer, footerEl)}
    </div>
  );
}
