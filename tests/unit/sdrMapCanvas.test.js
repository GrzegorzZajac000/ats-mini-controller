// App code (not a port).
import { act, fireEvent, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gridFromLatLon } from '@/functions/gridSquare';
import messagesEnGlobal from '@/i18n/messages/en/index.js';
import messagesEnSdr from '@/i18n/messages/en/sdr.js';
import { SurfaceShownProvider } from '@/features/sdr/surfaceShown';
import MapCanvas from '@/features/sdr/SdrDecoderViews/map/MapCanvas';
import { MAP_KEYS } from '@/features/sdr/SdrDecoderViews/map/mapKeys';
import { decodeMapData } from '@/features/sdr/SdrDecoderViews/map/mapData';
import { ZOOM_MAX_PX_PER_DEG, ZOOM_MIN_PX_PER_DEG } from '@/features/sdr/SdrDecoderViews/map/mapProjection';
import { renderWithIntl } from '../utils/render';

// English strings for the map, merged OVER the real SdrDecoderViews JSON,
// so the test does not depend on that file's wording.
const MAP_EN = {
  keys: 'Arrow keys move the map, + and − zoom, 0 resets the view.',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  reset: 'Reset the view',
  useMyLocation: 'Use my location',
  locating: 'Finding your location…',
  locationFailed: 'Could not get your location.',
  locationDenied: 'Location access was refused.',
  locationSet: 'Receiver set to {grid}.',
  ringLabel: '{km} km',
  receiver: 'Your receiver',
};
const errors = [];
function Messages({ children }) {
  const views = messagesEnSdr.SdrDecoderViews ?? {};
  const messages = { ...messagesEnGlobal, ...messagesEnSdr, SdrDecoderViews: { ...views, map: { ...(views.map ?? {}), ...MAP_EN } } };
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC" onError={e => errors.push(e.message)}>
      {children}
    </NextIntlClientProvider>
  );
}

const DATA = decodeMapData({
  v: 1,
  source: { name: 'Natural Earth', version: 'test', scale: '1:50m', url: 'https://example.invalid/' },
  quant: 0.01,
  layers: { land: [[1000, 5000, 2000, 0, 0, 1000, -2000, 0, 0, -1000]], coast: [[1000, 5000, 2000, 0]], borders: [[2000, 5000, 0, 1000]] },
});
const POINTS = [
  { key: 'a', lat: 52.4, lon: 21.2, label: 'SP1ABC', headingDeg: 90, atMs: 1 },
  { key: 'b', lat: 51.9, lon: 20.7, label: 'SP2XYZ', atMs: 2 },
];
const TRACKS = [{ key: 'a', coords: [[52.3, 21.0, 0], [52.4, 21.2, 1]] }];
const RECEIVER = { lat: 52.2, lon: 21.0 };

// Canvas 2D stub: jsdom has none. Records every drawing call.
let drawCalls;
function ctxStub() {
  const ctx = {};
  for (const m of ['beginPath', 'moveTo', 'lineTo', 'closePath', 'stroke', 'fill', 'arc', 'fillText', 'strokeText', 'setLineDash', 'save', 'restore', 'setTransform', 'clearRect', 'fillRect', 'translate', 'rotate', 'scale']) {
    ctx[m] = (...args) => { drawCalls.push(m); return args; };
  }
  ctx.measureText = text => ({ width: String(text).length * 7 });
  return ctx;
}

