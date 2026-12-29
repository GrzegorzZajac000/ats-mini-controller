'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import { MAX_VFOS } from '@/sdr/SdrService';
import { VFO_MODE_LABELS, vfoColourToken } from '@/sdr/tuning';
import { peaksFromFrame, placeNewVfo } from '@/sdr/vfoPlacement';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import InfoTip from '@/ui/InfoTip/InfoTip';
import Tabs, { TabPanel, tabId } from '@/ui/Tabs/Tabs';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr, useSdrLevels } from '../SdrProvider/SdrProvider';
import { useScanStatus } from '../useScan';
import RecaptureDialog from './RecaptureDialog';
import VfoBar from './VfoBar';
import { useSdrFormat } from '../useSdrFormat';
import { useFileSession } from '../sdrFile';
import S from './SdrTuning.module.scss';

/**
 * The badge word for a tab (Out of view, Stereo, Decoding, Scanning), or null:
 * nothing worth a word. No "RX": an RTL-SDR only receives, so it would say
 * nothing, and the meter's word already says open or closed. The scanner's VFO says
 * Scanning first, or Scan paused while the scan is paused:
 * the scanner owns the VFO, and a hopping sweep moves the
 * capture away, which would read "Out of view" otherwise. Then out of view
 * (location), muted, silent (another VFO is solo), solo, decoding,
 * stereo (a locked WFM pilot).
 */
function badgeFor(vfo, { scan, outOfView, stereo, decoding, otherSolo }) {
  if (scan === 'paused') return { key: 'scanPaused', tone: 'neutral' };
  if (scan) return { key: 'scanning', tone: 'support' };
  if (outOfView) return { key: 'outOfView', tone: 'neutral' };
  if (vfo.muted) return { key: 'muted', tone: 'neutral' };
  if (otherSolo && !vfo.solo) return { key: 'silent', tone: 'neutral' };
  if (vfo.solo) return { key: 'solo', tone: 'accent' };
  if (decoding) return { key: 'decoding', tone: 'support' };
  if (vfo.mode === 'wfm' && stereo) return { key: 'stereo', tone: 'accent' };
  return null;
}

/**
 * Remove a VFO the way every surface does (Remove after the VFO tabs,
 * Delete on a tab): a toast with Undo, or the reason when it is the last
 * one. After a removal (or its Undo) focus goes to the active tab once the
 * new list has rendered, never to the body (WCAG 2.4.3); with no tab (the
 * tuning card not rendered) to the frequency field. The
 * toast closes after its action runs and takes the focused Undo button with
 * it, hence the deferral; it also covers a refused Undo, where the list does
 * not change. One pending move at a time, dropped on unmount: a late one
 * would pull focus out of whatever the page shows by then.
 */
export function useVfoRemoval() {
  const t = useTranslations('SdrTune');
  const { service } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const focusTimer = useRef(0);
  useEffect(() => () => clearTimeout(focusTimer.current), []);
  const focusActiveTab = () => {
    clearTimeout(focusTimer.current);
    focusTimer.current = setTimeout(() => {
      const tab = document.getElementById(tabId('sdr-vfo', service.getActiveVfo().id));
      (tab ?? document.querySelector('[data-sdr-freq]'))?.focus();
    }, 0);
  };

  const undoRemoval = removed => {
    if (service.reinsertVfo(removed) === null) {
      const id = removed.vfo.id;
      const key = service.vfos.some(v => v.id === id) ? 'taken' : service.vfos.length >= MAX_VFOS ? 'cap' : 'other';
      showToast(t(`vfo.undoFailed.${key}`, { id, max: MAX_VFOS }), 'info', 6000, null, { live: 'polite' });
    }
    focusActiveTab();
  };

  return vfoId => {
    const removed = service.removeVfo(vfoId);
    if (!removed) {
      showToast(t('vfo.removeLast'), 'info');
      return;
    }
    showToast(t('vfo.removed', { id: vfoId }), 'info', 8000, {
      label: t('vfo.undo'),
      onClick: () => undoRemoval(removed),
    });
    focusActiveTab();
  };
}

