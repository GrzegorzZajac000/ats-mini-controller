// One shared row-parts builder for the paired-stick rows (the connect card's
// list and the choose dialog's radiogroup): tuner, serial, last-used. Parts
// join with ' · ' at the call site — a data list in fixed order (the
// useDeviceSummary firmware+version precedent), not a concatenated sentence.

/** @returns {string[]} run through the SdrConnect namespace `t`. */
export function pairedRowParts(stick, t, formatDate) {
  const parts = [];
  if (stick.tuner) parts.push(stick.tuner);
  if (stick.serialNumber) parts.push(`SN ${stick.serialNumber}`);
  else parts.push(t('noSerial'));
  if (stick.lastUsed && formatDate) parts.push(formatDate(stick.lastUsed));
  return parts;
}
