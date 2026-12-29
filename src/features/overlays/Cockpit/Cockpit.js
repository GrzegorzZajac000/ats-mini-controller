'use client';

import {
  BatteryMedium, Camera, ChevronLeft, ChevronRight, Minus, NotebookPen, Plus, Radio, Volume2, VolumeX, X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import BAND_FREQUENCY_RANGES from '@/const/bands';
import config from '@/const/config';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { indexEibiByKHz, slotTitle } from '@/functions/eibiSlotName';
import { getShortcutsEnabled } from '@/functions/shortcutsEnabled';
import useSeek from '@/hooks/overlays/useSeek';
import useEibi from '@/hooks/useEibi';
import useUtcMinute from '@/hooks/useUtcMinute';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import Kbd from '@/ui/Kbd/Kbd';
import StatusChip from '@/ui/StatusChip/StatusChip';
import Stepper from '@/ui/Stepper/Stepper';
import useDialog from '@/ui/Dialog/useDialog';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import { formatFrequency, formatRssi, formatSnr, formatVoltage, frequencyText } from '@/features/controller/format';
import { setView } from '@/features/controller/viewStore';
import useQuickControls from '../useQuickControls';
import VolumeLockNote from '@/features/bridge/VolumeLockNote/VolumeLockNote';
import { lockAttrs } from '@/features/bridge/VolumeLockNote/lockAttrs';
import SMeterBar from './SMeterBar';
import TuningKnob, { KEY_STEPS } from './TuningKnob';
import S from './Cockpit.module.scss';

const QUICK_SLOTS = 6;
const TEXT_FIELD = /^(INPUT|TEXTAREA|SELECT)$/;
// The tuning keys the whole cockpit answers (↑/↓ stay the page's volume).
const TUNE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']);

/**
 * Cockpit: the radio on one
 * full screen, for the desk or a tablet on the bench. A modal <dialog> (the
 * page behind is inert and does not scroll); Escape, D or "Exit cockpit"
 * leave it, and focus returns to the opener. The knobs are sliders (arrows one
 * step, Page Up / Page Down five); ←/→ and Page Up / Page Down tune from
 * anywhere in the cockpit too; every other control is a button. Readouts
 * change twice a second and are never live regions; only the seek outcome
 * is announced.
 */
export default function Cockpit({ open, onClose }) {
  const t = useTranslations('Controller.overlays.cockpit');
  const tc = useTranslations('CockpitMode');
  const ts = useTranslations('AppShell.shortcuts.rows');
  const tst = useTranslations('Controller.status');
  const ids = useId();
  const { deviceStatus: status, capabilities, device: profile } = useDeviceStatusContext();
  const { serial, screenshot, memory, tuning, toast } = useDeviceControlContext();
  const connected = serial.connected;
  const demo = serial.transport === 'demo';
  const seek = useSeek({ active: open, deviceStatus: status, showToast: toast.showToast, profile });
  // Focus starts on the knob, the cockpit's main control (the Exit button
  // when the firmware has no knob).
  const knobRef = useRef(null);
  const exitRef = useRef(null);
  // The main knob's turn(steps): the cockpit-wide keys move its dial too.
  const knobTurnRef = useRef(null);
  const q = useQuickControls({ deviceStatus: status, capabilities, profile, connected });
  const { dialogRef } = useDialog(open, onClose, { initialFocusRef: q.hasKnob ? knobRef : exitRef });

  // A modal <dialog> makes the page inert but does not stop it scrolling
  // under a stray wheel or touch gesture: lock the document while open.
  useEffect(() => {
    if (!open) return undefined;
    const { style } = document.documentElement;
    const previous = style.overflowY;
    style.overflowY = 'hidden';
    return () => {
      style.overflowY = previous;
    };
  }, [open]);

  const { abortSeek } = seek;
  useEffect(() => {
    if (!open) abortSeek();
  }, [open, abortSeek]);

  // D leaves too, from anywhere in the cockpit except a text field (the
  // page's own D handler skips buttons and the knob, where focus usually is).
  // ←/→ and Page Up / Page Down tune from anywhere as well: the page's arrow
  // handler skips buttons (focus after any click) and has no Page keys. The
  // knobs handle their own keys and stop them before they get here.
  const onKeyDown = event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (TEXT_FIELD.test(event.target?.tagName ?? '') || event.target?.isContentEditable) return;
    if (!getShortcutsEnabled()) return;
    if (event.code === 'KeyD') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (!TUNE_KEYS.has(event.key) || !q.hasKnob) return;
    event.preventDefault();
    event.stopPropagation();
    knobTurnRef.current?.(KEY_STEPS[event.key]);
  };

  const freq = formatFrequency(status?.frequencyHz, status?.mode);
  const freqText = status ? frequencyText(status.frequencyHz, status.mode) : tc('noDevice');
  const band = BAND_FREQUENCY_RANGES[status?.bandName];
  const volumeMax = config.device.volumeMax;
  const disabled = q.disabled;

  const stepper = (label, prev, next, value, extra = {}) => (
    <div className={S.control} data-track="stepper">
      <h3 className={S.overline} aria-hidden="true">{label}</h3>
      <Stepper
        label={label}
        value={value ?? '—'}
        previousLabel={extra.previousLabel}
        nextLabel={extra.nextLabel}
        disabled={disabled || extra.disabled}
        className={S.stepper}
        onPrevious={() => q.emit(prev)}
        onNext={() => q.emit(next)}
      />
    </div>
  );

  return (
    <dialog
      ref={dialogRef}
      className={S.cockpit}
      aria-labelledby={`${ids}-title`}
      data-motion=""
      data-track-area="cockpit"
      onKeyDown={onKeyDown}
    >
      <header className={S.topBar}>
        <StatusChip state={connected ? 'connected' : 'disconnected'} className={S.chip}>
          <span className={S.chipLong}>
            {connected ? t('connected', { transport: demo ? tst('demo') : serial.transport === 'ble' ? 'Bluetooth' : 'USB' }) : t('disconnected')}
          </span>
          <span className={S.chipShort} aria-hidden="true">{connected ? (demo ? tst('demo') : serial.transport === 'ble' ? 'BT' : 'USB') : '—'}</span>
        </StatusChip>
        <span className={S.battery}>
          <BatteryMedium className={S.batteryIcon} aria-hidden="true" />
          {formatVoltage(status?.voltage)}
        </span>
        <h2 id={`${ids}-title`} className={S.title}>{t('title')}</h2>
        <div className={S.topActions}>
          <Button variant="ghost" icon={NotebookPen} disabled={!connected} aria-disabled={demo || undefined} onClick={() => eventBus.emit('logbook:logRequest')}>
            {ts('logEntry')}
          </Button>
          {capabilities.screenshot && (
            <Button variant="ghost" icon={Camera} disabled={!connected || screenshot.screenshotLoading} onClick={screenshot.takeScreenshot}>
              {t('screenshot')}
            </Button>
          )}
          <span className={S.keys} aria-hidden="true"><Kbd>D</Kbd> {t('or')} <Kbd>Esc</Kbd></span>
        </div>
        <Button ref={exitRef} icon={X} className={S.exit} aria-keyshortcuts="Escape D" onClick={onClose}>{t('exit')}</Button>
        <IconButton icon={X} variant="secondary" size="lg" label={t('exit')} className={S.exitCompact} onClick={onClose} />
      </header>

      <div className={S.body}>
        <section className={cx(S.card, S.display)} aria-label={tc('displayRegion')}>
          <div className={S.badges}>
            <Badge tone="accent">{status?.bandName ?? '—'}</Badge>
            <Badge tone="accent">{status?.mode ?? '—'}</Badge>
            {status?.stepIdx != null && <Badge>{t('stepValue', { step: status.stepIdx })}</Badge>}
            {status?.bandwidthIdx != null && <Badge>{t('bandwidth', { value: status.bandwidthIdx })}</Badge>}
            <span className={S.volumeReadout}>
              {q.muted ? <VolumeX className={S.inlineIcon} aria-hidden="true" /> : <Volume2 className={S.inlineIcon} aria-hidden="true" />}
              {t('volumeValue', { value: q.volume ?? '—', max: volumeMax })}
            </span>
          </div>
          <p className={S.frequency} data-track="cockpit-frequency">
            <span className={S.freqValue} style={{ '--chars': Math.max(String(freq.value).length, 1) }}>{freq.value}</span>
            <span className={S.freqUnit}>{freq.unit}</span>
          </p>
          <SMeterBar rssi={status?.rssi} label={tc('sMeter')} />
          <p className={S.readout}>
            <span>RSSI {formatRssi(status?.rssi)}</span>
            <span>SNR {formatSnr(status?.snr)}</span>
          </p>
        </section>

        {q.hasKnob && (
          <section className={cx(S.card, S.tuning)} aria-labelledby={`${ids}-tuning`}>
            <h3 id={`${ids}-tuning`} className={S.heading}>{t('tuning')}</h3>
            <TuningKnob
              ref={knobRef}
              turnRef={knobTurnRef}
              label={t('knob')}
              valueText={freqText}
              valueKHz={status ? Math.round(status.frequencyHz / 1000) : NaN}
              minKHz={band ? Math.round(band.min / 1000) : 0}
              maxKHz={band ? Math.round(band.max / 1000) : 0}
              disabled={disabled}
              onSteps={steps => q.emit(steps > 0 ? 'right' : 'left', Math.abs(steps))}
            />
            <div className={S.stepRow}>
              <TuningKnob
                size="small"
                label={t('stepKnob', { step: status?.stepIdx ?? '—' })}
                valueText={freqText}
                valueKHz={status ? Math.round(status.frequencyHz / 1000) : NaN}
                minKHz={band ? Math.round(band.min / 1000) : 0}
                maxKHz={band ? Math.round(band.max / 1000) : 0}
                disabled={disabled}
                onSteps={steps => q.emit(steps > 0 ? 'right' : 'left', Math.abs(steps))}
              />
              <span className={S.stepText} aria-hidden="true">{t('stepValue', { step: status?.stepIdx ?? '—' })}</span>
            </div>
            <p className={S.hint}>
              {t('knobHintDrag')} <Kbd>←</Kbd> <Kbd>→</Kbd> {t('knobHintStep')} <Kbd>PgUp</Kbd> <Kbd>PgDn</Kbd> {t('knobHintPage')}
            </p>
            <div className={S.seekRow}>
              <Button icon={ChevronLeft} className={S.seekButton} disabled={!connected || !status || seek.isSSB || seek.seeking} onClick={() => seek.runSeek('prev')}>
                {t('seekDown')}
              </Button>
              <Button iconEnd={ChevronRight} className={S.seekButton} disabled={!connected || !status || seek.isSSB || seek.seeking} onClick={() => seek.runSeek('next')}>
                {t('seekUp')}
              </Button>
            </div>
            <p className={S.seekStatus} role="status">{seek.status}</p>
          </section>
        )}

        <section className={S.controls} aria-label={tc('controlsRegion')}>
          {!(q.hasBand || q.hasMode || q.hasStep || q.hasVolume) && <p className={S.hint}>{tc('unverifiedControls')}</p>}
          {q.hasBand && stepper(tc('band'), 'previousBand', 'nextBand', status?.bandName, { previousLabel: tc('bandDown'), nextLabel: tc('bandUp') })}
          {q.hasMode && stepper(tc('mode'), 'previousMode', 'nextMode', status?.mode, { previousLabel: tc('modePrev'), nextLabel: tc('modeNext'), disabled: q.isVhf })}
          {q.hasStep && stepper(tc('stepLabel'), 'previousStep', 'nextStep', status?.stepIdx, { previousLabel: tc('stepDown'), nextLabel: tc('stepUp') })}
          {q.hasVolume && (
            <div className={S.control} role="group" aria-labelledby={`${ids}-volume`}>
              <h3 id={`${ids}-volume`} className={S.overline}>{tc('volume')}</h3>
              <div className={S.volumeRow}>
                <IconButton icon={Minus} variant="secondary" size="lg" label={tc('volumeDown')} data-repeatable="" disabled={disabled} {...lockAttrs(q.volumeLocked, `${ids}-volume-lock`)} onClick={q.volumeLocked ? undefined : () => q.emit('volumeDown')} />
                {q.hasMute ? (
                  <button
                    type="button"
                    className={S.mute}
                    aria-pressed={q.muted}
                    aria-label={t(q.muted ? 'unmuteLabel' : 'muteLabel', { value: q.volume ?? 0, max: volumeMax })}
                    disabled={q.muteDisabled || undefined}
                    {...lockAttrs(q.volumeLocked, `${ids}-volume-lock`)}
                    onClick={q.toggleMute}
                  >
                    {q.muted ? <VolumeX className={S.inlineIcon} aria-hidden="true" /> : <Volume2 className={S.inlineIcon} aria-hidden="true" />}
                    <span className={S.muteValue} aria-hidden="true">{t('volumeValue', { value: q.volume ?? '—', max: volumeMax })}</span>
                  </button>
                ) : (
                  <span className={S.mute}>{t('volumeValue', { value: q.volume ?? '—', max: volumeMax })}</span>
                )}
                <IconButton icon={Plus} variant="secondary" size="lg" label={tc('volumeUp')} data-repeatable="" disabled={disabled} {...lockAttrs(q.volumeLocked, `${ids}-volume-lock`)} onClick={q.volumeLocked ? undefined : () => q.emit('volumeUp')} />
              </div>
              {q.volumeLocked && <VolumeLockNote id={`${ids}-volume-lock`} variant="short" />}
            </div>
          )}
        </section>

        {capabilities.memory && (
          <QuickRecall
            memory={memory}
            status={status}
            canTune={connected && !tuning.tuningInProgress}
            tuneToFreqHz={tuning.tuneToFreqHz}
            onAllSlots={() => {
              onClose();
              setView('memory');
            }}
          />
        )}
      </div>
    </dialog>
  );
}

