// App code (not a port).
// The SSTV decoder on a VFO's audio:
// an adapter round the ATS decoder src/decoders/sstv/SstvDecoder.js,
// imported unchanged. Each decoded row lands in ONE RGBA buffer sized by the
// mode; snapshot() hands a new `image` object over the same buffer, which
// is append-only: rows below `lines` never change, so the view's
// incremental draw stays right. A new image (a VIS header, i.e. row 0
// again) gets a new buffer, and the drop in `lines` restarts the view.
// `stats().messages` counts decoded rows: the card says
// "decoding" while a picture comes in, not only when it ends. Settings:
// `mode` ('auto' or an ATS mode key, the decoder's fixedModeKey), `freqHz`.
import SstvDecoder from '../../../decoders/sstv/SstvDecoder.js';

const keyOf = mode => (typeof mode === 'string' && mode !== 'auto' ? mode : null);

export function createDecoder({ rateHz, settings = {}, now = () => Date.now() } = {}) {
  let rate = rateHz;
  let fixed = keyOf(settings.mode);
  let freqHz = settings.freqHz ?? null;
  let at = 0;
  let image = null;
  let rgba = null;
  let lines = 0;
  let messages = 0;
  let dirty = false;
  let view = null;

  function onLine(y, rgbRow, mode) {
    if (y === 0 || !rgba || image.mode !== mode) {
      // A new picture: its own buffer (the old one stays with the old view).
      rgba = new Uint8ClampedArray(mode.width * mode.height * 4);
      image = { mode, width: mode.width, height: mode.height, startedAt: at };
      lines = 0;
    }
    const row = y * mode.width * 4;
    for (let x = 0; x < mode.width; x++) {
      const o = row + x * 4;
      rgba[o] = rgbRow[x * 3];
      rgba[o + 1] = rgbRow[x * 3 + 1];
      rgba[o + 2] = rgbRow[x * 3 + 2];
      rgba[o + 3] = 255;
    }
    if (y + 1 > lines) lines = y + 1;
    messages += 1;
    dirty = true;
  }

  const make = () => new SstvDecoder({ sampleRate: rate, onLine, fixedModeKey: fixed });
  let sstv = make();

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        sstv = make();
      }
      at = Number.isFinite(atMs) ? atMs : now();
      sstv.process(block);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = image
        ? Object.freeze({
          image: Object.freeze({
            width: image.width,
            height: image.height,
            lines,
            rgba,
            meta: Object.freeze({ mode: image.mode.name, startedAt: image.startedAt, freqHz }),
          }),
        })
        : null;
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.mode !== undefined && keyOf(next.mode) !== fixed) {
        fixed = keyOf(next.mode);
        sstv.setFixedMode(fixed);
      }
      if (next.freqHz !== undefined) freqHz = next.freqHz;
    },
    reset() {
      sstv.reset();
      image = null;
      rgba = null;
      lines = 0;
      dirty = true;
    },
    dispose() {
      image = null;
      rgba = null;
      view = null;
    },
  };
}
