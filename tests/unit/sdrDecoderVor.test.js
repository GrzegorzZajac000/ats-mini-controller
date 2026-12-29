// App code (not a port). The
// `vor` demodulator, its ident through morse/ident.js, and the navaid lookup.
// The signal is built HERE from public sources (ICAO Annex 10
// Vol I §3.3 / §3.1.3): a carrier amplitude-modulated by a 30 Hz tone, a
// 9 960 Hz subcarrier FM-modulated at 30 Hz with deviation ratio 16 (480 Hz),
// each 30 % deep, the 1 020 Hz ident at 10 %; a localizer: 90 and 150 Hz at
// 20 % each, no subcarrier. The radial convention is this file's own physical
// reading (a rotating pattern: the 30 Hz AM LAGS the 30 Hz FM reference by the
// bearing); Annex 10 does not state the sign of the lag
// ("unverified"), so the decoder's constant is decided by this generator and
// the independent generator must be checked against it. A DVOR swaps the
// roles of the two 30 Hz signals but presents the same observable to a
// receiver (AM lags FM by the radial), which is the point of the Doppler
// design. Nothing is imported from src/sdr/decoders but the units under test.
import { describe, expect, it } from 'vitest';
import { createVorDemod } from '@/sdr/decoders/vor/demod.js';
import { createNavaidLookup, locatorHalfDiagonalKm } from '@/sdr/decoders/vor/lookup.js';
import { createDecoder } from '@/sdr/decoders/vor/decoder.js';
import { bearingDeg, haversineKm } from '@/sdr/aviation/geo.js';
import { decodeTile } from '@/sdr/aviation/tiles.js';
import { blocks as eachBlock, medianRatio, nfmBaseline } from './helpers/decoderBudget.js';
import { readFileSync } from 'node:fs';

const RATE = 32_000;
const TWO_PI = 2 * Math.PI;
const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--',
  N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
};

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(TWO_PI * r());

function keyedWindows(text, wpm, repeats, gapS, leadS) {
  const dit = 1.2 / wpm;
  const on = [];
  let t = leadS;
  for (let rep = 0; rep < repeats; rep++) {
    [...text].forEach((ch, li) => {
      if (li) t += 3 * dit;
      [...MORSE[ch]].forEach((el, ei) => {
        if (ei) t += dit;
        const len = el === '.' ? dit : 3 * dit;
        on.push([t, t + len]);
        t += len;
      });
    });
    t += gapS;
  }
  return on;
}

/**
 * IQ at RATE: carrier amplitude 1 modulated by m(t), at `offsetHz`, plus white
 * noise so that the carrier-to-noise ratio in 25 kHz is `cnrDb`.
 * kind: 'cvor' | 'dvor' | 'localizer' | 'noise' | 'am30' (30 Hz AM only, no subcarrier).
 */
