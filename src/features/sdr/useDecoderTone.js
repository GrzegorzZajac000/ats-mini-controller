'use client';

// App code (not a port).
// The tone a running `tones` decoder heard on one VFO:
// read from the service's own
// events, 'sdrDecoders' (which VFO the run reads) and 'sdrDecoder:tones'
// (its output, view.tone), only while the surface is shown. It imports
// nothing from SdrDecoders/ or SdrDecoderViews/: the VFO bar is in
// the workspace chunk, the tab is not.

import { useCallback, useMemo } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';
import { useStoreWhileShown } from './surfaceShown';

const TONES_ID = 'tones';

function subscribe(onChange) {
  eventBus.on('sdrDecoders', onChange);
  eventBus.on(`sdrDecoder:${TONES_ID}`, onChange);
  return () => {
    eventBus.off('sdrDecoders', onChange);
    eventBus.off(`sdrDecoder:${TONES_ID}`, onChange);
  };
}

const getServer = () => '';

const NO_RUN = Object.freeze({ running: false, tone: null });
const NO_TONE = Object.freeze({ running: true, tone: null });

/**
 * `{ running, tone }`: `running` while a `tones` run reads VFO `vfoId`;
 * `tone` (`{ kind: 'ctcss' | 'dcs', value, inverted }`) once it has
 * identified one, else null. The snapshot is a string key, so a publish
 * that keeps the same tone (its `sinceMs` and level move on) re-renders
 * nothing.
 */
export function useDecoderTone(vfoId) {
  const getSnapshot = useCallback(() => {
    const service = getService();
    const run = service?.getDecoderRuns?.()?.find(r => r.id === TONES_ID);
    if (!run || run.target?.kind !== 'vfo' || run.target.vfoId !== vfoId) return '';
    const tone = service.getDecoderOutput?.(TONES_ID)?.view?.tone;
    if (!tone || (tone.kind !== 'ctcss' && tone.kind !== 'dcs')) return 'run';
    return JSON.stringify([tone.kind, tone.value, tone.inverted === true]);
  }, [vfoId]);
  const key = useStoreWhileShown(subscribe, getSnapshot, getServer);
  return useMemo(() => {
    if (!key) return NO_RUN;
    if (key === 'run') return NO_TONE;
    const [kind, value, inverted] = JSON.parse(key);
    return Object.freeze({ running: true, tone: Object.freeze({ kind, value, inverted }) });
  }, [key]);
}
