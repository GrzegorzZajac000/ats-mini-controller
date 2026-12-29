// App code (not a port).
import { describe, expect, it } from 'vitest';
import { gridFromLatLon } from '@/functions/gridSquare';
import {
  ZOOM_MAX_PX_PER_DEG, ZOOM_MIN_PX_PER_DEG, fitBounds, locatorFromLatLon, makeView, panBy, project,
  rangeRings, unproject, wrapLon, zoomAt,
} from '@/features/sdr/SdrDecoderViews/map/mapProjection';

// Independent haversine (mean Earth radius, IUGG), not the module's.
const R = 6371.0088;
const rad = d => (d * Math.PI) / 180;
function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

describe('mapProjection', () => {
  const views = [
    makeView({ lat0: 52.2, lon0: 21.0, pxPerDeg: 40, width: 640, height: 360 }),
    makeView({ lat0: -33.9, lon0: 151.2, pxPerDeg: 3, width: 320, height: 240 }),
    makeView({ lat0: 64, lon0: 179.5, pxPerDeg: 120, width: 800, height: 600 }),
    makeView({ lat0: 0, lon0: -180, pxPerDeg: 1.5, width: 1000, height: 500 }),
  ];

  it('project and unproject round-trip within 1e-9', () => {
    for (const view of views) {
      for (const [lat, lon] of [[view.lat0, view.lon0], [view.lat0 + 1.25, wrapLon(view.lon0 - 2.5)], [view.lat0 - 0.3, wrapLon(view.lon0 + 7.75)]]) {
        const { x, y } = project(view, lat, lon);
        const back = unproject(view, x, y);
        expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
        expect(Math.abs(wrapLon(back.lon - lon))).toBeLessThan(1e-9);
        const again = project(view, back.lat, back.lon);
        expect(Math.abs(again.x - x)).toBeLessThan(1e-9);
        expect(Math.abs(again.y - y)).toBeLessThan(1e-9);
      }
    }
  });

  it('puts the view centre in the middle of the canvas, north up, east right', () => {
    const view = views[0];
    expect(project(view, view.lat0, view.lon0)).toEqual({ x: 320, y: 180 });
    expect(project(view, view.lat0 + 1, view.lon0).y).toBeLessThan(180);
    expect(project(view, view.lat0, view.lon0 + 1).x).toBeGreaterThan(320);
    // equirectangular with cos(lat0): one degree of longitude is shorter
    const dx = project(view, view.lat0, view.lon0 + 1).x - 320;
    expect(dx).toBeCloseTo(40 * Math.cos(rad(52.2)), 9);
  });

  it('wraps longitudes across the antimeridian', () => {
    expect(wrapLon(180)).toBe(-180);
    expect(wrapLon(190)).toBe(-170);
    expect(wrapLon(-540)).toBe(-180);
    const view = views[2]; // centred on 179.5 E
    const east = project(view, 64, -179.5); // 1° further east, across the line
    const centre = project(view, 64, 179.5);
    expect(east.x - centre.x).toBeCloseTo(120 * Math.cos(rad(64)), 9);
    expect(unproject(view, east.x, east.y).lon).toBeCloseTo(-179.5, 9);
  });

  it('fitBounds covers every point with the margin', () => {
    const points = [{ lat: 52.2, lon: 21 }, { lat: 54.4, lon: 18.6 }, { lat: 50.1, lon: 19.9 }, { lat: 53.1, lon: 23.2 }];
    const view = fitBounds(points, { width: 640, height: 360, margin: 24 });
    for (const p of points) {
      const { x, y } = project(view, p.lat, p.lon);
      expect(x).toBeGreaterThanOrEqual(24 - 1e-9);
      expect(x).toBeLessThanOrEqual(640 - 24 + 1e-9);
      expect(y).toBeGreaterThanOrEqual(24 - 1e-9);
      expect(y).toBeLessThanOrEqual(360 - 24 + 1e-9);
    }
  });

  it('fitBounds takes the short way across the antimeridian', () => {
    const points = [{ lat: 65, lon: 179 }, { lat: 66, lon: -179 }, { lat: 64.5, lon: 178.5 }];
    const view = fitBounds(points, { width: 640, height: 360, margin: 24 });
    expect(Math.abs(wrapLon(view.lon0 - 179.75))).toBeLessThan(0.5);
    expect(view.pxPerDeg).toBeGreaterThan(50); // a 2.5° span, not 358°
    for (const p of points) {
      const { x } = project(view, p.lat, p.lon);
      expect(x).toBeGreaterThanOrEqual(24 - 1e-9);
      expect(x).toBeLessThanOrEqual(616 + 1e-9);
    }
  });

  it('fitBounds of nothing is the whole world, of one point a regional view', () => {
    const world = fitBounds([], { width: 720, height: 360 });
    expect(world.lat0).toBe(0);
    expect(world.lon0).toBe(0);
    expect(world.pxPerDeg).toBeLessThanOrEqual(2);
    const one = fitBounds([{ lat: 52.2, lon: 21 }], { width: 640, height: 360 });
    expect(one.lat0).toBe(52.2);
    expect(one.lon0).toBe(21);
    expect(one.pxPerDeg).toBeGreaterThan(world.pxPerDeg);
    expect(one.pxPerDeg).toBeLessThanOrEqual(ZOOM_MAX_PX_PER_DEG);
  });

  it('rangeRings radii match haversine within 0.5 %', () => {
    for (const centre of [{ lat: 52.2, lon: 21 }, { lat: -70, lon: 170 }, { lat: 0, lon: -179.9 }]) {
      const rings = rangeRings(centre, [50, 100, 200, 500]);
      expect(rings.map(r => r.km)).toEqual([50, 100, 200, 500]);
      for (const ring of rings) {
        expect(ring.coords.length).toBeGreaterThanOrEqual(64);
        for (const [lat, lon] of ring.coords) {
          expect(Math.abs(lon)).toBeLessThanOrEqual(180);
          const d = haversine(centre, { lat, lon });
          expect(Math.abs(d - ring.km) / ring.km).toBeLessThan(0.005);
        }
      }
    }
  });

  it('zoomAt keeps the point under the cursor and clamps', () => {
    const view = views[0];
    const before = unproject(view, 100, 50);
    const zoomed = zoomAt(view, 2, 100, 50);
    expect(zoomed.pxPerDeg).toBe(80);
    const after = unproject(zoomed, 100, 50);
    expect(after.lat).toBeCloseTo(before.lat, 9);
    expect(after.lon).toBeCloseTo(before.lon, 9);
    expect(zoomAt(view, 1e9, 0, 0).pxPerDeg).toBe(ZOOM_MAX_PX_PER_DEG);
    expect(zoomAt(view, 1e-9, 0, 0).pxPerDeg).toBe(ZOOM_MIN_PX_PER_DEG);
  });

  it('panBy moves the centre by pixels, wraps longitude and clamps latitude', () => {
    const view = views[0];
    const east = panBy(view, 40 * Math.cos(rad(52.2)), 0);
    expect(east.lon0).toBeCloseTo(22, 9);
    const north = panBy(view, 0, -40);
    expect(north.lat0).toBeCloseTo(53.2, 9);
    expect(panBy(view, 0, -1e9).lat0).toBeLessThanOrEqual(85);
    const across = panBy(views[2], 120 * Math.cos(rad(64)), 0);
    expect(across.lon0).toBeCloseTo(-179.5, 9);
  });

  it('locatorFromLatLon gives the 6-character Maidenhead locator', () => {
    for (const [lat, lon] of [[52.2297, 21.0122], [-33.8688, 151.2093], [40.7128, -74.006], [89.9, 179.9], [-90, -180]]) {
      expect(locatorFromLatLon(lat, lon)).toBe(gridFromLatLon(lat, lon));
    }
    expect(locatorFromLatLon(52.2297, 21.0122)).toMatch(/^[A-R]{2}[0-9]{2}[a-x]{2}$/);
  });
});
