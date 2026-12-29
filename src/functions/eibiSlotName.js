import { BAND_ORDER, findBandOrderIndex } from '@/const/bands';
import { matchEibiStation } from '@/functions/matchEibiStation';

// A name for a memory slot from the EiBi schedule. Before firmware 2.42 the
// radio stores only band, frequency and mode (2.42 adds a name of the user's
// own, which slotTitle below prefers), so a slot shows its frequency unless a broadcast
// in the schedule sits on the same frequency (±1 kHz, as matchEibiStation)
// inside the slot's band. Which station: the one on the air now (narrowest
// window, matchEibiStation's rule); otherwise the one name every broadcast on
// that frequency shares. Several different names and none on the air: no
// name, since a guess would be a wrong label half the time.

const TOLERANCE_KHZ = 1;

/** stations → Map(rounded kHz → records), built once per schedule. */
export function indexEibiByKHz(stations) {
  const index = new Map();
  for (const rec of stations ?? []) {
    if (!rec?.station) continue;
    const key = Math.round(rec.freqKHz);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(rec);
  }
  return index;
}

/** '' or the station name for { band, frequency (Hz), mode }. */
export function eibiNameForSlot(index, slot, nowMs) {
  if (!index?.size || !slot?.frequency || slot.mode === 'FM') return '';
  const bandIdx = findBandOrderIndex(slot.band, slot.frequency);
  if (bandIdx < 0) return '';
  const band = BAND_ORDER[bandIdx];
  const khz = slot.frequency / 1000;
  const candidates = [];
  for (let k = Math.round(khz) - TOLERANCE_KHZ; k <= Math.round(khz) + TOLERANCE_KHZ; k++) {
    for (const rec of index.get(k) ?? []) {
      const hz = rec.freqKHz * 1000;
      if (Math.abs(rec.freqKHz - khz) <= TOLERANCE_KHZ && hz >= band.minHz && hz <= band.maxHz) candidates.push(rec);
    }
  }
  if (!candidates.length) return '';
  const onAir = matchEibiStation(candidates, slot.frequency, nowMs);
  if (onAir) return onAir;
  const names = new Set(candidates.map(rec => rec.station));
  return names.size === 1 ? candidates[0].station : '';
}

/**
 * What a slot is called: the name stored on the radio (firmware 2.42+) when
 * it has one, else the EiBi station on its frequency, else ''. `fromEibi`
 * says which, so the UI can tell the user a name came from the schedule.
 * @returns {{ name: string, fromEibi: boolean }}
 */
export function slotTitle(index, slot, nowMs) {
  if (slot?.name) return { name: slot.name, fromEibi: false };
  const name = eibiNameForSlot(index, slot, nowMs);
  return { name, fromEibi: Boolean(name) };
}
