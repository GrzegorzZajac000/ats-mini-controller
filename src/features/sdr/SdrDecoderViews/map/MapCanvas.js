'use client';
// App code (not a port).
// The decoders' map: a Canvas 2D basemap from Natural Earth
// 1:50m (mapData.js, handed in as `data`), decoded points and tracks with
// their labels, range rings round the receiver and the receiver mark. Never
// the only way to read the data: MapView always shows the table twin.
// Keyboard (on the focused map): arrows pan, + / - zoom, 0 resets; buttons do
// the same; wheel, pinch and drag too, never the only way (2.5.7). Nothing
// draws while the surface is hidden. Geolocation runs on a press of "Use my
// location" only and leaves as a 6-character locator through onSetReceiver.
// Reached through ONE inline import('./map/MapCanvas') in MapView.

import { Crosshair, LocateFixed, Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Button from '@/ui/Button/Button';
import { useSurfaceShown } from '../../surfaceShown';
import {
  destination, fitBounds, locatorFromLatLon, makeView, panBy, projectX, rangeRings, wrapLon, zoomAt,
} from './mapProjection';
import S from './MapCanvas.module.scss';

const PAN_SHARE = 1 / 8;
const KEY_ZOOM = 2;
const FIT_MARGIN_PX = 28;
const DEFAULT_RINGS_KM = Object.freeze([50, 100, 200]);
const GEO_OPTIONS = Object.freeze({ enableHighAccuracy: false, maximumAge: 10 * 60 * 1000, timeout: 20 * 1000 });
const FALLBACK = Object.freeze({
  sea: '#10161c', land: '#26313b', coast: '#7d8a96', border: '#56636e', ring: '#9aa6b2',
  text: '#e6edf3', accent: '#4fb3ff', receiver: '#ffb454', halo: '#0b0f14',
});
// Design tokens, read at draw time so the theme switch repaints right.
const TOKENS = Object.freeze({
  sea: '--color-bg-sunken', land: '--color-bg-subtle', coast: '--color-border-strong', border: '--color-border-default',
  ring: '--color-fg-muted', text: '--color-fg-default', accent: '--color-fg-accent', receiver: '--color-fg-warning',
  halo: '--color-bg-surface',
});

function readColours(el) {
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const out = {};
  for (const [name, token] of Object.entries(TOKENS)) {
    out[name] = style?.getPropertyValue(token)?.trim() || FALLBACK[name];
  }
  return out;
}

/** The home view: rings (or points, or the receiver), else the world. With `fitPoints` the rings do not count. */
function homeView(size, { points, receiver, rangeRingsKm: ringsKm, fitPoints = false }) {
  const fit = points.map(p => ({ lat: p.lat, lon: p.lon }));
  if (receiver) {
    fit.push(receiver);
    const km = !fitPoints && ringsKm.length ? Math.max(...ringsKm) : 0;
    if (km > 0) for (const b of [0, 90, 180, 270]) fit.push(destination(receiver, b, km));
  }
  return fitBounds(fit, { width: size.width, height: size.height, margin: FIT_MARGIN_PX });
}

/**
 * What the home view depends on: the receiver and whether any point exists.
 * A change refits the map until the user has moved it (the locator arrives
 * after the first size, and points after the first frame).
 */
export function fitKey(receiver, points) {
  return `${receiver ? `${receiver.lat},${receiver.lon}` : '-'}|${points.length > 0 ? 'p' : '-'}`;
}

/**
 * Whether a range-ring label would sit on the receiver's label (px boxes:
 * receiver label at (+10, 0), ring label at (+4, +8) from the ring's top).
 */
export function ringLabelCollides(ringTop, receiverXY, { labelWidth = 90, height = 14 } = {}) {
  const dx = ringTop.x + 4 - (receiverXY.x + 10);
  const dy = ringTop.y + 8 - receiverXY.y;
  return dx < labelWidth && dx > -labelWidth && Math.abs(dy) < height;
}

/** Visible longitude half-width of a view, in degrees. */
function halfWidthDeg(view) {
  return view.width / 2 / (Math.max(0.05, Math.cos((view.lat0 * Math.PI) / 180)) * view.pxPerDeg);
}

/** The ±360° copies of a [west, east] longitude range the view can see. */
function copiesInView(view, west, east, hw) {
  const out = [];
  for (const k of [-360, 0, 360]) {
    if (west - view.lon0 + k <= hw && east - view.lon0 + k >= -hw) out.push(k);
  }
  return out;
}

function pathLines(ctx, view, lines, { close }) {
  const hw = halfWidthDeg(view);
  const hh = view.height / 2 / view.pxPerDeg;
  const cy = view.height / 2;
  for (const line of lines) {
    const [west, south, east, north] = line.bbox;
    if (south - view.lat0 > hh || north - view.lat0 < -hh) continue;
    const c = line.coords;
    for (const k of copiesInView(view, west, east, hw)) {
      const shift = k - view.lon0;
      ctx.moveTo(projectX(view, c[0] + shift), cy - (c[1] - view.lat0) * view.pxPerDeg);
      for (let i = 2; i < c.length; i += 2) {
        ctx.lineTo(projectX(view, c[i] + shift), cy - (c[i + 1] - view.lat0) * view.pxPerDeg);
      }
      if (close) ctx.closePath();
    }
  }
}

/** [lat, lon] pairs drawn continuously (no jump at the antimeridian). */
function pathLatLon(ctx, view, coords) {
  if (!coords.length) return;
  const cy = view.height / 2;
  let dLon = wrapLon(coords[0][1] - view.lon0);
  ctx.moveTo(projectX(view, dLon), cy - (coords[0][0] - view.lat0) * view.pxPerDeg);
  for (let i = 1; i < coords.length; i++) {
    dLon += wrapLon(coords[i][1] - coords[i - 1][1]);
    ctx.lineTo(projectX(view, dLon), cy - (coords[i][0] - view.lat0) * view.pxPerDeg);
  }
}

function xyOf(view, lat, lon) {
  return { x: projectX(view, wrapLon(lon - view.lon0)), y: view.height / 2 - (lat - view.lat0) * view.pxPerDeg };
}

function outsideView(view, p) {
  const { x, y } = xyOf(view, p.lat, p.lon);
  return x < 0 || y < 0 || x > view.width || y > view.height;
}

function labelAt(ctx, colours, text, x, y) {
  ctx.lineWidth = 3;
  ctx.strokeStyle = colours.halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = colours.text;
  ctx.fillText(text, x, y);
}

function draw(ctx, view, { data, points, tracks, receiver, rings, colours, ringLabel, receiverLabel, dpr }) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = colours.sea;
  ctx.fillRect(0, 0, view.width, view.height);
  if (data) {
    ctx.beginPath();
    pathLines(ctx, view, data.layers.land, { close: true });
    ctx.fillStyle = colours.land;
    ctx.fill('evenodd');
    ctx.beginPath();
    pathLines(ctx, view, data.layers.coast, { close: false });
    ctx.lineWidth = 1;
    ctx.strokeStyle = colours.coast;
    ctx.stroke();
    ctx.beginPath();
    pathLines(ctx, view, data.layers.borders, { close: false });
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = colours.border;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.font = '12px ui-monospace, monospace';
  ctx.textBaseline = 'middle';
  if (receiver) {
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = colours.ring;
    for (const ring of rings) {
      ctx.beginPath();
      pathLatLon(ctx, view, ring.coords);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const home = xyOf(view, receiver.lat, receiver.lon);
    for (const ring of rings) {
      const top = xyOf(view, ring.coords[0][0], ring.coords[0][1]);
      if (ringLabelCollides(top, home)) continue;
      labelAt(ctx, colours, ringLabel(ring.km), top.x + 4, top.y + 8);
    }
  }
  ctx.lineWidth = 2;
  ctx.strokeStyle = colours.accent;
  for (const track of tracks) {
    if (track.coords.length < 2) continue;
    ctx.beginPath();
    pathLatLon(ctx, view, track.coords);
    ctx.stroke();
  }
  // Every point has its dot; a label only where it fits, the newest first (the table names them all).
  const labels = [];
  for (const p of points) {
    const { x, y } = xyOf(view, p.lat, p.lon);
    if (x < -40 || y < -20 || x > view.width + 40 || y > view.height + 20) continue;
    ctx.fillStyle = colours.accent;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    if (Number.isFinite(p.headingDeg)) {
      const a = (p.headingDeg * Math.PI) / 180;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.sin(a) * 14, y - Math.cos(a) * 14);
      ctx.stroke();
    }
    if (p.label) labels.push({ text: p.label, x: x + 8, y });
  }
  const taken = [];
  for (let i = labels.length - 1; i >= 0; i--) {
    const { text, y } = labels[i];
    const width = ctx.measureText(text).width;
    // At the frame's right edge the label goes to the dot's left.
    const x = labels[i].x + width > view.width ? labels[i].x - 16 - width : labels[i].x;
    const box = { left: x - 2, right: x + width + 2, top: y - 8, bottom: y + 8 };
    if (taken.some(b => b.left < box.right && box.left < b.right && b.top < box.bottom && box.top < b.bottom)) continue;
    taken.push(box);
    labelAt(ctx, colours, text, x, y);
  }
  if (receiver) {
    const { x, y } = xyOf(view, receiver.lat, receiver.lon);
    ctx.fillStyle = colours.receiver;
    ctx.beginPath();
    ctx.moveTo(x, y - 7);
    ctx.lineTo(x + 7, y);
    ctx.lineTo(x, y + 7);
    ctx.lineTo(x - 7, y);
    ctx.closePath();
    ctx.fill();
    // A point labelled on the same spot (a station next door): the receiver's label goes below.
    const crowded = points.some(p => {
      const q = xyOf(view, p.lat, p.lon);
      return p.label && Math.abs(q.x - x) < 60 && Math.abs(q.y - y) < 12;
    });
    labelAt(ctx, colours, receiverLabel, x + 10, crowded ? y + 16 : y);
  }
}

function useSize(ref) {
  const [size, setSize] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const width = Math.round(r.width);
      const height = Math.round(r.height);
      setSize(s => (s && s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref]);
  return size;
}

const hasGeolocation = () => typeof navigator !== 'undefined' && !!navigator.geolocation;

export default function MapCanvas({
  data = null,
  points = [],
  tracks = [],
  receiver = null,
  rangeRingsKm = DEFAULT_RINGS_KM,
  fitPoints = false,
  label,
  onViewChange,
  onSetReceiver,
}) {
  const t = useTranslations('SdrDecoderViews');
  const shown = useSurfaceShown();
  const keysId = useId();
  const groupRef = useRef(null);
  const boxRef = useRef(null);
  const canvasRef = useRef(null);
  const size = useSize(boxRef);
  const [view, setView] = useState(null);
  const [moved, setMoved] = useState(false);
  const [geoState, setGeoState] = useState({ busy: false, text: '' });
  // Client-only (MapView loads it with ssr: false), so no hydration to match.
  const geoAvailable = hasGeolocation();
  const inputs = useRef({ points, receiver, rangeRingsKm, fitPoints });
  useLayoutEffect(() => {
    inputs.current = { points, receiver, rangeRingsKm, fitPoints };
  });

  const reset = useCallback(() => {
    setMoved(false);
    if (!size || !size.width || !size.height) return;
    setView(homeView(size, inputs.current));
  }, [size]);

  // First size: the home view. Later sizes keep the centre and the zoom.
  useLayoutEffect(() => {
    if (!size || !size.width || !size.height) return;
    setView(v => (v ? makeView({ ...v, width: size.width, height: size.height }) : homeView(size, inputs.current)));
  }, [size]);

  // Refit while the user has not moved the map (locator / first points arrive late).
  const fitted = useRef(null);
  const key = fitKey(receiver, points);
  useLayoutEffect(() => {
    if (!size || !size.width || !size.height) return;
    if (fitted.current === null) {
      fitted.current = key;
      return;
    }
    if (fitted.current === key) return;
    fitted.current = key;
    if (!moved) setView(homeView(size, inputs.current));
  }, [key, size, moved]);

  // Stations come and go all over the world: until the user moves the map, a
  // new one outside the frame refits it (only when the points change, so a
  // set the lowest zoom cannot hold does not refit for ever).
  const [followed, setFollowed] = useState(points);
  if (followed !== points) {
    setFollowed(points);
    if (fitPoints && !moved && view && size?.width && size?.height && points.some(p => outsideView(view, p))) {
      setView(homeView(size, { points, receiver, rangeRingsKm, fitPoints }));
    }
  }

  useEffect(() => {
    if (view) onViewChange?.(view);
  }, [view, onViewChange]);

  const rings = useMemo(() => (receiver ? rangeRings(receiver, rangeRingsKm) : []), [receiver, rangeRingsKm]);

  // Draw at most once a frame, only while shown.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!shown || !view || !canvas) return undefined;
    const id = requestAnimationFrame(() => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(3, globalThis.devicePixelRatio || 1);
      const w = Math.round(view.width * dpr);
      const h = Math.round(view.height * dpr);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      draw(ctx, view, {
        data, points, tracks, receiver, rings, dpr,
        colours: readColours(groupRef.current ?? canvas),
        ringLabel: km => t('map.ringLabel', { km }),
        receiverLabel: t('map.receiver'),
      });
    });
    return () => cancelAnimationFrame(id);
  }, [shown, view, data, points, tracks, receiver, rings, t]);

  const zoomBy = useCallback(factor => {
    setMoved(true);
    setView(v => (v ? zoomAt(v, factor) : v));
  }, []);

  const onKeyDown = event => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey || !view) return;
    const step = Math.min(view.width, view.height) * PAN_SHARE;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[event.key]) {
      const [dx, dy] = moves[event.key];
      setMoved(true);
      setView(v => panBy(v, dx, dy));
    } else if (event.key === '+' || event.key === '=') {
      zoomBy(KEY_ZOOM);
    } else if (event.key === '-' || event.key === '_') {
      zoomBy(1 / KEY_ZOOM);
    } else if (event.key === '0') {
      reset();
    } else {
      return;
    }
    event.preventDefault();
  };

  // Wheel: a non-passive listener, so the page never scrolls under the map.
  useEffect(() => {
    const el = groupRef.current;
    if (!el) return undefined;
    const onWheel = event => {
      event.preventDefault();
      setMoved(true);
      const r = el.getBoundingClientRect();
      const px = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY;
      const factor = Math.min(2, Math.max(0.5, 2 ** (-px / 240)));
      const x = event.clientX - r.left;
      const y = event.clientY - r.top;
      setView(v => (v ? zoomAt(v, factor, x, y) : v));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Drag pans; two pointers pinch round their midpoint.
  const pointers = useRef(new Map());
  const onPointerDown = event => {
    if (event.button > 0) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = event => {
    const map = pointers.current;
    const last = map.get(event.pointerId);
    if (!last) return;
    setMoved(true);
    const r = event.currentTarget.getBoundingClientRect();
    if (map.size === 1) {
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      setView(v => (v ? panBy(v, -dx, -dy) : v));
    } else if (map.size === 2) {
      const [other] = [...map.entries()].filter(([id]) => id !== event.pointerId).map(([, p]) => p);
      const before = Math.hypot(last.x - other.x, last.y - other.y);
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      if (before > 0 && after > 0) {
        const mx = (event.clientX + other.x) / 2 - r.left;
        const my = (event.clientY + other.y) / 2 - r.top;
        setView(v => (v ? zoomAt(v, after / before, mx, my) : v));
      }
    }
    map.set(event.pointerId, { x: event.clientX, y: event.clientY });
  };
  const onPointerEnd = event => {
    pointers.current.delete(event.pointerId);
  };

  const locate = () => {
    if (!hasGeolocation() || geoState.busy) return;
    setGeoState({ busy: true, text: t('map.locating') });
    navigator.geolocation.getCurrentPosition(
      position => {
        const grid = locatorFromLatLon(position.coords.latitude, position.coords.longitude);
        setGeoState({ busy: false, text: t('map.locationSet', { grid }) });
        onSetReceiver?.(grid);
      },
      error => {
        const denied = error && error.code === (error.PERMISSION_DENIED ?? 1);
        setGeoState({ busy: false, text: t(denied ? 'map.locationDenied' : 'map.locationFailed') });
      },
      GEO_OPTIONS,
    );
  };

  return (
    <div className={S.root}>
      <div
        ref={groupRef}
        className={S.map}
        role="group"
        aria-label={label}
        aria-describedby={keysId}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
      >
        <div ref={boxRef} className={S.box}>
          <canvas ref={canvasRef} className={S.canvas} aria-hidden="true" />
        </div>
        <span id={keysId} className={S.hidden}>{t('map.keys')}</span>
      </div>
      <div className={S.tools}>
        <Button size="sm" variant="secondary" icon={Plus} onClick={() => zoomBy(KEY_ZOOM)}>{t('map.zoomIn')}</Button>
        <Button size="sm" variant="secondary" icon={Minus} onClick={() => zoomBy(1 / KEY_ZOOM)}>{t('map.zoomOut')}</Button>
        <Button size="sm" variant="secondary" icon={Crosshair} onClick={reset}>{t('map.reset')}</Button>
        {onSetReceiver && geoAvailable ? (
          <Button size="sm" variant="ghost" icon={LocateFixed} loading={geoState.busy} onClick={locate}>{t('map.useMyLocation')}</Button>
        ) : null}
      </div>
      <p className={S.status} role="status">{geoState.text}</p>
    </div>
  );
}
