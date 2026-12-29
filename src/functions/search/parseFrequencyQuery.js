// What the ATS Mini can tune: LW/MW/SW 150 kHz – 30 MHz, FM 64 – 108 MHz.
const MIN_KHZ = 150;
const MAX_AM_KHZ = 30000;
const MIN_FM_KHZ = 64000;
const MAX_FM_KHZ = 108000;
const MODES = ['AM', 'FM', 'LSB', 'USB'];

const inRange = kHz => (kHz >= MIN_KHZ && kHz <= MAX_AM_KHZ) || (kHz >= MIN_FM_KHZ && kHz <= MAX_FM_KHZ);

/**
 * A search query that is a frequency: "9580", "9580 kHz", "9.58 MHz",
 * "9,58 MHz" (decimal comma), "103.9", "14.074 usb". Without a unit, a
 * number the radio can tune in kHz is kHz; otherwise one it can tune in MHz
 * is MHz ("103.9", "88"). An optional mode word (AM/FM/LSB/USB) is kept;
 * FM is implied above 64 MHz. Returns { hz, mode } or null.
 */
export default function parseFrequencyQuery(query) {
  const match = String(query ?? '')
    .trim()
    .toLowerCase()
    .match(/^(\d{1,6}(?:[.,]\d{1,6})?)\s*(khz|mhz|k|m)?\s*(am|fm|lsb|usb)?$/);
  if (!match) return null;
  const value = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2]?.[0];
  let kHz;
  if (unit === 'k') kHz = value;
  else if (unit === 'm') kHz = value * 1000;
  else if (inRange(value)) kHz = value;
  else kHz = value * 1000;
  if (!inRange(kHz)) return null;
  const mode = match[3] ? match[3].toUpperCase() : kHz >= MIN_FM_KHZ ? 'FM' : null;
  if (mode && !MODES.includes(mode)) return null;
  return { hz: Math.round(kHz * 1000), mode };
}
