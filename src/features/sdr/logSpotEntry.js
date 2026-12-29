// App code (not a port).
// What "Add to log" (SdrDecoderViews/LogSpotButton.js) loads on
// its press, through ONE import() of this file: the Logbook service and the
// band table. One lazy entry, not two: a second import() site re-split the
// pages' shared chunks (+271 B gzip on /en/guides, the shared-chunk re-split trap).
import logbookService from '@/services/LogbookService';
import { findBandForFrequency, toDeviceBandName } from '@/const/bands';

/** The band name the band table gives an FT8 dial (USB), '' without one. */
export function bandNameFor(freqHz) {
  const band = findBandForFrequency(freqHz, null, 'USB');
  return band ? toDeviceBandName(band.name) : '';
}

export { logbookService };
