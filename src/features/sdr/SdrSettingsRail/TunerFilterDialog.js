// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
'use client';

import { SlidersHorizontal } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { SDR_STATUS } from '@/sdr/SdrService';
import { formatDuration } from '@/functions/sdrFormat';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrFormat } from '../useSdrFormat';
import S from './TunerFilterDialog.module.scss';

// The run's failure codes (SdrService.runTunerFilterMeasurement) → copy.
const ERROR_KEYS = {
  'no-radio': 'noRadio',
  'unsupported-tuner': 'unsupportedTuner',
  'direct-sampling': 'directSampling',
  'bias-t': 'biasT',
  busy: 'busy',
  schedule: 'schedule',
  level: 'level',
  interference: 'interference',
  'not-measurable': 'notMeasurable',
  inconsistent: 'inconsistent',
  alias: 'alias',
  unstable: 'unstable',
  usb: 'usb',
  restore: 'restore',
  internal: 'internal',
};

/**
 * "Measure tuner filter" (the pattern of DeviceInfoDialog's USB
 * test): what the run does and how to prepare the antenna, Start, a
 * progress bar with the ETA, Cancel (closing the dialog cancels too), the
 * result with its table, "Measure again" and "Forget measurement". Start,
 * Measure again and Forget wait while a run is on. A polite live region
 * says each phase and the result, never the percentages; the result
 * heading takes focus when the run ends; the dialog gives focus back to
 * its trigger on close.
 */
