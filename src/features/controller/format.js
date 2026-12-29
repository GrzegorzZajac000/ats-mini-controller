// Frequency and reading formats for the redesign's status surfaces ("9 580.000 kHz", "42 dBµV", "4.02 V").

const NNBSP = ' '; // narrow no-break space: the thousands separator in the design

function group(intString) {
  return intString.replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP);
}

/** { value, unit }: FM in MHz with 2 decimals, everything else in kHz with 3. */
export function formatFrequency(hz, mode) {
  if (!Number.isFinite(hz) || hz <= 0) return { value: '—', unit: '' };
  if (mode === 'FM') return { value: (hz / 1e6).toFixed(2), unit: 'MHz' };
  const [int, frac] = (hz / 1000).toFixed(3).split('.');
  return { value: `${group(int)}.${frac}`, unit: 'kHz' };
}

/** "9 580.000 kHz" / "103.90 MHz" as one string, for names and alt text. */
export function frequencyText(hz, mode) {
  const { value, unit } = formatFrequency(hz, mode);
  return unit ? `${value} ${unit}` : value;
}

export const formatRssi = rssi => (Number.isFinite(rssi) ? `${rssi} dBµV` : '—');
export const formatSnr = snr => (Number.isFinite(snr) ? `${snr} dB` : '—');
export const formatVoltage = v => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? `${n.toFixed(2)} V` : '—';
};

const pad = n => String(n).padStart(2, '0');

/** "18:42:07": a timestamp's UTC time of day, the app's clock. */
export const utcTime = ms => {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};
