'use client';

import { ChevronUp, Minus, PanelLeftClose, PanelLeftOpen, PictureInPicture2, Plus, Radio, SlidersHorizontal, Unplug, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import PipPanel from '@/features/overlays/PipPanel/PipPanel';
import ToastStack from '@/features/overlays/ToastStack/ToastStack';
import useQuickControls from '@/features/overlays/useQuickControls';
import { eibiNameForSlot, indexEibiByKHz } from '@/functions/eibiSlotName';
import useMediaQuery, { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import useUtcMinute from '@/hooks/useUtcMinute';
import { Link } from '@/i18n/navigation';
import {
  RADIO_DOCK_ATTRIBUTE, RADIO_DOCK_ID, setRadioDockCollapsed, setRadioDockPresent, useRadioDockCollapsed,
} from '@/shell/radioDockStore';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import { Sheet } from '@/ui/Dialog/Dialog';
import IconButton from '@/ui/IconButton/IconButton';
import StatusChip from '@/ui/StatusChip/StatusChip';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { formatFrequency, frequencyText } from '../format';
import TuneCard from '../TuneCard/TuneCard';
import DockControls from './DockControls';
import { DockMemory, DockOnAir } from './DockLists';
import DockNowPlaying from './DockNowPlaying';
import useEibiPeek from './useEibiPeek';
import VolumeLockNote from '@/features/bridge/VolumeLockNote/VolumeLockNote';
import { lockAttrs } from '@/features/bridge/VolumeLockNote/lockAttrs';
import S from './RadioDock.module.scss';

const DESKTOP_QUERY = '(min-width: 1280px)';

/**
 * The radio dock with a radio behind it (RadioDock decides when): the side
 * dock on desktop and tablet, the mini bar and sheet on phones, and the
 * toasts and mini window that the controller page's overlays would
 * otherwise provide. Loaded on demand (next/dynamic), so a content page
 * without a radio carries none of it.
 */
export default function ActiveDock({ lost, onDismissLost }) {
  const t = useTranslations('RadioDock');
  const ts = useTranslations('Controller.status');
  const phone = useMediaQuery(MOBILE_QUERY);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const mode = phone ? 'phone' : desktop ? 'desktop' : 'tablet';
  const collapsed = useRadioDockCollapsed();
  const { deviceStatus, capabilities, device: profile } = useDeviceStatusContext();
  const { serial, memory, tuning } = useDeviceControlContext();
  const status = lost ? lost.status : deviceStatus;

  const shape = mode === 'phone' ? 'bar' : mode === 'desktop' && !collapsed ? 'docked' : 'rail';
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute(RADIO_DOCK_ATTRIBUTE, shape);
    return () => root.removeAttribute(RADIO_DOCK_ATTRIBUTE);
  }, [shape]);
  // The header's "Skip to radio controls" (useRadioDockPresent) appears with
  // the element it leads to, #radio-dock, not when RadioDock decides on a
  // dock: this chunk loads on demand, and a skip link activated before it
  // renders changes the URL and leaves focus where it was.
  useLayoutEffect(() => {
    setRadioDockPresent(true);
    return () => setRadioDockPresent(false);
  }, []);

  const stations = useEibiPeek(true);
  const eibiIndex = useMemo(() => indexEibiByKHz(stations), [stations]);
  const minute = useUtcMinute(stations.length > 0);
  const station = status && !lost
    ? eibiNameForSlot(eibiIndex, { band: status.bandName, frequency: status.frequencyHz, mode: status.mode }, minute * 60000)
    : '';

  const connection = lost
    ? t('disconnected')
    : serial.transport === 'demo' ? ts('demo') : serial.transport === 'ble' ? ts('bluetooth') : ts('usbBaud', { baud: serial.baudRate });
  const quick = useQuickControls({ deviceStatus, capabilities, profile, connected: serial.connected });
  const canTune = serial.connected && !tuning.tuningInProgress;
  const playSlot = async slot => {
    const recalled = await memory.recallSlot(slot);
    if (!recalled) tuning.tuneToFreqHz(slot.frequency, slot.mode);
  };

  const body = (
    <DockBody
      lost={lost}
      onDismissLost={onDismissLost}
      status={status}
      station={station}
      memory={memory}
      stations={stations}
      eibiIndex={eibiIndex}
      minute={minute}
      canTune={canTune}
      onPlaySlot={playSlot}
      onTuneStation={rec => tuning.tuneToFreqHz(rec.freqHz, rec.mode || 'AM')}
    />
  );
  const shared = { lost, status, station, connection, quick, body };

  return (
    <>
      {mode === 'phone'
        ? <PhoneDock {...shared} onDismissLost={onDismissLost} />
        : <SideDock {...shared} mode={mode} collapsed={collapsed} />}
      {/* The controller page's overlays are not mounted here: the toasts
          (tuning, memory recall, connection) and the mini window come with
          the dock. */}
      <ToastStack />
      <PipPortal connected={serial.connected} />
    </>
  );
}

