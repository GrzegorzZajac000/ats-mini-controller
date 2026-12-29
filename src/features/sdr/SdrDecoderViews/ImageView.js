'use client';

// App code (not a port).

import { Download } from 'lucide-react';
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import { useSurfaceShown } from '../surfaceShown';
import { useSdrFormat } from '../useSdrFormat';
import { utcClock } from './viewFormat';
import S from './ImageView.module.scss';

// The canvas, drawn scanline by scanline: only the lines added since the
// last draw are put, unless the image started over (fewer lines, another
// size). The alt text is the only part that formats (counted in tests).
const ImageCanvas = memo(function ImageCanvas({ image, altText, canvasRef, id }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrDecoderViews');
  const drawn = useRef({ width: 0, height: 0, lines: 0 });
  const { width, height, lines, meta } = image;
  const facts = { mode: meta?.mode ?? '', width, height, lines };
  const own = Number.isFinite(meta?.startedAt) && Number.isFinite(meta?.freqHz)
    ? t('image.alt', { ...facts, time: utcClock(meta.startedAt), freq: fmt.freqMhz(meta.freqHz) })
    : t('image.altNoStart', facts);
  const alt = altText ? `${altText}. ${own}` : own;

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d');
    if (!ctx || typeof ImageData === 'undefined') return;
    const was = drawn.current;
    let from = was.lines;
    if (was.width !== width || was.height !== height || lines < was.lines) {
      ctx.clearRect(0, 0, width, height);
      from = 0;
    }
    const to = Math.min(lines, height);
    if (to > from) {
      const part = image.rgba.subarray(from * width * 4, to * width * 4);
      ctx.putImageData(new ImageData(part, width, to - from), 0, from);
    }
    drawn.current = { width, height, lines: to };
  }, [image, width, height, lines, canvasRef]);

  return (
    <canvas
      ref={canvasRef}
      id={id}
      role="img"
      aria-label={alt}
      width={width}
      height={height}
      className={S.canvas}
      style={{ aspectRatio: `${width} / ${height}`, maxInlineSize: `${width}px` }}
    />
  );
});

// The frame is height-capped (a long Meteor-M or WEFAX pass is thousands of
// lines) and scrolls vertically, so it is always a named, focusable group the
// keyboard can scroll (2.1.1). Always, not only once it overflows: a picture
// grows row by row, and a frame that turned focusable a render late was a
// scrollable region the keyboard could not reach (axe, tablet acceptance).
// The canvas keeps the full picture: Save PNG writes every pixel.

/**
 * A decoded picture: a progressive scanline canvas with
 * role="img" and alt text from the pass (mode, size, lines received, start
 * time, frequency; `altText` leads it when given), the progress as text,
 * and "Save PNG" (canvas.toBlob) only when `onSave(blob)` is given: the
 * caller gives it for L0 output only. Hidden, it keeps the picture it last
 * drew.
 */
export default function ImageView({ image, altText, onSave }) {
  const t = useTranslations('SdrDecoderViews');
  const shown = useSurfaceShown();
  const canvasRef = useRef(null);
  const canvasId = useId();
  const [kept, setKept] = useState(image);
  if (shown && kept !== image) setKept(image);
  const showing = shown ? image : kept;
  const [saveFailed, setSaveFailed] = useState(false);

  if (!showing || !(showing.width > 0) || !(showing.height > 0)) {
    return <p className={S.empty}>{t('image.empty')}</p>;
  }

  const save = () => {
    const canvas = canvasRef.current;
    if (!canvas?.toBlob) {
      setSaveFailed(true);
      return;
    }
    canvas.toBlob(blob => {
      setSaveFailed(!blob);
      if (blob) onSave(blob);
    }, 'image/png');
  };

  return (
    <figure className={S.root}>
      <div
        className={S.frame}
        tabIndex={0}
        role="group"
        aria-labelledby={canvasId}
      >
        <ImageCanvas image={showing} altText={altText} canvasRef={canvasRef} id={canvasId} />
      </div>
      <figcaption className={S.caption}>
        <span className={S.progress}>{t('image.progress', { lines: Math.min(showing.lines, showing.height), height: showing.height })}</span>
        {onSave ? <Button size="sm" variant="secondary" icon={Download} onClick={save}>{t('image.save')}</Button> : null}
      </figcaption>
      {saveFailed ? <p className={S.error}>{t('image.saveFailed')}</p> : null}
    </figure>
  );
}
