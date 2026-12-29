'use client';

import { Copy, Download, Link2, Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { track } from '@/analytics/track';
import saveScreenshot from '@/functions/saveScreenshot';
import { drawShareImage, SHARE_HEIGHT, SHARE_WIDTH } from '@/share/drawShareImage';
import scheduledStation from '@/share/scheduledStation';
import { shareFileName, shareLink, tuningText, utcText } from '@/share/shareContent';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Switch from '@/ui/Switch/Switch';
import S from './ShareDialog.module.scss';

const canShareFile = file => {
  try {
    return typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true;
  } catch {
    return false;
  }
};
const canCopyImage = () => typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function';

/**
 * "Share reception": the picture exactly as it will be sent, and the ways this
 * browser has to send it. The main button is the system's share sheet where it
 * takes files, else Copy image, else Download. Everything happens in the
 * browser; nothing goes to our server.
 */
export default function ShareDialog(props) {
  return (
    <HelpMessages>
      <ShareBody {...props} />
    </HelpMessages>
  );
}

function ShareBody({ item, open, onClose }) {
  const t = useTranslations('HelpShare');
  const [scheduled, setScheduled] = useState('');
  const [showStation, setShowStation] = useState(true);
  const [picture, setPicture] = useState(null);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState('');

  // A logbook entry brings its own name; a screenshot is looked up.
  useEffect(() => {
    if (item.station !== undefined) return undefined;
    let current = true;
    scheduledStation(item).then(name => { if (current) setScheduled(name); }, () => {});
    return () => { current = false; };
  }, [item]);

  const station = item.station ?? scheduled;
  // A name from a decoder was received, not looked up in the schedule.
  const stationText = station && showStation ? (item.stationReceived ? station : t('scheduled', { station })) : '';
  const tuning = tuningText(item);
  const signal = Number.isFinite(item.rssi) && Number.isFinite(item.snr) ? `RSSI ${item.rssi} dBµV · SNR ${item.snr} dB` : '';
  const time = utcText(item.utc);
  const link = shareLink(item);
  const address = new URL(link).host;
  const heading = t('cardHeading');
  const alt = [item.image ? t('screenAlt') : heading, tuning, stationText, ...(item.image ? [] : [item.bandName, signal]), time, address].filter(Boolean).join(', ');

  useEffect(() => {
    let current = true;
    let url = null;
    drawShareImage({ image: item.image, tuning, station: stationText, band: item.bandName, signal, heading, time, address }).then(blob => {
      if (!current) return;
      url = URL.createObjectURL(blob);
      const file = new File([blob], shareFileName(item), { type: 'image/png' });
      setPicture({ url, blob, file, shareable: canShareFile(file) });
      setFailed(false);
    }, () => { if (current) setFailed(true); });
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [item, tuning, stationText, signal, heading, time, address]);

  const run = async (action, done) => {
    if (!picture) return;
    setStatus('');
    try {
      await action();
      setStatus(done);
      track('feature_use', { feature: 'share_done' });
    } catch (error) {
      // Closing the system's share sheet is a choice, not a failure.
      if (error?.name !== 'AbortError') setStatus(t('failed'));
    }
  };
  const share = () => run(() => navigator.share({ files: [picture.file], text: [tuning, stationText, link].filter(Boolean).join(' · ') }), '');
  const copy = () => run(() => navigator.clipboard.write([new ClipboardItem({ 'image/png': picture.blob })]), t('copied'));
  const download = () => run(async () => saveScreenshot(picture.url, picture.file.name), t('downloaded'));
  const copyLink = async () => {
    setStatus('');
    try {
      await navigator.clipboard.writeText(link);
      setStatus(t('linkCopied'));
    } catch {
      setStatus(t('linkFailed', { link }));
    }
  };

  const waiting = picture ? undefined : true;
  const actions = [
    picture?.shareable && { id: 'share', icon: Share2, label: t('share'), onClick: share },
    canCopyImage() && { id: 'copy', icon: Copy, label: t('copyImage'), onClick: copy },
    { id: 'download', icon: Download, label: t('download'), onClick: download },
  ].filter(Boolean);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={Share2}
      size="md"
      footer={(
        <div className={S.actions} data-track-area="share">
          {actions.map((action, index) => (
            <Button
              key={action.id}
              variant={index === 0 ? 'primary' : 'secondary'}
              icon={action.icon}
              aria-disabled={waiting}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
          <Button variant="ghost" icon={Link2} onClick={copyLink}>{t('copyLink')}</Button>
        </div>
      )}
    >
      <div className={S.frame}>
        {picture && !failed && (
          // A blob: URL drawn a moment ago; next/image cannot optimise it.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={picture.url} alt={alt} width={SHARE_WIDTH} height={SHARE_HEIGHT} className={S.image} />
        )}
        {failed && <p role="alert" className={S.note}>{t('drawFailed')}</p>}
      </div>
      {station && <Switch label={t('showStation')} checked={showStation} onChange={setShowStation} />}
      <p className={S.note}>{t(item.image ? 'hint' : 'hintCard')}</p>
      <p className={S.status} role="status">{status}</p>
    </Dialog>
  );
}
