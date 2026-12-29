'use client';

import { useEffect, useState } from 'react';
import eventBus from '@/class/EventBus';
import eibiService from '@/services/EibiService';

const EMPTY = Object.freeze([]);

/**
 * The EiBi schedule for the radio dock, never downloaded from here: what
 * EibiService already holds or IndexedDB has (peek(), as the search palette
 * reads it). A content page must not start a 1 MB download because a radio
 * is connected; the controller's Stations tab does that, and this list
 * follows when it lands.
 */
export default function useEibiPeek(enabled) {
  const [stations, setStations] = useState(EMPTY);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const load = () => {
      eibiService.peek().then(list => {
        if (alive) setStations(list?.length ? list : EMPTY);
      });
    };
    load();
    eventBus.on('eibi:loaded', load);
    eventBus.on('eibi:refreshDone', load);
    return () => {
      alive = false;
      eventBus.off('eibi:loaded', load);
      eventBus.off('eibi:refreshDone', load);
    };
  }, [enabled]);
  return stations;
}
