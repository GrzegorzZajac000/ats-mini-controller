'use client';

import { Camera, Gauge, Images, PictureInPicture2, Share2 } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import useDemo from '@/demo/useDemo';
import shotFacts from '@/functions/shotFacts';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import IconButton from '@/ui/IconButton/IconButton';
import Switch from '@/ui/Switch/Switch';
import useMediaQuery, { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { nextScreenState, screenStateKey, screenStateMemory, showsScreenshot } from '@/functions/screenState';
import { formatRssi, frequencyText, utcTime } from '../format';
import HeardShareButton from '../HeardShare/HeardShareButton';
import DeviceReadouts from './DeviceReadouts';
import LcdScreen from './LcdScreen';
import S from './RadioDisplayCard.module.scss';


/**
 * Radio display card: the radio's screen and every
 * reading, with capture, auto-capture, gallery, cockpit and mini window.
 *
 * Accessibility, as the current UI's DisplayPanel established it:
 *   - exactly ONE live region for captures, permanently mounted, fed only by
 *     useScreenshot's transitions (started / complete / failed);
 *   - the byte counters are not live regions (~80 updates per capture);
 *   - Capture stays focusable during its own capture (aria-disabled, and the
 *     handler refuses a second one) — `disabled` would drop focus to <body>;
 *   - the screenshot's alt text describes the radio's state.
 */
function RadioDisplayCard() {
  const t = useTranslations('Controller.display');
  const td = useTranslations('DisplayPanel');
  const { deviceStatus, capabilities } = useDeviceStatusContext();
  const { serial, screenshot: shot, pip } = useDeviceControlContext();
  const connected = serial.connected;
  const demo = useDemo();
  const status = connected ? deviceStatus : null;
  // Berndt's capture: slow, so no auto-capture, a warning and a Cancel.
  // Official 2.41+ also sends binary, but fast — it shows what hex does.
  const slowCapture = capabilities.screenshotSlow === true;
  const canCapture = Boolean(capabilities.screenshot);
  const last = shot.screenshotGallery.at(-1);
  // Screenshot or the drawn imitation (functions/screenState.js): adjusted
  // during render from the tracker's previous state, no effect and no extra
  // paint of a stale image.
  const auto = shot.autoScreenshot === true;
  const hasShot = Boolean(shot.screenshot) && connected;
  const [screenState, setScreenState] = useState(() => screenStateMemory.value);
  const nextState = nextScreenState(screenState, {
    auto, seq: shot.screenshotSeq ?? 0, hasShot, key: screenStateKey(status),
  });
  if (nextState !== screenState) setScreenState(nextState);
  const showShot = showsScreenshot(nextState, { auto, hasShot });
  useEffect(() => { screenStateMemory.value = screenState; }, [screenState]);
  // Phones: the screen comes first, then a row
  // of buttons and the auto-capture switch with its explanation. The card
  // only renders with a radio connected, so this never meets prerendered HTML.
  const phone = useMediaQuery(MOBILE_QUERY);

  const alt = status
    ? t('screenAlt', {
      freq: frequencyText(status.frequencyHz, status.mode),
      mode: status.mode ?? '—',
      band: status.bandName ?? '—',
      rssi: formatRssi(status.rssi),
    })
    : t('screenAltUnknown');

  const progressKB = shot.screenshotLoading && shot.screenshotProgress > 0 ? Math.round(shot.screenshotProgress / 1024) : null;
  const binaryProgress = shot.screenshotTotalBytes
    ? td('binaryTransfer.progress', { received: shot.screenshotProgress.toLocaleString(), total: shot.screenshotTotalBytes.toLocaleString() })
    : td('binaryTransfer.progressUnknownTotal', { received: shot.screenshotProgress.toLocaleString() });

  const captureButton = canCapture && (
    <Button
      variant="secondary"
      icon={Camera}
      disabled={!connected}
      aria-disabled={shot.screenshotLoading || undefined}
      data-track="capture"
      onClick={() => { if (!shot.screenshotLoading) eventBus.emit('screenshot'); }}
      className={phone ? S.captureWide : undefined}
    >
      {t('capture')}
    </Button>
  );
  // "Auto-capture", not "Auto": the switch takes a new screenshot after every
  // change on the radio.
  const autoSwitch = canCapture && !slowCapture && (
    <Switch
      label={t('autoCapture')}
      description={phone ? t('autoCaptureHint') : undefined}
      checked={shot.autoScreenshot}
      onChange={shot.setAutoScreenshot}
      className={phone ? S.autoRow : S.auto}
    />
  );
  const viewButtons = (
    <>
      <IconButton icon={Images} label={t('gallery', { count: shot.screenshotGallery.length })} disabled={!connected && shot.screenshotGallery.length === 0} onClick={() => eventBus.emit('gallery:open')} />
      <IconButton
        icon={Share2}
        label={t('share')}
        disabled={!connected || (!showShot && !status)}
        aria-disabled={demo || undefined}
        onClick={() => eventBus.emit('share:open', showShot && last
          ? { ...shotFacts.of(last.timestamp), image: last.data, utc: last.timestamp, demo }
          : { freqHz: status.frequencyHz, mode: status.mode, bandName: status.bandName, rssi: status.rssi, snr: status.snr, utc: Date.now(), demo })}
      />
      <IconButton icon={Gauge} label={t('cockpit')} disabled={!connected} onClick={() => eventBus.emit('cockpit:open')} />
      {pip.supported && (
        <IconButton icon={PictureInPicture2} label={t('miniWindow')} pressed={pip.isOpen} disabled={!connected && !pip.isOpen} onClick={pip.toggle} />
      )}
    </>
  );

  const actions = phone ? null : (
    <>
      {captureButton}
      {autoSwitch}
      {viewButtons}
    </>
  );

  return (
    <Card
      title={t('title')}
      titleAs="h2"
      density="compact"
      // When the screen was captured, as a short note by the title rather
      // than a line of its own under the screen.
      meta={showShot && last ? t('capturedShort', { time: utcTime(last.timestamp) }) : null}
      actions={actions}
      className={S.card}
      data-track-area="display"
    >
      {/* The one live region for captures (see above). */}
      <span className={S.srOnly} role="status">{shot.screenshotAnnouncement}</span>

      <div className={S.body}>
        <div className={S.screenColumn}>
          <figure className={S.screen} data-track="radio-screen">
            {showShot ? (
              // A data: URL of a 320×170 BMP; next/image cannot optimise it.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={shot.screenshot}
                alt={alt}
                width={320}
                height={170}
              />
            ) : (
              <LcdScreen status={status} message={!connected ? t('notConnected') : (!deviceStatus ? t('waiting') : null)} />
            )}
            {shot.screenshotLoading && !slowCapture && progressKB !== null && (
              // A byte counter, not a status message: no role here.
              <span className={S.progress}>{td('progressKB', { value: progressKB })}</span>
            )}
          </figure>
          <HeardShareButton status={status} sparse={capabilities.statusStream === 'sparse'} />
        </div>
        {phone && (
          <div className={S.phoneActions}>
            <div className={S.phoneButtons}>
              {captureButton}
              {viewButtons}
            </div>
            {autoSwitch}
          </div>
        )}
        <DeviceReadouts deviceStatus={status} sparseStatus={connected && capabilities.statusStream === 'sparse'} />
      </div>

      {slowCapture && (
        <div className={S.binary}>
          {!shot.screenshotLoading && <p className={S.note}>{td('binaryTransfer.warning')}</p>}
          <p className={S.binaryRow}>
            {/* A running total, not a status message: not a live region. */}
            <span>{shot.screenshotLoading ? binaryProgress : ''}</span>
            {shot.screenshotLoading && (
              <Button size="sm" onClick={shot.cancelScreenshot} aria-label={td('binaryTransfer.cancelAriaLabel')}>
                {td('binaryTransfer.cancel')}
              </Button>
            )}
          </p>
          <p className={S.note}>{td('binaryTransfer.autoUnavailable')}</p>
        </div>
      )}

    </Card>
  );
}

// Re-renders with every status frame (~2 Hz) through its own context
// subscription; memo keeps unrelated parent renders out.
export default memo(RadioDisplayCard);
