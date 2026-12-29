// The picture people pass on: the radio's screen (or, for a logbook entry, a
// card that does not pretend to be one), the reception in words and the site's
// address. The app's dark palette in both themes: a picture has no theme.
export const SHARE_WIDTH = 1080;
export const SHARE_HEIGHT = 720;

const COLOR = {
  page: '#0E1110',
  surface: '#161B19',
  border: '#2C3531',
  text: '#F2F5F3',
  muted: '#A9B4AE',
  accent: '#5FE08F',
};
const MARGIN = 60;
const INNER = SHARE_WIDTH - 2 * MARGIN;
const SCREEN_HEIGHT = 510;

function fonts() {
  const style = getComputedStyle(document.documentElement);
  return {
    sans: style.getPropertyValue('--font-sans').trim() || 'sans-serif',
    mono: style.getPropertyValue('--font-mono').trim() || 'monospace',
  };
}

const loadImage = src => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('The screenshot could not be read'));
  image.src = src;
});

// Shrinks to fit, down to two thirds; what is still too long ends in "…".
function fitted(ctx, value, maxWidth, size, font) {
  let px = size;
  ctx.font = font(px);
  while (ctx.measureText(value).width > maxWidth && px > size * 0.66) {
    px -= 2;
    ctx.font = font(px);
  }
  let shown = value;
  while (shown.length > 1 && ctx.measureText(shown).width > maxWidth) shown = `${shown.slice(0, -2).trimEnd()}…`;
  return shown;
}

/**
 * @param {{ image?: string, tuning: string, band?: string, station?: string,
 *   signal?: string, heading?: string, time: string, address: string }} content
 * @returns {Promise<Blob>} a PNG
 */
export async function drawShareImage(content) {
  const { sans, mono } = fonts();
  const shot = content.image ? await loadImage(content.image) : null;
  await document.fonts?.ready;
  const canvas = document.createElement('canvas');
  canvas.width = SHARE_WIDTH;
  canvas.height = SHARE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');

  const text = (value, x, y, { size, weight = 500, family = sans, color = COLOR.text, align = 'left', maxWidth = INNER }) => {
    if (!value) return;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    const shown = fitted(ctx, value, maxWidth, size, px => `${weight} ${px}px ${family}`);
    ctx.fillText(shown, x, y);
  };

  ctx.fillStyle = COLOR.page;
  ctx.fillRect(0, 0, SHARE_WIDTH, SHARE_HEIGHT);
  const top = 40;
  if (shot) {
    // A whole multiple, unsmoothed: the radio's own pixels stay sharp.
    const scale = Math.max(1, Math.floor(Math.min(INNER / shot.width, SCREEN_HEIGHT / shot.height)));
    const width = shot.width * scale;
    const height = shot.height * scale;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(shot, (SHARE_WIDTH - width) / 2, top + (SCREEN_HEIGHT - height) / 2, width, height);
    text(content.tuning, MARGIN, 602, { size: 38, weight: 600, family: mono });
    text(content.station, MARGIN, 644, { size: 28 });
  } else {
    ctx.fillStyle = COLOR.surface;
    ctx.fillRect(MARGIN, top, INNER, 590);
    ctx.strokeStyle = COLOR.border;
    ctx.lineWidth = 2;
    ctx.strokeRect(MARGIN, top, INNER, 590);
    const x = MARGIN + 50;
    const maxWidth = INNER - 100;
    text(content.heading, x, 130, { size: 30, color: COLOR.muted, maxWidth });
    text(content.tuning, x, 285, { size: 104, weight: 600, family: mono, color: COLOR.accent, maxWidth });
    text(content.station, x, 395, { size: 52, weight: 600, maxWidth });
    // Without a station its line is not left as a hole.
    text(content.band, x, content.station ? 475 : 385, { size: 34, color: COLOR.muted, maxWidth });
    text(content.signal, x, content.station ? 560 : 470, { size: 34, family: mono, maxWidth });
  }
  text(content.time, MARGIN, 688, { size: 26, color: COLOR.muted, maxWidth: INNER / 2 });
  text(content.address, SHARE_WIDTH - MARGIN, 688, { size: 28, weight: 600, color: COLOR.accent, align: 'right', maxWidth: INNER / 2 });

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('No image'))), 'image/png');
  });
}