function PipPortal({ connected }) {
  const { pip } = useDeviceControlContext();
  if (!pip.container) return null;
  return createPortal(<PipPanel connected={connected} />, pip.container);
}

// ── Desktop and tablet: one <aside>, a rail and/or the panel ──
function SideDock({ mode, collapsed, lost, status, connection, quick, body }) {
  const t = useTranslations('RadioDock');
  const ids = useId();
  const panelId = `${ids}-panel`;
  const titleId = `${ids}-title`;
  const [overlayOpen, setOverlayOpen] = useState(false);
  const panelRef = useRef(null);
  const railToggleRef = useRef(null);
  const panelToggleRef = useRef(null);
  const headingRef = useRef(null);
  const focusNext = useRef(null);

  const tablet = mode === 'tablet';
  const open = tablet ? overlayOpen : !collapsed;
  const showRail = tablet || collapsed;

  // A toggle that disappears hands focus to its counterpart; the tablet
  // overlay moves focus to its heading when it opens.
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === 'rail') railToggleRef.current?.focus();
    else if (next === 'panel') panelToggleRef.current?.focus();
    else if (next === 'heading') headingRef.current?.focus();
  });

  const openPanel = () => {
    if (tablet) {
      focusNext.current = 'heading';
      setOverlayOpen(true);
    } else {
      focusNext.current = 'panel';
      setRadioDockCollapsed(false);
    }
  };
  const closePanel = ({ returnFocus = true } = {}) => {
    if (returnFocus) focusNext.current = 'rail';
    if (tablet) setOverlayOpen(false);
    else setRadioDockCollapsed(true);
  };

  // Tablet overlay: an outside press closes it (focus stays where it went).
  useEffect(() => {
    if (!(tablet && overlayOpen)) return undefined;
    const onPointerDown = event => {
      if (!panelRef.current?.contains(event.target)) setOverlayOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [tablet, overlayOpen]);

  const overlayHandlers = tablet ? {
    onKeyDown: event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closePanel();
      }
    },
    onBlur: event => {
      const next = event.relatedTarget;
      if (next && !panelRef.current?.contains(next)) closePanel({ returnFocus: false });
    },
  } : {};

  return (
    <aside id={RADIO_DOCK_ID} tabIndex={-1} aria-label={t('title')} className={cx(S.dock, S[mode], open && S.open)} data-track-area="dock">
      {showRail && (
        <Rail
          toggleRef={railToggleRef}
          panelId={panelId}
          expanded={open}
          lost={lost}
          status={status}
          quick={quick}
          onToggle={openPanel}
        />
      )}
      <div
        ref={panelRef}
        id={panelId}
        className={cx(S.panel, tablet && S.overlay)}
        hidden={!open}
        data-motion=""
        {...overlayHandlers}
      >
        {open && (
          <>
            <header className={S.header}>
              <Radio className={cx(S.headerIcon, lost && S.headerIconLost)} aria-hidden="true" />
              <h2 ref={headingRef} id={titleId} className={S.title} tabIndex={-1}>{t('title')}</h2>
              <StatusChip state={lost ? 'disconnected' : 'connected'} className={S.chip}>{connection}</StatusChip>
              <IconButton
                ref={panelToggleRef}
                icon={PanelLeftClose}
                label={t('toggle')}
                title={t('hide')}
                aria-expanded="true"
                aria-controls={panelId}
                className={S.headerToggle}
                onClick={() => closePanel()}
              />
            </header>
            <div className={S.body}>{body}</div>
            <DockFooter lost={lost} withMiniWindow={mode === 'desktop'} />
          </>
        )}
      </div>
    </aside>
  );
}

