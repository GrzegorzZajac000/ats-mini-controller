'use client';

import { useEffect } from 'react';
import eventBus from '@/class/EventBus';
import useView from '../useView';
import { closeView, DEFAULT_VIEW } from '../viewStore';

/**
 * The phone sheets close by themselves: when a tune starts (every tune
 * returns to the Radio view, while the radio is still retuning; the event is
 * emitted by useTuning, a quick band chip and a Monster memory recall), and
 * whenever a sheet is asked for or left open without a radio (a sheet needs
 * one; a hash typed or linked meanwhile must not pop a sheet open later) or
 * that this radio does not have (`sheets`: Berndt has no memory list).
 */
export default function useSheetAutoClose(connected, sheets) {
  const view = useView();
  useEffect(() => {
    if (view !== DEFAULT_VIEW && (!connected || !sheets.includes(view))) closeView();
  }, [connected, sheets, view]);

  useEffect(() => {
    eventBus.on('radio:tuneStarted', closeView);
    return () => eventBus.off('radio:tuneStarted', closeView);
  }, []);
}