// The first filled slots as tuning buttons,
// named after their EiBi station where the schedule has one.
function QuickRecall({ memory, status, canTune, tuneToFreqHz, onAllSlots }) {
  const t = useTranslations('Controller.overlays.cockpit');
  const ids = useId();
  const eibi = useEibi();
  const eibiIndex = useMemo(() => indexEibiByKHz(eibi?.stations), [eibi?.stations]);
  const { memorySlots, recallSlot } = memory;
  const filled = memorySlots
    .filter(slot => slot?.slotNumber != null && slot.frequency > 0 && slot.band && slot.mode)
    .sort((a, b) => a.slotNumber - b.slotNumber);
  const minute = useUtcMinute(eibiIndex.size > 0);
  const tune = async slot => {
    const recalled = await recallSlot(slot);
    if (!recalled) tuneToFreqHz(slot.frequency, slot.mode);
  };

  return (
    <section className={cx(S.card, S.memory)} aria-labelledby={`${ids}-memory`}>
      <div className={S.memoryHeader}>
        <h3 id={`${ids}-memory`} className={S.heading}>{t('memory')}</h3>
        <Badge>{t('slotCount', { count: filled.length })}</Badge>
        <Button variant="ghost" iconEnd={ChevronRight} className={S.allSlots} onClick={onAllSlots}>{t('allSlots')}</Button>
      </div>
      {filled.length === 0 ? (
        <p className={S.hint}>{t('noSlots')}</p>
      ) : (
        <ul className={S.slots}>
          {filled.slice(0, QUICK_SLOTS).map(slot => {
            const { name } = slotTitle(eibiIndex, slot, minute * 60000);
            const freq = frequencyText(slot.frequency, slot.mode);
            const current = status?.frequencyHz === slot.frequency;
            const number = String(slot.slotNumber).padStart(2, '0');
            return (
              <li key={slot.slotNumber}>
                <button
                  type="button"
                  className={cx(S.slot, current && S.slotCurrent)}
                  aria-current={current || undefined}
                  disabled={!canTune || undefined}
                  onClick={() => tune(slot)}
                >
                  {/* Named by a read twin of every shown word: the shown spans
                      run together ("FM145.50"), and an aria-label left the band
                      out (label in name, SC 2.5.3). */}
                  <VisuallyHidden>{t('tuneSlot', { number, band: slot.band, mode: slot.mode, freq, hasName: name ? 'yes' : 'no', name: name ?? '' })}</VisuallyHidden>
                  <span className={S.slotMeta} aria-hidden="true"><Radio className={S.inlineIcon} />#{number} · {slot.band} · {slot.mode}</span>
                  <span className={S.slotFreq} aria-hidden="true">{freq}</span>
                  {name && <span className={S.slotName} aria-hidden="true">{name}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
