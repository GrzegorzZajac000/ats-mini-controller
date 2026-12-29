// IARU band-plan segments for the spectrum strip (and the Band plan list).
// Ham 2 m / 70 cm only in v1 (other services append here later). Sources:
// R1 = IARU-R1 VHF Handbook 8.00 (via IRTS), R2 = the ARRL band plan page,
// R3 = IARU R3-004 Rev.2 (Nov 2024). Labels are the strip's short English
// words ("FM simplex", "Repeater outputs", "Satellites"); details
// carry the calling/activity notes for the list and tooltips. Frequencies
// in Hz, [fromHz, toHz).

const M = 1000000;

// English fallbacks for every label key and detail template. The UI reads
// `SdrBandPlan.labels.<key>` / `details.<detailKey>` (all four locales);
// these strings stay on the segment for code that has no translator.
export const BAND_LABELS = Object.freeze({
  satellites: 'Satellites',
  cw: 'CW',
  cwMgm: 'CW & MGM',
  ssbCw: 'SSB & CW',
  beacons: 'Beacons',
  expMgm: 'Exp. MGM',
  allMode: 'All mode',
  digital: 'Digital',
  repeaterInputs: 'Repeater inputs',
  spaceComm: 'Space comm',
  fmSimplex: 'FM simplex',
  repeaterOutputs: 'Repeater outputs',
  ssb: 'SSB',
  digitalAtv: 'Digital & ATV',
  atvSubRegional: 'ATV & sub-regional',
  eme: 'EME',
  emeSsb: 'EME & SSB',
  translatorIn: 'Translator in',
  simplex: 'Simplex',
  translatorOut: 'Translator out',
  mixed: 'Mixed',
  atv: 'ATV',
  links: 'Links',
  atvLinks: 'ATV & links',
  repeaters: 'Repeaters',
  narrowband: 'Narrowband',
  allModes: 'All modes',
});

export const BAND_DETAILS = Object.freeze({
  downlinksOnly: 'Downlinks only',
  emeOnly: 'EME',
  emeAt: 'EME {f}',
  exclusive: 'Exclusive',
  subRegional: 'Sub-regional',
  experiments: 'Experiments',
  cwOnly: 'CW',
  weakSignals: 'Weak signals',
  oscar: 'OSCAR',
  linear: 'Linear',
  fm: 'FM',
  weakSignalPacket: 'Weak signal · Packet',
  repeaterSimplex: 'Repeater / simplex',
  simplexOnly: 'Simplex',
  auxRepeater: 'Aux / repeater',
  localOption: 'Local option',
  digimodesSatellites: 'Digimodes · Satellites',
  experimental: 'Experimental',
  ssbAt: 'SSB {f}',
  aprsAt: 'APRS {f}',
  callingAt: 'Calling {f}',
  simplexAt: 'Simplex {f}',
  sstvData: 'SSTV {a} · Data {b}',
  dxAprs: 'DX {a} · APRS {b}',
});

const fill = (template, params) => template.replace(/\{(\w+)\}/g, (_, name) => params?.[name] ?? '');

// `detail` is null or [detailKey, params]. The segment carries the key (and
// params) for the translated list, and the English text as `label`/`detail`.
function seg(fromMhz, toMhz, key, detail = null) {
  const [detailKey = null, detailParams = null] = detail ?? [];
  return {
    fromHz: Math.round(fromMhz * M),
    toHz: Math.round(toMhz * M),
    key,
    label: BAND_LABELS[key],
    detailKey,
    detailParams,
    detail: detailKey ? fill(BAND_DETAILS[detailKey], detailParams) : null,
  };
}

