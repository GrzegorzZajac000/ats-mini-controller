'use client';

// App code (not a port).
import { ChevronUp, Radio, TriangleAlert, Volume2, VolumeX, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { VFO_MODE_LABELS } from '@/sdr/tuning';
import Button from '@/ui/Button/Button';
import { Sheet } from '@/ui/Dialog/Dialog';
import IconButton from '@/ui/IconButton/IconButton';
import StatusChip from '@/ui/StatusChip/StatusChip';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { SurfaceShownProvider } from '../surfaceShown';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useSdrFormat } from '../useSdrFormat';
import { lossTime, lostBodyKey, noteText } from './DockLost';
import { useDockOverload } from './DockOverload';
import { useSdrCapabilities } from '../useSdrCapabilities';
import { toggleMasterMute } from '../masterVolumeMemory';
import S from './SdrDock.module.scss';

// Marks the history entry the sheet pushed, so Back (the Android back
// gesture) closes the sheet instead of leaving the page. Next.js keeps its
// own router fields in history.state: every write copies the current state
// (the viewStore rule). The URL is not touched: a content page's hash is a
// heading's anchor.
const MARK = 'sdrDockSheet';

/**
 * The sheet's open state, with one history entry while it is open: Back
 * closes it; the X, Escape or a loss go back over that entry (or simply
 * close when there is none, as after a reload).
 */
function useSheetHistory() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const onPop = () => {
      if (!window.history.state?.[MARK]) setOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open]);
  const show = useCallback(() => {
    if (!window.history.state?.[MARK]) window.history.pushState({ ...(window.history.state ?? {}), [MARK]: true }, '');
    setOpen(true);
  }, []);
  const hide = useCallback(() => {
    setOpen(false);
    if (window.history.state?.[MARK]) window.history.back();
  }, []);
  // Gone while open (a family switch, a Disconnect elsewhere): the entry
  // keeps no mark a later page would take for its own.
  useEffect(() => () => dropSheetMark(), []);
  return [open, show, hide];
}

/**
 * Take the sheet's mark off the current history entry, before a link in
 * the sheet ("Open the receiver") navigates away: a marked entry left
 * behind would make the next close on this page go Back over it.
 */
export function dropSheetMark() {
  const state = window.history.state;
  if (!state?.[MARK]) return;
  const { [MARK]: _mark, ...rest } = state;
  window.history.replaceState(rest, '');
}

/**
 * The lost bar grows to hold its whole sentence (WCAG 1.4.10): the
 * page's reservations for the bar (BottomBar spacer, toasts, the sharing
 * panel, scroll padding) read `--radio-dock-bar-height` on <html>, 64 px
 * when unset. While `active`, publish the bar's measured height there.
 */
function usePublishedBarHeight(ref, active) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return undefined;
    const root = document.documentElement;
    const publish = () => root.style.setProperty('--radio-dock-bar-height', `${Math.ceil(el.getBoundingClientRect().height)}px`);
    publish();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(publish) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--radio-dock-bar-height');
    };
  }, [ref, active]);
}

/**
 * Phones: a 64 px mini bar above the BottomBar (the ATS
 * bar's geometry) and the panel as a bottom sheet. The bar is one button
 * that opens the sheet, named by what it shows ("Open the receiver panel:
 * 145,500 MHz, NFM, VFO A"), and the master mute (48 px); the volume slider
 * lives in the sheet only. Lost: "Receiver disconnected" with the time,
 * Reconnect and Close (48 px), the alert once per loss.
 *
 * The sheet stays open while you tune in it (the stick retunes at
 * once, unlike the ATS radio); it closes on its X, Escape, Back, a loss and
 * any `radio:tuneStarted` (⌘K; the dock's own tunes emit none).
 */