// A spectrum frame older than this is not "in view" any more (a stop, a
// loss): the Signals grid's rule (useSignalsInView STALE_MS).
const FRAME_STALE_MS = 3000;

/**
 * Add VFO and Remove VFO {active}, side by side after the tablist, in
 * one box so they wrap as a pair. Add at the cap stays focusable (the press
 * that reaches the cap leaves focus on it; a native disabled would drop it
 * on <body>): aria-disabled, the hint after the row says why, a press adds
 * nothing. Its tip names the other way to add one (Shift+click on the
 * spectrum) and describes it. Remove on the last VFO is the same:
 * aria-disabled, the reason its description, a press says it
 * (useVfoRemoval). Memoised on its props: a level tick that renders the
 * tabs renders none of this.
 */
const VfoRowButtons = memo(function VfoRowButtons({ activeId, canRemove, maxed, onAdd, onRemove }) {
  const t = useTranslations('SdrTune');
  return (
    <div className={S.vfoButtons} data-sdr-vfo-buttons="">
      <InfoTip variant="label" label={t('vfo.addHint')} id="sdr-vfo-add-tip">
        <Button
          icon={Plus}
          variant="ghost"
          size="sm"
          className={S.vfoButton}
          aria-describedby={maxed ? 'sdr-vfo-add-why' : 'sdr-vfo-add-tip'}
          {...(maxed ? { 'aria-disabled': 'true' } : {})}
          onClick={onAdd}
        >
          <span className={S.vfoButtonWords}>{t('vfo.add')}</span>
        </Button>
      </InfoTip>
      <Button
        icon={Trash2}
        variant="ghost"
        size="sm"
        className={S.vfoButton}
        aria-disabled={canRemove ? undefined : 'true'}
        aria-describedby={canRemove ? undefined : 'sdr-vfo-remove-why'}
        onClick={onRemove}
      >
        <span className={S.vfoButtonWords}>{t('vfo.removeButton', { id: activeId })}</span>
      </Button>
      {!canRemove && <VisuallyHidden id="sdr-vfo-remove-why">{t('vfo.removeLast')}</VisuallyHidden>}
    </div>
  );
});

/**
 * The Tuning section: the VFO tab row and the active VFO's
 * bar. The tab slot shows the mode on the ACTIVE tab (its matching bookmark
 * hangs under the frequency below) and the bookmark name — else the mode —
 * on inactive tabs (NFM active + matched, APRS
 * inactive + matched, "USB · FT8" inactive + decoding).
 *
 * The tab row is the one place VFOs come and go, in every state
 * and at every width: the tablist, then "Add VFO" and "Remove VFO {active}"
 * side by side after it (never inside it: a tablist holds tabs only). The
 * tablist wraps onto more lines, never scrolls sideways (the phone's
 * sideways row is gone); the two buttons keep their words while the row has
 * room and go icon-only below it (a container query; the names stay). Add
 * places the new VFO (placeNewVfo: the strongest free signal in view,
 * else the middle of the view, else next to the active VFO), copies the
 * active VFO's demodulator, keeps focus (repeated adds) and says once where
 * the VFO went. The "Shift+click adds a VFO" hint is Add's tip.
 *
 * `layout` 'split' is the phone's VFO section: the same tab row, also
 * with one VFO; the bar shows its tuning row only: the column puts the mode
 * row, the actions and the volume under the spectrum.
 *
 * `layout` 'dock' is the content pages' receiver panel (400 px):
 * the split tab row and tuning row, then the mode row and the VFO's
 * actions in the same card, without the Preset menu and the recording
 * settings (setup lives on the receiver page).
 */
