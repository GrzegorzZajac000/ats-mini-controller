'use client';

// App code (not a port).

import { ChevronDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { segmentsInView } from '@/sdr/bandplan';
import { airTuning } from '@/sdr/aviation/tuning.js';
import Button from '@/ui/Button/Button';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useAviationLabels } from '../stations/aviationLabels';
import { useTuneGuard } from '../tuneFailure';
import { useSdrFormat } from '../useSdrFormat';
import S from './BandPlanList.module.scss';

/** The translated label of a band-plan segment (`t` is the SdrBandPlan translator). */
export function bandLabel(t, segment) {
  return t(`labels.${segment.key}`);
}

// The band plan's MHz params ("145.500") in the page's decimal sign, with
// their own digits (pl "145,500").
const DECIMAL_PARAM = /^\d+\.(\d+)$/;
function localParams(params, fmt) {
  if (!params || !fmt) return params ?? {};
  return Object.fromEntries(Object.entries(params).map(([key, value]) => {
    const match = typeof value === 'string' ? DECIMAL_PARAM.exec(value) : null;
    return [key, match ? fmt.number(Number(value), match[1].length) : value];
  }));
}

/** The translated detail of a segment, or null when it has none. */
export function bandDetail(t, segment, fmt) {
  return segment.detailKey ? t(`details.${segment.detailKey}`, localParams(segment.detailParams, fmt)) : null;
}

// 145206000 -> "145.206", 145562500 -> "145.5625": MHz without trailing
// zeros (de "145,206").
const mhz = (hz, fmt) => fmt.number(hz / 1e6, 0, 4);

// A wide view lists dozens of segments, and a screen reader walks them all
// before the next control: the first few show, the rest sit behind a
// toggle (one list, so a screen reader still counts them as one).
const SHOWN = 6;

/**
 * The ICAO channel name of a carrier the aviation labels hold (the channel rule read
 * backwards), in MHz: an 8.33 kHz channel's carrier sits 0, 8 333.33 or
 * 16 666.67 Hz into its 25 kHz block and is named block + 5, 10 or 15 kHz
 * (132 008 333 Hz is "132.010"); a 25 kHz channel or a literal frequency is
 * its own value. Null for the literal case: the caller shows the exact Hz.
 */
export function airChannelMhz(freqHz, spacing) {
  if (spacing === 25) return freqHz / 1e6;
  if (spacing !== 8.33) return null;
  const block = Math.floor(freqHz / 25_000) * 25_000;
  const into = freqHz - block;
  const k = into < 4_167 ? 5 : into < 12_500 ? 10 : 15;
  return (block + k * 1_000) / 1e6;
}

/**
 * The text twin of the spectrum's airport-label strip: the labels
 * the Aviation body publishes that lie in the view, in frequency order, one
 * list with the first SHOWN rows and "Show all" for the rest, each row a
 * button that tunes the active VFO as the Aviation body does (AM, 6 kHz on
 * an 8.33 kHz channel and 8 on a 25 kHz one, airTuning). Nothing at all
 * while the Aviation body publishes no label. The same focus rule as the
 * band plan's toggle.
 */
function AirportGroup({ loHz, hiHz }) {
  const labels = useAviationLabels();
  return labels.length === 0 ? null : <AirportRows labels={labels} loHz={loHz} hiHz={hiHz} />;
}

