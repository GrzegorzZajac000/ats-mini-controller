/**
 * Downloads the spectrum chart as a PNG image.
 *
 * The spectrum is drawn onto a transparent canvas, so exporting it directly
 * would give invisible bars on forum backgrounds. We composite it over a
 * solid fill (the theme's plot colour) on an offscreen canvas first.
 *
 * @param {{canvas: HTMLCanvasElement}} chart - anything with a `canvas`
 * @param {string} filenameBase - File name without extension
 * @param {string} [background] - Fill behind the chart (SpectrumTab passes its theme's plot colour)
 * @returns {void}
 */
export function saveSpectrumPng(chart, filenameBase, background = '#1e1e1e') {
  const src = chart?.canvas;
  if (!src) return;

  const canvas = document.createElement('canvas');
  canvas.width = src.width;
  canvas.height = src.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(src, 0, 0);

  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `${filenameBase}.png`;
  a.click();
}

/**
 * Downloads the scan data as a CSV file (one row per frequency point).
 * Unmeasured points keep an empty RSSI cell.
 *
 * @param {Array<{frequency: number, rssi: number|null}>} scanData - Sweep points
 * @param {string} filenameBase - File name without extension
 * @returns {void}
 */
export function saveSpectrumCsv(scanData, filenameBase) {
  if (!scanData?.length) return;

  const rows = scanData.map(d => {
    const mhz = (d.frequency / 1000000).toFixed(6);
    const rssi = d.rssi == null ? '' : d.rssi;
    return `${d.frequency},${mhz},${rssi}`;
  });
  const csv = ['frequency_hz,frequency_mhz,rssi_dbuv', ...rows].join('\n');

  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${filenameBase}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