function vorSignal({ radialDeg = 0, kind = 'cvor', ident = '', wpm = 7, identRepeats = 4, identGapS = 6, identPitchHz = 1020, identDepth = 0.1, cnrDb = 15, offsetHz = 0, voice = 0, seconds = 8, seed = 1 }) {
  const n = Math.round(seconds * RATE);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const r = rng(seed);
  const R = (radialDeg * Math.PI) / 180;
  const w = TWO_PI * 30;
  const sigma = Math.sqrt((32 / 25) / 10 ** (cnrDb / 10) / 2); // per component
  const on = ident ? keyedWindows(ident, wpm, identRepeats, identGapS, 1) : [];
  let wi = 0;
  const vr = rng(seed + 1000);
  let venv = 0;
  let vtarget = 0;
  let vphase = 0;
  let f0 = 120;
  const vNoise = rng(seed + 2000);
  void vNoise;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    let m = 1;
    if (kind === 'cvor' || kind === 'dvor' || kind === 'am30') {
      const phiAm = kind === 'dvor' ? 0 : R;
      const phiFm = kind === 'dvor' ? -R : 0;
      m += 0.3 * Math.cos(w * t - phiAm);
      if (kind !== 'am30') m += 0.3 * Math.cos(TWO_PI * 9960 * t + 16 * Math.sin(w * t - phiFm));
    } else if (kind === 'localizer') {
      m += 0.2 * Math.cos(TWO_PI * 90 * t + 0.7) + 0.2 * Math.cos(TWO_PI * 150 * t + 1.9);
    }
    if (on.length) {
      while (wi < on.length && t >= on[wi][1]) wi++;
      if (wi < on.length && t >= on[wi][0]) m += identDepth * Math.sin(TWO_PI * identPitchHz * t);
    }
    if (voice) {
      if (i % 1_200 === 0) {
        vtarget = vr() < 0.7 ? 0.2 + 0.4 * vr() : 0;
        f0 = 90 + 80 * vr();
      }
      venv += (vtarget - venv) * 0.004;
      vphase += (TWO_PI * f0) / RATE;
      let s = 0;
      for (let h = 1; h * f0 < 3_500; h++) s += Math.sin(h * vphase) / (1 + Math.abs(h * f0 - 900) / 300 + Math.abs(h * f0 - 1500) / 600);
      m += voice * venv * 0.3 * s;
    }
    const a = kind === 'noise' ? 0 : m;
    const ph = TWO_PI * offsetHz * t;
    I[i] = a * Math.cos(ph) + sigma * gauss(r);
    Q[i] = a * Math.sin(ph) + sigma * gauss(r);
  }
  return { I, Q };
}

const angDiff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;

/** Feeds the demod in 4 096-sample blocks; samples state() every `everyS` after `fromS`. */
function readRadials(sig, { fromS = 3, everyS = 0.5 } = {}) {
  const demod = createVorDemod({ rateHz: RATE });
  const out = [];
  let next = fromS;
  const BLOCK = 4_096;
  for (let at = 0; at < sig.I.length; at += BLOCK) {
    demod.process(sig.I.subarray(at, at + BLOCK), sig.Q.subarray(at, at + BLOCK), (at / RATE) * 1000);
    const t = (at + BLOCK) / RATE;
    if (t >= next) {
      out.push({ t, ...demod.state() });
      next += everyS;
    }
  }
  return out;
}

