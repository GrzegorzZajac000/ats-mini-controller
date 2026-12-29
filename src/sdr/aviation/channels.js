// App code (not a port).
//
// Aeronautical VHF channel names → carrier frequency. The AIPs, and
// OurAirports after them, publish the 8.33 kHz *channel name*, not the
// carrier. Written from the channel-naming table of ICAO Annex 10 Vol V
// (facts only): within each 25 kHz block starting at B (a multiple of
// 25 kHz), the name B + 0 is the 25 kHz channel on B; B + 5, B + 10 and
// B + 15 kHz are the 8.33 kHz channels on B, B + 8.333 and B + 16.667 kHz;
// B + 20 names nothing. The naming applies to the VHF COM band
// (117.975–137 MHz). Below it (the 108–118 MHz navigation band, where some
// ATIS run on a VOR) and in the military UHF band the published value is
// the carrier.

export const VHF_COM_LOW_HZ = 117_975_000;
export const VHF_COM_HIGH_HZ = 137_000_000;
export const UHF_LOW_HZ = 225_000_000;
export const UHF_HIGH_HZ = 400_000_000;

const NUMBER = /^(\d{1,4})(?:\.(\d+))?$/;

/**
 * The published value as a channel name with at least three decimals
 * ("121.88" → "121.880"), or null.
 * @param {string | number} text
 */
export function normaliseChannel(text) {
  const m = parse(text);
  if (!m) return null;
  return `${m.whole}.${m.decimals.length < 3 ? m.decimals.padEnd(3, '0') : m.decimals}`;
}

function parse(text) {
  if (text == null) return null;
  if (typeof text === 'number' && !Number.isFinite(text)) return null;
  const m = NUMBER.exec(String(text).trim());
  if (!m) return null;
  return { whole: m[1], decimals: m[2] ?? '' };
}

/**
 * @param {string | number} text a published frequency in MHz
 * @returns {{ hz: number, spacing: 8.33 | 25 | null } | null}
 */
export function channelToHz(text) {
  const m = parse(text);
  if (!m) return null;
  if (m.decimals.length > 3) {
    return { hz: Math.round(Number(`${m.whole}.${m.decimals}`) * 1e6), spacing: null };
  }
  const khz = Number(m.whole) * 1000 + Number(m.decimals.padEnd(3, '0'));
  const literal = khz * 1000;
  if (literal >= UHF_LOW_HZ && literal <= UHF_HIGH_HZ) return { hz: literal, spacing: 25 };
  const r = khz % 25;
  if (literal < VHF_COM_LOW_HZ || literal > VHF_COM_HIGH_HZ) {
    return { hz: literal, spacing: r === 0 ? 25 : null };
  }
  const block = (khz - r) * 1000;
  switch (r) {
    case 0: return { hz: literal, spacing: 25 };
    case 5: return { hz: block, spacing: 8.33 };
    case 10: return { hz: Math.round(block + 25_000 / 3), spacing: 8.33 };
    case 15: return { hz: Math.round(block + 50_000 / 3), spacing: 8.33 };
    default: return { hz: literal, spacing: null };
  }
}
