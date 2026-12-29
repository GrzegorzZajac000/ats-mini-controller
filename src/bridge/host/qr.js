// The share link as a QR code: always black modules on a
// white ground, in both themes (never inverted or tinted for dark mode), with
// the standard 4-module white quiet zone (ISO/IEC 18004) drawn as part of the
// image, which weaker phone cameras read noticeably faster. The colours are
// literals on purpose: they are part of the code's contract, not the theme.
// The matrix comes from `uqr` (MIT, Project Nayuki's encoder, no dependencies).
import { encode } from 'uqr';

export const QR_QUIET_ZONE = 4;
// CSS pixels per module: whole pixels for every module, so no row blurs.
export const QR_MODULE_PX = 4;
export const QR_DARK = '#000000';
export const QR_LIGHT = '#ffffff';

/** The module matrix for `text` (error correction M, no border). */
export function qrMatrix(text) {
  const { data, size } = encode(text, { ecc: 'M', border: 0 });
  return { size, dark: (x, y) => data[y][x] === true };
}

/** An SVG string: a white square including the quiet zone, one path of black modules. */
export function qrSvg(text) {
  return svgOf(qrMatrix(text));
}

function svgOf({ size, dark }) {
  const total = size + 2 * QR_QUIET_ZONE;
  let path = '';
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (dark(x, y)) path += `M${x + QR_QUIET_ZONE} ${y + QR_QUIET_ZONE}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">`
    + `<rect width="${total}" height="${total}" fill="${QR_LIGHT}"/><path d="${path}" fill="${QR_DARK}"/></svg>`;
}

const dataUrl = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** For <img src>: the SVG as a data URL. */
export const qrDataUrl = text => dataUrl(qrSvg(text));

/** For <img>: the data URL and its side in CSS pixels (modules incl. the quiet zone × QR_MODULE_PX), from one encode. */
export function qrImage(text) {
  const matrix = qrMatrix(text);
  return { src: dataUrl(svgOf(matrix)), px: (matrix.size + 2 * QR_QUIET_ZONE) * QR_MODULE_PX };
}
