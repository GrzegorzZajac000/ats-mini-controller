import regex from '../const/regex.js';
import { cwPitchHz, isSsbMode } from '../const/modes.js';

/**
 * Parses serial log data from ATS Mini device
 * Format (15 parameters): version,frequency,bfo,bandCal,bandName,mode,stepIdx,bandwidthIdx,agcIdx,volume,rssi,snr,tuningCap,voltage,seqNum
 * @param {string} data - Raw serial log line
 * @returns {Object|null} Parsed data object or null if invalid
 */
const parseSerialLog = data => {
  const matches = data.match(regex.serialLog);

  if (!matches) {
    return null;
  }

  const rawFreq = parseInt(matches[2], 10);
  const bfo = parseInt(matches[3], 10);
  const mode = matches[6];
  // In CW the frame carries the station's frequency minus the tone.
  const offset = isSsbMode(mode) ? bfo + (mode === 'CW' ? cwPitchHz(matches[8]) : 0) : 0;

  return {
    version: parseInt(matches[1], 10),
    frequency: rawFreq,
    frequencyHz: mode === 'FM' ? rawFreq * 10000 : rawFreq * 1000 + offset,
    bfo,
    bandCal: parseInt(matches[4], 10),
    bandName: matches[5],
    mode: matches[6],
    stepIdx: matches[7],
    bandwidthIdx: matches[8],
    agcIdx: parseInt(matches[9], 10),
    volume: parseInt(matches[10], 10),
    rssi: parseInt(matches[11], 10),
    snr: parseInt(matches[12], 10),
    tuningCapacitor: parseInt(matches[13], 10),
    voltage: parseFloat(matches[14]).toFixed(2),
    seqNum: parseInt(matches[15], 10),
  };
};

export default parseSerialLog;
