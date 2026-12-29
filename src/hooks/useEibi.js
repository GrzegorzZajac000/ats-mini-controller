'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import eventBus from '@/class/EventBus';
import eibiService from '@/services/EibiService';
import { t } from '@/i18n/t';
import { DEVICE_FAMILY_RTL_SDR, readDeviceFamily, useDeviceFamily } from '@/shell/deviceFamilyStore';

export default function useEibi() {
  const [stations, setStations] = useState(() => eibiService.getAll());
  const [meta, setMeta] = useState(() => eibiService.getMeta());
  const [refreshing, setRefreshing] = useState(false);
  const [refreshPhase, setRefreshPhase] = useState(null);
  const [refreshPct, setRefreshPct] = useState(0);
  const [error, setError] = useState(null);
  const family = useDeviceFamily();

  useEffect(() => {
    const onLoaded = ({ count, meta: m }) => {
      setStations(eibiService.getAll());
      setMeta(m || null);
      if (count > 0) setError(null);
    };
    const onStart = () => {
      setRefreshing(true);
      setRefreshPhase('download');
      setRefreshPct(0);
      setError(null);
    };
    const onProgress = ({ phase, pct }) => {
      setRefreshPhase(phase);
      setRefreshPct(typeof pct === 'number' ? pct : 0);
    };
    const onDone = ({ meta: m }) => {
      setRefreshing(false);
      setRefreshPhase(null);
      setRefreshPct(1);
      setStations(eibiService.getAll());
      setMeta(m || eibiService.getMeta());
    };
    const onError = ({ error: err }) => {
      setRefreshing(false);
      setRefreshPhase(null);
      setError(err || t('eibi.errors.refreshFailed'));
    };

    eventBus.on('eibi:loaded', onLoaded);
    eventBus.on('eibi:refreshStart', onStart);
    eventBus.on('eibi:refreshProgress', onProgress);
    eventBus.on('eibi:refreshDone', onDone);
    eventBus.on('eibi:refreshError', onError);

    return () => {
      eventBus.off('eibi:loaded', onLoaded);
      eventBus.off('eibi:refreshStart', onStart);
      eventBus.off('eibi:refreshProgress', onProgress);
      eventBus.off('eibi:refreshDone', onDone);
      eventBus.off('eibi:refreshError', onError);
    };
  }, []);

  // Starting the service downloads about 1 MB by itself when the cache is
  // empty or a week old. Never on the RTL-SDR side: the
  // controller page renders the overlays there too, and the schedule comes
  // only from the Stations tab's press. The store is read here, not the
  // rendered `family`: a fresh load with RTL-SDR stored hydrates one ATS
  // frame (the store's server snapshot), and that frame's effects run
  // before the re-render. `family` only re-runs this on a switch, so a
  // switch to ATS starts the service then (init() is single flight and
  // does nothing once it has run).
  useEffect(() => {
    if (readDeviceFamily() === DEVICE_FAMILY_RTL_SDR) return;
    eibiService.init().catch(() => { /* error already emitted */ });
  }, [family]);

  const refresh = useCallback(() => {
    eibiService.refresh({ force: true, reason: 'manual' }).catch(() => { /* surfaced via event */ });
  }, []);

  // Stable identity unless the contents change — the whole object is passed
  // as one prop to the memoized MemorySidebar, so a fresh literal per render
  // would defeat the memo.
  return useMemo(
    () => ({ stations, meta, refreshing, refreshPhase, refreshPct, error, refresh }),
    [stations, meta, refreshing, refreshPhase, refreshPct, error, refresh]
  );
}