function AirportRows({ labels, loHz, hiHz }) {
  const t = useTranslations('SdrBandPlan');
  const fmt = useSdrFormat();
  const { service, activeVfo } = useSdr();
  const guard = useTuneGuard();
  const inView = labels.filter(l => l.freqHz >= loHz && l.freqHz <= hiHz);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const headingRef = useRef(null);
  const toggleFocused = useRef(false);
  const hasToggle = inView.length > SHOWN;
  useLayoutEffect(() => {
    if (hasToggle || !toggleFocused.current) return;
    toggleFocused.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current?.focus();
  }, [hasToggle]);

  const tune = label => {
    if (!service || !activeVfo) return;
    const vfoId = activeVfo.id;
    const { freqHz, mode, bandwidth, stepHz } = airTuning({ hz: label.freqHz, spacing: label.spacing });
    guard(async () => {
      await service.tune(vfoId, freqHz);
      const vfo = service.vfos.find(v => v.id === vfoId);
      if (!vfo) return;
      if (vfo.mode !== mode || vfo.bandwidth !== bandwidth) service.setVfoMode(vfoId, mode, bandwidth);
      if (stepHz && vfo.stepHz !== stepHz) service.setVfoStep(vfoId, stepHz);
    }, vfoId, freqHz);
    eventBus.emit('radio:tuneStarted', { freqHz });
  };

  const row = label => {
    const mhzValue = airChannelMhz(label.freqHz, label.spacing);
    const channel = mhzValue === null ? fmt.freqMhzExact(label.freqHz) : fmt.number(mhzValue, 3, 3);
    const spacing = label.spacing === 8.33 ? t('air.spacing833') : label.spacing === 25 ? t('air.spacing25') : t('air.spacingNone');
    return (
      <li key={`${label.freqHz}-${label.text}`} className={S.item}>
        <button type="button" className={S.airRow} onClick={() => tune(label)} data-air-row="">
          {t('air.row', { label: label.text, channel })}
          <VisuallyHidden>{`, ${spacing}`}</VisuallyHidden>
        </button>
      </li>
    );
  };

  return (
    <section className={S.plan} data-testid="sdr-airport-frequencies">
      <h3 ref={headingRef} tabIndex={-1} className={S.title}>{t('air.title')}</h3>
      {inView.length === 0 && <p className={S.note}>{t('air.none')}</p>}
      {inView.length > 0 && (
        <ul id={listId} className={S.list}>{inView.slice(0, open ? inView.length : SHOWN).map(row)}</ul>
      )}
      {hasToggle && (
        <Button
          variant="ghost"
          size="sm"
          iconEnd={ChevronDown}
          className={open ? `${S.toggle} ${S.toggleOpen}` : S.toggle}
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(value => !value)}
          onFocus={() => { toggleFocused.current = true; }}
          onBlur={event => {
            if (document.hasFocus() && event.currentTarget.isConnected) toggleFocused.current = false;
          }}
        >
          {t('air.showAll', { count: inView.length })}
        </Button>
      )}
    </section>
  );
}

/**
 * The text twin of the spectrum's aria-hidden band strip: exactly the
 * segments the strip draws for the view, in frequency order, in the page's
 * language. A plain list, not live: it changes when the view or the region
 * does, which the user caused. Beyond SHOWN segments the rest are behind
 * "Show all {count} segments" (still exactly the strip's segments). If a
 * recentre leaves SHOWN or fewer while that toggle has focus, the toggle
 * goes and focus moves to the heading (tabIndex -1), never <body>.
 */
export default function BandPlanList() {
  const t = useTranslations('SdrBandPlan');
  const fmt = useSdrFormat();
  const { settings } = useSdr();
  const { centerHz, widthHz } = settings.view;
  const segments = settings.bandPlan
    ? segmentsInView(settings.region, centerHz - widthHz / 2, centerHz + widthHz / 2)
    : [];

  const [open, setOpen] = useState(false);
  const listId = useId();
  const headingRef = useRef(null);
  const toggleFocused = useRef(false);
  const hasToggle = segments.length > SHOWN;
  useLayoutEffect(() => {
    if (hasToggle || !toggleFocused.current) return;
    toggleFocused.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current?.focus();
  }, [hasToggle]);

  const row = seg => {
    const detail = bandDetail(t, seg, fmt);
    const values = { from: mhz(seg.fromHz, fmt), to: mhz(seg.toHz, fmt), label: bandLabel(t, seg) };
    return (
      <li key={`${seg.fromHz}-${seg.key}`} className={S.item}>
        {detail ? t('rowDetail', { ...values, detail }) : t('row', values)}
      </li>
    );
  };

  return (
    <>
      <section className={S.plan}>
        <h3 ref={headingRef} tabIndex={-1} className={S.title}>{t('title')}</h3>
        {!settings.bandPlan && <p className={S.note}>{t('off')}</p>}
        {settings.bandPlan && segments.length === 0 && <p className={S.note}>{t('none')}</p>}
        {segments.length > 0 && (
          <ul id={listId} className={S.list}>{segments.slice(0, open ? segments.length : SHOWN).map(row)}</ul>
        )}
        {hasToggle && (
          <Button
            variant="ghost"
            size="sm"
            iconEnd={ChevronDown}
            className={open ? `${S.toggle} ${S.toggleOpen}` : S.toggle}
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(value => !value)}
            onFocus={() => { toggleFocused.current = true; }}
            onBlur={event => {
              // Switching apps keeps the flag; the toggle may still go.
              if (document.hasFocus() && event.currentTarget.isConnected) toggleFocused.current = false;
            }}
          >
            {t('showAll', { count: segments.length })}
          </Button>
        )}
      </section>
      <AirportGroup loHz={centerHz - widthHz / 2} hiHz={centerHz + widthHz / 2} />
    </>
  );
}
