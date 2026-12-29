'use client';

// App code (not a port).

import { memo, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import { useSdrFormat } from '../useSdrFormat';
import S from './LrptView.module.scss';

const GROW_ROWS = 256;

/**
 * The composites the received planes allow: each
 * channel in grey, and with three channels or more "RGB" from the first
 * three in APID order and one swapped variant (B and R exchanged).
 * → [{ key, planes: [names] }].
 */
export function compositesOf(planes) {
  const names = Object.keys(planes ?? {})
    .filter(n => planes[n]?.lines > 0)
    .sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')));
  const out = names.map(n => ({ key: n, planes: [n] }));
  if (names.length >= 3) {
    const [r, g, b] = names;
    out.push({ key: 'rgb', planes: [r, g, b] }, { key: 'rgbSwap', planes: [b, g, r] });
  }
  return out;
}

/**
 * Turns the planes of one composite into RGBA rows, converting only the
 * rows that arrived since the last call (the cache is the caller's ref).
 * → { width, height, lines, rgba, meta } for ImageView, or null.
 */
export function compositeImage(planes, composite, cache) {
  const src = composite?.planes.map(n => planes?.[n]).filter(Boolean);
  if (!src || src.length !== composite.planes.length) return null;
  const width = src[0].width;
  if (src.some(p => p.width !== width)) return null;
  const lines = Math.min(...src.map(p => p.lines));
  let c = cache.current;
  if (!c || c.key !== composite.key || c.width !== width || lines < c.lines) c = { key: composite.key, width, lines: 0, rgba: new Uint8ClampedArray(0) };
  const need = width * lines * 4;
  if (c.rgba.length < need) {
    const grown = new Uint8ClampedArray(width * Math.ceil(lines / GROW_ROWS) * GROW_ROWS * 4);
    grown.set(c.rgba.subarray(0, width * c.lines * 4));
    c.rgba = grown;
  }
  const [r, g = r, b = r] = src.map(p => p.data);
  for (let i = width * c.lines, o = i * 4; i < width * lines; i++, o += 4) {
    c.rgba[o] = r[i];
    c.rgba[o + 1] = g[i];
    c.rgba[o + 2] = b[i];
    c.rgba[o + 3] = 255;
  }
  c.lines = lines;
  cache.current = c;
  return { width, height: lines, lines, rgba: c.rgba.subarray(0, need), meta: { mode: 'LRPT' } };
}

// The decoder's state in words: plain text, never a live region (the tab announces status changes).
const Status = memo(function Status({ lrpt, truncated }) {
  const t = useTranslations('SdrDecoderMeteor');
  const fmt = useSdrFormat();
  if (!lrpt) return null;
  const parts = [t(`status.${lrpt.status}`)];
  if (lrpt.mode) parts.push(t.has(`modes.${lrpt.mode}`) ? t(`modes.${lrpt.mode}`) : lrpt.mode);
  if (lrpt.satellite) parts.push(lrpt.satellite);
  if (Number.isFinite(lrpt.freqOffsetHz) && lrpt.status !== 'searching') parts.push(t('offset', { value: fmt.number(lrpt.freqOffsetHz / 1000, 1, 1) }));
  if (Number.isFinite(lrpt.framesOk)) parts.push(t('frames', { ok: lrpt.framesOk, bad: lrpt.framesBad ?? 0 }));
  return (
    <>
      <p className={S.status}>{parts.join(' · ')}</p>
      {truncated || lrpt.truncated ? <p className={S.status}>{t('truncated')}</p> : null}
    </>
  );
});

/**
 * Meteor-M LRPT pictures: the planes that the decoder assembles
 * (`planes`: { apid64: { width, lines, data } … }, read only), shown one
 * composite at a time through ImageView (its canvas, alt text and Save PNG).
 * `onSave(blob, compositeKey)` only for L0 output. Lazy: its own chunk.
 *
 * `Picture` is the card's ImageView, handed in rather than imported: a lazy
 * chunk that imports a module only the decoders UI chunk had makes Turbopack
 * split that module into a new shared chunk (+1.4 KB gzip on the decoders
 * tab, measured; the shared-chunk re-split trap).
 */
function LrptView({ Picture, planes, truncated, lrpt, name, onSave }) {
  const t = useTranslations('SdrDecoderMeteor');
  const composites = useMemo(() => compositesOf(planes), [planes]);
  const [chosen, setChosen] = useState(null);
  const composite = composites.find(c => c.key === chosen) ?? composites[0] ?? null;
  // The composite's RGBA rows, kept between renders (a plain holder, written only by compositeImage).
  const [cache] = useState(() => ({ current: null }));
  const image = useMemo(() => compositeImage(planes, composite, cache), [planes, composite, cache]);
  const label = key => (key === 'rgb' || key === 'rgbSwap' ? t(`composite.${key}`) : t('composite.channel', { apid: key.replace(/\D/g, '') }));
  const save = onSave && composite ? blob => onSave(blob, composite.key) : undefined;
  return (
    <div className={S.root}>
      <Status lrpt={lrpt} truncated={truncated} />
      {composites.length > 1 && (
        <div role="group" aria-label={t('composite.label')} className={S.choices}>
          {composites.map(c => (
            <Button key={c.key} size="sm" variant={c === composite ? 'primary' : 'ghost'} pressed={c === composite} onClick={() => setChosen(c.key)}>
              {label(c.key)}
            </Button>
          ))}
        </div>
      )}
      <Picture key={composite?.key ?? 'none'} image={image} altText={composite ? `${name} · ${label(composite.key)}` : name} onSave={save} />
    </div>
  );
}

export default memo(LrptView);
