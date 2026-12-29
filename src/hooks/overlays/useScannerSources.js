'use client';

import { useEffect, useMemo, useState } from 'react';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import latLonToGrid4 from '@/functions/latLonToGrid4';
import {
  dxcToScanEntries,
  eibiFilteredToScanEntries,
  potaToScanEntries,
  pskToScanEntries,
  slotsToScanEntries,
} from '@/functions/scanEntries';
import spotToRadioMode from '@/functions/spotToRadioMode';
import useGeolocation from '@/hooks/useGeolocation';
import usePskLive from '@/hooks/usePskLive';
import useSpotsFeed from '@/hooks/useSpotsFeed';

export const SCAN_SOURCES = ['memory', 'eibi', 'pota', 'dxc', 'psk'];
export const EIBI_SCAN_MAX = 100;

/**
 * The station scanner's candidate lists, one per source: memory slots, the
 * filtered EiBi list (EventBus 'eibi:filtered'), POTA and DX cluster spots,
 * PSK Reporter live spots near the visitor's grid. A spot feed fetches or
 * streams only while its source is the one on screen (`active` and
 * `source`). `hint` is the message key (ScannerModal namespace) that says why
 * the current source cannot scan yet, or null. Shared by the current UI's
 * ScannerModal and the redesign's ScannerDialog; moved here unchanged.
 */
export default function useScannerSources({ active, source, connected, memorySlots }) {
  const [eibiFiltered, setEibiFiltered] = useState([]);

  // Track the filtered EiBi list (live from page mount, so it's ready before the
  // stations body mounts — its own subscription would miss the last emit).
  useEffect(() => {
    const onFiltered = list => setEibiFiltered(Array.isArray(list) ? list : []);
    eventBus.on('eibi:filtered', onFiltered);
    return () => eventBus.off('eibi:filtered', onFiltered);
  }, []);

  const pota = useSpotsFeed('/api/pota', config.spots.potaRefreshMs, active && source === 'pota');
  const dxc = useSpotsFeed('/api/dxc', config.spots.dxcRefreshMs, active && source === 'dxc');
  const geo = useGeolocation();
  const grid4 = useMemo(
    () => (geo.location ? latLonToGrid4(geo.location.latitude, geo.location.longitude) : null),
    [geo.location]
  );
  const psk = usePskLive(grid4, active && source === 'psk');

  const slotEntries = useMemo(() => slotsToScanEntries(memorySlots), [memorySlots]);
  const eibiEntries = useMemo(() => eibiFilteredToScanEntries(eibiFiltered), [eibiFiltered]);
  const potaEntries = useMemo(() => potaToScanEntries(pota.data, spotToRadioMode), [pota.data]);
  const dxcEntries = useMemo(() => dxcToScanEntries(dxc.data, spotToRadioMode), [dxc.data]);
  const pskEntries = useMemo(() => pskToScanEntries(psk.spots, spotToRadioMode), [psk.spots]);

  const eibiCount = eibiFiltered.length;
  const entriesBySource = { memory: slotEntries, eibi: eibiEntries, pota: potaEntries, dxc: dxcEntries, psk: pskEntries };
  const entries = eibiCount >= EIBI_SCAN_MAX && source === 'eibi' ? [] : entriesBySource[source];

  const hint = !connected ? 'connectDeviceFirst'
    : source === 'memory' && slotEntries.length === 0 ? 'noMemorySlots'
    : source === 'eibi' && eibiCount === 0 ? 'openEibiFilter'
    : source === 'eibi' && eibiCount >= EIBI_SCAN_MAX ? 'filterEibiUnder100'
    : source === 'pota' && pota.loading && !pota.data ? 'loadingSpots'
    : source === 'dxc' && dxc.loading && !dxc.data ? 'loadingSpots'
    : source === 'psk' && !grid4 ? 'pskNeedsLocation'
    : source === 'psk' && pskEntries.length === 0 ? 'pskWaiting'
    : ((source === 'pota' && pota.data?.length === 0) || (source === 'dxc' && dxc.data?.length === 0)) ? 'noSpots'
    : null;

  const counts = {
    memory: slotEntries.length,
    eibi: eibiCount,
    pota: potaEntries.length,
    dxc: dxcEntries.length,
    psk: pskEntries.length,
  };

  return { entries, hint, counts };
}
