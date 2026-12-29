// Canvas drawing for the redesign's spectrum plot:
// one bar per grid point, coloured by strength, the point being
// measured in the foreground colour, and station labels as chips in up to
// three rows with a thin line down to their frequency (solid for EiBi,
// dashed for spots). Pure: every colour comes in through `colors`, and the
// hit boxes it returns are what SpectrumPlot tests the pointer against.

export const LABEL_ROWS = 3;
const ROW_HEIGHT = 22;
const CHIP_PAD = 8;
const DOT = 6;
const LINE_HIT_PX = 5;

/** Strength band of a reading: 'strong' | 'medium' | 'weak'. */
export function strengthOf(rssi, max) {
  const n = Math.min(Math.max(rssi, 0), max) / max;
  return n >= 0.55 ? 'strong' : n >= 0.3 ? 'medium' : 'weak';
}

/** Fractional grid index → x pixel, bar centres. */
export function indexToX(idxF, count, width) {
  return ((idxF + 0.5) / count) * width;
}

/** x pixel → nearest grid index. */
export function xToIndex(x, count, width) {
  return Math.min(count - 1, Math.max(0, Math.floor((x / width) * count)));
}

/**
 * Draw one frame. Returns { boxes, lines } in CSS pixels for hit testing.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} p
 */
export function drawSpectrum(ctx, { width, height, data, current, markers, colors, rssiMax, font }) {
  ctx.clearRect(0, 0, width, height);
  const count = data.length;
  const boxes = [];
  const lines = [];
  if (!count) return { boxes, lines };

  // Grid lines at quarters, then the baseline.
  ctx.fillStyle = colors.grid;
  for (let i = 1; i <= 3; i++) ctx.fillRect(0, Math.round((height * i) / 4), width, 1);
  ctx.fillStyle = colors.baseline;
  ctx.fillRect(0, height - 1, width, 1);

  // Bars.
  const slot = width / count;
  const gap = slot >= 4 ? 2 : 0;
  const barW = Math.max(1, slot - gap);
  const usable = height - 2;
  for (let i = 0; i < count; i++) {
    const rssi = data[i].rssi;
    if (rssi == null) continue;
    const h = Math.max(2, (Math.min(Math.max(rssi, 0), rssiMax) / rssiMax) * usable);
    ctx.fillStyle = i === current ? colors.current : colors[strengthOf(rssi, rssiMax)];
    ctx.fillRect(i * slot + gap / 2, height - 1 - h, barW, h);
  }

  // Station labels: greedy rows, a label that fits no row keeps its line only.
  ctx.font = font;
  ctx.textBaseline = 'middle';
  const rowEnds = new Array(LABEL_ROWS).fill(-Infinity);
  for (const m of markers) {
    const x = indexToX(m.idxF, count, width);
    if (x < -1 || x > width + 1) continue;
    const color = colors.markers[m.kind] ?? colors.current;
    const text = m.label || '';
    const textW = text ? ctx.measureText(text).width : 0;
    const chipW = textW + CHIP_PAD * 2 + DOT + 6;
    let cx = x - DOT / 2 - CHIP_PAD;
    if (cx + chipW > width) cx = width - chipW;
    if (cx < 0) cx = 0;
    let row = -1;
    if (text) {
      for (let r = 0; r < LABEL_ROWS; r++) {
        if (cx > rowEnds[r] + 6) { row = r; rowEnds[r] = cx + chipW; break; }
      }
    }
    const top = row === -1 ? 0 : 2 + row * ROW_HEIGHT + ROW_HEIGHT - 3;

    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash(m.kind === 'eibi' ? [] : [4, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, top);
    ctx.lineTo(Math.round(x) + 0.5, height - 1);
    ctx.stroke();
    ctx.restore();
    lines.push({ x, marker: m });
    if (row === -1) continue;

    const y = 2 + row * ROW_HEIGHT;
    const h = ROW_HEIGHT - 3;
    ctx.fillStyle = colors.chip;
    ctx.strokeStyle = colors.chipBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(cx + 0.5, y + 0.5, chipW - 1, h - 1, 5);
    else ctx.rect(cx + 0.5, y + 0.5, chipW - 1, h - 1);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx + CHIP_PAD + DOT / 2, y + h / 2, DOT / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colors.text;
    ctx.fillText(text, cx + CHIP_PAD + DOT + 6, y + h / 2 + 0.5);
    boxes.push({ x1: cx, y1: y, x2: cx + chipW, y2: y + h, marker: m });
  }
  return { boxes, lines };
}

/** The marker under a point: a chip first, then a line within ±5 px. */
export function markerAt(hits, x, y) {
  for (const b of hits.boxes) if (x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2) return b.marker;
  let best = null;
  let bestDist = LINE_HIT_PX + 1;
  for (const l of hits.lines) {
    const d = Math.abs(l.x - x);
    if (d <= LINE_HIT_PX && d < bestDist) { best = l.marker; bestDist = d; }
  }
  return best;
}