function Rail({ toggleRef, panelId, expanded, lost, status, quick, onToggle }) {
  const t = useTranslations('RadioDock');
  const lockId = useId();
  const tp = useTranslations('PipControls');
  const ts = useTranslations('Controller.status');
  const { value, unit } = formatFrequency(status?.frequencyHz, status?.mode);
  // "9 580.000" is too wide for 56 px: the rail shows whole kHz (or MHz with
  // two decimals for FM), the panel the full reading.
  const short = unit === 'kHz' ? value.split('.')[0].replace(/\u202f/g, '') : value;
  return (
    <div className={S.rail}>
      <IconButton
        ref={toggleRef}
        icon={PanelLeftOpen}
        label={t('toggle')}
        title={t('show')}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={onToggle}
      />
      <span className={S.railRule} aria-hidden="true" />
      <p className={cx(S.railNow, lost && S.railLost)}>
        <span className={cx(S.dot, lost && S.dotLost)} aria-hidden="true" />
        <VisuallyHidden>{lost ? t('disconnected') : ts('frequency')} </VisuallyHidden>
        <span className={S.railFreq}>{short}</span>
        {unit && <span className={S.railUnit}>{unit}</span>}
        {status?.mode && <Badge tone={lost ? 'neutral' : 'accent'} className={S.railMode}>{status.mode}</Badge>}
      </p>
      {!lost && quick.hasVolume && (
        <div className={S.railVolume} role="group" aria-label={t('volumeGroup')}>
          <IconButton icon={Plus} label={tp('volumeUp')} data-repeatable="" disabled={quick.disabled} {...lockAttrs(quick.volumeLocked, lockId)} onClick={() => quick.emit('volumeUp')} />
          <span className={S.railValue}>
            <VisuallyHidden>{t('volumeGroup')} </VisuallyHidden>{quick.volume ?? '—'}
          </span>
          <IconButton icon={Minus} label={tp('volumeDown')} data-repeatable="" disabled={quick.disabled} {...lockAttrs(quick.volumeLocked, lockId)} onClick={() => quick.emit('volumeDown')} />
          {quick.volumeLocked && <VolumeLockNote id={lockId} variant="short" hidden />}
        </div>
      )}
      {lost && <Unplug className={S.railLostIcon} aria-hidden="true" />}
      <Link href="/" className={S.railLink} aria-label={t('openController')} title={t('openController')}>
        <SlidersHorizontal className={S.railLinkIcon} aria-hidden="true" />
      </Link>
    </div>
  );
}

function DockFooter({ lost, withMiniWindow, touch = false }) {
  const t = useTranslations('RadioDock');
  const { pip } = useDeviceControlContext();
  return (
    <div className={cx(S.footer, touch && S.footerTouch)} data-track-area="dock">
      <Button as={Link} href="/" variant="secondary" icon={SlidersHorizontal} className={S.footerButton}>
        {t('openController')}
      </Button>
      {withMiniWindow && pip.supported && !lost && (
        <IconButton
          icon={PictureInPicture2}
          variant="secondary"
          label={t('miniWindow')}
          pressed={pip.isOpen}
          onClick={pip.toggle}
        />
      )}
    </div>
  );
}