export const BAND_PLANS = Object.freeze({
  region1: Object.freeze([
    seg(144.0, 144.025, 'satellites', ['downlinksOnly']),
    seg(144.025, 144.1, 'cw', ['emeAt', { f: '144.050' }]),
    seg(144.1, 144.15, 'cwMgm', ['emeOnly']),
    seg(144.15, 144.4, 'ssbCw', ['ssbAt', { f: '144.300' }]),
    seg(144.4, 144.49, 'beacons', ['exclusive']),
    seg(144.491, 144.493, 'expMgm', null),
    seg(144.493, 144.794, 'allMode', ['sstvData', { a: '144.500', b: '144.600' }]),
    seg(144.794, 144.9625, 'digital', ['aprsAt', { f: '144.800' }]),
    seg(144.975, 145.194, 'repeaterInputs', ['exclusive']),
    seg(145.194, 145.206, 'spaceComm', null),
    seg(145.206, 145.5625, 'fmSimplex', ['callingAt', { f: '145.500' }]),
    seg(145.575, 145.7935, 'repeaterOutputs', ['exclusive']),
    seg(145.794, 145.806, 'spaceComm', null),
    seg(145.806, 146.0, 'satellites', ['exclusive']),
    seg(430.0, 431.975, 'allMode', ['subRegional']),
    seg(432.0, 432.1, 'cwMgm', ['emeOnly']),
    seg(432.1, 432.4, 'ssb', ['ssbAt', { f: '432.200' }]),
    seg(432.4, 432.49, 'beacons', ['exclusive']),
    seg(432.491, 432.493, 'expMgm', null),
    seg(432.5, 432.975, 'repeaterInputs', ['aprsAt', { f: '432.500' }]),
    seg(433.0, 433.375, 'repeaterInputs', null),
    seg(433.4, 433.575, 'fmSimplex', ['callingAt', { f: '433.500' }]),
    seg(433.6, 433.775, 'digital', null),
    seg(434.0, 434.594, 'digitalAtv', ['experiments']),
    seg(434.594, 434.981, 'repeaterOutputs', null),
    seg(435.0, 438.0, 'satellites', null),
    seg(438.0, 440.0, 'atvSubRegional', null),
  ]),
  region2: Object.freeze([
    seg(144.0, 144.05, 'eme', ['cwOnly']),
    seg(144.05, 144.1, 'cw', ['weakSignals']),
    seg(144.1, 144.2, 'emeSsb', ['weakSignals']),
    seg(144.2, 144.275, 'ssb', ['callingAt', { f: '144.200' }]),
    seg(144.275, 144.3, 'beacons', null),
    seg(144.3, 144.5, 'satellites', ['oscar']),
    seg(144.5, 144.6, 'translatorIn', ['linear']),
    seg(144.6, 144.9, 'repeaterInputs', ['fm']),
    seg(144.9, 145.1, 'simplex', ['weakSignalPacket']),
    seg(145.1, 145.2, 'translatorOut', ['linear']),
    seg(145.2, 145.5, 'repeaterOutputs', ['fm']),
    seg(145.5, 145.8, 'mixed', ['experimental']),
    seg(145.8, 146.0, 'satellites', ['oscar']),
    seg(146.01, 146.37, 'repeaterInputs', null),
    seg(146.4, 146.58, 'simplex', ['callingAt', { f: '146.52' }]),
    seg(146.61, 146.97, 'repeaterOutputs', null),
    seg(147.0, 147.39, 'repeaterOutputs', null),
    seg(147.42, 147.57, 'simplex', null),
    seg(147.6, 147.99, 'repeaterInputs', null),
    seg(420.0, 426.0, 'atv', ['repeaterSimplex']),
    seg(426.0, 432.0, 'atv', ['simplexOnly']),
    seg(432.0, 432.07, 'eme', null),
    seg(432.07, 432.1, 'cw', ['weakSignals']),
    seg(432.1, 432.3, 'mixed', ['callingAt', { f: '432.10' }]),
    seg(432.3, 432.4, 'beacons', null),
    seg(432.4, 433.0, 'mixed', ['weakSignals']),
    seg(433.0, 435.0, 'links', ['auxRepeater']),
    seg(435.0, 438.0, 'satellites', ['exclusive']),
    seg(438.0, 444.0, 'atvLinks', null),
    seg(442.0, 445.0, 'repeaters', ['localOption']),
    seg(445.0, 447.0, 'mixed', ['simplexAt', { f: '446.00' }]),
    seg(447.0, 450.0, 'repeaters', ['localOption']),
  ]),
  region3: Object.freeze([
    seg(144.0, 144.025, 'narrowband', ['digimodesSatellites']),
    seg(144.025, 144.035, 'eme', ['weakSignals']),
    seg(144.035, 145.8, 'allModes', ['dxAprs', { a: '144.100', b: '144.800' }]),
    seg(145.8, 146.0, 'satellites', null),
    seg(146.0, 148.0, 'allModes', null),
    seg(430.0, 431.9, 'allModes', null),
    seg(431.9, 432.24, 'eme', ['weakSignals']),
    seg(432.24, 435.0, 'allModes', null),
    seg(435.0, 438.0, 'satellites', null),
    seg(438.0, 440.0, 'allModes', null),
  ]),
});

/** Segments overlapping [fromHz, toHz) for a region (unknown → R1). */
export function segmentsInView(region, fromHz, toHz) {
  const plans = BAND_PLANS[region] ?? BAND_PLANS.region1;
  return plans.filter(s => s.fromHz < toHz && s.toHz > fromHz);
}

/** The segment owning a frequency (null in a gap or outside the tables). */
export function segmentAt(region, freqHz) {
  const plans = BAND_PLANS[region] ?? BAND_PLANS.region1;
  return plans.find(s => freqHz >= s.fromHz && freqHz < s.toHz) ?? null;
}