let geo;
let frames;
beforeEach(() => {
  drawCalls = [];
  errors.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctxStub());
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }));
  frames = [];
  vi.stubGlobal('requestAnimationFrame', cb => { frames.push(cb); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  geo = { getCurrentPosition: vi.fn() };
  Object.defineProperty(navigator, 'geolocation', { value: geo, configurable: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete navigator.geolocation;
  expect(errors).toEqual([]);
});

function flush() {
  act(() => {
    for (let i = 0; i < 5 && frames.length; i++) frames.splice(0).forEach(cb => cb(performance.now()));
  });
}

function renderMap(props = {}, { shown = true } = {}) {
  const onViewChange = vi.fn();
  const ui = (
    <SurfaceShownProvider value={shown}>
      <MapCanvas data={DATA} points={POINTS} tracks={TRACKS} receiver={RECEIVER} rangeRingsKm={[50, 100, 200]} label="Decoded positions" onViewChange={onViewChange} onSetReceiver={vi.fn()} {...props} />
    </SurfaceShownProvider>
  );
  const result = renderWithIntl(ui, { wrapper: Messages });
  flush();
  const lastView = () => onViewChange.mock.calls.at(-1)?.[0];
  return { ...result, onViewChange, lastView };
}

describe('MapCanvas', () => {
  it('lists every key it uses in MAP_KEYS', () => {
    expect([...MAP_KEYS].sort()).toEqual(Object.keys(MAP_EN).sort());
  });

  it('is a named, focusable group described by the keys; the canvas is hidden', () => {
    renderMap();
    const group = screen.getByRole('group', { name: 'Decoded positions' });
    expect(group).toHaveAttribute('tabindex', '0');
    expect(group).toHaveAccessibleDescription(MAP_EN.keys);
    expect(document.querySelector('canvas')).toHaveAttribute('aria-hidden', 'true');
  });

  it('draws when shown (positive control) and nothing while hidden', () => {
    renderMap();
    expect(drawCalls.filter(c => c === 'stroke' || c === 'fill').length).toBeGreaterThan(0);
    drawCalls = [];
    renderMap({}, { shown: false });
    expect(drawCalls).toEqual([]);
  });

  it('arrows pan, + and - zoom, 0 resets', () => {
    const { lastView } = renderMap();
    const group = screen.getByRole('group', { name: 'Decoded positions' });
    const start = lastView();
    expect(start.width).toBe(640);
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    flush();
    expect(lastView().lon0).toBeGreaterThan(start.lon0);
    fireEvent.keyDown(group, { key: 'ArrowUp' });
    flush();
    expect(lastView().lat0).toBeGreaterThan(start.lat0);
    fireEvent.keyDown(group, { key: '+' });
    flush();
    expect(lastView().pxPerDeg).toBeCloseTo(start.pxPerDeg * 2, 9);
    fireEvent.keyDown(group, { key: '-' });
    fireEvent.keyDown(group, { key: '-' });
    flush();
    expect(lastView().pxPerDeg).toBeCloseTo(start.pxPerDeg / 2, 9);
    fireEvent.keyDown(group, { key: '0' });
    flush();
    expect(lastView()).toEqual(start);
  });

  it('keys with a modifier, and keys from a child control, are left alone', () => {
    const { lastView, onViewChange } = renderMap();
    const group = screen.getByRole('group', { name: 'Decoded positions' });
    const calls = onViewChange.mock.calls.length;
    const event = fireEvent.keyDown(group, { key: 'ArrowRight', ctrlKey: true });
    expect(event).toBe(true); // not prevented
    fireEvent.keyDown(screen.getByRole('button', { name: 'Zoom in' }), { key: 'ArrowRight' });
    flush();
    expect(onViewChange.mock.calls.length).toBe(calls);
    expect(lastView()).toBeTruthy();
  });

  it('has named zoom and reset buttons reachable by Tab, each working', async () => {
    const { user, lastView } = renderMap();
    const start = lastView();
    await user.tab();
    expect(screen.getByRole('group', { name: 'Decoded positions' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Zoom in' })).toHaveFocus();
    await user.keyboard('{Enter}');
    flush();
    expect(lastView().pxPerDeg).toBeCloseTo(start.pxPerDeg * 2, 9);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Zoom out' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Reset the view' })).toHaveFocus();
    await user.keyboard('{Enter}');
    flush();
    expect(lastView()).toEqual(start);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Use my location' })).toHaveFocus();
  });

  it('clamps wheel zoom and prevents the page scroll', () => {
    const { lastView } = renderMap();
    const group = screen.getByRole('group', { name: 'Decoded positions' });
    let notPrevented = true;
    for (let i = 0; i < 60; i++) notPrevented = fireEvent.wheel(group, { deltaY: -120, clientX: 320, clientY: 180 }) && notPrevented;
    flush();
    expect(notPrevented).toBe(false);
    expect(lastView().pxPerDeg).toBe(ZOOM_MAX_PX_PER_DEG);
    for (let i = 0; i < 120; i++) fireEvent.wheel(group, { deltaY: 120, clientX: 320, clientY: 180 });
    flush();
    expect(lastView().pxPerDeg).toBe(ZOOM_MIN_PX_PER_DEG);
  });

  it('calls Geolocation only on the button and hands a 6-character locator', async () => {
    const onSetReceiver = vi.fn();
    const { user } = renderMap({ onSetReceiver });
    expect(geo.getCurrentPosition).not.toHaveBeenCalled();
    geo.getCurrentPosition.mockImplementation(ok => ok({ coords: { latitude: 50.0614, longitude: 19.9366 } }));
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(geo.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(onSetReceiver).toHaveBeenCalledTimes(1);
    const [grid] = onSetReceiver.mock.calls[0];
    expect(grid).toBe(gridFromLatLon(50.0614, 19.9366));
    expect(grid).toMatch(/^[A-R]{2}[0-9]{2}[a-x]{2}$/);
    expect(screen.getByText(`Receiver set to ${grid}.`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use my location' })).toHaveFocus();
  });

  it('says why when Geolocation is refused and stores nothing', async () => {
    const onSetReceiver = vi.fn();
    const { user } = renderMap({ onSetReceiver });
    geo.getCurrentPosition.mockImplementation((ok, fail) => fail({ code: 1, PERMISSION_DENIED: 1 }));
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(onSetReceiver).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(MAP_EN.locationDenied);
    geo.getCurrentPosition.mockImplementation((ok, fail) => fail({ code: 2, PERMISSION_DENIED: 1 }));
    await user.click(screen.getByRole('button', { name: 'Use my location' }));
    expect(screen.getByRole('status')).toHaveTextContent(MAP_EN.locationFailed);
  });

  it('has no location button where the browser has no Geolocation', () => {
    delete navigator.geolocation;
    renderMap();
    expect(screen.queryByRole('button', { name: 'Use my location' })).toBeNull();
  });

  it('shows no location button when not asked for one', () => {
    renderMap({ onSetReceiver: undefined });
    expect(screen.queryByRole('button', { name: 'Use my location' })).toBeNull();
  });

  it('draws the rings and the receiver only with a receiver', () => {
    renderMap();
    const withReceiver = drawCalls.filter(c => c === 'fillText').length;
    drawCalls = [];
    renderMap({ receiver: null });
    const without = drawCalls.filter(c => c === 'fillText').length;
    expect(withReceiver).toBeGreaterThan(without);
  });
});
