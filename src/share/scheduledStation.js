import eibiService from '@/services/EibiService';
import isOnAirNow from '@/functions/isOnAirNow';
import matchEibiStation from '@/functions/matchEibiStation';

/**
 * The station EiBi's schedule has on `freqHz` at `utc`, or ''. Reads the copy
 * the browser already has (peek), so sharing never downloads the schedule.
 */
export default async function scheduledStation({ freqHz, utc }) {
  if (!Number.isFinite(freqHz) || freqHz > 30e6) return '';
  const at = new Date(utc);
  const minutes = at.getUTCHours() * 60 + at.getUTCMinutes();
  const day = at.getUTCDay() || 7;
  const stations = await eibiService.peek();
  return matchEibiStation((stations ?? []).filter(s => isOnAirNow(s, minutes, day, at)), freqHz, utc);
}
