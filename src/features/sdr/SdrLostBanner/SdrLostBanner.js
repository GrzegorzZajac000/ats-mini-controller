'use client';

// App code (not a port).
import { Send } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { utcTime } from '@/features/controller/format';
import Button from '@/ui/Button/Button';
import { useOpenIqFile } from '../SdrIqFile/useOpenIqFile';
import useReconnectLost from '../useReconnectLost';
import { useSdrCapabilities } from '../useSdrCapabilities';
import S from './SdrLostBanner.module.scss';

/**
 * "RTL-SDR disconnected", above the workspace grid while
 * the stick is lost or being reopened. The alert is the title and body only,
 * once per loss (the workspace keys this component on the loss time, which
 * survives the reopen, so Reconnect does not announce it again); the buttons
 * and the polite note stay outside it so they are not read again with it.
 * The note's region is always in the page (empty and out of the layout), so
 * its first text is announced. Reconnect reopens the same stick without the
 * picker; when it is not there the note says to plug it back in. A stick
 * without a serial number may lose its browser grant on a real replug, so
 * then the picker connect is offered as well.
 *
 * Reconnect, "Choose the stick" and the replug notes exist only for a
 * source found again by vid:pid:serial, a WebUSB device (`canReconnect`);
 * any other source shows the alert and "Open recordings".
 *
 * An IQ file (transport 'file') that can no longer be read (moved,
 * changed on disk, its drive gone) says so in its own words, with "Open
 * another file" (the connect card's flow) and "Close" (the session ends,
 * back to the card); "Open recordings" stays only when a capture of it was
 * saved. "Open another file" carries `data-sdr-reconnect`: it is this
 * banner's way back, so the workspace's focus rescue lands on it.
 *
 * "Send a report" (policy 3.13) sits last in both cases; the report dialog
 * hands focus back to it.
 *
 * Focus: the spectrum goes inert with the loss; if focus was inside it, it
 * moves to Reconnect (or "Open another file"), or to "Open recordings" when
 * there is neither (never to <body>). What happens to focus when the reopen
 * ends (frequency field, connect card) is the workspace's job: this banner
 * is gone by then.
 */
export default function SdrLostBanner() {
  const t = useTranslations('SdrConnect.errors');
  const tf = useTranslations('SdrIqFile');
  const tr = useTranslations('Report');
  const { loss, busy, note, canReconnect, reconnect, chooseStick, deviceInfo, service } = useReconnectLost();
  const isFile = useSdrCapabilities().transport === 'file';
  const iq = useOpenIqFile();
  const reconnectRef = useRef(null);
  const anotherRef = useRef(null);
  const recordingsRef = useRef(null);

  useLayoutEffect(() => {
    const spectrum = document.querySelector('[data-testid="sdr-spectrum-section"]');
    if (spectrum?.contains(document.activeElement)) (reconnectRef.current ?? anotherRef.current ?? recordingsRef.current)?.focus();
  }, []);

  const ms = Date.parse(loss?.at ?? '');
  const time = Number.isFinite(ms) ? `${utcTime(ms)} UTC` : 'unknown';
  const noSerial = !deviceInfo?.serialNumber;
  const showRecordings = !isFile || Boolean(loss?.recordingSaved);

  return (
    <div className={S.banner} data-testid="sdr-lost-banner" data-source={isFile ? 'file' : undefined}>
      <div role="alert" className={S.text}>
        {isFile ? (
          <>
            <p className={S.title}>{tf('lost.title')}</p>
            <p className={S.body}>{tf(loss?.recordingSaved ? 'lost.bodyRecording' : 'lost.body', { time })}</p>
          </>
        ) : (
          <>
            <p className={S.title}>{t('lostTitle')}</p>
            <p className={S.body}>{t(loss?.recordingSaved ? 'lostBodyRecording' : 'lostBody', { time })}</p>
          </>
        )}
      </div>
      <div className={S.actions}>
        {canReconnect && (
          <Button ref={reconnectRef} variant="primary" loading={busy} onClick={reconnect} data-sdr-reconnect="">{t('reconnect')}</Button>
        )}
        {canReconnect && note === 'notPlugged' && noSerial && (
          <Button variant="secondary" loading={busy} onClick={chooseStick}>{t('chooseStick')}</Button>
        )}
        {isFile && (
          <>
            <Button
              ref={anotherRef}
              variant="primary"
              loading={iq.opening}
              data-sdr-reconnect=""
              onClick={event => { if (!iq.opening) iq.openPicker(event.currentTarget); }}
            >
              {tf('lost.openAnother')}
            </Button>
            <Button variant="secondary" onClick={() => { Promise.resolve(service?.disconnect()).catch(() => {}); }}>{tf('lost.close')}</Button>
          </>
        )}
        {showRecordings && (
          <Button
            ref={recordingsRef}
            variant="secondary"
            data-sdr-open-recordings=""
            onClick={() => eventBus.emit('sdrOpenOutput', { tab: 'recordings' })}
          >
            {t('openRecordings')}
          </Button>
        )}
        {/* A hang or a lost stick throws nothing to report from: the one
            channel that needs no consent (policy 3.13). Last, so Reconnect
            keeps the first-focus slot. */}
        <Button
          variant="secondary"
          icon={Send}
          aria-haspopup="dialog"
          onClick={() => eventBus.emit('report:open', { source: 'connect_failed', error: { name: 'lost' } })}
        >
          {tr('action')}
        </Button>
        {isFile && iq.input}
      </div>
      {isFile && iq.dialog}
      <p role="status" className={S.note}>
        {!canReconnect ? '' : note === 'notPlugged' ? t('notPlugged') : note === 'pluggedBack' ? t('pluggedBack') : ''}
      </p>
    </div>
  );
}
