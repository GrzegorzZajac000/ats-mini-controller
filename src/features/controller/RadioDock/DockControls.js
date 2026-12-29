'use client';

import { useId, useRef } from 'react';
import { useTranslations } from 'next-intl';
import config from '@/const/config';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { controlGroups } from '@/functions/controlGroups';
import useCommandSender from '@/hooks/controls/useCommandSender';
import usePacingGate from '@/hooks/controls/usePacingGate';
import useSettingRoutes from '@/hooks/controls/useSettingRoutes';
import useVolumeControl from '@/hooks/controls/useVolumeControl';
import useVolumeLock from '@/hooks/controls/useVolumeLock';
import VolumeLockNote from '@/features/bridge/VolumeLockNote/VolumeLockNote';
import { lockAttrs } from '@/features/bridge/VolumeLockNote/lockAttrs';
import Slider from '@/ui/Slider/Slider';
import Stepper from '@/ui/Stepper/Stepper';
import S from './RadioDock.module.scss';

const NO_VALUE = '—';

/**
 * The dock's controls: band, mode, step and bandwidth
 * steppers in two columns and the volume slider. The rest (navigation,
 * sleep, AGC, backlight, calibration, extra controls) stays on the
 * controller page. Same rules as ControlsCard, through the same hooks: a
 * group the firmware has not been verified to accept is left out, a paced
 * firmware shows its countdown as a role="timer" the buttons describe
 * themselves with, and a multi-press change is busy until the radio confirms
 * it. It does NOT run useLogEntryListener: that one lives in ControlsCard.
 */
export default function DockControls({ headingLevel = 3 }) {
  const t = useTranslations('Controller.controls');
  const tb = useTranslations('ControlButtons');
  const td = useTranslations('RadioDock');
  const ids = useId();
  const pacingId = `${ids}-pacing`;
  const { deviceStatus, capabilities, device: profile } = useDeviceStatusContext();
  const { serial, tuning, toast } = useDeviceControlContext();
  const connected = serial.connected;
  const status = connected ? deviceStatus : null;
  const gate = usePacingGate(pacingId);
  const { paced, gapSeconds, pacingMessage, pacingAnnouncement, gateProps } = gate;
  const { busy, emit, emitAndWait, emitDirectSetAndWait } = useCommandSender({ capabilities, profile, gate, showToast: toast.showToast });
  const disabled = !connected || tuning.tuningInProgress || busy;
  const volume = useVolumeControl({ deviceStatus: status, emitAndWait });
  const lock = useVolumeLock();
  const lockNoteId = `${ids}-vol-lock`;
  const volumeLock = lockAttrs(lock.locked, lockNoteId, gateProps?.['aria-describedby']);
  const { isVhfBand } = useSettingRoutes({ deviceStatus: status, capabilities, profile, emitAndWait, emitDirectSetAndWait });
  const groups = controlGroups(profile, capabilities);
  const dragging = useRef(false);
  const Heading = `h${headingLevel}`;

  const step = (label, prev, next, value, extra = {}) => (
    <div key={label} className={S.control} data-track="stepper">
      <Heading className={S.overline}>{t(label)}</Heading>
      <Stepper
        label={t(label)}
        value={value ?? NO_VALUE}
        previousLabel={t(prev)}
        nextLabel={t(next)}
        disabled={disabled || extra.disabled}
        buttonProps={gateProps}
        onPrevious={() => emit(prev)}
        onNext={() => emit(next)}
      />
    </div>
  );

  const steppers = [
    groups.hasBand && step('band', 'previousBand', 'nextBand', status?.bandName),
    groups.hasMode && step('mode', 'previousMode', 'nextMode', status?.mode, { disabled: isVhfBand }),
    groups.hasStep && step('step', 'previousStep', 'nextStep', status?.stepIdx),
    groups.hasBandwidth && step('bandwidth', 'previousBandwidth', 'nextBandwidth', status?.bandwidthIdx),
  ].filter(Boolean);

  return (
    <section className={S.controls} aria-label={td('controls')} data-track-area="dock">
      {groups.someControlsHidden && <p className={S.notice}>{tb('unverified.note')}</p>}
      {paced && <p className={S.notice}>{tb('paced.note', { seconds: gapSeconds })}</p>}
      {/* role="timer", NOT a live region: the seconds change once a second. */}
      {paced && <p id={pacingId} className={S.pacedStatus} role="timer">{pacingMessage}</p>}
      <p className={S.srOnly} role="status">{pacingAnnouncement}</p>

      {steppers.length > 0 && <div className={S.controlGrid}>{steppers}</div>}

      {groups.hasVolume && (
        <div className={S.control}>
          <Heading className={S.overline}>{t('volume')}</Heading>
          <Slider
            label={t('volume')}
            labelHidden
            min={0}
            max={config.device.volumeMax}
            value={volume.volumeValue}
            showValue
            disabled={disabled}
            buttonProps={{ ...gateProps, ...volumeLock }}
            rangeProps={{
              ...volumeLock,
              onPointerDown: () => { if (lock.locked) return; dragging.current = true; volume.beginVolumeDrag(); },
              onPointerUp: () => { dragging.current = false; },
            }}
            onChange={(value, source) => {
              if (lock.locked) return;
              if (source === 'decrease') emit('volumeDown');
              else if (source === 'increase') emit('volumeUp');
              else if (dragging.current) volume.trackVolume(value);
              else if (groups.hasVolumeRamp) volume.setVolumeTo(value);
            }}
          />
          {lock.locked && <VolumeLockNote id={lockNoteId} />}
        </div>
      )}
    </section>
  );
}