export default function SdrTuning({ layout = 'card' }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const { activeVfo, service, settings, vfos } = useSdr();
  const { levels } = useSdrLevels();
  const maxed = vfos.length >= MAX_VFOS;
  const decoding = null;
  // The dock stacks like the phone: the same tab row and section.
  const split = layout === 'split' || layout === 'dock';
  const { toast: { showToast } } = useDeviceControlContext();
  const removeVfo = useVfoRemoval();
  // Delete, or Backspace (the Mac "delete" key), on a focused tab. Not on a
  // held key (one press removes one VFO) and not with a modifier.
  const onTabRowKeyDown = event => {
    const { key, repeat, ctrlKey, metaKey, altKey, shiftKey } = event;
    if (key !== 'Delete' && key !== 'Backspace') return;
    if (repeat || ctrlKey || metaKey || altKey || shiftKey) return;
    if (event.target.getAttribute('role') !== 'tab') return;
    event.preventDefault();
    removeVfo(event.target.id.slice(tabId('sdr-vfo', '').length));
  };
  const anySolo = vfos.some(v => v.solo);
  // The scan VFO while a scan runs (a pause included: the VFO is still the
  // scanner's, and Resume moves it again). useScanStatus changes only on a
  // transition, so the progress ticks (several a second) render nothing here.
  const scan = useScanStatus();
  const scanVfoId = scan.state !== 'idle' && vfos.some(v => v.id === scan.vfoId) ? scan.vfoId : null;
  const scanPaused = scanVfoId !== null && scan.state === 'paused';
  // At the cap the hint says why Add VFO adds no more (its visible reason);
  // then the scan: who moves the VFO, and that Pause keeps a station (Stop
  // puts the VFO back where the scan found it), or that a paused scan
  // leaves it until Resume; then the WFM and multi-VFO hints. One plain VFO
  // has none: "Shift+click adds a VFO" is Add's tip.
  const hint = maxed
    ? t('vfo.maxReached', { max: MAX_VFOS })
    : scanVfoId
      ? t(scanPaused ? 'vfo.hintScanPaused' : 'vfo.hintScan', { id: scanVfoId })
      : activeVfo.mode === 'wfm' && vfos.length === 1
        ? t('vfo.hintWfm')
        : vfos.length >= 2 ? t('vfo.hintMulti', { count: vfos.length }) : null;

  // The latest display frame, for Add's "strongest signal in view": kept in
  // a ref (30 frames a second must not render the card), read on a press.
  const lastFrame = useRef(null);
  useEffect(() => {
    const onFrame = frame => {
      if (frame && !frame.hopping) lastFrame.current = { frame, at: Date.now() };
    };
    eventBus.on('sdrSpectrum', onFrame);
    return () => eventBus.off('sdrSpectrum', onFrame);
  }, []);

  // "VFO B added at 145.625 MHz: the strongest signal in view": one polite
  // announcement per add (4.1.3), from the `sdrVfoAdded` news; the same text
  // twice in a row alternates an invisible character, or it would be silent.
  const [added, setAdded] = useState('');
  useEffect(() => {
    const onAdded = ({ vfoId, freqHz, reason, fromId }) => {
      const text = t(`vfo.added.${reason}`, { id: vfoId, freq: fmt.freqMhz(freqHz), from: fromId ?? '' });
      setAdded(prev => (prev === text ? `${text}\u200b` : text));
    };
    eventBus.on('sdrVfoAdded', onAdded);
    return () => eventBus.off('sdrVfoAdded', onAdded);
  }, [t, fmt]);

  const addVfo = () => {
    if (maxed) return;
    const active = service.getActiveVfo();
    const seen = lastFrame.current;
    const frame = seen && Date.now() - seen.at <= FRAME_STALE_MS ? seen.frame : null;
    const view = { centerHz: service.view.centerHz, widthHz: service.view.widthHz };
    const capture = { centerHz: service.displayCentreHz(), widthHz: service.captureWidthHz() };
    const { freqHz, reason } = placeNewVfo({
      vfos: service.vfos,
      active,
      peaks: peaksFromFrame(frame, view, active.mode),
      view,
      capture,
    });
    const id = service.addVfo(freqHz, active.mode, {
      copyFrom: active.id,
      bandwidth: active.bandwidth,
      stepHz: active.stepHz,
    });
    if (id == null) return;
    eventBus.emit('sdrVfoAdded', { vfoId: id, freqHz, reason, fromId: active.id });
  };

  const tabs = vfos.map(vfo => {
    const active = vfo.id === activeVfo.id;
    const bookmark = service.matchingBookmark(vfo.freqHz, vfo.stepHz);
    const viewLo = settings.view.centerHz - settings.view.widthHz / 2;
    const viewHi = settings.view.centerHz + settings.view.widthHz / 2;
    const outOfView = vfo.freqHz < viewLo || vfo.freqHz > viewHi;
    const badge = badgeFor(vfo, {
      scan: vfo.id === scanVfoId ? scan.state : null,
      outOfView,
      stereo: levels[vfo.id]?.stereo ?? false,
      decoding: decoding === vfo.id,
      otherSolo: anySolo,
    });
    const modeLabel = VFO_MODE_LABELS[vfo.mode] ?? vfo.mode;
    const slot = active ? modeLabel : (bookmark?.name ?? modeLabel);
    // The words a pan, a zoom or a stereo pilot can switch this badge to
    // without a press on this VFO keep their room (drawn hidden behind the
    // word, never in the text): a pill that grew when VFO A left the view
    // pushed Add and Remove onto a line of their own, and the section and
    // the page under it jumped 52 px on a phone (scroll anchoring). Words a
    // press brings (muted, solo, a scan) may reflow: the user just acted.
    const reserve = ['outOfView', ...(vfo.mode === 'wfm' ? ['stereo'] : [])]
      .filter(key => key !== badge?.key)
      .map(key => t(`vfo.${key}`));
    // In the shown order: the bookmark name the pill shows, then its state.
    let spoken = t('vfo.tabPlain', { id: vfo.id, freq: fmt.freqMhz(vfo.freqHz), mode: modeLabel });
    if (slot !== modeLabel) spoken = t('vfo.tabNamed', { tab: spoken, name: slot });
    if (badge) spoken = t('vfo.tabNamed', { tab: spoken, name: t(`vfo.${badge.key}`) });
    return {
      value: vfo.id,
      // Named by its content: the shown pill is hidden from assistive
      // technology and a read twin says it in words (locale MHz, never the
      // ten digits), with the bookmark name the pill shows (label in name,
      // SC 2.5.3). An aria-label would leave the shown digits out.
      label: (
        <>
          <span className={S.tabLabel} aria-hidden="true">
            <span
              className={S.dot}
              style={{ backgroundColor: `var(${vfoColourToken(vfo.id)})` }}
              aria-hidden="true"
            />
            <span className={S.tabId}>{vfo.id}</span>
            <span className={S.tabFreq}>{formatFreqGrouped(vfo.freqHz)}</span>
            {/* The phone's active pill leaves its mode to the Mode select (the
                room keeps Add and Remove on the pill's line at 390 px); the
                tab's name still says it. */}
            {!(split && active) && <span className={S.tabMode} data-sdr-tab-slot="">{slot}</span>}
            {badge ? (
              <Badge tone={badge.tone} className={S.tabBadge}>
                <span className={S.badgeSlot} data-sdr-badge="" data-reserve-a={reserve[0] ?? ''} data-reserve-b={reserve[1] ?? ''}>
                  {t(`vfo.${badge.key}`)}
                </span>
              </Badge>
            ) : split && (
              // The phone keeps the room of the words a pinch brings (above),
              // as an empty, unseen pill: the first screen must not move
              // when VFO A leaves the view. Desktop rows have the room
              // (or, narrow, already accept the reflow) and show nothing.
              <Badge tone="neutral" className={`${S.tabBadge} ${S.badgeRoom}`} aria-hidden="true" data-sdr-badge-room="">
                <span className={S.badgeSlot} data-reserve-a={reserve[0] ?? ''} data-reserve-b={reserve[1] ?? ''} />
              </Badge>
            )}
          </span>
          <VisuallyHidden>{spoken}</VisuallyHidden>
        </>
      ),
    };
  });

  const [recapture, setRecapture] = useState(null);
  // A recording's capture never moves: the "leave the others
  // behind?" question has nothing to re-centre, so it never opens there.
  const fileSession = useFileSession();

  // A refused re-centre (Re-centre here, the dialog, the spectrum, a key):
  // one polite toast while failures repeat; the VFO stays where it was.
  const lastRecentreFailure = useRef({ message: '', at: 0 });
  useEffect(() => {
    const failed = ({ freqHz }) => {
      // Keyed on the message (the frequency included): a different target is
      // news, the same one again is not.
      const message = t('vfo.recenterFailed', { freq: fmt.freqMhz(freqHz) });
      const now = Date.now();
      const last = lastRecentreFailure.current;
      if (last.message === message && now - last.at < 6000) return;
      lastRecentreFailure.current = { message, at: now };
      showToast(message, 'warning', 6000, null, { live: 'polite' });
    };
    eventBus.on('sdrRecenterFailed', failed);
    return () => eventBus.off('sdrRecenterFailed', failed);
  }, [showToast, t, fmt]);

  useEffect(() => {
    const ask = ({ vfoId }) => setRecapture(vfoId);
    eventBus.on('sdrRecaptureAsk', ask);
    return () => eventBus.off('sdrRecaptureAsk', ask);
  }, []);

  const select = vfoId => {
    service.requestVfo(vfoId);
    // An activation lands: drop a stale ask (a no-op when none is open).
    if (service.getActiveVfo().id === vfoId) setRecapture(null);
  };

  const pendingTarget = recapture ? vfos.find(v => v.id === recapture) : null;
  const pendingBehind = recapture ? vfos.filter(v => v.id !== recapture && service.isVfoInCapture(v.id)) : [];

  const tablist = (
    <Tabs
      label={t('vfo.list')}
      tabs={tabs}
      value={activeVfo.id}
      onChange={select}
      idBase="sdr-vfo"
      className={S.vfoTabs}
    />
  );
  // The buttons render apart from the tablist (VfoRowButtons, memoised):
  // the tabs follow the 10 Hz levels (a stereo pilot), the buttons do not.
  const handlers = useRef(null);
  useEffect(() => {
    handlers.current = { add: addVfo, remove: () => removeVfo(activeVfo.id) };
  });
  const onAdd = useCallback(() => handlers.current?.add(), []);
  const onRemove = useCallback(() => handlers.current?.remove(), []);
  const hintLine = hint && (
    <span id={maxed ? 'sdr-vfo-add-why' : undefined} className={split ? S.hintSplit : S.hint}>{hint}</span>
  );

  // The tablist, then Add and Remove together (one box: they wrap as a
  // pair, never apart), then the hint. Every count, every width. The
  // announcement of an add sits outside the row (a hidden box among the
  // row's items would be one more thing to lay out there).
  const tabRow = (
    <div className={split ? S.tabRowSplit : S.tabRow} onKeyDown={onTabRowKeyDown} data-sdr-vfo-row="">
      {tablist}
      <VfoRowButtons
        activeId={activeVfo.id}
        canRemove={vfos.length > 1}
        maxed={maxed}
        onAdd={onAdd}
        onRemove={onRemove}
      />
      {hintLine}
    </div>
  );

  return (
    <div className={split ? S.tuningSplit : S.tuning}>
      {tabRow}
      <VisuallyHidden role="status">{added}</VisuallyHidden>
      <TabPanel idBase="sdr-vfo" value={activeVfo.id} active className={split ? S.panelSplit : S.panel}>
        <VfoBar
          vfo={activeVfo}
          scanState={scanVfoId === activeVfo.id ? scan.state : null}
          layout={layout}
        />
      </TabPanel>
      {pendingTarget && !fileSession && (
        <RecaptureDialog
          open
          onClose={() => setRecapture(null)}
          target={pendingTarget}
          leftBehind={pendingBehind}
          captureHz={service.captureWidthHz()}
          onRecentre={always => {
            setRecapture(null);
            if (always) service.setAutoRecentre(true);
            service.activateVfoWithRecenter(pendingTarget.id);
          }}
        />
      )}
    </div>
  );
}
