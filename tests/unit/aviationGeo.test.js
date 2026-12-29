// App code (not a port).
import { describe, expect, it } from 'vitest';
import { bearingDeg, haversineKm, parseLocation } from '@/sdr/aviation/geo.js';

const near = (a, b, tol) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);

describe('aviation geo helpers', () => {
  it('reads a 4-character Maidenhead locator as its square centre', () => {
    expect(parseLocation('JO91')).toEqual({ lat: 51.5, lon: 19 });
    expect(parseLocation('jo91')).toEqual({ lat: 51.5, lon: 19 });
    expect(parseLocation('KO02')).toEqual({ lat: 52.5, lon: 21 });
  });

  it('reads a 6-character locator as its subsquare centre', () => {
    const p = parseLocation('JO91wm');
    near(p.lat, 51 + 12 * 2.5 / 60 + 1.25 / 60, 1e-9);
    near(p.lon, 18 + 22 * 5 / 60 + 2.5 / 60, 1e-9);
    expect(parseLocation(' KO02md ')).not.toBeNull();
  });

  it('reads "lat, lon" with either decimal sign', () => {
    expect(parseLocation('52,23, 21,01')).toEqual({ lat: 52.23, lon: 21.01 });
    expect(parseLocation('52.23, 21.01')).toEqual({ lat: 52.23, lon: 21.01 });
    expect(parseLocation('52.23,21.01')).toEqual({ lat: 52.23, lon: 21.01 });
    expect(parseLocation('52,23 21,01')).toEqual({ lat: 52.23, lon: 21.01 });
    expect(parseLocation('-33.9; 151.2')).toEqual({ lat: -33.9, lon: 151.2 });
    expect(parseLocation('52, 21')).toEqual({ lat: 52, lon: 21 });
  });

  it('refuses what is neither', () => {
    for (const bad of ['', 'EPWA', 'JO9', 'JO91w', 'ZZ00', 'JO91zz', '95, 10', '10, 181', 'abc, def', '1 2 3', null]) {
      expect(parseLocation(bad), String(bad)).toBeNull();
    }
  });

  it('measures Warsaw–Kraków as about 252 km', () => {
    const waw = { lat: 52.2297, lon: 21.0122 };
    const krk = { lat: 50.0647, lon: 19.945 };
    near(haversineKm(waw, krk), 252.0, 0.5);
    expect(haversineKm(waw, waw)).toBe(0);
  });

  it('gives the initial bearing in degrees 0–360', () => {
    near(bearingDeg({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }), 0, 1e-9);
    near(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }), 90, 1e-9);
    near(bearingDeg({ lat: 0, lon: 0 }, { lat: -1, lon: 0 }), 180, 1e-9);
    near(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: -1 }), 270, 1e-9);
    // Warsaw → Kraków is roughly south-south-west.
    const b = bearingDeg({ lat: 52.2297, lon: 21.0122 }, { lat: 50.0647, lon: 19.945 });
    expect(b).toBeGreaterThan(195);
    expect(b).toBeLessThan(200);
  });

  it('measures across the antimeridian the short way', () => {
    near(haversineKm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 }), 111.2, 0.2);
  });
});
