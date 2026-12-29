// App code (not a port). The VFO mode a spot's Tune uses.
//
// The ATS rule (src/functions/spotToRadioMode.js) folds CW into USB because
// the radio has no CW mode; a VFO has one, so CW stays CW here. The rest is
// the same convention: digital modes are USB on every band (FT8 on 40 m is
// 7074 kHz USB), voice SSB follows the ham habit of LSB below 10 MHz and
// USB above, and a mode the feed leaves out or one this table does not know
// goes the same way as SSB. FM spots are narrow FM (repeaters, 10 m FM).

const DIGITAL = /^(FT8|FT4|JS8(CALL)?|WSPR|RTTY|PSK\d*|MFSK\d*|OLIVIA|VARAC|SSTV|DATA)$/;
const SIDEBAND_SPLIT_HZ = 10_000_000;

/**
 * @param {{ mode?: string|null, freqHz: number }} spot the reported mode and the spot's frequency
 * @returns {'cw'|'usb'|'lsb'|'am'|'nfm'} a VFO mode (src/sdr/tuning.js VFO_MODE_LABELS)
 */
export function sdrModeForSpot({ mode, freqHz }) {
  const reported = String(mode ?? '').trim().toUpperCase();
  if (reported === 'CW') return 'cw';
  if (reported === 'AM') return 'am';
  if (reported === 'FM') return 'nfm';
  if (reported === 'USB' || DIGITAL.test(reported)) return 'usb';
  if (reported === 'LSB') return 'lsb';
  return freqHz < SIDEBAND_SPLIT_HZ ? 'lsb' : 'usb';
}
