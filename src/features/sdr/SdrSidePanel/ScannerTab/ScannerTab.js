'use client';

// App code (not a port).

import { Pause, Play, Square } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { MAX_SCAN_CHANNELS, buildChannels } from '@/sdr/scan/scanPlan';
import { SDR_STATUS } from '@/sdr/status';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import Button from '@/ui/Button/Button';
import useMediaQuery from '@/hooks/useMediaQuery';
import Segmented from '@/ui/Segmented/Segmented';
import { showOnce } from '../../failureToast';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { useSurfaceShown } from '../../surfaceShown';
import { useScanStatus } from '../../useScan';
import ActivityList from './ActivityList';
import HitsList from './HitsList';
import HoldingCard from './HoldingCard';
import LockoutList from './LockoutList';
import ScanForm, { COARSE_POINTER_QUERY, recordingScanBand } from './ScanForm';
import { useSdrFormat } from '../../useSdrFormat';
import S from './ScannerTab.module.scss';

// notAnswering: a hop the stick never answered holds the control lock, so
// every later retune would hang until it is plugged in again.
// outsideRecording, speed: a recording as the source: the
// range leaves the recording's band (named), or the playback is not at 1×.
const START_ERRORS = new Set(['notRunning', 'busy', 'empty', 'invalid', 'tooMany', 'recordingIq', 'noSquelch', 'stepTooFine', 'untunable', 'notAnswering', 'outsideRecording', 'speed']);

// Scan or Activity, kept across a remount (the panel collapsed and reopened).
const remembered = { view: 'scan' };

/** Tests only: back to the Scan view. */
export function resetScannerView() {
  remembered.view = 'scan';
}

/**
 * The message for a refused Start, with what it needs to say what to do.
 * `band`: the recording's scan band (recordingScanBand), which
 * `outsideRecording` names; without one that refusal is the plain "other".
 */
export function startErrorText(t, result, vfoId, fmt, band = null) {
  let reason = START_ERRORS.has(result?.reason) ? result.reason : 'other';
  if (reason === 'outsideRecording') {
    if (!band) reason = 'other';
    else return t('startError.outsideRecording', { from: fmt.freqMhz(band.fromHz), to: fmt.freqMhz(band.toHz) });
  }
  if (reason === 'stepTooFine') {
    return result.suggestRate
      ? t('startError.stepTooFine', { rate: fmt.rate(result.suggestRate) })
      : t('startError.stepTooFineWider');
  }
  if (reason === 'tooMany') return t('startError.tooMany', { count: result.count ?? 0, max: MAX_SCAN_CHANNELS });
  if (reason === 'untunable') return t('startError.untunable', { freq: fmt.freqMhz(result.freqHz ?? 0) });
  if (reason === 'noSquelch') return t('startError.noSquelch', { id: vfoId });
  return t(`startError.${reason}`);
}

/**
 * The side panel's Scanner tab: Scan or
 * Activity. Scan: the plan form, one main button that changes face (Start
 * scan ↔ Pause / Resume, the same element, so focus stays) and Stop while a
 * scan runs, the holding card, the hits and the lockouts. Without a
 * streaming stick Start stays focusable, aria-disabled, with "Connect the
 * stick first" shown. A refused Start is a polite toast naming what to do.
 *
 * The scan is read through useScanStatus (transitions) here and in the
 * form; only HoldingCard reads the ticking snapshot, and it and Activity
 * are mounted only while the panel shows (a hidden panel renders nothing
 * for a tick). The workspace
 * announces transitions and toasts stops the user did not ask for
 * (SdrWorkspace), so they are heard with this tab closed.
 *
 * Focus: Stop hands focus to the main button before it goes. A scan that
 * ends by itself (a tune by wheel, a schedule, a refused hop, a lost stick)
 * takes Stop, Skip and Lock out with it: focus on any of them moves to the
 * main button, never to <body>. The region remembers the element that last
 * had focus in it; one that left for nowhere while still on the page (a
 * press on empty space) is forgotten, so a later stop never pulls focus.
 */