// ── Phones: the mini bar and the sheet ──
function PhoneDock({ lost, onDismissLost, status, station, connection, quick, body }) {
  const lockId = useId();
  const t = useTranslations('RadioDock');
  const tp = useTranslations('PipControls');
  const [sheetOpen, setSheetOpen] = useState(false);
  // Losing the radio closes the sheet (the bar says what happened); it must
  // not pop open again by itself when the radio is back.
  if (lost && sheetOpen) setSheetOpen(false);
  // Every tune returns to the page, as the controller's
  // own sheets do: the sheet closes the moment one starts.
  useEffect(() => {
    const close = () => setSheetOpen(false);
    eventBus.on('radio:tuneStarted', close);
    return () => eventBus.off('radio:tuneStarted', close);
  }, []);
  const freq = frequencyText(status?.frequencyHz, status?.mode);
  const { value, unit } = formatFrequency(status?.frequencyHz, status?.mode);
  const meta = [status?.mode, status?.bandName, station].filter(Boolean).join(' · ');

  return (
    <>
      <section id={RADIO_DOCK_ID} tabIndex={-1} aria-label={t('title')} className={cx(S.bar, lost && S.barLost)} data-track-area="dock">
        {lost ? (
          <>
            <p className={S.barStatus}>
              <span className={cx(S.dot, S.dotLost)} aria-hidden="true" />
              <span className={S.barText}>
                <span className={S.barTitle}>{t('lostTitle')}</span>
                <span className={S.barMeta}>{status ? t('lastKnownFrequency', { freq }) : t('disconnected')}</span>
              </span>
            </p>
            <Button as={Link} href="/" variant="primary" className={S.barButton}>{t('controller')}</Button>
            <IconButton icon={X} label={t('closePanel')} size="lg" onClick={onDismissLost} />
          </>
        ) : (
          <>
            <button
              type="button"
              className={S.barOpen}
              aria-haspopup="dialog"
              aria-expanded={sheetOpen}
              onClick={() => setSheetOpen(true)}
            >
              <span className={S.dot} aria-hidden="true" />
              <span className={S.barText}>
                <VisuallyHidden>{t('openPanel')}: </VisuallyHidden>
                <span className={S.barFrequency}>
                  <span className={S.barValue}>{value}</span>
                  {unit && <span className={S.barUnit}> {unit}</span>}
                </span>
                {meta && <span className={S.barMeta}>{meta}</span>}
              </span>
              <ChevronUp className={S.barChevron} aria-hidden="true" />
            </button>
            {quick.hasVolume && (
              <>
                <span className={S.barRule} aria-hidden="true" />
                <IconButton icon={Minus} label={tp('volumeDown')} size="lg" data-repeatable="" disabled={quick.disabled} {...lockAttrs(quick.volumeLocked, lockId)} onClick={() => quick.emit('volumeDown')} />
                <IconButton icon={Plus} label={tp('volumeUp')} size="lg" data-repeatable="" disabled={quick.disabled} {...lockAttrs(quick.volumeLocked, lockId)} onClick={() => quick.emit('volumeUp')} />
                {quick.volumeLocked && <VolumeLockNote id={lockId} variant="short" hidden />}
              </>
            )}
          </>
        )}
      </section>
      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={t('title')}
        headerExtra={<StatusChip state={lost ? 'disconnected' : 'connected'} className={S.chip}>{connection}</StatusChip>}
        bodyClassName={S.sheetBody}
        footer={<DockFooter lost={lost} withMiniWindow={false} touch />}
      >
        {body}
      </Sheet>
    </>
  );
}

// The panel's content, shared by the side panel and the sheet.
function DockBody({ lost, onDismissLost, status, station, memory, stations, eibiIndex, minute, canTune, onPlaySlot, onTuneStation }) {
  const t = useTranslations('RadioDock');
  return (
    <>
      {lost && (
        <div className={S.lost} role="alert" data-track-area="dock">
          <p className={S.lostTitle}>
            <Unplug className={S.lostIcon} aria-hidden="true" />
            {t('lostTitle')}
          </p>
          <p className={S.lostBody}>{t('lostBody')}</p>
          <div className={S.lostActions}>
            <Button as={Link} href="/" variant="primary" icon={SlidersHorizontal}>{t('reconnect')}</Button>
            <Button variant="ghost" onClick={onDismissLost}>{t('closePanel')}</Button>
          </div>
        </div>
      )}
      <DockNowPlaying status={status} station={station} lastKnown={Boolean(lost)} />
      {!lost && (
        <>
          <TuneCard variant="dock" headingLevel={3} />
          <DockControls headingLevel={3} />
          <hr className={S.rule} />
          <DockMemory memory={memory} eibiIndex={eibiIndex} minute={minute} canTune={canTune} onPlaySlot={onPlaySlot} />
          <DockOnAir stations={stations} bandName={status?.bandName} minute={minute} canTune={canTune} onTune={onTuneStation} />
        </>
      )}
    </>
  );
}
