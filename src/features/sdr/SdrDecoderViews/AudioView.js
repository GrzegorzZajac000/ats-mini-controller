'use client';

// App code (not a port).

import { memo, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import { useSurfaceShown } from '../surfaceShown';
import { useSdrFormat } from '../useSdrFormat';
import S from './AudioView.module.scss';

const NOW_FIELDS = ['serviceId', 'label', 'dls', 'codec', 'sampleRateHz', 'sbr', 'ps', 'status', 'slideshow'];
const ROW_FIELDS = ['label', 'ensembleLabel', 'pty', 'bitrateKbps', 'codec', 'encrypted'];

function sameFields(a, b, fields) {
  if (a === b) return true;
  if (!a || !b) return false;
  return fields.every(f => a[f] === b[f]);
}

/** The codec in words: AAC-LC, HE-AAC (SBR) or HE-AAC v2 (SBR + PS); MP2 and data by name. */
function codecName(t, now) {
  if (!now?.codec) return null;
  if (now.codec !== 'aac') return t(`audio.codecNames.${now.codec === 'mp2' ? 'mp2' : 'data'}`);
  return t(`audio.codecNames.${now.ps ? 'hev2' : now.sbr ? 'he' : 'lc'}`);
}

const SlideCanvas = memo(function SlideCanvas({ slide, label }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext?.('2d');
    if (!ctx || typeof ImageData === 'undefined') return;
    ctx.putImageData(new ImageData(slide.rgba, slide.width, slide.height), 0, 0);
  }, [slide]);
  return (
    <canvas
      ref={ref}
      role="img"
      aria-label={label}
      width={slide.width}
      height={slide.height}
      className={S.slide}
      style={{ aspectRatio: `${slide.width} / ${slide.height}`, maxInlineSize: `${slide.width}px` }}
    />
  );
});

// The facts and the text: the only part that formats (counted in tests).
const Facts = memo(function Facts({ now, row, ensemble, statusId }) {
  const t = useTranslations('SdrDecoderViews');
  const fmt = useSdrFormat();
  const cells = row?.cells ?? {};
  const label = now?.label ?? cells.label ?? t('none');
  const ensembleLabel = ensemble?.ensembleLabel ?? cells.ensembleLabel;
  const codec = codecName(t, now ?? { codec: cells.codec });
  const status = now?.status ?? (cells.encrypted ? 'encrypted' : 'idle');
  const rate = Number.isFinite(now?.sampleRateHz) ? fmt.compactHz(now.sampleRateHz) : null;
  const facts = [
    ['service', label],
    ensembleLabel ? ['ensemble', ensembleLabel] : null,
    cells.pty ? ['pty', cells.pty] : null,
    Number.isFinite(cells.bitrateKbps) ? ['bitrate', t('audio.kbps', { value: fmt.number(cells.bitrateKbps, 0) })] : null,
    codec ? ['codec', rate ? t('audio.codecLine', { codec, rate }) : codec] : null,
  ].filter(Boolean);
  return (
    <dl className={S.facts}>
      {facts.map(([key, value]) => (
        <div key={key}><dt>{t(`audio.${key}`)}</dt><dd>{value}</dd></div>
      ))}
      <div>
        <dt>{t('audio.status')}</dt>
        <dd id={statusId}>{t.has(`audio.statusValues.${status}`) ? t(`audio.statusValues.${status}`) : status}</dd>
      </div>
    </dl>
  );
}, (a, b) => sameFields(a.now, b.now, NOW_FIELDS) && sameFields(a.row?.cells, b.row?.cells, ROW_FIELDS)
  && a.ensemble?.ensembleLabel === b.ensemble?.ensembleLabel && a.statusId === b.statusId);

