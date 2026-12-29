'use client';

import { Download, Images, Share2, Trash2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import saveScreenshot from '@/functions/saveScreenshot';
import shotFacts from '@/functions/shotFacts';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import EmptyState from '@/ui/EmptyState/EmptyState';
import IconButton from '@/ui/IconButton/IconButton';
import { utcTime } from '@/features/controller/format';
import S from './GalleryDialog.module.scss';

/**
 * Screenshot gallery: the captures
 * of this visit as a list of tiles (image, UTC time, download, remove),
 * newest first. Share opens ShareHost's dialog over this one. "Clear all…" asks first, in a stacked alertdialog, since it
 * cannot be undone. Captures live in memory only (useScreenshot, FIFO-capped).
 */
export default function GalleryDialog({ open, onClose, screenshots, onRemove, onClear }) {
  const t = useTranslations('Controller.overlays.gallery');
  const [confirming, setConfirming] = useState(false);
  const cancelRef = useRef(null);
  const newestFirst = [...screenshots].reverse();

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={t('title')}
        titleIcon={Images}
        headerExtra={screenshots.length > 0 && (
          <Badge>{t('count', { count: screenshots.length, max: config.screenshot.galleryMaxItems })}</Badge>
        )}
        size="lg"
        footer={(
          <>
            <p className={S.kept}>{t('kept')}</p>
            {screenshots.length > 0 && (
              <Button variant="ghost" icon={X} onClick={() => setConfirming(true)}>{t('clearAll')}</Button>
            )}
            <Button variant="primary" onClick={onClose}>{t('done')}</Button>
          </>
        )}
      >
        {newestFirst.length === 0 ? (
          <EmptyState icon={Images} title={t('emptyTitle')} description={t('emptyBody')} />
        ) : (
          <ul className={S.grid} data-track-area="gallery">
            {newestFirst.map(item => {
              const time = utcTime(item.timestamp);
              return (
                <li key={item.timestamp} className={S.tile}>
                  {/* Plain <img>: next/image adds nothing for data: URLs. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={item.data} alt={t('alt', { time: `${time} UTC` })} width={320} height={170} className={S.image} data-track="gallery-image" />
                  <div className={S.meta}>
                    <span className={S.time}>{time}</span>
                    <IconButton
                      icon={Share2}
                      size="sm"
                      label={t('share', { time: `${time} UTC` })}
                      aria-disabled={item.demo || undefined}
                      onClick={() => eventBus.emit('share:open', { ...shotFacts.of(item.timestamp), image: item.data, utc: item.timestamp, demo: item.demo })}
                    />
                    <IconButton
                      icon={Download}
                      size="sm"
                      label={t('save', { time: `${time} UTC` })}
                      onClick={() => saveScreenshot(item.data, `ats-screenshot-${item.timestamp}.bmp`)}
                    />
                    <IconButton icon={X} size="sm" label={t('remove', { time: `${time} UTC` })} onClick={() => onRemove(item.timestamp)} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Dialog>

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        role="alertdialog"
        title={t('clearTitle')}
        titleIcon={Trash2}
        titleIconTone="danger"
        description={t('clearBody', { count: screenshots.length })}
        size="sm"
        initialFocusRef={cancelRef}
        footer={(
          <>
            <Button ref={cancelRef} variant="ghost" onClick={() => setConfirming(false)}>{t('cancel')}</Button>
            <Button
              variant="danger"
              onClick={() => {
                onClear();
                setConfirming(false);
              }}
            >
              {t('clearConfirm')}
            </Button>
          </>
        )}
      />
    </>
  );
}