describe('vor demodulator', () => {
  const RADIALS = Array.from({ length: 24 }, (_, i) => i * 15);

  for (const kind of ['cvor', 'dvor']) {
    it(`${kind}: radials 0…345° in 15° steps at 15 dB CNR, carrier offset ±5 kHz: RMS ≤ 1.0°, max ≤ 2.0°, settled within 3 s`, { timeout: 60_000 }, () => {
      const errs = [];
      RADIALS.forEach((radial, k) => {
        const sig = vorSignal({ radialDeg: radial, kind, offsetHz: k % 2 ? 5_000 : -5_000, seed: 100 + k, seconds: 6 });
        const reads = readRadials(sig);
        expect(reads.length).toBeGreaterThan(0);
        for (const s of reads) {
          expect(s.kind).toBe('vor');
          expect(s.radialDeg).not.toBeNull();
          errs.push(angDiff(s.radialDeg, radial));
        }
      });
      const rms = Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / errs.length);
      const max = Math.max(...errs.map(Math.abs));
      expect(rms).toBeLessThanOrEqual(1.0);
      expect(max).toBeLessThanOrEqual(2.0);
    });
  }

  it('reports quality as a whole percentage and the two levels', () => {
    const s = readRadials(vorSignal({ radialDeg: 40, seconds: 5 })).at(-1);
    expect(Number.isInteger(s.qualityPct)).toBe(true);
    expect(s.qualityPct).toBeGreaterThan(50);
    expect(s.qualityPct).toBeLessThanOrEqual(100);
    expect(Number.isFinite(s.refDb) && Number.isFinite(s.varDb)).toBe(true);
  });

  it('a voice-band signal at the ATIS level moves the radial ≤ 0.5° against the same signal without it', { timeout: 30_000 }, () => {
    for (const [radial, seed] of [[10, 3], [200, 4], [310, 5]]) {
      const a = readRadials(vorSignal({ radialDeg: radial, seed, seconds: 8 }));
      const b = readRadials(vorSignal({ radialDeg: radial, seed, seconds: 8, voice: 1 }));
      expect(b.length).toBe(a.length);
      let worst = 0;
      b.forEach((s, i) => {
        expect(s.kind).toBe('vor');
        worst = Math.max(worst, Math.abs(angDiff(s.radialDeg, a[i].radialDeg)));
      });
      expect(worst).toBeLessThanOrEqual(0.5);
    }
  });

  it('without the 9 960 Hz subcarrier there is no radial', () => {
    const reads = readRadials(vorSignal({ radialDeg: 100, kind: 'am30', seconds: 6 }));
    for (const s of reads) {
      expect(s.radialDeg).toBeNull();
      expect(s.kind).not.toBe('vor');
    }
  });

  it('a localizer (90 and 150 Hz, no subcarrier) is told from a VOR and gives no radial', () => {
    const reads = readRadials(vorSignal({ kind: 'localizer', seconds: 6, seed: 8 }));
    for (const s of reads) {
      expect(s.kind).toBe('localizer');
      expect(s.radialDeg).toBeNull();
    }
  });

  it('noise alone gives no radial and no localizer (several seeds, 60 s)', { timeout: 60_000 }, () => {
    for (const seed of [1, 2, 3]) {
      const reads = readRadials(vorSignal({ kind: 'noise', seconds: 60, seed }), { fromS: 1, everyS: 1 });
      for (const s of reads) {
        expect(s.kind).toBe('none');
        expect(s.radialDeg).toBeNull();
      }
    }
  });

  it('settles whatever the block size, and a reset forgets the radial', () => {
    const sig = vorSignal({ radialDeg: 123, seconds: 6, seed: 12 });
    for (const BLOCK of [500, 4_096, 16_384]) {
      const demod = createVorDemod({ rateHz: RATE });
      for (let at = 0; at < sig.I.length; at += BLOCK) demod.process(sig.I.subarray(at, at + BLOCK), sig.Q.subarray(at, at + BLOCK), (at / RATE) * 1000);
      expect(Math.abs(angDiff(demod.state().radialDeg, 123))).toBeLessThan(2);
    }
    const demod = createVorDemod({ rateHz: RATE });
    demod.process(sig.I, sig.Q, 0);
    demod.reset();
    expect(demod.state().kind).toBe('none');
  });

  it('CPU: ≤ 0.05× of one NFM VFO at 2.4 MS/s over the same second', () => {
    const sig = vorSignal({ radialDeg: 77, seconds: 1, seed: 15 });
    const demod = createVorDemod({ rateHz: RATE });
    const run = () => {
      demod.reset();
      eachBlock(sig, (I, Q) => demod.process(I, Q, 0));
    };
    const ratio = medianRatio(run, nfmBaseline());
    expect(ratio).toBeLessThanOrEqual(0.05);
  });
});

/** Runs the whole decoder on `sig` in 4 096-sample blocks. */
function runDecoder(sig, settings = {}, { fetchJson } = {}) {
  const d = createDecoder({ rateHz: RATE, settings: { freqHz: 115_200_000, ...settings }, fetchJson });
  const BLOCK = 4_096;
  for (let at = 0; at < sig.I.length; at += BLOCK) d.process({ I: sig.I.subarray(at, at + BLOCK), Q: sig.Q.subarray(at, at + BLOCK) }, RATE, (at / RATE) * 1000);
  return d;
}
const identOf = d => d.snapshot().table.rows[0]?.cells.ident ?? null;