/**
 * A decoder's now-playing panel: the service, its ensemble,
 * PTY, bit rate, codec ("HE-AAC v2 · 48 kHz") and audio status as text; the
 * Listen switch (role="switch": its PCM becomes the mix); the DLS text
 * in a plain paragraph (it ticks, so no live region) with "Read the text",
 * which puts a copy that stays as it was into a focused paragraph; the
 * slideshow, if any, as an image named by the service. Hidden, it keeps
 * what it last showed and renders nothing for new output.
 *
 * Props: `nowPlaying` (the decoder's { serviceId, label, dls, codec,
 * sampleRateHz, sbr, ps, status, slideshow? } or null), `row` (the table row
 * of the chosen service, or null), `ensemble` ({ ensembleLabel } or null),
 * `listen` (the run's Listen), `canListen` (this service can play),
 * `onListen(on)`.
 */
function AudioView({ nowPlaying, row, ensemble, listen, canListen, onListen }) {
  const t = useTranslations('SdrDecoderViews');
  const uid = useId();
  const headingId = `${uid}-heading`;
  const statusId = `${uid}-status`;
  const shown = useSurfaceShown();
  const [kept, setKept] = useState({ nowPlaying, row, ensemble });
  if (shown && (kept.nowPlaying !== nowPlaying || kept.row !== row || kept.ensemble !== ensemble)) setKept({ nowPlaying, row, ensemble });
  const now = shown ? nowPlaying : kept.nowPlaying;
  const shownRow = shown ? row : kept.row;
  const shownEnsemble = shown ? ensemble : kept.ensemble;
  const [copy, setCopy] = useState(null);
  const copyRef = useRef(null);
  const focusCopy = useRef(false);
  useLayoutEffect(() => {
    if (focusCopy.current && copy !== null) {
      focusCopy.current = false;
      copyRef.current?.focus();
    }
  }, [copy]);

  if (!now && !shownRow) {
    return (
      <section className={S.root} aria-labelledby={headingId}>
        <h4 id={headingId} className={S.heading}>{t('audio.title')}</h4>
        <p className={S.empty}>{t('audio.none')}</p>
      </section>
    );
  }
  const name = now?.label ?? shownRow?.cells?.label ?? '';
  const dls = now?.dls ?? '';
  const press = () => {
    if (!canListen) return;
    onListen?.(!listen);
  };
  const readText = () => {
    focusCopy.current = true;
    setCopy(dls || t('audio.noText'));
  };
  const slide = now?.slideshow;

  return (
    <section className={S.root} aria-labelledby={headingId}>
      <h4 id={headingId} className={S.heading}>{t('audio.title')}</h4>
      <Facts now={now} row={shownRow} ensemble={shownEnsemble} statusId={statusId} />
      <div className={S.listenRow}>
        <button
          type="button"
          role="switch"
          className={S.switch}
          aria-checked={listen ? 'true' : 'false'}
          aria-disabled={canListen ? undefined : 'true'}
          aria-describedby={canListen ? undefined : statusId}
          aria-label={t('audio.listenName', { name })}
          onClick={press}
        >
          <span className={S.track} aria-hidden="true"><span className={S.thumb} /></span>
          <span>{t('audio.listen')}</span>
        </button>
      </div>
      <div className={S.text}>
        <p className={S.label}>{t('audio.text')}</p>
        <p className={S.dls}>{dls || t('audio.noText')}</p>
        <Button variant="ghost" size="sm" onClick={readText}>{t('audio.readText')}</Button>
        {copy !== null && (
          <p ref={copyRef} tabIndex={-1} className={S.copy} data-testid="sdr-audio-text-copy">
            {t('audio.textCopy')} {copy}
          </p>
        )}
      </div>
      {slide && slide.width > 0 && slide.height > 0 && (
        <SlideCanvas slide={slide} label={t('audio.slideshow', { name })} />
      )}
    </section>
  );
}

export default memo(AudioView, (a, b) => sameFields(a.nowPlaying, b.nowPlaying, NOW_FIELDS)
  && sameFields(a.row?.cells, b.row?.cells, ROW_FIELDS)
  && a.ensemble?.ensembleLabel === b.ensemble?.ensembleLabel
  && a.listen === b.listen && a.canListen === b.canListen && a.onListen === b.onListen);
