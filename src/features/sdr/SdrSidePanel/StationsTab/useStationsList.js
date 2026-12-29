'use client';

// App code (not a port). What the Stations tab lists, worked out in the side
// panel itself (the tab's count sits in the panel's tablist, which shows
// while another tab is open): the cached EiBi schedule (sdrEibi.js, never a
// download), filtered by useEibiList (search, kHz range, sort by frequency,
// no grouping), then the stations on the air now plus those starting within
// the hour.

import { useLayoutEffect, useMemo, useState } from 'react';
import { minutesUntilStart } from '@/functions/eibiSchedule';
import isOnAirNow from '@/functions/isOnAirNow';
import useEibiList, { SW_BANDS } from '@/hooks/stations/useEibiList';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { useSdrEibi } from '../../stations/sdrEibi';

/** A station starting this many minutes from now is listed, with "in N min". */
export const SOON_MINUTES = 60;

// SW_BANDS is the ATS band table below 30 MHz: the broadcast bands overlap
// the ALL range, the amateur bands and CB, which "This band" leaves out.
const NOT_BROADCAST = new Set(['ALL', '160M', '80M', '40M', '30M', '20M', '17M', '15M', '12M', '10M', 'CB']);
export const BROADCAST_BANDS = SW_BANDS.filter(band => !NOT_BROADCAST.has(band.key));

/**
 * The broadcast band that holds `freqHz`, or null. The table's ranges
 * overlap (49M runs 5–7 MHz, 60M 4–5.1 MHz), so the narrowest one wins.
 */
export function broadcastBandAt(freqHz) {
  let best = null;
  for (const band of BROADCAST_BANDS) {
    if (freqHz < band.minHz || freqHz > band.maxHz) continue;
    if (!best || band.maxHz - band.minHz < best.maxHz - best.minHz) best = band;
  }
  return best;
}

// The tab's own choices, kept across a remount (the panel collapsed and
// reopened, the language switch). Session state: never stored.
const DEFAULT_VIEW = Object.freeze({ search: '', chip: 'all', source: 'eibi' });
const view = { ...DEFAULT_VIEW };

/** Tests only: back to the defaults. */
export function resetStationsView() {
  Object.assign(view, DEFAULT_VIEW);
}

// "6070", "942" or "6.07": a frequency, matched against the kHz value (an
// integer part up to 30 reads as MHz). useEibiList's search reads names,
// languages, targets and countries only, so a frequency never reaches it.
const FREQ_QUERY = /^\d+([.,]\d*)?$/;
function matchesFrequency(record, query) {
  const text = query.replace(',', '.');
  if (text.includes('.') && Number.parseInt(text, 10) <= 30) {
    return (record.freqKHz / 1000).toFixed(3).startsWith(text);
  }
  return String(record.freqKHz).includes(text);
}

const khzFloor = hz => String(Math.floor(hz / 1000));
const khzCeil = hz => String(Math.ceil(hz / 1000));

/**
 * @returns {{ eibi: object, rows: { record: object, onAir: boolean, startsIn: number|null }[],
 *   count: number|undefined, search: string, setSearch: (q: string) => void,
 *   chip: 'inview'|'band'|'all', setChip: (c: string) => void, band: object|null,
 *   bandBlocked: boolean, source: 'eibi' }}
 */
export default function useStationsList() {
  const eibi = useSdrEibi();
  const { activeVfo, settings } = useSdr();
  const list = useEibiList(eibi.stations);
  const { setFreqMin, setFreqMax, setOnAirOnly, setGroupDuplicates, setSearchInput, utcMin, utcDay } = list;
  const [search, setSearchState] = useState(view.search);
  const [chip, setChipState] = useState(view.chip);
  const source = view.source;

  const band = broadcastBandAt(activeVfo.freqHz);
  const query = search.trim();
  const freqQuery = FREQ_QUERY.test(query);

  let range = ['', ''];
  if (chip === 'inview') {
    range = [khzFloor(settings.view.centerHz - settings.view.widthHz / 2), khzCeil(settings.view.centerHz + settings.view.widthHz / 2)];
  } else if (chip === 'band' && band) {
    range = [khzFloor(band.minHz), khzCeil(band.maxHz)];
  }
  const [minKhz, maxKhz] = range;

  // The list's own defaults (on air only, grouped) do not fit this tab: set
  // before the first paint, as is the remembered search.
  useLayoutEffect(() => {
    setOnAirOnly(false);
    setGroupDuplicates(false);
  }, [setOnAirOnly, setGroupDuplicates]);
  useLayoutEffect(() => {
    setSearchInput(freqQuery ? '' : query);
  }, [setSearchInput, freqQuery, query]);
  useLayoutEffect(() => {
    setFreqMin(minKhz);
    setFreqMax(maxKhz);
  }, [setFreqMin, setFreqMax, minKhz, maxKhz]);

  const bandBlocked = chip === 'band' && !band;
  // `sorted` holds groups until the effect above turns grouping off.
  const flat = list.groupDuplicates ? null : list.sorted;
  const rows = useMemo(() => {
    if (!flat || bandBlocked) return [];
    const out = [];
    for (const record of flat) {
      if (freqQuery && !matchesFrequency(record, query)) continue;
      const onAir = isOnAirNow(record, utcMin, utcDay);
      const startsIn = onAir ? null : minutesUntilStart([record], utcMin, utcDay);
      if (onAir || (startsIn !== null && startsIn <= SOON_MINUTES)) out.push({ record, onAir, startsIn });
    }
    return out;
  }, [flat, bandBlocked, freqQuery, query, utcMin, utcDay]);

  const setSearch = text => {
    view.search = text;
    setSearchState(text);
  };
  // "This band" without a broadcast band is unavailable: the chip refuses.
  const setChip = value => {
    if (value === 'band' && !band) return;
    view.chip = value;
    setChipState(value);
  };

  return {
    eibi,
    rows,
    count: eibi.status === 'ready' ? rows.length : undefined,
    search,
    setSearch,
    chip,
    setChip,
    band,
    bandBlocked,
    source,
  };
}