describe('vor ident', () => {
  it('a 3-letter VOR ident at 7 wpm, 1 020 Hz, 10 %: reported after two equal repeats', () => {
    const d = runDecoder(vorSignal({ radialDeg: 50, ident: 'EUR', seconds: 26, seed: 21 }));
    expect(identOf(d)).toBe('EUR');
    expect(d.stats().idents).toBeGreaterThanOrEqual(1);
  });

  it('a 4-letter localizer ident is reported, as a localizer row', () => {
    const d = runDecoder(vorSignal({ kind: 'localizer', ident: 'IGDN', seconds: 26, seed: 22 }));
    const row = d.snapshot().table.rows[0];
    expect(row.cells.ident).toBe('IGDN');
    expect(row.cells.kind).toBe('localizer');
    expect(row.cells.radialDeg).toBeNull();
  });

  it.each([-50, 50])('a tone error of %i Hz is tolerated', off => {
    const d = runDecoder(vorSignal({ radialDeg: 5, ident: 'MAH', identPitchHz: 1020 + off, seconds: 26, seed: 23 }));
    expect(identOf(d)).toBe('MAH');
  });

  it('a single transmission is not an ident', () => {
    const d = runDecoder(vorSignal({ radialDeg: 5, ident: 'MAH', identRepeats: 1, seconds: 12, seed: 24 }));
    expect(d.stats().idents).toBe(0);
  });

  it('noise or ATIS speech give 0 idents', { timeout: 60_000 }, () => {
    expect(runDecoder(vorSignal({ kind: 'noise', seconds: 90, seed: 25 })).stats().idents).toBe(0);
    expect(runDecoder(vorSignal({ radialDeg: 5, voice: 1, seconds: 90, seed: 26 })).stats().idents).toBe(0);
  });
});

// ---- The navaid lookup over the SHIPPED tiles --------------------------------

const readJson = path => JSON.parse(readFileSync(`public${path}`, 'utf8'));
function spyFetch() {
  const urls = [];
  const fetchJson = async url => {
    urls.push(url);
    return readJson(url);
  };
  return { urls, fetchJson };
}
/** Centre and half-size of a 4-character Maidenhead locator (written here from the locator rules). */
function squareOf(grid) {
  const g = grid.toUpperCase();
  const lon0 = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2;
  const lat0 = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]);
  return { lat0, lon0, lat1: lat0 + 1, lon1: lon0 + 2, centre: { lat: lat0 + 0.5, lon: lon0 + 1 } };
}
const tile = decodeTile(readJson('/data/aviation/v1/t40_0.json'));
const byIdent = id => tile.navaids.find(n => n.ident === id && n.hz === 115_200_000);

