import isOnAirNow, { utcMinuteOfDay, utcWeekday } from '@/functions/isOnAirNow';
import { formatFrequency } from '@/const/bands';
import { t } from '@/i18n/t';

// Hard cap on overlay markers — vertical lines are cheap to draw, but the
// accessible list and the label layout pass scale linearly with this.
export const MARKERS_MAX = 150;

// At most this many co-channel EiBi stations are listed in a marker tooltip.
const EIBI_TIP_STATIONS = 3;

function hhmm(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}${String(min % 60).padStart(2, '0')}`;
}

function eibiTimeLabel(rec) {
  if (rec.startMin === -1 && rec.endMin === -1) {
    return t('SpectrumScanner.markers.tooltip.allDay');
  }
  return t('SpectrumScanner.markers.tooltip.time', { time: `${hhmm(rec.startMin)}-${hhmm(rec.endMin)}` });
}

/**
 * EiBi broadcasts inside the scanned range that are on air right now,
 * collapsed to one marker per frequency (co-channel stations share a marker).
 *
 * @param {Array} stations Full EiBi record list (parseEibiLine shape)
 * @param {{startHz: number, endHz: number}} grid Scanned frequency grid
 * @param {Date} now Current time (UTC schedule check)
 * @returns {Array} markers
 */
export function buildEibiMarkers(stations, grid, now) {
  if (!grid || !Array.isArray(stations) || stations.length === 0) return [];
  const nowMin = utcMinuteOfDay(now);
  const nowDay = utcWeekday(now);

  const byFreq = new Map();
  for (const rec of stations) {
    if (rec.freqHz < grid.startHz || rec.freqHz > grid.endHz) continue;
    if (!isOnAirNow(rec, nowMin, nowDay)) continue;
    let group = byFreq.get(rec.freqHz);
    if (!group) { group = []; byFreq.set(rec.freqHz, group); }
    if (!group.some(r => r.station === rec.station)) group.push(rec);
  }

  const markers = [];
  for (const [freqHz, recs] of byFreq) {
    const first = recs[0];
    const tipLines = [
      `${t('SpectrumScanner.markers.legend.eibi')} · ${formatFrequency(freqHz)} · ${first.mode}`,
    ];
    for (const rec of recs.slice(0, EIBI_TIP_STATIONS)) {
      const parts = [eibiTimeLabel(rec)];
      if (rec.language || rec.modeLabel) parts.push(rec.language || rec.modeLabel);
      if (rec.itu) parts.push(rec.itu);
      if (rec.target) parts.push(rec.target);
      tipLines.push(`${rec.station} — ${parts.join(' · ')}`);
    }
    if (recs.length > EIBI_TIP_STATIONS) {
      tipLines.push(t('SpectrumScanner.markers.tooltip.more', { count: recs.length - EIBI_TIP_STATIONS }));
    }
    markers.push({
      kind: 'eibi',
      freqHz,
      mode: first.mode,
      label: recs.length > 1 ? `${first.station} +${recs.length - 1}` : first.station,
      tipLines,
    });
  }
  return markers;
}

/**
 * Spot scan entries (POTA / DX cluster / PSK Live, already normalized and
 * deduplicated by scanEntries.js) restricted to the scanned range.
 *
 * @param {Array} entries ScanEntry list ({freqHz, mode, label, sublabel})
 * @param {'pota'|'dxc'|'psk'} kind Source tag (color/legend key)
 * @param {{startHz: number, endHz: number}} grid Scanned frequency grid
 * @returns {Array} markers
 */
export function buildSpotMarkers(entries, kind, grid) {
  if (!grid || !Array.isArray(entries) || entries.length === 0) return [];
  const markers = [];
  for (const e of entries) {
    if (e.freqHz < grid.startHz || e.freqHz > grid.endHz) continue;
    markers.push({
      kind,
      freqHz: e.freqHz,
      mode: e.mode,
      label: e.label,
      tipLines: [
        `${t(`SpectrumScanner.markers.legend.${kind}`)} · ${e.mode}`,
        e.label,
        e.sublabel,
      ],
    });
  }
  return markers;
}

/**
 * Merge marker lists, sort by frequency, cap, and precompute the fractional
 * chart index (idxF) each marker maps to — the chart plugin then only does
 * pixel interpolation per draw.
 *
 * @param {Array<Array>} lists Marker arrays from the build* helpers
 * @param {{startHz: number, stepHz: number}} grid Scanned frequency grid
 * @returns {Array} combined markers
 */
export function combineMarkers(lists, grid) {
  if (!grid || grid.stepHz <= 0) return [];
  const all = lists.flat();
  all.sort((a, b) => a.freqHz - b.freqHz);
  const capped = all.slice(0, MARKERS_MAX);
  for (const m of capped) {
    m.idxF = (m.freqHz - grid.startHz) / grid.stepHz;
  }
  return capped;
}
