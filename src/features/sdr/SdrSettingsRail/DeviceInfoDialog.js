'use client';

import { Download, Info, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { SDR_STATUS } from '@/sdr/SdrService';
import { RTLSDR_DRIVER_ID } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { useSdrFormat } from '../useSdrFormat';
import { fileFacts, isFileCaps } from '../sdrFile';
import S from './DeviceInfoDialog.module.scss';

const dash = '—';

const hex4 = id => (Number.isInteger(id) ? id : 0).toString(16).padStart(4, '0');

// The design's range edges: "24 MHz – 1.766 GHz" (MHz trimmed, GHz 3 decimals;
// de "1,766 GHz"). Every label here takes the page's formatter.
const rangeEdge = (hz, fmt) => (hz >= 1e9 ? `${fmt.number(hz / 1e9, 3)} GHz` : `${fmt.number(hz / 1e6, 0, 6)} MHz`);

const rateLabel = (rateHz, fmt) => `${fmt.number(rateHz / 1e6, 3)} MS/s`;

const pctLabel = (ratio, fmt) => (ratio >= 1 ? '100 %' : fmt.pct(ratio * 100, 1));

const msLabel = (ms, fmt) => `${fmt.number(ms, 1)} ms`;

const NO_RATES = Object.freeze([]);

// What the source reaches, as one span: the lowest and highest Hz of its
// ranges (display Hz, ascending), or null when it tunes nothing.
function spanOf(ranges) {
  if (!ranges?.length) return null;
  return { min: Math.min(...ranges.map(r => r.fromHz)), max: Math.max(...ranges.map(r => r.toHz)) };
}

// The R8xx tuners (R820T, R828D): their range on the tuner input and their
// gain table are facts of the chip, from its datasheets: 24 MHz up, whatever
// an HF path (the Blog V4's upconverter, direct sampling) adds below.
const R8XX = /^R82\d/;
const R8XX_FLOOR_HZ = 24_000_000;

const RESULT_TONE = {
  excellent: 'accent',
  good: 'info',
  marginal: 'support',
  not_recommended: 'danger',
};

/**
 * The device-info + USB test dialog:
 * the stick's USB/tuner identity, what it can do, and the six-rate
 * throughput sweep with per-rate verdicts, plus the EEPROM dump (read
 * only). The sweep
 * auto-runs on open (the stick streams nothing else for ~30 s) and fills
 * rows as rates finish; closing cancels it. Identity
 * snapshots at open so it stays readable if the stick drops mid-dialog.
 *
 * Its two stick-only buttons can lose their use under the user's focus:
 * the stick drops while the dialog is open, and "Run the test again"
 * runs the test it starts. Neither is natively disabled then (that would
 * drop the focus on <body>): the stick-less pair is aria-disabled with
 * the reason shown under the table, and the running one is busy
 * (Button `loading`) with the progress line as its reason.
 *
 * What it shows follows the source's capabilities (useSdrCapabilities):
 * the sweep and its table only with `tools.usbTest` (its
 * rates and seconds per rate from there), the EEPROM dump button only
 * with `tools.eeprom`; neither tool, no sweep runs and no reason line is
 * needed. The capability lines: the range (the tuner's own self-description
 * while the service has one, else the span of `ranges`), the HF path when
 * `hf` offers one, the Blog V4's bias-T and notch with `tcxo`, the gain
 * table for an R8xx `chip`. The crystal and the "no offset tuning" line are
 * the RTL2832U's and an R8xx's facts (`driverId` 'rtlsdr'); a second
 * driver's own lines come with its copy.
 */
export default function DeviceInfoDialog({ open, onClose }) {
  const t = useTranslations('SdrDeviceInfo');
  const tsrc = useTranslations('SdrSource');
  const fmt = useSdrFormat();
  const { status, deviceInfo, service, settings } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const caps = useSdrCapabilities();
  const usbTest = caps.tools.usbTest ?? null;
  const eeprom = Boolean(caps.tools.eeprom);
  const testRates = usbTest?.ratesHz ?? NO_RATES;
  // The identity and what it could do, as at open: a stick lost under the
  // open dialog takes deviceInfo with it, and the live descriptor falls back
  // to the static one (a classic stick from 0 Hz), which would rewrite a
  // V4's lines. The tools stay live: a lost stick runs none of them.
  const [info] = useState(deviceInfo);
  const [openCaps] = useState(caps);
  const rtl = openCaps.driverId === RTLSDR_DRIVER_ID;
  // A recording ("File info"): its facts and the band it covers, no
  // USB identity, no tools.
  const file = isFileCaps(openCaps) ? info?.file ?? null : null;
  const [results, setResults] = useState([]);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ranAt, setRanAt] = useState(null);
  const goneRef = useRef(false);
  const statusId = useId();
  const reasonId = useId();
  const testTitleId = useId();

  const runnable = status === SDR_STATUS.RUNNING && service.getRadio() != null;

  // Each sweep is this dialog's only while it is the latest one it started
  // and the dialog is still there. A sweep it gave up on keeps running in
  // the service until the stick ends its current rate, and that rate,
  // cut short, comes back as measured over no time: "Not recommended"
  // (seen on a real stick: StrictMode's replayed mount under `next dev` started
  // a second sweep and the first one's cut row and its end landed in it).
  // Nothing from a sweep that is not the latest touches the table, the
  // status line or the busy button.
  const runRef = useRef(0);

  const runSweep = useCallback(async () => {
    const run = ++runRef.current;
    const mine = () => !goneRef.current && runRef.current === run;
    setResults([]);
    setRanAt(null);
    setRunning(true);
    setFailed(false);
    try {
      const sweep = await service.runUsbTest({
        aborted: () => !mine(),
        onRate: result => {
          if (!mine()) return;
          setResults(prev => {
            const next = prev.filter(r => r.sampleRate !== result.sampleRate);
            return [...next, result].sort((a, b) => b.sampleRate - a.sampleRate);
          });
        },
      });
      if (!mine()) return;
      // Refused while "Measure tuner filter" owns the stick: say that, not
      // that the stick stopped responding.
      if (sweep === null) setFailed(service.exclusiveKind?.() ? 'busy' : 'failed');
      else if (sweep.length === testRates.length) setRanAt(new Date().toISOString().slice(11, 16));
    } finally {
      if (mine()) setRunning(false);
    }
  }, [service, testRates]);

  useEffect(() => {
    goneRef.current = false;
    // A source without the USB test has nothing to sweep.
    if (!usbTest) return () => { goneRef.current = true; };
    // Mount-only sweep kickoff (the SdrConnectCard paired-list precedent):
    // the dialog auto-runs the design's test on open.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    runSweep();
    return () => {
      goneRef.current = true;
      // The sweep it started is no longer the latest, even if this effect
      // runs again in the same dialog (StrictMode, a new runSweep).
      runRef.current += 1;
      service.cancelUsbTest();
    };
  }, [runSweep, service, usbTest]);

  if (!info) return null;

  if (file) {
    const band = openCaps.ranges[0] ?? null;
    return (
      <Dialog open={open} onClose={onClose} title={info.label} titleIcon={Info} size="lg" className={S.dialog}
        footer={<><span className={S.spacer} /><Button variant="primary" onClick={onClose}>{t('done')}</Button></>}
      >
        <ReadoutList className={S.details}>
          {fileFacts(file, { t: tsrc, fmt }).map(fact => <Readout key={fact.id} label={fact.label} value={fact.value} />)}
          <Readout label={t('file.centre')} value={`${fmt.freqMhzExact(file.centreHz)} MHz`} />
        </ReadoutList>
        <h3 className={S.sectionTitle}>{t('file.capsTitle')}</h3>
        <ul className={S.caps}>
          {band && <li className={S.cap}>{t('file.band', { from: fmt.freqMhz(band.fromHz), to: fmt.freqMhz(band.toHz) })}</li>}
          {file.centreApprox && <li className={S.cap}>{t('file.approx')}</li>}
        </ul>
      </Dialog>
    );
  }

  // The range: an RTL stick's R8xx tuner input (24 MHz – the source's top;
  // the HF line says what reaches below it), else what the source's ranges
  // span. No range for a source that tunes nothing (an RTL stick in basic
  // mode, its tuner unknown): no range and no HF line, as before. The RTL
  // lines below (the R8xx range and gain table, the V4's bias-T and notch)
  // are the RTL driver's copy: another driver with an R820T2 front end or a
  // TCXO (an Airspy R2) says what its own descriptor says, nothing more.
  const r8xx = rtl && R8XX.test(openCaps.chip ?? '');
  const span = r8xx ? { min: R8XX_FLOOR_HZ, max: openCaps.maxTuneHz } : spanOf(openCaps.tunable ? openCaps.ranges : null);
  const hfOffered = Boolean(openCaps.hf?.options?.some(option => option !== 'off' && option !== 'converter'));
  const lines = [];
  if (span) {
    lines.push(t('caps.range', { min: rangeEdge(span.min, fmt), max: rangeEdge(span.max, fmt) }));
    if (openCaps.hf?.upconverterHz) lines.push(t('caps.hfUpconverter'));
    else if (hfOffered) lines.push(t('caps.hfDirect'));
    else if (openCaps.hf?.unavailable) lines.push(tsrc(`hf.unavailable.${openCaps.hf.unavailable}`));
  }
  // The Blog boards' own (V4, V4L): the 4.5 V bias-T rides with the TCXO;
  // the notch filters are the V4's alone (with its upconverter).
  if (rtl && openCaps.tcxo) {
    if (openCaps.biasT) lines.push(t('caps.biasT'));
    if (openCaps.hf?.upconverterHz) lines.push(t('caps.notch'));
  }
  if (r8xx) lines.push(t('caps.gainSteps'));
  // The engine programs no offset on any tuner it supports (R8xx are
  // low-IF); when E4000/FC tuners land this line flips for them.
  if (rtl) lines.push(t('caps.noOffset'));

  const byRate = new Map(results.map(r => [r.sampleRate, r]));
  const done = results.length;
  const total = testRates.length;
  // Without a stick-only button there is nothing to give a reason for.
  const stickOnly = Boolean(usbTest) || eeprom;
  const eepromPrefix = rtl ? 'rtl-sdr' : openCaps.driverId;

  const saveEeprom = async () => {
    if (!runnable) return;
    try {
      const bytes = await service.readEepromDump();
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${eepromPrefix}-eeprom-${info.serialNumber ?? `${hex4(info.vendorId)}${hex4(info.productId)}`}.bin`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch {
      showToast(t('eeprom.failed'), 'warning');
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={info.label}
      titleIcon={Info}
      // Only while it is: a stick lost under the open dialog says so below.
      headerExtra={runnable ? <Badge tone="accent">{t('connected')}</Badge> : null}
      size="lg"
      className={S.dialog}
      footer={(
        <>
          {eeprom && (
            <Button
              variant="ghost"
              icon={Download}
              onClick={saveEeprom}
              {...(!runnable ? { 'aria-disabled': 'true', 'aria-describedby': reasonId } : {})}
            >
              {t('eeprom.save')}
            </Button>
          )}
          <span className={S.spacer} />
          {usbTest && (
            <Button
              variant="secondary"
              icon={RefreshCw}
              loading={running}
              onClick={() => { if (runnable) runSweep(); }}
              {...(!runnable ? { 'aria-disabled': 'true' } : {})}
              aria-describedby={running ? statusId : !runnable ? reasonId : undefined}
            >
              {t('test.runAgain')}
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>{t('done')}</Button>
        </>
      )}
    >
      <ReadoutList className={S.details}>
        <Readout label={t('manufacturer')} value={info.manufacturer || dash} />
        <Readout label={t('product')} value={info.label} />
        <Readout label={t('serial')} value={info.serialNumber || dash} />
        <Readout label={t('usbId')} value={`${hex4(info.vendorId)}:${hex4(info.productId)}`} />
        <Readout label={t('tuner')} value={info.tuner || dash} />
        {rtl && <Readout label={t('crystal')} value={t(openCaps.tcxo ? 'crystalTcxo' : 'crystalPlain')} />}
      </ReadoutList>
      <h3 className={S.sectionTitle}>{t('capsTitle')}</h3>
      <ul className={S.caps}>
        {lines.map(cap => <li key={cap} className={S.cap}>{cap}</li>)}
      </ul>
      {usbTest && (
        <>
          <hr className={S.divider} />
          <div className={S.testHead}>
            <h3 id={testTitleId} className={S.sectionTitle}>{t('test.title')}</h3>
            <p id={statusId} className={S.ran} role="status">
              {failed
                ? t(failed === 'busy' ? 'test.busy' : 'test.failed')
                : running
                  ? t('test.progress', {
                    rate: fmt.freqMhz(testRates[Math.min(done, total - 1)]),
                    done,
                    total,
                  })
                  : ranAt
                    ? t('test.ran', { time: ranAt, secs: usbTest.secondsPerRate })
                    : t('test.notRun', { secs: usbTest.secondsPerRate })}
            </p>
          </div>
          {/* Wider than a phone (min 560 px): it scrolls sideways in its own
              box, as a data table may (1.4.10), so the box is a named
              region a keyboard can reach and scroll (2.1.1). */}
          <div className={S.tableWrap} role="region" aria-labelledby={testTitleId} tabIndex={0}>
            <table className={S.table} aria-label={t('test.title')}>
              <thead>
                <tr>
                  <th scope="col">{t('test.rate')}</th>
                  <th scope="col">{t('test.received')}</th>
                  <th scope="col">{t('test.time')}</th>
                  <th scope="col">{t('test.result')}</th>
                </tr>
              </thead>
              <tbody>
                {testRates.map(rate => {
                  const result = byRate.get(rate);
                  const verdict = result?.recommendation;
                  return (
                    <tr key={rate}>
                      <th scope="row" className={S.rate}>{rateLabel(rate, fmt)}</th>
                      <td className={S.mono}>{result ? pctLabel(result.successRate, fmt) : dash}</td>
                      <td className={S.mono}>{result ? msLabel(result.avgTransferTimeMs, fmt) : dash}</td>
                      <td>
                        {result ? (
                          <Badge tone={RESULT_TONE[verdict] ?? 'neutral'}>
                            {t(`test.${verdict === 'not_recommended' ? 'notRecommended' : verdict}`)}
                            {rate === settings.sampleRate ? ` · ${t('test.selected')}` : ''}
                          </Badge>
                        ) : dash}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {!runnable && stickOnly && <p id={reasonId} className={S.reason}>{t('needsStick')}</p>}
    </Dialog>
  );
}
