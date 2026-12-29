/**
 * Parses one line of EiBi `eibi.txt` into a station record, or returns null
 * for comments, headers, and malformed rows.
 *
 * Real EiBi format (verified against eibispace.de/dx/eibi.txt A26):
 *   col 0-13  : kHz (right-trimmed)
 *   col 14-22 : Time(UTC) HHMM-HHMM
 *   col 23-29 : Days (e.g. "", "Mo-Fr", "Th-Tu", "1-5", "Su", "1234567")
 *   col 30-33 : ITU country code
 *   col 34-58 : Station name (may contain spaces)
 *   col 59-62 : Language code (sometimes starts with "-")
 *   col 63-74 : Target area
 *   col 75+   : Remarks
 *
 * Note: this format does NOT carry kW power, transmitter site, or a
 * persistence flag — those fields the firmware reads come from an older
 * EiBi schema and are absent in the current file.
 *
 * Modulation IS carried, in two places (verified against eibispace.de
 * README.TXT, "Entry #6: Language code"):
 *   - the Language column uses minus-prefixed transmission-type codes:
 *       -CW Morse · -TY Teletype/RTTY/SITOR · -HF HFDL (aircraft data)
 *       -TS Time signal · -MX Music · -EC Empty carrier
 *   - the Days column may hold "USB"/"LSB" (e.g. Volmet) for sideband voice.
 * Everything else is ordinary AM broadcast. The ATS Mini has no CW/RTTY
 * mode, so CW/teletype/HFDL data are received in SSB (USB) where the BFO
 * gives exact sub-kHz tuning. See discussion #324.
 */

// Map an EiBi transmission-type/sideband marker to the ATS Mini receive mode
// (FM/LSB/USB/AM) plus a short human label for the station card.
function deriveEibiMode(langCode, daysField) {
  const d = daysField.toUpperCase();
  if (d === 'USB') return { mode: 'USB', modeLabel: 'USB' };
  if (d === 'LSB') return { mode: 'LSB', modeLabel: 'LSB' };
  switch (langCode) {
    case '-CW': return { mode: 'USB', modeLabel: 'CW' };
    case '-TY': return { mode: 'USB', modeLabel: 'RTTY' };
    case '-HF': return { mode: 'USB', modeLabel: 'HFDL' };
    case '-EC': return { mode: 'AM', modeLabel: 'Carrier' };
    case '-TS': return { mode: 'AM', modeLabel: 'Time' };
    case '-MX': return { mode: 'AM', modeLabel: 'Music' };
    default: return { mode: 'AM', modeLabel: 'AM' };
  }
}

export default function parseEibiLine(line) {
  if (!line) return null;
  if (line.length < 34) return null;
  if (line[0] === ';' || line[0] === '#') return null;
  if (line.indexOf('Jammer') !== -1) return null;
  if (!/^\s*\d/.test(line)) return null;

  const freqStr = line.slice(0, 14).trim();
  const timeStr = line.slice(14, 23).trim();
  const daysStr = line.slice(23, 30).trim();
  const ituStr = line.slice(30, 34).trim();
  const stationStr = line.slice(34, 59).trim();
  const langStr = line.length > 59 ? line.slice(59, 63).trim() : '';
  const targetStr = line.length > 63 ? line.slice(63, 75).trim() : '';
  const remarksStr = line.length > 75 ? line.slice(75).trim() : '';

  const freqKHz = parseFloat(freqStr);
  if (!Number.isFinite(freqKHz) || freqKHz <= 0) return null;
  if (!stationStr) return null;

  let startMin = -1;
  let endMin = -1;
  const tm = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(timeStr);
  if (tm) {
    startMin = (+tm[1]) * 60 + (+tm[2]);
    endMin = (+tm[3]) * 60 + (+tm[4]);
    if (startMin === 0 && endMin === 1440) {
      startMin = -1;
      endMin = -1;
    }
  }

  const { mode, modeLabel } = deriveEibiMode(langStr, daysStr);
  // A sideband marker in the Days column is not a day-of-week schedule, and a
  // minus-code in the Language column is a mode, not a spoken language —
  // blank them out of those fields so the schedule/label logic stays clean.
  const days = (daysStr === 'USB' || daysStr === 'LSB') ? '' : daysStr;
  const language = langStr.startsWith('-') ? '' : langStr;

  return {
    freqKHz,
    freqHz: Math.round(freqKHz * 1000),
    startMin,
    endMin,
    days,
    itu: ituStr,
    station: stationStr,
    language,
    target: targetStr,
    remarks: remarksStr,
    mode,
    modeLabel,
  };
}