export default function DockBar({ host, lost, lostState, onCloseLost, body, footer }) {
  const t = useTranslations('SdrDock');
  const fmt = useSdrFormat();
  const { activeVfo, settings, service } = useSdr();
  const [sheetOpen, showSheet, hideSheet] = useSheetHistory();
  // A file session: the chip says "File", and a loss is a
  // file that can no longer be read (no Reconnect: canReconnect is false).
  const file = useSdrCapabilities().transport === 'file';
  // A loss closes the sheet (the bar says what happened); it never opens
  // again by itself when the stick is back.
  useEffect(() => {
    if (lost && sheetOpen) hideSheet();
  }, [lost, sheetOpen, hideSheet]);
  // A tune that starts anywhere (⌘K) closes it: the dock's own field,
  // steps and selects emit no radio:tuneStarted.
  useEffect(() => {
    if (!sheetOpen) return undefined;
    eventBus.on('radio:tuneStarted', hideSheet);
    return () => eventBus.off('radio:tuneStarted', hideSheet);
  }, [sheetOpen, hideSheet]);

  const freq = fmt.freqMhz(activeVfo.freqHz, 3);
  const mode = VFO_MODE_LABELS[activeVfo.mode] ?? activeVfo.mode;
  const muted = settings.volume === 0;
  const loss = lostState.loss;
  // The overload: a warning mark in the bar, and said in its name.
  const overloaded = useDockOverload(!lost);
  const openName = t('bar.open', { freq, mode, id: activeVfo.id });
  const barRef = useRef(null);
  usePublishedBarHeight(barRef, lost);

  return (
    <>
      <section
        ref={barRef}
        id={host.id}
        tabIndex={-1}
        aria-label={t('title')}
        className={cx(S.bar, lost && S.barLost)}
        data-testid="sdr-dock"
        data-sdr-dock-shape="bar"
      >
        {lost ? (
          <>
            <div className={S.barStatus}>
              <span className={cx(S.dot, S.dotLost)} aria-hidden="true" />
              <span className={S.barText}>
                <span role="alert" key={loss?.at ?? ''} className={S.barAlert}>
                  <span className={S.barTitle}>{t(file ? 'lost.fileTitle' : 'lost.title')}</span>
                  <VisuallyHidden>. </VisuallyHidden>
                  <span className={S.barMeta}>{t(lostBodyKey(file, loss), { time: lossTime(loss) })}</span>
                </span>
              </span>
            </div>
            {lostState.canReconnect && (
              <Button variant="primary" loading={lostState.busy} className={S.barButton} onClick={lostState.reconnect} data-sdr-dock-reconnect="">
                {t('lost.reconnect')}
              </Button>
            )}
            <IconButton icon={X} label={t('lost.close')} size="lg" onClick={onCloseLost} data-sdr-dock-close="" />
            <VisuallyHidden role="status">{noteText(t, lostState)}</VisuallyHidden>
          </>
        ) : (
          <>
            <button
              type="button"
              className={S.barOpen}
              aria-haspopup="dialog"
              aria-expanded={sheetOpen}
              data-sdr-dock-bar-open=""
              onClick={showSheet}
            >
              {/* Named by a read twin of the shown lines (label in name, SC 2.5.3). */}
              <VisuallyHidden>{overloaded ? `${openName}, ${t('overload.state')}` : openName}</VisuallyHidden>
              <span className={S.dot} aria-hidden="true" />
              <span className={S.barText} aria-hidden="true">
                <span className={S.barFrequency}>
                  <span className={S.barValue}>{freq}</span>
                  <span className={S.barUnit}> MHz</span>
                </span>
                <span className={S.barMeta}>{`${mode} · VFO ${activeVfo.id}`}</span>
              </span>
              {overloaded && <TriangleAlert className={S.overloadMark} aria-hidden="true" data-sdr-dock-overload-mark="" />}
              <ChevronUp className={S.barChevron} aria-hidden="true" />
            </button>
            <span className={S.barRule} aria-hidden="true" />
            <IconButton
              icon={muted ? VolumeX : Volume2}
              label={t('mute')}
              size="lg"
              pressed={muted}
              onClick={() => toggleMasterMute(service, settings.volume)}
            />
          </>
        )}
      </section>
      <Sheet
        open={sheetOpen && !lost}
        onClose={hideSheet}
        title={t('title')}
        titleIcon={Radio}
        headerExtra={<StatusChip state="connected" className={S.chip}>{t(file ? 'file' : 'usb')}</StatusChip>}
        bodyClassName={S.sheetBody}
        footer={footer}
      >
        <SurfaceShownProvider value={sheetOpen && !lost}>
          {sheetOpen && !lost && body}
        </SurfaceShownProvider>
      </Sheet>
    </>
  );
}
