'use client';

// App code (not a port).
import { Unplug } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { utcTime } from '@/features/controller/format';
import Button from '@/ui/Button/Button';
import { useSdrCapabilities } from '../useSdrCapabilities';
import S from './SdrDock.module.scss';

/** "12:44:10 UTC" from the loss's ISO time ('unknown' when it has none). */
export function lossTime(loss) {
  const ms = Date.parse(loss?.at ?? '');
  return Number.isFinite(ms) ? utcTime(ms) : 'unknown';
}

/** The lost sentence: a stick that went away, or a file that can no longer be read. */
export function lostBodyKey(file, loss) {
  if (file) return loss?.recordingSaved ? 'lost.fileBodyRecording' : 'lost.fileBody';
  return loss?.recordingSaved ? 'lost.bodyRecording' : 'lost.body';
}

/**
 * The lost block of the dock's panel: the stick went away while a
 * content page showed the dock. Reconnect reopens it in place (the stick
 * needs no bootstrap, unlike the ATS radio, whose dock sends the user to
 * the controller page). The alert is the title and the sentence, once per
 * loss: the dock keys this block on the loss's `at`, which survives the
 * reopen, so a Reconnect does not announce it again. The buttons and the
 * polite note stay outside the alert so they are not read with it; the
 * note's region is always in the page, so its first text is announced.
 * Reconnect only for a source found again by vid:pid:serial (WebUSB). A
 * file session says "The recording can no longer be read" and has
 * no Reconnect; "Open the receiver" (the panel's footer) leads to the
 * receiver page, whose lost banner opens another file.
 */
export default function DockLost({ lost, onClose }) {
  const t = useTranslations('SdrDock');
  const { loss, busy, note, canReconnect, reconnect } = lost;
  const time = lossTime(loss);
  const file = useSdrCapabilities().transport === 'file';
  return (
    <div className={S.lost} data-sdr-dock-lost="">
      <div role="alert" className={S.lostText}>
        <p className={S.lostTitle}>
          <Unplug className={S.lostIcon} aria-hidden="true" />
          {t(file ? 'lost.fileTitle' : 'lost.title')}
        </p>
        <p className={S.lostBody}>{t(lostBodyKey(file, loss), { time })}</p>
      </div>
      <div className={S.lostActions}>
        {canReconnect && (
          <Button variant="primary" loading={busy} onClick={reconnect} data-sdr-dock-reconnect="">
            {t('lost.reconnect')}
          </Button>
        )}
        <Button variant="ghost" onClick={onClose} data-sdr-dock-close="">{t('lost.close')}</Button>
      </div>
      <p role="status" className={S.lostNote}>{noteText(t, lost)}</p>
    </div>
  );
}

export function noteText(t, { note, canReconnect }) {
  if (!canReconnect) return '';
  if (note === 'notPlugged') return t('lost.notPlugged');
  if (note === 'pluggedBack') return t('lost.pluggedBack');
  return '';
}
