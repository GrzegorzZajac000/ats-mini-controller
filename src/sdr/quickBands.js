// App code (not a port).
//
// The tune keypad's quick bands: one chip per
// band, each tuning the active VFO to the band's anchor with the band's mode,
// width and step. The facts come from the published band plans, written out
// here: the IARU Region 1 VHF/UHF band plan (2 m and 70 cm FM calling
// frequencies), the ITU marine VHF channel table (Radio Regulations
// Appendix 18: channel 16, distress and calling), the aeronautical
// emergency frequency (121.5 MHz), the PMR446 channel plan (channel 1 at
// 446.00625 MHz, 12.5 kHz apart) and the 433 MHz ISM / SRD band (433.05–
// 434.79 MHz, centred on 433.92). Values are the receiver's own: each width
// is one of its mode's presets and each step one of the Step select's
// (src/sdr/tuning.js), pinned by tests/unit/sdrQuickBands.test.js. Labels
// live in the SdrTuneSheet namespace (`bands.<id>`).
//
// ADS-B 1090 MHz is left out until the decoders land:
// before them the frequency gives nothing to hear.

/**
 * @typedef {{ id: string, freqHz: number, mode: string, bandwidthHz: number, stepHz: number }} QuickBand
 * @type {readonly QuickBand[]}
 */
export const QUICK_BANDS = Object.freeze([
  // Broadcast FM: mid-band, the 200 kHz broadcast width, the 100 kHz raster.
  { id: 'fm', freqHz: 100_000_000, mode: 'wfm', bandwidthHz: 200_000, stepHz: 100_000 },
  // Airband AM on the emergency frequency; the 8.33 kHz channel raster.
  // 6 kHz holds the voice of an 8.33 kHz channel without its neighbours.
  { id: 'air', freqHz: 121_500_000, mode: 'am', bandwidthHz: 6_000, stepHz: 8_330 },
  // 2 m FM calling; Region 1 FM channels are 12.5 kHz apart.
  { id: 'twoMetre', freqHz: 145_500_000, mode: 'nfm', bandwidthHz: 12_500, stepHz: 12_500 },
  // Marine channel 16; the channels are 25 kHz apart with ±5 kHz deviation,
  // wider than the 12.5 kHz NFM default.
  { id: 'marine', freqHz: 156_800_000, mode: 'nfm', bandwidthHz: 25_000, stepHz: 25_000 },
  // PMR446 channel 1. The channels sit at 446.00625 + n × 12.5 kHz. The step
  // snap is absolute (SpectrumScreen's snap(): Math.round(hz / step) × step,
  // on by default for taps, wheel notches and the spectrum's arrow keys), so
  // a 12.5 kHz step would round every tap off the channel; the 6.25 kHz grid
  // holds every channel, one tap or notch pair apart.
  { id: 'pmr', freqHz: 446_006_250, mode: 'nfm', bandwidthHz: 12_500, stepHz: 6_250 },
  // 70 cm FM calling (Region 1), 12.5 kHz channels.
  { id: 'seventyCm', freqHz: 433_500_000, mode: 'nfm', bandwidthHz: 12_500, stepHz: 12_500 },
  // ISM 433: the band's centre, where most sensors and key fobs sit. They
  // drift by tens of kHz, so the widest NFM preset; no channel raster.
  { id: 'ism', freqHz: 433_920_000, mode: 'nfm', bandwidthHz: 25_000, stepHz: 10_000 },
].map(band => Object.freeze(band)));
