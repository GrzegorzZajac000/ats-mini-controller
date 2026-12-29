import { SCREEN } from './demoRadio.js';

const INK = '#7CFC9A';
const DIM = '#4F9E63';

/** The simulated radio's screen, marked DEMO, as RGB565 pixels (null without a canvas). */
export function drawDemoScreen({ hz, mode, band, step, bandwidth, agc, volume, voltage, rssi, snr }) {
  const { width, height } = SCREEN;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const text = (value, x, y, size, { align = 'left', color = INK } = {}) => {
    ctx.font = `${size}px ui-monospace, Menlo, Consolas, monospace`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  };
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  text(band, 8, 22, 16);
  text(mode, 70, 22, 16);
  text('DEMO', 200, 22, 16, { align: 'center', color: '#FFC24B' });
  text(`${voltage}V`, 312, 22, 14, { align: 'right', color: DIM });
  const fm = mode === 'FM';
  text(fm ? (hz / 1e6).toFixed(2) : (hz / 1000).toFixed(mode === 'AM' ? 0 : 3), 262, 88, fm || mode === 'AM' ? 54 : 44, { align: 'right' });
  text(fm ? 'MHz' : 'kHz', 270, 88, 16, { color: DIM });
  const bars = 38;
  const lit = Math.round(Math.min(1, rssi / 60) * bars);
  for (let i = 0; i < bars; i++) {
    ctx.fillStyle = i < lit ? INK : '#17301D';
    ctx.fillRect(8 + i * 8, 106, 6, 12);
  }
  text(`RSSI ${rssi}  SNR ${snr}`, 8, 138, 13, { color: DIM });
  text(`STEP ${step}  BW ${bandwidth}  AGC ${agc}  VOL ${volume}`, 8, 160, 13);

  const { data } = ctx.getImageData(0, 0, width, height);
  const pixels = new Uint16Array(width * height);
  for (let i = 0, o = 0; i < pixels.length; i++, o += 4) {
    pixels[i] = ((data[o] >> 3) << 11) | ((data[o + 1] >> 2) << 5) | (data[o + 2] >> 3);
  }
  return pixels;
}
