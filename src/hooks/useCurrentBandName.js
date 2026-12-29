'use client';
import { useState, useEffect } from 'react';
import eventBus from '@/class/EventBus';

/**
 * The radio's live band NAME only — never the whole device status. Built for
 * MemorySidebar (via its SpotsTab), which must NOT gain a dependency on the
 * ~2 Hz status stream (see DeviceStatusContext.js/DeviceControlContext.js's
 * own comments: MemorySidebar is deliberately kept off that path so it does
 * not re-render twice a second along with every other status-context
 * consumer).
 *
 * This works because `setState` bails out of re-rendering when the new value
 * is the same primitive as the last one (`Object.is` equality) — a band name
 * is a plain string, and it changes far less often than the status stream
 * ticks, so this hook's consumer only actually re-renders on a real band
 * change, not on every frame. Subscribing to the full DeviceStatusContext
 * instead would not have this property: that context's own `value` object is
 * a fresh reference every tick (by design — see that file's header comment),
 * so ANY consumer of it re-renders every ~500 ms regardless of which field it
 * reads, because plain React Context has no per-field selector.
 * @returns {string} the current band name, or '' before any status frame.
 */
export default function useCurrentBandName() {
  const [bandName, setBandName] = useState('');

  useEffect(() => {
    const handleSerialLog = data => setBandName(data?.bandName || '');
    eventBus.on('serialLog', handleSerialLog);
    return () => eventBus.off('serialLog', handleSerialLog);
  }, []);

  return bandName;
}
