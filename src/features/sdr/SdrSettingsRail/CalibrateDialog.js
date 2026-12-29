'use client';

import { Check, Gauge, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import { binToFreq, freqToBin, measureCarrierPeak } from '@/sdr/spectrumView';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import Input from '@/ui/Input/Input';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSettingGuard } from '../settingFailure';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { useSdrFormat } from '../useSdrFormat';
import S from './CalibrateDialog.module.scss';

// The zoomed strip spans ±6 kHz around the reference (the ±5 kHz search
// window plus a margin, so the found peak never sits on the edge).
const STRIP_HALF_HZ = 6000;

const clampPpm = v => Math.max(-1000, Math.min(1000, Math.round(v * 10) / 10));

/**
 * ppm addend for a measured offset. SIGN (verified against the register
 * code, not a mock-up's worked example): a FAST crystal (+e) drives
 * the LO high, so a true carrier lands BELOW the reference in baseband
 * (offset −ref·e). setFrequencyCorrection programs the tuner xtal as
 * nominal×(1+ppm), which is exact for ppm = +e·1e6 — hence the minus.
 * The "+84 Hz → +0.5 ppm" pairing would diverge.
 */
export function ppmForOffset(offsetHz, refHz) {
  return (-offsetHz / refHz) * 1e6;
}

