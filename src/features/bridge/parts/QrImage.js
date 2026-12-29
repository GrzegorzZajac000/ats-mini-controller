'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { qrImage } from '@/bridge/host/qr';
import cx from '@/ui/cx';
import S from './parts.module.scss';

/**
 * The share link as a QR code: an <img> of an SVG that carries its own white
 * ground and quiet zone, so no theme can tint or invert it. Never the
 * password: only the link goes in. 4 CSS pixels per module (164 px for the
 * 41 modules of a version 4 code with its quiet zone, which phone cameras
 * read from a screen), sized from the code itself: a longer origin needs
 * version 5 or more, and a fixed size would no longer be whole pixels.
 */
export default function QrImage({ link, className }) {
  const t = useTranslations('Bridge.dialog');
  const { src, px } = useMemo(() => qrImage(link), [link]);
  // A data: URL generated here: next/image has nothing to optimise.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={t('qrAlt')} width={px} height={px} className={cx(S.qr, className)} />;
}
