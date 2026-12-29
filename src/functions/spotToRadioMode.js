const DIGITAL_MODES = /^(FT8|FT4|JS8(CALL)?|WSPR|RTTY|PSK\d*|MFSK\d*|OLIVIA|VARAC|SSTV|DATA)$/;

/**
 * Map a spot's reported mode to a mode the ATS Mini can demodulate
 * (`AM` / `LSB` / `USB` / `FM`).
 *
 * Digital modes are USB by convention on every band (FT8 on 40 m is 7074 kHz
 * USB), and CW is audible as a beat note in USB. Voice SSB follows the ham
 * convention: LSB below 10 MHz, USB above.
 *
 * @param {string|null} mode Reported spot mode (may be empty)
 * @param {number} freqHz Spot frequency in Hz
 * @returns {string} Device mode
 */
export default function spotToRadioMode(mode, freqHz) {
  const m = (mode || '').toUpperCase();
  if (m === 'AM' || m === 'FM' || m === 'LSB' || m === 'USB') return m;
  if (m === 'CW' || DIGITAL_MODES.test(m)) return 'USB';
  // SSB or unknown — sideband convention by frequency.
  return freqHz < 10_000_000 ? 'LSB' : 'USB';
}
