// App code (not a port).
// A multi-channel run's frequency set
// (kept here so the multi-channel Worker runtime reaches these
// rules through multiChannel.js without the registry). Pure, no imports;
// registry.js and multiChannel.js re-export them.

/** The most frequencies one multi-channel run decodes. */
export const MAX_RUN_CHANNELS = 4;

/** The midpoint of the lowest and the highest frequency. */
export function groupCentreHz(freqsHz) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const hz of freqsHz) {
    if (hz < lo) lo = hz;
    if (hz > hi) hi = hz;
  }
  return (lo + hi) / 2;
}

/** The span of a channel set, lowest to highest (0 for one). */
export function spanOf(freqsHz) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const hz of freqsHz) {
    if (hz < lo) lo = hz;
    if (hz > hi) hi = hz;
  }
  return freqsHz.length > 0 ? hi - lo : 0;
}

/**
 * Can `entry` run on these frequencies? 1..channels.max finite positive
 * values, none twice, (max − min) + bwHz ≤ channels.spanHz.
 * @returns {{ ok: true } | { ok: false, reason: 'span'|'max'|'duplicate' }}
 */
export function checkChannels(entry, freqsHz) {
  const channels = entry?.needs?.channels;
  const max = channels?.max ?? 1;
  if (!Array.isArray(freqsHz) || freqsHz.length === 0 || freqsHz.length > Math.min(max, MAX_RUN_CHANNELS)) return { ok: false, reason: 'max' };
  if (freqsHz.some(hz => typeof hz !== 'number' || !Number.isFinite(hz) || hz <= 0)) return { ok: false, reason: 'span' };
  if (new Set(freqsHz).size !== freqsHz.length) return { ok: false, reason: 'duplicate' };
  const bw = entry.needs.bwHz ?? entry.needs.rateHz;
  if (spanOf(freqsHz) + bw > (channels?.spanHz ?? bw)) return { ok: false, reason: 'span' };
  return { ok: true };
}
