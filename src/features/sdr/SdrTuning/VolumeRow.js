'use client';

// App code (not a port).

import { memo, useId } from 'react';
import { SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import useView from '@/features/controller/useView';
import { SDR_STATUS } from '@/sdr/status';
import Button from '@/ui/Button/Button';
import IconButton from '@/ui/IconButton/IconButton';
import Slider from '@/ui/Slider/Slider';
import { showOnce } from '../failureToast';
import { useSdr } from '../SdrProvider/SdrProvider';
import S from './VolumeRow.module.scss';

// The −/+ buttons' step, as in the rail's Audio section: on a 0–100 scale a
// press of 1 is too small to be of use; the range keeps arrow steps of 1.
const VOLUME_STEP = 5;

/**
 * The phone Radio view's volume row: the active VFO's mute,
 * the master volume with its value, and "Receiver settings", which opens the
 * settings sheet (`sdrOpenSettings`, handled in the workspace). The volume is
 * the rail's Audio volume (`settings.volume`), here because the phone's
 * settings are a sheet away. Session state only, and memoised without props:
 * the 10 Hz meter ticks that re-render the VFO section beside it never reach
 * this row.
 *
 * "Receiver settings" opens a modal sheet, so it is a popup trigger
 * (aria-haspopup) expanded while that sheet is open, as the BottomBar's sheet
 * buttons are: the view `settings` with a streaming stick. The sheet needs
 * one (lost, reconnecting or stopping, the sheets close and none opens),
 * so without it the button is unavailable: aria-disabled, never native
 * `disabled` (a loss can land while focus is on it, and focus must not fall
 * to <body>), described by the reason shown under it, and a press says the
 * reason once (polite).
 *
 * @fires sdrOpenSettings `{}` on "Receiver settings": WorkspaceBody opens the
 *   settings (the sheet on a phone).
 */
function VolumeRow() {
  const t = useTranslations('SdrTune');
  const { activeVfo: vfo, service, settings, status } = useSdr();
  const { toast: { showToast } } = useDeviceControlContext();
  const reasonId = useId();
  const streaming = status === SDR_STATUS.RUNNING;
  const settingsOpen = useView() === 'settings' && streaming;
  const reason = t('settings.needsStream');
  return (
    <div className={S.row} data-sdr-volume-row="">
      <div className={S.volume}>
        {/* The active VFO's mute (the bar's on wider screens), named after
            it: beside the master volume a bare "Mute" would read as the
            receiver's. */}
        <IconButton
          icon={vfo.muted ? VolumeX : Volume2}
          label={t('mute.vfo', { id: vfo.id })}
          pressed={vfo.muted}
          onClick={() => service.setVfoMuted(vfo.id, !vfo.muted)}
        />
        <Slider
          label={t('volume.label')}
          labelHidden
          min={0}
          max={100}
          step={1}
          value={settings.volume}
          onChange={(value, source) => {
            if (source === 'range') service.setVolume(value);
            else service.setVolume(settings.volume + (source === 'increase' ? VOLUME_STEP : -VOLUME_STEP));
          }}
          valueText={t('volume.value', { v: settings.volume })}
          showValue
          className={S.slider}
        />
      </div>
      <Button
        icon={SlidersHorizontal}
        data-sdr-open-settings=""
        className={S.settings}
        aria-haspopup="dialog"
        aria-expanded={settingsOpen}
        aria-disabled={streaming ? undefined : 'true'}
        aria-describedby={streaming ? undefined : reasonId}
        onClick={() => {
          if (streaming) eventBus.emit('sdrOpenSettings', {});
          else showOnce(showToast, 'sdr-settings-needs-stream', reason, 'info');
        }}
      >
        {t('settings.open')}
      </Button>
      {!streaming && <p id={reasonId} className={S.reason}>{reason}</p>}
    </div>
  );
}

export default memo(VolumeRow);
