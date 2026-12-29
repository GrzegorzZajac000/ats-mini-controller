/* Contract: the waterfall survives a resize. Setting a canvas's width or
 * height blanks it, and the visible canvas is painted only when a row or a
 * mark arrives; while the waterfall stands still (frozen, a hopping scan)
 * none does, so a resize (the section grew or shrank as a scan started)
 * left it black until the next mark brought the old rows back. A resize
 * paints the kept rows at once, frozen or not. */
import { createRef } from 'react';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import WaterfallCanvas from './WaterfallCanvas';

let observers;
let height;
const contexts = new Map();

function fakeContext(canvas) {
  const calls = [];
  const target = {
    calls,
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    drawImage: (...args) => calls.push(args),
  };
  contexts.set(canvas, target);
  return new Proxy(target, {
    get: (obj, key) => (key in obj ? obj[key] : () => {}),
    set: (obj, key, value) => {
      obj[key] = value;
      return true;
    },
  });
}

beforeEach(() => {
  observers = [];
  height = 221;
  contexts.clear();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function getContext() { return fakeContext(this); });
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(618);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => height);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function renderWaterfall(frozen) {
  const canvasRef = createRef();
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  canvasRef.current = canvas;
  renderWithDevice(<WaterfallCanvas canvasRef={canvasRef} frozen={frozen} />, { wrapper: SdrProvider });
  return canvas;
}

describe('the waterfall on a resize', () => {
  for (const frozen of [true, false]) {
    it(`paints the kept rows on the visible canvas at once (${frozen ? 'frozen' : 'running'})`, () => {
      const canvas = renderWaterfall(frozen);
      const visible = contexts.get(canvas);
      const before = visible.calls.length;
      height = 206;
      act(() => { for (const observer of observers) observer.callback([]); });
      expect(canvas.height).toBe(206);
      // The scrollback (another canvas) went onto the visible one.
      expect(visible.calls.length).toBeGreaterThan(before);
      expect(visible.calls.at(-1)[0]).not.toBe(canvas);
      expect(visible.calls.at(-1)[0]).toBeInstanceOf(HTMLCanvasElement);
    });
  }
});
