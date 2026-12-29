import groupEibiStations from '@/functions/groupEibiStations';
import { formatFrequency } from '@/const/bands';

/**
 * A scan entry consumed by useScanner / StationScanner.
 * @typedef {{ freqHz: number, mode: string, label: string, sublabel: string }} ScanEntry
 */

/**
 * Normalize memory slots into scan entries.
 * Empty/deleted slots (frequency 0 or no mode) and sparse array holes are dropped.
 * Order is preserved (slotNumber ascending, as stored).
 * @param {Array} slots
 * @returns {ScanEntry[]}
 */
export function slotsToScanEntries(slots) {
  if (!Array.isArray(slots)) return [];
  return slots
    .filter(s => s && s.frequency > 0 && s.mode)
    .map(s => ({
      freqHz: s.frequency,
      mode: s.mode,
      label: `#${String(s.slotNumber).padStart(2, '0')}${s.band ? ' · ' + s.band : ''}`,
      sublabel: formatFrequency(s.frequency),
    }));
}

/**
 * Normalize a filtered EiBi station list into scan entries: collapse to unique
 * (freqHz, mode) via groupEibiStations, then sort by frequency ascending.
 * @param {Array} filtered - raw EiBi rows passing the sidebar filters
 * @returns {ScanEntry[]}
 */
export function eibiFilteredToScanEntries(filtered) {
  if (!Array.isArray(filtered) || filtered.length === 0) return [];
  const groups = groupEibiStations(filtered);
  groups.sort((a, b) => a.freqHz - b.freqHz);
  return groups.map(g => ({
    freqHz: g.freqHz,
    mode: g.mode || 'AM',
    label: g.station || `${g.freqKHz} kHz`,
    sublabel: `${formatFrequency(g.freqHz)}${g.primaryItu ? ' · ' + g.primaryItu : ''}`,
  }));
}

// Spot lists can contain many reports of the same signal (especially PSK/FT8,
// where each report carries the exact in-passband frequency). Collapse to one
// entry per (kHz-rounded frequency, mode), keep the newest-first order of the
// source list, sort by frequency and cap the scan to a sane size.
const SPOT_SCAN_MAX = 100;

function dedupeAndSort(entries) {
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    const key = `${Math.round(e.freqHz / 1000)}|${e.mode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
    if (out.length >= SPOT_SCAN_MAX) break;
  }
  out.sort((a, b) => a.freqHz - b.freqHz);
  return out;
}

/**
 * Normalize POTA activator spots (from /api/pota) into scan entries.
 * @param {Array} spots
 * @param {(mode: string, freqHz: number) => string} toRadioMode
 * @returns {ScanEntry[]}
 */
export function potaToScanEntries(spots, toRadioMode) {
  if (!Array.isArray(spots) || spots.length === 0) return [];
  return dedupeAndSort(spots.map(s => ({
    freqHz: s.freqHz,
    mode: toRadioMode(s.mode, s.freqHz),
    label: s.activator,
    sublabel: `${formatFrequency(s.freqHz)}${s.reference ? ' · ' + s.reference : ''}`,
  })));
}

/**
 * Normalize DX cluster spots (from /api/dxc) into scan entries.
 * @param {Array} spots
 * @param {(mode: string, freqHz: number) => string} toRadioMode
 * @returns {ScanEntry[]}
 */
export function dxcToScanEntries(spots, toRadioMode) {
  if (!Array.isArray(spots) || spots.length === 0) return [];
  return dedupeAndSort(spots.map(s => ({
    freqHz: s.freqHz,
    mode: toRadioMode(s.mode, s.freqHz),
    label: s.dx,
    sublabel: `${formatFrequency(s.freqHz)}${s.country ? ' · ' + s.country : ''}`,
  })));
}

/**
 * Normalize live PSK Reporter spots into scan entries.
 * @param {Array} spots - raw MQTT payloads ({f, md, sc, b, ...})
 * @param {(mode: string, freqHz: number) => string} toRadioMode
 * @returns {ScanEntry[]}
 */
export function pskToScanEntries(spots, toRadioMode) {
  if (!Array.isArray(spots) || spots.length === 0) return [];
  return dedupeAndSort(spots.map(s => ({
    freqHz: s.f,
    mode: toRadioMode(s.md, s.f),
    label: s.sc,
    sublabel: `${formatFrequency(s.f)}${s.b ? ' · ' + s.b : ''}`,
  })));
}