function paintStrip(canvas, frame, refHz, peakHz) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, canvas.clientWidth);
  const h = Math.max(1, canvas.clientHeight);
  const bw = Math.round(w * dpr);
  const bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const cs = getComputedStyle(canvas);
  const bg = cs.getPropertyValue('--sdr-screen-bg').trim() || '#000000';
  const trace = cs.getPropertyValue('--sdr-trace').trim() || '#b5ffb5';
  const accent = cs.getPropertyValue('--color-fg-accent').trim() || '#ffffff';
  const peak = cs.getPropertyValue('--sdr-trace-peak').trim() || '#ffffff';
  const loHz = refHz - STRIP_HALF_HZ;
  const xOf = hz => ((hz - loHz) / (2 * STRIP_HALF_HZ)) * w;
  const fromBin = Math.max(0, Math.floor(freqToBin(loHz, frame.fftSize, frame.sampleRate, frame.centerHz)));
  const toBin = Math.min(frame.db.length - 1, Math.ceil(freqToBin(refHz + STRIP_HALF_HZ, frame.fftSize, frame.sampleRate, frame.centerHz)));
  let min = Infinity;
  let max = -Infinity;
  for (let b = fromBin; b <= toBin; b++) {
    if (frame.db[b] < min) min = frame.db[b];
    if (frame.db[b] > max) max = frame.db[b];
  }
  const span = Math.max(1, max - min);
  const yOf = db => h - 6 - ((db - min) / span) * (h - 12);
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = trace;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let b = fromBin; b <= toBin; b++) {
    const x = xOf(binToFreq(b, frame.fftSize, frame.sampleRate, frame.centerHz));
    const y = yOf(frame.db[b]);
    if (b === fromBin) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.strokeStyle = accent;
  ctx.beginPath();
  ctx.moveTo(xOf(refHz), 0);
  ctx.lineTo(xOf(refHz), h);
  ctx.stroke();
  if (peakHz !== null) {
    ctx.strokeStyle = peak;
    ctx.beginPath();
    ctx.moveTo(xOf(peakHz), 0);
    ctx.lineTo(xOf(peakHz), h);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Frequency-correction calibration:
 * a trusted reference in MHz, a zoomed strip with
 * the expected/peak markers (aria-hidden; the dl carries the values),
 * PEAK/OFFSET/CORRECTION readouts, Measure (again) and Apply. Measures
 * from the live spectrum frames — no retune, no capture change. The
 * paging / DAB / GSM reference list arrives with a calibration engine (not
 * scheduled yet): until then the dialog shows no choice between the two,
 * only the known carrier; the list's choice (known carrier or
 * list) comes back under the step line with its own copy.
 */
export default function CalibrateDialog({ open, onClose }) {
  // Fresh measurement state on every open (a remount, not a reset effect).
  return <CalibrateDialogBody key={open ? 'open' : 'shut'} open={open} onClose={onClose} />;
}

function CalibrateDialogBody({ open, onClose }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrCalibrate');
  const { maxTuneHz } = useSdrCapabilities();
  const { service, settings } = useSdr();
  const guard = useSettingGuard();
  const inputId = useId();
  const canvasRef = useRef(null);
  const frameRef = useRef(null);
  const [text, setText] = useState('169.650');
  const [hasFrame, setHasFrame] = useState(false);
  const [result, setResult] = useState(null);
  const [status, setStatus] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    const onFrame = frame => {
      frameRef.current = frame;
      setHasFrame(true);
    };
    eventBus.on('sdrSpectrum', onFrame);
    return () => eventBus.off('sdrSpectrum', onFrame);
  }, [open ]);

  const refMhz = Number.parseFloat(String(text).replace(/\s/g, '').replace(',', '.'));
  const refHz = Number.isFinite(refMhz) ? Math.round(refMhz * 1e6) : NaN;
  // Up to the source's top (capabilities.maxTuneHz).
  const refOk = Number.isFinite(refHz) && refHz >= 10000 && refHz <= maxTuneHz;

  const measure = () => {
    const frame = frameRef.current;
    if (!frame || !refOk) return;
    const peakHz = measureCarrierPeak(frame.db, frame.fftSize, frame.sampleRate, frame.centerHz, refHz);
    if (peakHz === null) {
      setResult(null);
      setStatus('outside');
      return;
    }
    const offsetHz = Math.round(peakHz - refHz);
    setResult({ peakHz, offsetHz, newPpm: clampPpm(settings.ppm + ppmForOffset(offsetHz, refHz)), refHz, frame });
    setStatus(null);
    if (canvasRef.current) paintStrip(canvasRef.current, frame, refHz, peakHz);
  };

  const apply = () => {
    if (!result) return;
    // A stick that refuses it keeps the old correction, and says so.
    guard('correction', () => service.setPpm(result.newPpm));
  };

  const tagLeft = hz => {
    if (!result) return 50;
    return Math.min(96, Math.max(4, ((hz - (result.refHz - STRIP_HALF_HZ)) / (2 * STRIP_HALF_HZ)) * 100));
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={Gauge}
      size="md"
      footer={(
        <>
          <Button variant="ghost" icon={RefreshCw} onClick={measure} disabled={!hasFrame || !refOk}>
            {result ? t('measureAgain') : t('measure')}
          </Button>
          <span className={S.spacer} />
          <Button variant="secondary" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" icon={Check} onClick={apply} disabled={!result}>
            {result ? t('apply', { value: fmt.plus(result.newPpm) }) : t('applyNone')}
          </Button>
        </>
      )}
    >
      <p className={S.step}>{t('step1')}</p>
      <div className={S.refRow}>
        <label htmlFor={inputId} className={S.refLabel}>{t('reference')}</label>
        <Input
          id={inputId}
          value={text}
          onChange={event => setText(event.target.value)}
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          end={<span className={S.unit}>{t('unit')}</span>}
          className={S.refInput}
          aria-describedby={refOk ? undefined : `${inputId}-hint`}
        />
      </div>
      <p className={S.hint} id={refOk ? undefined : `${inputId}-hint`}>{t('hint')}</p>
      <p className={S.step}>{t('step2')}</p>
      <div className={S.strip} aria-hidden="true">
        <canvas ref={canvasRef} className={S.canvas} />
        {result && (
          <>
            <span className={S.tag} style={{ left: `${tagLeft(result.refHz)}%` }}>{t('expected')}</span>
            <span className={S.tag} style={{ left: `${tagLeft(result.peakHz)}%` }}>{t('peakTag')}</span>
          </>
        )}
      </div>
      <ReadoutList className={S.details}>
        {/* Drawn in the radio's digit groups; said in MHz with every Hz (a
            screen reader reads "169.650.140" as 169 million). */}
        <Readout
          label={t('peak')}
          value={result ? (
            <>
              <span aria-hidden="true">{`${formatFreqGrouped(result.peakHz)} MHz`}</span>
              <VisuallyHidden>{`${fmt.freqMhzExact(Math.round(result.peakHz))} MHz`}</VisuallyHidden>
            </>
          ) : '—'}
        />
        <Readout label={t('offset')} value={result ? `${fmt.plus(result.offsetHz, 0)} Hz` : '—'} />
        <Readout label={t('correction')} value={result ? `${fmt.plus(result.newPpm)} ppm` : '—'} />
      </ReadoutList>
      <p className={S.status} role="status">
        {status === 'outside' ? t('outside') : !hasFrame ? t('noFrame') : ''}
      </p>
    </Dialog>
  );
}
