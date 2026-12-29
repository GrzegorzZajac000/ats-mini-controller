'use client';

import { ChevronLeft, ChevronRight, Share2, SquareTerminal, Volume2, VolumeX } from 'lucide-react';
import { memo, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import LogEntryButton from '@/components/LogbookPanel/LogEntryButton';
import config from '@/const/config';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { controlGroups } from '@/functions/controlGroups';
import { omittedSectionNotesFor } from '@/functions/omittedSections';
import useCommandSender from '@/hooks/controls/useCommandSender';
import useLogEntryListener from '@/hooks/controls/useLogEntryListener';
import usePacingGate from '@/hooks/controls/usePacingGate';
import useSettingRoutes from '@/hooks/controls/useSettingRoutes';
import useVolumeControl from '@/hooks/controls/useVolumeControl';
import useVolumeLock from '@/hooks/controls/useVolumeLock';
import VolumeLockNote from '@/features/bridge/VolumeLockNote/VolumeLockNote';
import { lockAttrs } from '@/features/bridge/VolumeLockNote/lockAttrs';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import IconButton from '@/ui/IconButton/IconButton';
import Segmented from '@/ui/Segmented/Segmented';
import Slider from '@/ui/Slider/Slider';
import Stepper from '@/ui/Stepper/Stepper';
import S from './ControlsCard.module.scss';

const NO_VALUE = '—';

/**
 * Controls card (navigation, volume, sleep | band, mode,
 * step | bandwidth, AGC | backlight, calibration — four columns on desktop,
 * so the card stays short enough for a laptop screen). The theme editor
 * moved to the status bar's Radio tools. The logic is the current
 * UI's ControlButtons', moved into shared hooks (src/hooks/controls), so the
 * rules carry over unchanged:
 *   - a group the firmware has not been verified to accept is hidden, not
 *     disabled, and a notice says so, with the firmware's docs a click away;
 *   - a paced firmware (Berndt) shows its countdown as a role="timer" (never a
 *     live region) that every command button describes itself with, and a
 *     separate polite region announces only the gate's state changes; a full
 *     queue is aria-disabled, never disabled;
 *   - a multi-press change is busy until the radio confirms it;
 *   - a section the device leaves out is explained here;
 *   - raw-text extra controls say where their reply lands.
 * This card also owns the H-key / Log reception listener (useLogEntryListener
 * must run in exactly one place).
 */
function ControlsCard() {
  const t = useTranslations('Controller.controls');
  const tb = useTranslations('ControlButtons');
  const ids = useId();
  const pacingId = `${ids}-pacing`;
  const terminalNoteId = `${ids}-terminal`;
  const { deviceStatus, capabilities, device: profile } = useDeviceStatusContext();
  const { serial, tuning, share, toast } = useDeviceControlContext();
  const connected = serial.connected;
  const status = connected ? deviceStatus : null;
  const extraControls = profile.extraControls;

  useLogEntryListener({ deviceStatus, showToast: toast.showToast });
  const gate = usePacingGate(pacingId);
  const { paced, gapSeconds, pacingMessage, pacingAnnouncement, gateProps } = gate;
  const { busy, emit, emitAndWait, emitDirectSetAndWait } = useCommandSender({ capabilities, profile, gate, showToast: toast.showToast });
  const disabled = !connected || tuning.tuningInProgress || busy;
  const volume = useVolumeControl({ deviceStatus: status, emitAndWait });
  // While the radio is shared the volume stays at 47/63 (ConnectionService
  // refuses every press); the controls say so instead of failing silently.
  const lock = useVolumeLock();
  const tl = useTranslations('Bridge.lock');
  const lockNoteId = `${ids}-vol-lock`;
  const volumeLock = lockAttrs(lock.locked, lockNoteId, gateProps?.['aria-describedby']);
  const { isVhfBand } = useSettingRoutes({ deviceStatus: status, capabilities, profile, emitAndWait, emitDirectSetAndWait });
  const groups = controlGroups(profile, capabilities);
  const omitted = omittedSectionNotesFor(profile);
  const terminalControls = extraControls.filter(control => control.result === 'terminal');
  const [sleep, setSleep] = useState('off');
  const dragging = useRef(false);

  const step = (label, prev, next, value, extra = {}) => (
    <div className={S.group} data-track="stepper">
      <h3 className={S.overline} id={`${ids}-${prev}`}>{t(label)}</h3>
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

  const actions = (
    <>
      <LogEntryButton connected={connected} className={S.headerButton} />
      <Button variant="ghost" icon={Share2} disabled={!connected || !deviceStatus} title={tb('shareConfigTitle')} onClick={share.shareCurrentConfig}>
        {t('shareConfig')}
      </Button>
    </>
  );

  return (
    <Card title={t('title')} density="compact" actions={actions} className={S.card} data-track-area="controls">
      {groups.someControlsHidden && (
        <p className={S.notice}>
          {tb('unverified.note')}
          {profile.docsUrl && <> <ExternalLink href={profile.docsUrl}>{tb('unverified.docsLink', { firmware: profile.label })}</ExternalLink></>}
        </p>
      )}
      {omitted.map(key => <p key={key} className={S.notice}>{tb(key)}</p>)}

      {paced && <p className={S.notice}>{tb('paced.note', { seconds: gapSeconds })}</p>}
      {/* role="timer", NOT a live region: the seconds change once a second. */}
      {paced && <p id={pacingId} className={S.pacedStatus} role="timer">{pacingMessage}</p>}
      {/* Only the gate's state changes are announced (usePacingGate). */}
      <p className={S.srOnly} role="status">{pacingAnnouncement}</p>

      <div className={S.columns}>
        <div className={S.column}>
          {groups.hasNavigation && (
            <div className={S.group} role="group" aria-labelledby={`${ids}-nav`}>
              <h3 className={S.overline} id={`${ids}-nav`}>{t('navigation')}</h3>
              <div className={S.dpad}>
                {groups.has('left') && <IconButton icon={ChevronLeft} variant="secondary" label={t('left')} data-repeatable="" disabled={disabled} {...gateProps} onClick={() => emit('left')} />}
                {groups.has('ok') && <Button className={S.ok} disabled={disabled} {...gateProps} onClick={() => emit('ok')}>{t('ok')}</Button>}
                {groups.has('right') && <IconButton icon={ChevronRight} variant="secondary" label={t('right')} data-repeatable="" disabled={disabled} {...gateProps} onClick={() => emit('right')} />}
              </div>
            </div>
          )}
          {groups.hasVolume && (
            <div className={S.group}>
              <h3 className={S.overline} id={`${ids}-vol`}>{lock.locked ? tl('heading') : t('volume')}</h3>
              <div className={S.volumeRow}>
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
                  className={S.slider}
                  onChange={(value, source) => {
                    if (lock.locked) return;
                    if (source === 'decrease') emit('volumeDown');
                    else if (source === 'increase') emit('volumeUp');
                    else if (dragging.current) volume.trackVolume(value);
                    else if (groups.hasVolumeRamp) volume.setVolumeTo(value);
                  }}
                />
                {groups.hasVolumeRamp && (
                  <IconButton
                    icon={volume.volumeValue === 0 ? VolumeX : Volume2}
                    label={volume.volumeValue === 0 ? t('unmute') : t('mute')}
                    disabled={disabled || (volume.volumeValue === 0 && volume.preMuteVolume == null)}
                    {...gateProps}
                    {...volumeLock}
                    onClick={lock.locked ? undefined : volume.toggleMute}
                  />
                )}
              </div>
              {lock.locked && <VolumeLockNote id={lockNoteId} />}
            </div>
          )}
          {capabilities.sleep && (
            <div className={S.group}>
              <h3 className={S.overline} id={`${ids}-sleep`}>{t('sleep')}</h3>
              <Segmented
                labelledBy={`${ids}-sleep`}
                value={sleep}
                onChange={value => {
                  if (disabled) return;
                  setSleep(value);
                  emit(value === 'on' ? 'sleepOn' : 'sleepOff');
                }}
                options={[{ value: 'on', label: t('sleepOn'), disabled }, { value: 'off', label: t('sleepOff'), disabled }]}
              />
            </div>
          )}
        </div>

        <div className={S.column}>
          {groups.hasBand && step('band', 'previousBand', 'nextBand', status?.bandName)}
          {groups.hasMode && step('mode', 'previousMode', 'nextMode', status?.mode, { disabled: isVhfBand })}
          {groups.hasStep && step('step', 'previousStep', 'nextStep', status?.stepIdx)}
        </div>

        <div className={S.column}>
          {groups.hasBandwidth && step('bandwidth', 'previousBandwidth', 'nextBandwidth', status?.bandwidthIdx)}
          {groups.hasAgc && (
            <div className={S.group} data-track="stepper">
              <h3 className={S.overline}>{t('agc')}</h3>
              <Stepper label={t('agc')} value={status?.agcIdx ?? NO_VALUE} previousLabel={t('agcDown')} nextLabel={t('agcUp')}
                disabled={disabled} buttonProps={gateProps} onPrevious={() => emit('agcDown')} onNext={() => emit('agcUp')} />
            </div>
          )}
        </div>

        <div className={S.column}>
          {groups.hasBacklight && (
            <div className={S.group} data-track="stepper">
              <h3 className={S.overline}>{t('backlight')}</h3>
              <Stepper label={t('backlight')} value={status?.brightness ?? NO_VALUE} previousLabel={t('backlightDown')} nextLabel={t('backlightUp')}
                disabled={disabled} buttonProps={gateProps} onPrevious={() => emit('backlightDown')} onNext={() => emit('backlightUp')} />
            </div>
          )}
          {capabilities.calibration && (
            <div className={S.group}>
              <h3 className={S.overline}>{t('calibration')}</h3>
              <Stepper label={t('calibration')} value={status?.bandCal ?? NO_VALUE} previousLabel={t('calibrationDown')} nextLabel={t('calibrationUp')}
                disabled={disabled} buttonProps={gateProps} onPrevious={() => emit('calibrationDown')} onNext={() => emit('calibrationUp')} />
            </div>
          )}
        </div>
      </div>

      {extraControls.length > 0 && (
        <div className={S.extra}>
          <h3 className={S.overline}>{t('extraControls')}</h3>
          {terminalControls.length > 0 && (
            <p id={terminalNoteId} className={S.notice}>
              {t('terminalResult', { controls: terminalControls.map(control => tb(control.labelKey)).join(', ') })}{' '}
              <Button variant="ghost" size="sm" icon={SquareTerminal} onClick={() => eventBus.emit('panel:open', 'terminal')}>{t('openTerminal')}</Button>
            </p>
          )}
          <div className={S.extraButtons}>
            {extraControls.map(control => (
              <Button
                key={control.command}
                size="sm"
                disabled={disabled}
                {...gateProps}
                aria-describedby={[gateProps?.['aria-describedby'], control.result === 'terminal' ? terminalNoteId : null].filter(Boolean).join(' ') || undefined}
                onClick={() => emit(control.command)}
              >
                {tb(control.labelKey)}
              </Button>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}

export default memo(ControlsCard);
