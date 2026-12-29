'use client';

// App code (not a port).

import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import DecoderMenu from '../SdrDecoderViews/DecoderMenu';
import { useSdrFormat } from '../useSdrFormat';
import { joinReason } from './channelJoin';

const MAX_RUNS = 4; // MAX_DECODER_RUNS (registry.js), kept here: the UI never imports the registry

/** Why an entry cannot start now, in words, or null. */
function reasonFor(t, fmt, item, { runningIds, runCount, runById, iqHz }) {
  if (runningIds.has(item.id)) {
    // A running multi-channel entry takes "Decode here"'s frequency as a new channel.
    if (!item.needs?.channels) return t('reasons.running');
    const why = joinReason(item, runById.get(item.id), iqHz);
    return why ? t(`reasons.${why.key}`, { ...why.values, span: fmt.compactHz(why.values.spanHz ?? 0) }) : null;
  }
  if (runCount >= MAX_RUNS) return t('reasons.limit');
  const fit = item.feedable;
  if (fit.ok) return null;
  if (fit.reason === 'rate') {
    const needs = item.needs ?? {};
    // A captureIq entry (DAB+) takes exactly one rate.
    if (item.tap === 'captureIq' && needs.rateHz > 0) return t('reasons.rateExact', { rate: fmt.rateExact(needs.rateHz) });
    const hz = Math.max(needs.minCaptureRateHz ?? 0, item.tap === 'iq' ? Math.max(needs.rateHz ?? 0, needs.bwHz ?? 0) : 0);
    return t('reasons.rate', { rate: fmt.rate(hz) });
  }
  if (fit.reason === 'mode') {
    const modes = item.tap === 'composite' ? ['WFM'] : item.tap === 'fm' ? ['NFM'] : (item.needs?.modes ?? []).map(m => m.toUpperCase());
    return t('reasons.mode', { modes: modes.join(' / ') });
  }
  // A capture entry (ADS-B at 1090 MHz) outside says where to centre.
  if (fit.reason === 'outside' && item.tap === 'capture' && Number.isFinite(item.needs?.fixedHz)) {
    return t('reasons.centreOn', { freq: fmt.freqMhzExact(item.needs.fixedHz) });
  }
  return t(`reasons.${fit.reason === 'outside' || fit.reason === 'hopping' ? fit.reason : 'noVfo'}`);
}

// How near "Decode here"'s frequency an entry's usual frequency must be
// (its fixedHz or one of its hintHz) for the menu to offer it first: half
// its bandwidth, at least a 25 kHz channel's half.
const HINT_REACH_HZ = 12_500;
function usualHere(item, freqHz) {
  if (!Number.isFinite(freqHz)) return false;
  const reach = Math.max(HINT_REACH_HZ, (item.needs?.bwHz ?? 0) / 2);
  const usual = [...(Number.isFinite(item.needs?.fixedHz) ? [item.needs.fixedHz] : []), ...(item.hintHz ?? [])];
  return usual.some(hz => Math.abs(hz - freqHz) <= reach);
}

/**
 * "Add decoder": every entry `listDecoders()` offers, as a
 * disclosure menu (DecoderMenu, MenuButton's twin: Tab through the items, Escape closes, focus
 * back on the button). An entry the capture cannot feed now stays listed,
 * focusable and aria-disabled, with its reason shown and read ("Needs
 * 2 MS/s or more", "Needs a WFM VFO", "Outside the capture"); one already
 * running, or a fifth run, says so too. Each item's description names what
 * it reads: the active VFO for an audio or composite tap, the frequency for
 * an iq tap (Decode here's, else the active VFO's).
 */
export default function AddDecoderMenu({ items, activeVfo, iqFreqHz, runs, notRunning, onStart }) {
  const t = useTranslations('SdrDecoders');
  const fmt = useSdrFormat();
  const runningIds = new Set(runs.map(r => r.id));
  const runById = new Map(runs.map(r => [r.id, r]));
  const iqHz = iqFreqHz ?? activeVfo?.freqHz ?? null;
  const context = { runningIds, runCount: runs.length, runById, iqHz };
  // "Decode here": the entries usual at that frequency come first, and say so.
  const here = iqFreqHz !== null && iqFreqHz !== undefined ? items.filter(item => usualHere(item, iqFreqHz)) : [];
  const ordered = here.length > 0 ? [...here, ...items.filter(item => !here.includes(item))] : items;
  const menuItems = ordered.map(item => {
    const reason = notRunning ? t('reasons.notRunning') : reasonFor(t, fmt, item, context);
    // A capture entry (ADS-B) names its frequency and the rate it decodes
    // best at (reliably only at 2.4 MS/s, its needs.rateHz).
    const joins = item.needs?.channels && runningIds.has(item.id);
    const reads = joins
      ? t('tap.addChannel', { freq: fmt.freqMhzExact(iqHz ?? 0) })
      : item.tap === 'capture'
      ? t('tap.capture', { freq: fmt.freqMhzExact(item.needs?.fixedHz ?? 0), rate: fmt.rate(item.needs?.rateHz ?? 0) })
      : item.tap === 'iq'
        ? t('tap.iq', { freq: fmt.freqMhzExact(item.needs?.fixedHz ?? iqFreqHz ?? activeVfo?.freqHz ?? 0) })
        : t(`tap.${item.tap}`, { id: activeVfo?.id ?? '' });
    const description = here.includes(item) ? t('usualHere', { reads }) : reads;
    return {
      id: item.id,
      label: t(`names.${item.titleKey}`),
      description,
      onSelect: () => onStart(item),
      ...(reason ? { disabledReason: reason } : {}),
    };
  });
  return (
    <DecoderMenu
      label={t('add')}
      icon={Plus}
      variant="secondary"
      items={menuItems}
      rootProps={{ 'data-sdr-decoders-add': '' }}
    />
  );
}
