'use client';

import { FileDown, ImageDown, Play, CircleStop } from 'lucide-react';
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { formatFrequency, toDeviceBandName } from '@/const/bands';
import { saveSpectrumPng } from '@/functions/saveSpectrum';
import useSpectrumScan from '@/hooks/overlays/useSpectrumScan';
import Button from '@/ui/Button/Button';
import Disclosure from '@/ui/Disclosure/Disclosure';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import Switch from '@/ui/Switch/Switch';
import cx from '@/ui/cx';
import SpectrumPlot from './SpectrumPlot';
import S from './SpectrumTab.module.scss';

const AXIS_TICKS = 6;
const stopKeys = e => e.stopPropagation();

/**
 * Spectrum tab: the
 * sweep form, station labels with their legend, the bar plot with a
 * frequency axis, the sweep line with a progress bar, and "Stations in
 * range" — the same stations as keyboard-operable tune buttons. Logic in
 * useSpectrumScan (shared with the current UI); the footer actions portal
 * into the dialog's footer.
 */
export default function SpectrumTab({ connected, deviceStatus, firmwareType, profile, showToast, tuneToFreqHz, footerEl }) {
  const t = useTranslations('SpectrumScanner');
  const ts = useTranslations('Controller.overlays.scanner');
  const exportRef = useRef(null);
  const scan = useSpectrumScan({ connected, deviceStatus, firmwareType, profile, showToast, tuneToFreqHz });
  const {
    band, setBand, bandEntries, bandMode, startFreq, setStartFreq, endFreq, setEndFreq, normalizeFreq,
    selectedStep, setSelectedStep, stepOptions, selectedBw, setSelectedBw, bwOptions,
    selectedMode, setSelectedMode, modeOptions, totalPoints, scanning, scanData, sweepCount, scanStatus,
    currentScanIdx, startScan, stopScan, hasData, exportBase, exportCsv,
    showLabels, setShowLabels, grid, markers, legendKinds, clickable, tuneMarker, tuneIndex,
  } = scan;

  const ticks = grid
    ? Array.from({ length: AXIS_TICKS }, (_, i) => grid.startHz + ((grid.endHz - grid.startHz) * i) / (AXIS_TICKS - 1))
    : [];
  const unitOf = hz => (hz >= 1e6 ? 'MHz' : 'kHz');
  const tickText = (hz, last) => {
    const value = hz >= 1e6 ? (hz / 1e6).toFixed(3) : (hz / 1e3).toFixed(0);
    return last ? `${value} ${unitOf(hz)}` : value;
  };

  let overlay = null;
  if (!grid) overlay = <><strong>{ts('noBandTitle')}</strong><span>{ts('noBandBody')}</span></>;
  else if (!hasData && !scanning) overlay = <><strong>{ts('emptyTitle')}</strong><span>{ts('emptyBody', { count: totalPoints })}</span></>;

  const point = Math.max(0, currentScanIdx) + 1;
  const measuring = scanning && currentScanIdx >= 0 && scanData[currentScanIdx];
  const sweepLine = sweepCount > 0
    ? ts('sweepLine', { sweep: sweepCount, point, total: totalPoints })
      + (measuring ? ` · ${formatFrequency(scanData[currentScanIdx].frequency)}` : '')
    : '';

  const footer = (
    <>
      <Button variant="ghost" icon={ImageDown} disabled={!hasData} title={t('export.pngTitle')} onClick={() => saveSpectrumPng(exportRef.current, exportBase(), exportRef.current?.background)}>
        {t('export.pngLabel')}
      </Button>
      <Button variant="ghost" icon={FileDown} disabled={!hasData} title={t('export.csvTitle')} onClick={exportCsv}>
        {t('export.csvLabel')}
      </Button>
      <span className={S.spacer} />
      {scanning
        ? <Button variant="secondary" icon={CircleStop} onClick={stopScan}>{ts('stopScan')}</Button>
        : <Button variant="primary" icon={Play} disabled={!connected || !band || !selectedStep} onClick={startScan}>{ts('startScan')}</Button>}
    </>
  );

  return (
    <div className={S.tab}>
      <div className={S.form}>
        <Field label={t('fields.band')}>
          {p => (
            <Select {...p} value={band} onChange={e => setBand(e.target.value)} disabled={scanning}>
              <option value="">{t('fields.selectBand')}</option>
              {bandEntries.map(([key, range]) => (
                <option key={key} value={key}>{toDeviceBandName(key)} ({formatFrequency(range.min)} – {formatFrequency(range.max)})</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={ts('startMhz')}>
          {p => <Input {...p} type="number" inputMode="decimal" step="0.001" min="0" value={startFreq} placeholder={t('fields.startPlaceholder')} disabled={scanning} onChange={e => setStartFreq(e.target.value)} onBlur={normalizeFreq(setStartFreq)} onKeyDown={stopKeys} />}
        </Field>
        <Field label={ts('endMhz')}>
          {p => <Input {...p} type="number" inputMode="decimal" step="0.001" min="0" value={endFreq} placeholder={t('fields.endPlaceholder')} disabled={scanning} onChange={e => setEndFreq(e.target.value)} onBlur={normalizeFreq(setEndFreq)} onKeyDown={stopKeys} />}
        </Field>
        <Field label={t('fields.mode')}>
          {p => (
            <Select {...p} value={selectedMode} onChange={e => setSelectedMode(e.target.value)} disabled={scanning || !band}>
              {modeOptions.map(m => <option key={m} value={m}>{m}</option>)}
            </Select>
          )}
        </Field>
        <Field label={t('fields.step')}>
          {p => (
            <Select {...p} value={selectedStep} onChange={e => setSelectedStep(e.target.value)} disabled={scanning || !band}>
              <option value="">{t('fields.selectStep')}</option>
              {stepOptions.map(s => <option key={s.label} value={s.label}>{s.label}</option>)}
            </Select>
          )}
        </Field>
        <Field label={t('fields.bandwidth')}>
          {p => (
            <Select {...p} value={selectedBw} onChange={e => setSelectedBw(parseInt(e.target.value, 10))} disabled={scanning || !band || bandMode === 'FM'}>
              {bwOptions.map(bw => <option key={bw.idx} value={bw.idx}>{bw.label}</option>)}
            </Select>
          )}
        </Field>
      </div>

      <div className={S.labelsRow}>
        <Switch checked={showLabels} onChange={setShowLabels} label={t('markers.showLabels')} />
        {showLabels && legendKinds.length > 0 && (
          <ul className={S.legend} aria-label={ts('legend')}>
            {legendKinds.map(kind => (
              <li key={kind}><span className={cx(S.dot, S[kind])} aria-hidden="true" />{t(`markers.legend.${kind}`)}</li>
            ))}
          </ul>
        )}
        {clickable && <span className={S.hint}>{ts('tuneHint')}</span>}
      </div>

      <div className={S.chart}>
        <SpectrumPlot
          data={scanData}
          current={scanning ? currentScanIdx : -1}
          markers={showLabels ? markers : []}
          clickable={clickable}
          onTuneIndex={tuneIndex}
          onTuneMarker={tuneMarker}
          label={t('chart.ariaLabel')}
          overlay={overlay}
          exportRef={exportRef}
        />
        {ticks.length > 0 && (
          <div className={S.axis} aria-hidden="true">
            {ticks.map((hz, i) => <span key={i}>{tickText(hz, i === ticks.length - 1)}</span>)}
          </div>
        )}
      </div>

      <div className={S.progress}>
        {/* The visible line changes with every point; only the sweep's
            state changes (starting, sweep #n, stopped) are announced. */}
        <p className={S.line}>{sweepLine || scanStatus || (totalPoints > 0 ? ts('pointsLine', { count: totalPoints, mode: selectedMode || '—' }) : '')}</p>
        <p className={S.srOnly} role="status">{scanStatus}</p>
        {scanning && totalPoints > 0 && (
          <div className={S.bar} role="progressbar" aria-label={ts('progressLabel')} aria-valuemin={0} aria-valuemax={totalPoints} aria-valuenow={Math.max(0, currentScanIdx) + 1}>
            <span style={{ width: `${(100 * (Math.max(0, currentScanIdx) + 1)) / totalPoints}%` }} />
          </div>
        )}
      </div>

      {showLabels && grid !== null && (
        <Disclosure label={t('markers.stationsInRange', { count: markers.length })} className={S.stations}>
          {markers.length === 0 ? (
            <p className={S.empty}>{t('markers.listEmpty')}</p>
          ) : (
            <ul className={S.list}>
              {markers.map((m, i) => (
                <li key={`${m.kind}-${m.freqHz}-${i}`}>
                  <button
                    type="button"
                    className={S.station}
                    disabled={!clickable}
                    onClick={() => tuneMarker(m)}
                    aria-label={t('markers.tuneTo', { label: m.label, freq: formatFrequency(m.freqHz), mode: m.mode, source: t(`markers.legend.${m.kind}`) })}
                  >
                    <span className={cx(S.dot, S[m.kind])} aria-hidden="true" />
                    <span className={S.name}>{m.label}</span>
                    <span className={S.freq}>{formatFrequency(m.freqHz)}</span>
                    <span className={S.mode}>{m.mode}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Disclosure>
      )}
      {footerEl && createPortal(footer, footerEl)}
    </div>
  );
}