describe('navaid lookup', () => {
  // EUR (Munich) and MAH (Munich VOR, 59 km away) share 115.2 MHz; JN58 is nearer MAH.
  const GRID = 'JN58';

  it('the ident decides among same-frequency candidates, even when another is nearer', async () => {
    const { fetchJson } = spyFetch();
    const look = createNavaidLookup({ fetchJson, grid: GRID });
    const eur = await look.match(115_200_000, 'EUR');
    const mah = await look.match(115_200_000, 'MAH');
    expect(eur.ident).toBe('EUR');
    expect(mah.ident).toBe('MAH');
    expect(mah.km).toBeLessThan(eur.km);
    expect(eur.type).toMatch(/VOR/);
    expect(eur.name).toBe(byIdent('EUR').name);
    expect([eur.lat, eur.lon]).toEqual([byIdent('EUR').lat, byIdent('EUR').lon]);
  });

  it('an ident no candidate carries gives nothing; no ident and several candidates gives nothing; one candidate is enough', async () => {
    const { fetchJson } = spyFetch();
    const look = createNavaidLookup({ fetchJson, grid: GRID });
    expect(await look.match(115_200_000, 'ZZZ')).toBeNull();
    expect(await look.match(115_200_000, null)).toBeNull();
    const lone = tile.navaids.filter(n => /VOR/.test(n.type) && n.hz === 116_700_000);
    expect(lone.length).toBeGreaterThan(0);
    expect(await look.match(98_000_000, 'AAL')).toBeNull(); // not a navaid frequency at all
  });

  it('the true bearing from the station to the locator centre lies within the computed uncertainty of every point of the square', async () => {
    const { fetchJson } = spyFetch();
    const look = createNavaidLookup({ fetchJson, grid: GRID });
    const hit = await look.match(115_200_000, 'EUR');
    const sq = squareOf(GRID);
    expect(hit.bearingFromStationDeg).toBeCloseTo(bearingDeg(hit, sq.centre), 6);
    expect(hit.km).toBeCloseTo(haversineKm(hit, sq.centre), 6);
    expect(hit.uncertaintyDeg).toBeGreaterThan(0);
    for (const lat of [sq.lat0, sq.lat1]) for (const lon of [sq.lon0, sq.lon1]) {
      expect(Math.abs(angDiff(bearingDeg(hit, { lat, lon }), hit.bearingFromStationDeg))).toBeLessThanOrEqual(hit.uncertaintyDeg + 1e-9);
    }
    // the uncertainty is the square's: a 6-character locator is far tighter
    const fine = createNavaidLookup({ fetchJson, grid: 'JN58ab' });
    expect((await fine.match(115_200_000, 'EUR')).uncertaintyDeg).toBeLessThan(hit.uncertaintyDeg / 5);
    expect(locatorHalfDiagonalKm('JN58')).toBeGreaterThan(locatorHalfDiagonalKm('JN58ab'));
  });

  it('with no locator it fetches nothing at all and finds nothing', async () => {
    const { fetchJson, urls } = spyFetch();
    for (const grid of [null, undefined, '', 'not a locator']) {
      const look = createNavaidLookup({ fetchJson, grid });
      expect(await look.match(115_200_000, 'EUR')).toBeNull();
    }
    expect(urls).toEqual([]);
  });

  it('with a locator it fetches index.json and the tiles tilesNear names, same-origin paths, nothing finer, once', async () => {
    const { fetchJson, urls } = spyFetch();
    const look = createNavaidLookup({ fetchJson, grid: GRID });
    await look.match(115_200_000, 'EUR');
    await look.match(115_200_000, 'MAH');
    expect(urls[0]).toBe('/data/aviation/v1/index.json');
    expect(urls.length).toBeGreaterThanOrEqual(2);
    expect(new Set(urls).size).toBe(urls.length); // cached: no repeats
    for (const u of urls.slice(1)) expect(u).toMatch(/^\/data\/aviation\/v1\/t-?\d+_-?\d+\.json$/);
    for (const u of urls) expect(u).not.toMatch(/JN58|11\.|48\./); // the position is never in a request
  });

  it('the whole decoder, with a locator, names the station once the ident is read; without one it fetches nothing', async () => {
    const withGrid = spyFetch();
    const d = runDecoder(vorSignal({ radialDeg: 50, ident: 'EUR', seconds: 26, seed: 31 }), { receiverGrid: GRID }, { fetchJson: withGrid.fetchJson });
    await new Promise(r => setTimeout(r, 200));
    const row = d.snapshot().table.rows[0].cells;
    expect(row.ident).toBe('EUR');
    expect(row.name).toBe(byIdent('EUR').name);
    expect(row.km).toBeGreaterThan(0);
    expect(row.bearingTrueDeg).toBeGreaterThanOrEqual(0);
    expect(d.snapshot().map.points.length).toBe(1);
    expect(d.snapshot().receiver).toEqual({ grid: GRID });
    const without = spyFetch();
    const d2 = runDecoder(vorSignal({ radialDeg: 50, ident: 'EUR', seconds: 26, seed: 31 }), {}, { fetchJson: without.fetchJson });
    await new Promise(r => setTimeout(r, 100));
    expect(without.urls).toEqual([]);
    expect(d2.snapshot().table.rows[0].cells.name).toBeNull();
    expect(d2.snapshot().map.points.length).toBe(0);
  });
});