export default function ScannerTab({ openEditor }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const { service, settings, status: sdrStatus, vfos, activeVfoId } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const scan = useScanStatus();
  // The holding card (useScan, up to 4 a second) and Activity (once a
  // second) read ticking stores: mounted only while the panel shows, so a
  // collapsed panel, a closed drawer or sheet renders nothing for a tick.
  // Shown again, they mount and read the latest (surfaceShown.js).
  const shown = useSurfaceShown();
  const coarse = useMediaQuery(COARSE_POINTER_QUERY);
  const ids = useId();
  const mainRef = useRef(null);
  const lastFocus = useRef(null);
  // Start waits up to ~4 s for its answer (a stopped scan's trip home, then
  // perhaps notAnswering): single flight, the button busy but focusable.
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  const [view, setViewState] = useState(remembered.view);
  const setView = value => {
    remembered.view = value;
    setViewState(value);
  };

  const running = scan.state !== 'idle';
  const canStart = sdrStatus === SDR_STATUS.RUNNING;
  const needsId = `${ids}-needs`;
  const blocked = !running && !canStart;

  // The focused control went away with the scan (Stop, Skip, Lock out).
  useLayoutEffect(() => {
    const element = lastFocus.current;
    if (!element || element.isConnected) return;
    lastFocus.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) mainRef.current?.focus();
  });
  const onRegionFocus = event => { lastFocus.current = event.target; };
  const onRegionBlur = event => {
    // Switching apps blurs with no relatedTarget too: keep the element, so a
    // scan that ends in the background still leaves focus on Start.
    if (!document.hasFocus()) return;
    if (event.relatedTarget === null && event.target.isConnected) lastFocus.current = null;
  };

  const onMain = () => {
    if (scan.state === 'sweeping' || scan.state === 'holding') {
      service?.pauseScan();
      return;
    }
    if (scan.state === 'paused') {
      service?.resumeScan();
      return;
    }
    if (blocked || !service || startingRef.current) return;
    const vfoId = activeVfoId;
    startingRef.current = true;
    setStarting(true);
    Promise.resolve()
      .then(() => service.startScan())
      .then(result => {
        if (result?.ok) return;
        showOnce(showToast, `scan:start:${result?.reason ?? 'other'}`, startErrorText(t, result, vfoId, fmt, recordingScanBand(service)));
      }, () => {
        showOnce(showToast, 'scan:start:other', t('startError.other'));
      })
      .finally(() => {
        startingRef.current = false;
        setStarting(false);
      });
  };
  const onStop = () => {
    // Stop goes away with the scan: focus first to the button that stays.
    mainRef.current?.focus();
    service?.stopScan();
  };

  // A hit as a new bookmark: its frequency, the channel's mode and width
  // (a bookmark scan's own; a range takes the scan VFO's mode), the usual
  // default name.
  const saveHit = hit => {
    const channel = buildChannels(settings.scanner, settings.bookmarks).channels.find(ch => ch.key === hit.key);
    const vfo = vfos.find(v => v.id === (scan.vfoId ?? activeVfoId)) ?? vfos[0];
    const mode = channel?.mode ?? vfo?.mode ?? null;
    openEditor({
      initial: {
        freqHz: hit.freqHz,
        mode,
        bandwidthHz: channel?.bandwidthHz ?? null,
        name: hit.label ?? `${fmt.freqMhz(hit.freqHz)}${mode ? ` ${VFO_MODE_LABELS[mode]}` : ''}`,
      },
    });
  };

  const mainLabel = scan.state === 'paused' ? t('resume') : running ? t('pause') : t('start');
  // Busy only while the answer is out and the scan has not started yet:
  // once it runs, the same button is Pause and works.
  const startBusy = starting && !running;
  const MainIcon = running && scan.state !== 'paused' ? Pause : Play;

  return (
    <div className={S.tab}>
      <Segmented
        size={coarse ? 'md' : 'sm'}
        label={t('view.label')}
        value={view}
        onChange={setView}
        className={S.view}
        options={[{ value: 'scan', label: t('view.scan') }, { value: 'activity', label: t('view.activity') }]}
      />
      {view === 'scan' ? (
        <>
          <ScanForm />
          <div className={S.region} onFocus={onRegionFocus} onBlur={onRegionBlur}>
          <div className={S.controls}>
            <Button
              ref={mainRef}
              variant="primary"
              icon={MainIcon}
              onClick={onMain}
              loading={startBusy}
              aria-disabled={blocked || startBusy ? 'true' : undefined}
              aria-describedby={blocked ? needsId : undefined}
              className={blocked ? S.blocked : undefined}
              data-scan-main=""
            >
              {mainLabel}
            </Button>
            {running && (
              <Button variant="secondary" icon={Square} onClick={onStop}>{t('stop')}</Button>
            )}
          </div>
          {blocked && <p id={needsId} className={S.hint}>{t('needsStick')}</p>}
          {/* Stop takes the scan VFO back where the scan found it; Pause keeps it where it is, a hold included. */}
          {running && (
            <p className={S.hint}>
              {t(scan.state === 'holding' ? 'holdHint' : 'stopHint', { id: scan.vfoId ?? activeVfoId })}
            </p>
          )}
          {shown && <HoldingCard />}
          </div>
          <HitsList onSave={saveHit} />
          <LockoutList onEmptied={() => mainRef.current?.focus()} />
        </>
      ) : (
        shown && <ActivityList />
      )}
    </div>
  );
}