export default function TunerFilterDialog({ open, onClose }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTunerFilter');
  const format = useFormatter();
  const { status, deviceInfo, service, settings } = useSdr();
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const resultRef = useRef(null);
  const resultId = useId();
  const goneRef = useRef(false);
  const focusResult = useRef(false);

  const summary = settings.tunerFilter ?? null;
  const measured = Boolean(summary?.measured);
  const exclusive = settings.exclusive != null;
  const connected = status === SDR_STATUS.RUNNING && service?.getRadio() != null;
  const busy = running || exclusive;
  // Start never takes focus away from itself: running, it is `loading`
  // (focusable, aria-busy); without a stick (or while another run owns
  // it) it is aria-disabled, with the reason shown.
  const startBlocked = !running && (exclusive || !connected);
  const startReasonId = useId();
  // While a run owns the stick (this dialog's, or one still restoring after
  // the dialog was closed and opened again), Forget and Start wait; the
  // note says so instead of a bare disabled button.
  const busyNoteId = useId();

  useEffect(() => {
    goneRef.current = false;
    return () => {
      // Closing (or leaving) the dialog cancels a run it started.
      goneRef.current = true;
      service?.cancelTunerFilterMeasurement();
    };
  }, [service]);

  useEffect(() => {
    if (focusResult.current && outcome) {
      focusResult.current = false;
      resultRef.current?.focus();
    }
  }, [outcome]);

  const start = useCallback(async () => {
    if (!service) return;
    setOutcome(null);
    setProgress(null);
    setRunning(true);
    try {
      const result = await service.runTunerFilterMeasurement({
        aborted: () => goneRef.current,
        onProgress: next => {
          if (!goneRef.current) setProgress(next);
        },
      });
      if (goneRef.current) return;
      focusResult.current = true;
      setOutcome(result ?? { status: 'failed', code: 'internal' });
    } finally {
      if (!goneRef.current) setRunning(false);
    }
  }, [service]);

  const close = () => {
    if (running) service?.cancelTunerFilterMeasurement();
    onClose();
  };

  const forget = () => {
    if (service?.forgetTunerFilterMeasurement()) setOutcome(null);
  };

  const percent = Math.round(Math.max(0, Math.min(1, progress?.fraction ?? 0)) * 100);
  const progressText = progress && Number.isFinite(progress.etaMs)
    ? t('progress', { percent, eta: formatDuration(Math.round(progress.etaMs / 1000)) })
    : t('progressNoEta', { percent });
  const phaseText = progress?.phase ? t(`phase.${progress.phase}`) : null;

  let resultText = null;
  if (outcome?.status === 'cancelled') resultText = t('cancelled');
  else if (outcome?.status === 'failed') resultText = t(`error.${ERROR_KEYS[outcome.code] ?? 'internal'}`);

  const configs = measured ? (service?.getTunerFilterConfigs() ?? []) : [];
  const doneText = measured && summary.count > 0
    ? t('done', {
      count: summary.count,
      narrowest: fmt.compactHz(summary.narrowestHz),
      widest: fmt.compactHz(summary.widestHz),
    })
    : null;
  const date = measured && summary.measuredAt && Number.isFinite(Date.parse(summary.measuredAt))
    ? format.dateTime(new Date(summary.measuredAt), { dateStyle: 'medium', timeStyle: 'short' })
    : null;
  // What the live region says: the phase while running, then the result.
  const announcement = running
    ? phaseText
    : outcome?.status === 'done' ? doneText : resultText;

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('title')}
      titleIcon={SlidersHorizontal}
      size="md"
      className={S.dialog}
      footer={(
        <>
          {measured && (
            <Button
              variant="ghost"
              onClick={() => { if (!busy) forget(); }}
              aria-disabled={busy || undefined}
              aria-describedby={busy ? busyNoteId : undefined}
            >
              {t('forget')}
            </Button>
          )}
          <span className={S.spacer} />
          {running && (
            <Button variant="secondary" onClick={() => service?.cancelTunerFilterMeasurement()}>
              {t('cancel')}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={() => { if (!startBlocked) start(); }}
            loading={running}
            aria-disabled={startBlocked || running || undefined}
            aria-describedby={startBlocked ? (connected ? busyNoteId : startReasonId) : undefined}
          >
            {measured ? t('again') : t('start')}
          </Button>
        </>
      )}
    >
      <p className={S.text}>{t('intro')}</p>
      <p className={S.note}>{deviceInfo?.biasTForced ? t('antennaForced') : t('antenna')}</p>
      {startBlocked && !connected && <p id={startReasonId} className={S.note}>{t('error.noRadio')}</p>}
      {busy && connected && <p id={busyNoteId} className={S.note}>{t('busyNote')}</p>}

      {running && (
        <div className={S.progress}>
          <p className={S.phase} aria-hidden="true">{phaseText}</p>
          <div
            className={S.bar}
            role="progressbar"
            aria-label={t('progressLabel')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={progressText}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
          <p className={S.eta} aria-hidden="true">{progressText}</p>
        </div>
      )}

      <VisuallyHidden as="p" role="status" aria-live="polite">{announcement ?? ''}</VisuallyHidden>

      {!running && (outcome || measured) && (
        <section className={S.result} aria-labelledby={resultId}>
          <h3 id={resultId} ref={resultRef} tabIndex={-1} className={S.resultTitle}>
            {t('resultTitle')}
          </h3>
          {resultText && <p className={outcome?.status === 'failed' ? S.error : S.text}>{resultText}</p>}
          {doneText && <p className={S.text}>{doneText}</p>}
          {date && <p className={S.note}>{t('measuredOn', { date })}</p>}
          {configs.length > 0 && (
            <div className={S.tableWrap}>
              <table className={S.table}>
                <caption className={S.caption}>{t('table.caption')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('table.width')}</th>
                    <th scope="col">{t('table.from')}</th>
                    <th scope="col">{t('table.to')}</th>
                  </tr>
                </thead>
                <tbody>
                  {configs.map(c => (
                    <tr key={`${c.lowHz}-${c.highHz}`}>
                      <th scope="row" className={S.mono}>{fmt.compactHz(c.widthHz)}</th>
                      <td className={S.mono}>{fmt.compactHz(c.lowHz)}</td>
                      <td className={S.mono}>{fmt.compactHz(c.highHz)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </Dialog>
  );
}
