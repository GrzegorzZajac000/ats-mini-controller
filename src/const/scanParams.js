// Step tables of the ATS Mini firmware
// Same order as S command cycles through

export const FM_STEPS = [
  { hz: 10000, label: '10k' },
  { hz: 50000, label: '50k' },
  { hz: 100000, label: '100k' },
  { hz: 200000, label: '200k' },
  { hz: 1000000, label: '1M' },
];

export const AM_STEPS = [
  { hz: 1000, label: '1k' },
  { hz: 5000, label: '5k' },
  { hz: 9000, label: '9k' },
  { hz: 10000, label: '10k' },
  { hz: 50000, label: '50k' },
  { hz: 100000, label: '100k' },
  { hz: 1000000, label: '1M' },
];

export const SSB_STEPS = [
  { hz: 10, label: '10' },
  { hz: 25, label: '25' },
  { hz: 50, label: '50' },
  { hz: 100, label: '100' },
  { hz: 500, label: '500' },
  { hz: 1000, label: '1k' },
  { hz: 5000, label: '5k' },
  { hz: 9000, label: '9k' },
  { hz: 10000, label: '10k' },
];

// Bandwidth tables for the ATS Mini firmware.
//
// `idx` is the position in the W/w CYCLE (W = next, w = previous), NOT the SI4735
// register index — spectrumScan navigates by counting cycle steps, so the array
// ORDER must match the order the firmware steps through its AM, SSB and FM
// bandwidths. `desc` is the EXACT string the firmware puts in the status frame's
// bandwidth field, used to detect the current
// bandwidth; `label` is only for the UI dropdown.
//
// AM is a rotation of the firmware cycle (1.0k→1.8k→2.0k→2.5k→3.0k→4.0k→6.0k)
// that keeps 6.0k first so it stays the default; a rotation preserves every W/w
// step and wrap, so navigation is correct. (The previous table was the cycle
// REVERSED with 2.0k/2.5k swapped — not a valid rotation — so shortest-path
// navigation landed on the wrong bandwidth.)

export const AM_BANDWIDTHS = [
  { idx: 0, desc: '6.0k', label: '6.0 kHz' },
  { idx: 1, desc: '1.0k', label: '1.0 kHz' },
  { idx: 2, desc: '1.8k', label: '1.8 kHz' },
  { idx: 3, desc: '2.0k', label: '2.0 kHz' },
  { idx: 4, desc: '2.5k', label: '2.5 kHz' },
  { idx: 5, desc: '3.0k', label: '3.0 kHz' },
  { idx: 6, desc: '4.0k', label: '4.0 kHz' },
];

// Already a valid rotation of the firmware cycle (0.5k→1.0k→1.2k→2.2k→3.0k→4.0k);
// only `desc` was added.
export const SSB_BANDWIDTHS = [
  { idx: 0, desc: '1.2k', label: '1.2 kHz' },
  { idx: 1, desc: '2.2k', label: '2.2 kHz' },
  { idx: 2, desc: '3.0k', label: '3.0 kHz' },
  { idx: 3, desc: '4.0k', label: '4.0 kHz' },
  { idx: 4, desc: '0.5k', label: '0.5 kHz' },
  { idx: 5, desc: '1.0k', label: '1.0 kHz' },
];

// The firmware also exposes 110k/84k/60k/40k, but the scanner only models Auto
// (bandwidth navigation is skipped in FM mode).
export const FM_BANDWIDTHS = [
  { idx: 0, desc: 'Auto', label: 'Auto' },
];

// RESONIK's CW stops at 1 kHz.
export const CW_STEPS = SSB_STEPS.slice(0, 6);

export function getStepTable(mode) {
  if (mode === 'FM') return FM_STEPS;
  if (mode === 'AM') return AM_STEPS;
  if (mode === 'CW') return CW_STEPS;
  return SSB_STEPS;
}

export function getBandwidthTable(mode) {
  if (mode === 'FM') return FM_BANDWIDTHS;
  if (mode === 'AM') return AM_BANDWIDTHS;
  return SSB_BANDWIDTHS;
}

// Maps a status frame's raw bandwidthIdx (actually the firmware's `desc`
// string, e.g. '6.0k' — see the table comment above) to the UI label used by
// the bandwidth controls. Falls back to the raw value so an unrecognised desc
// (firmware/table drift) still shows something instead of going blank.
//
// The fallback is MARKED, not silent. An unmatched desc reaches the logbook
// and from there the CSV and ADIF exports, where a raw firmware token sitting
// in the same column as '6.0 kHz' is indistinguishable from a real label —
// so a reader of an export cannot tell a bandwidth this table knows from one
// it does not. The tilde says "this is what the radio reported, not a value
// this build recognises", costs one character, and is the only signal
// available on a path with no UI to warn through.
export function bandwidthLabel(mode, bandwidthIdx) {
  const table = getBandwidthTable(mode);
  const match = table.find(bw => bw.desc === bandwidthIdx);
  if (match) return match.label;
  return bandwidthIdx ? `~${bandwidthIdx}` : bandwidthIdx;
}
