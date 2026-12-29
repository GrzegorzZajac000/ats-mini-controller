// App code (not a port). Seeded adversarial input to the
// audio and IQ decoders (never throw, bounded rows), floods, and
// PLB rows exported and mapped like any beacon.
import { describe, expect, it } from 'vitest';
import { createDecoder as elt } from '@/sdr/decoders/elt/decoder.js';
import { createDecoder as pk } from '@/sdr/decoders/packet9600/decoder.js';
import { createDecoder as ncdxf } from '@/sdr/decoders/ncdxf/decoder.js';
import { createDecoder as selcall } from '@/sdr/decoders/selcall/decoder.js';
import { createDecoder as sarsat } from '@/sdr/decoders/sarsat/decoder.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { selcallAudio } from './helpers/selcallGen.js';
import { g3ruhSignal } from './helpers/g3ruhGen.js';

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

const kinds = ['noise', 'big', 'nan', 'inf', 'zero', 'dc', 'tone'];
function block(r, n, kind) {
  const f = () => new Float32Array(n);
  const I = f(); const Q = f();
  for (let i = 0; i < n; i++) {
    let v;
    if (kind === 'noise') v = r() * 2 - 1;
    else if (kind === 'big') v = (r() * 2 - 1) * 1e30;
    else if (kind === 'nan') v = r() < 0.5 ? NaN : r();
    else if (kind === 'inf') v = r() < 0.5 ? Infinity : -Infinity;
    else if (kind === 'dc') v = 0.9;
    else if (kind === 'tone') v = Math.sin(i * 0.3 + n);
    else v = 0;
    I[i] = v; Q[i] = kind === 'noise' ? r() * 2 - 1 : v;
  }
  return { I, Q };
}

const rowsOf = d => {
  const v = d.snapshot();
  return (v.list?.rows?.length ?? 0) + (v.table?.rows?.length ?? 0);
};

describe('adversarial input', () => {
  const makers = {
    elt: () => ({ d: elt({}), audio: true }),
    selcall: () => ({ d: selcall({}), audio: true }),
    ncdxf: () => ({ d: ncdxf({ settings: { freqHz: 14_100_000 } }), audio: true }),
    packet9600: () => ({ d: pk({}), audio: false }),
    sarsat: () => ({ d: sarsat({}), audio: false, rate: 120_000 }),
  };
  for (const [name, make] of Object.entries(makers)) {
    it(`${name}: random blocks, odd lengths, rate and clock jumps never throw; rows bounded`, () => {
      const { d, audio, rate = 48_000 } = make();
      const r = rng(7 + name.length);
      let t = 1_700_000_000_000;
      for (let k = 0; k < 400; k++) {
        const n = r() < 0.1 ? 0 : 1 + Math.floor(r() * (r() < 0.2 ? 20000 : 3000));
        const b = block(r, n, kinds[Math.floor(r() * kinds.length)]);
        const rt = r() < 0.05 ? [8000, 24000, 96000, 0, NaN, -1, 192000][Math.floor(r() * 7)] : rate;
        t += r() < 0.1 ? (r() - 0.5) * 1e7 : (n / rate) * 1000;
        const atMs = r() < 0.05 ? NaN : t;
        expect(() => d.process(audio ? b.I : b, rt, atMs)).not.toThrow();
        if (k % 20 === 0) expect(() => d.snapshot()).not.toThrow();
      }
      expect(rowsOf(d)).toBeLessThanOrEqual(600);
      expect(() => { d.reset?.(); d.dispose?.(); }).not.toThrow();
    });
  }

  it('selcall flood of valid sequences keeps rows <= 200', () => {
    const d = selcall({});
    for (let i = 0; i < 260; i++) {
      const a = selcallAudio({ standard: 'zvei1', digits: String(10000 + i).slice(-5), leadMs: 20, tailMs: 20 });
      d.process(a.samples, 48_000, i * 1000);
    }
    expect(rowsOf(d)).toBeLessThanOrEqual(200);
  });

  it('packet9600 flood of frames keeps rows <= 500, no throw', () => {
    const d = pk({});
    const frames = Array.from({ length: 30 }, (_, i) => ({ info: `x${i}` }));
    const s = g3ruhSignal({ frames, snrDb: 30 });
    for (let rep = 0; rep < 3; rep++) d.process({ I: s.I, Q: s.Q }, 48_000, rep * 1e5);
    expect(rowsOf(d)).toBeLessThanOrEqual(500);
  });
});

describe('sarsat rows of every type leave as files', () => {
  const plb = { key: 'p', hexId: 'PLBHEX0000000AA', type: 'plb', lat: 51.7777, lon: 9.1234 };
  const view = {
    list: { rows: [{ key: 'l', atMs: 1, freqHz: 406_028_000, text: 'PLBHEX0000000AA PLB 51.7777' }], dropped: 0 },
    table: { columns: [{ key: 'hexId', kind: 'text' }, { key: 'lat', kind: 'deg' }], rows: [{ key: 'p', cells: { hexId: plb.hexId, lat: plb.lat } }] },
    map: { points: [{ key: 'p', lat: plb.lat, lon: plb.lon, label: plb.hexId }], tracks: [{ key: 't', label: 'PLBHEX', coords: [[51.7777, 9.1234, 1]] }] },
  };
  it.each(['csv', 'kml', 'gpx', 'json'])('%s carries the PLB', async fmt => {
    const res = exportOutput({ id: 'sarsat', legalClass: 'L0', status: 'decoding', atMs: 5, view }, fmt);
    expect(res.ok).toBe(true);
    const text = await res.blob.text();
    expect(text).toContain('PLBHEX');
    expect(text).toContain('51.7777');
  });
});

describe('vor lookup network behaviour (default fetch, as in its Worker)', () => {
  it('no or malformed locator: zero fetches; a locator: same-origin aviation paths only, no position in a URL', async () => {
    const { createNavaidLookup } = await import('@/sdr/decoders/vor/lookup.js');
    const urls = [];
    const real = globalThis.fetch;
    globalThis.fetch = async (url, init) => { urls.push([String(url), init]); return { ok: false, status: 404, json: async () => ({}) }; };
    try {
      for (const g of [null, undefined, '', 'ZZ99', 'IO9', 'JO91ab7', 42, '../etc']) {
        const l = createNavaidLookup({ grid: g });
        expect(await l.match(112_500_000, 'ABC')).toBeNull();
      }
      expect(urls).toEqual([]);
      const l = createNavaidLookup({ grid: 'JO91wm' });
      expect(await l.match(112_500_000, 'ABC')).toBeNull();
      expect(urls.length).toBeGreaterThan(0);
      for (const [u, init] of urls) {
        expect(u).toMatch(/^\/data\/aviation\/v1\/[A-Za-z0-9_.-]+\.json$/);
        expect(init?.credentials).toBe('same-origin');
        expect(u).not.toMatch(/JO91|52\.|21\./);
      }
      // a failed load is not retried for 5 s: one more match makes no new request
      const n = urls.length;
      expect(await l.match(112_500_000, 'ABC')).toBeNull();
      expect(urls.length).toBe(n);
    } finally { globalThis.fetch = real; }
  });
});

describe('PLB through the real sarsat decoder reaches the files and the map', () => {
  it('PLB (serial and located) and EPIRB decoded; the located PLB is a map point; csv and json carry every beacon', async () => {
    const { composeBeacons } = await import('./helpers/sarsatGen.js');
    const { COLUMNS } = await import('@/sdr/decoders/sarsat/decoder.js');
    const pos = { lat: 52.25, lon: 21.0 };
    const { I, Q, rateHz } = composeBeacons({
      seconds: 3.2,
      cn0DbHz: 42,
      bursts: [
        { atMs: 100, protocol: 'user-serial', fields: { serialType: 'plb', serial20: 12345, mid: 261 }, channelHz: 406_028_000 },
        { atMs: 1000, protocol: 'loc-plb-serial', fields: { id24: 777, position: pos, mid: 261 }, channelHz: 406_040_000 },
        { atMs: 2000, protocol: 'loc-epirb-serial', fields: { id24: 555, position: { lat: -33.5, lon: 151.25 }, mid: 503 }, channelHz: 406_034_000 },
      ],
    });
    const d = sarsat({ rateHz });
    const step = 8192;
    for (let i = 0; i < I.length; i += step) d.process({ I: I.subarray(i, i + step), Q: Q.subarray(i, i + step) }, rateHz, 1_700_000_000_000 + (i / rateHz) * 1000);
    const view = d.snapshot();
    const types = view.table.rows.map(r => r.cells.type).sort();
    expect(types).toContain('plb');
    expect(types).toContain('epirb');
    for (const row of view.table.rows) expect(row).not.toHaveProperty('liveOnly');
    // The located PLB (52.25 N) and the EPIRB are on the map; the serial PLB has no position.
    expect(view.map.points.some(p => Math.abs(p.lat - 52.25) < 0.01)).toBe(true);
    expect(view.map.points.some(p => Math.abs(p.lat + 33.5) < 0.01)).toBe(true);
    const out = { id: 'sarsat', legalClass: 'L0', status: 'decoding', atMs: 1_700_000_005_000, view };
    const plbHex = view.table.rows.filter(r => r.cells.type === 'plb').map(r => r.cells.hexId);
    expect(plbHex.length).toBe(2);
    for (const fmt of ['csv', 'json']) {
      const res = exportOutput(out, fmt);
      expect(res.ok, fmt).toBe(true);
      const text = await res.blob.text();
      for (const h of view.table.rows.map(r => r.cells.hexId)) expect(text, fmt).toContain(h);
      expect(text, fmt).toContain('52.25');
    }
    expect(COLUMNS.length).toBeGreaterThan(0);
  });
});

describe('BCH limits (T.001 Annex B: BCH-1 corrects at most 3, BCH-2 at most 2)', () => {
  it('beyond the limit a codeword is never "corrected" back to the original', async () => {
    const { bch1, bch2 } = await import('@/sdr/decoders/sarsat/bch.js');
    const { bch1Check, bch2Check } = await import('./helpers/sarsatGen.js');
    const r = rng(99);
    for (const [code, kData, check, limit] of [[bch1, 61, bch1Check, 3], [bch2, 26, bch2Check, 2]]) {
      for (let n = 0; n < 300; n++) {
        const data = Array.from({ length: kData }, () => (r() < 0.5 ? 1 : 0));
        const word = [...data, ...check(data)];
        const bad = word.slice();
        const picks = new Set();
        while (picks.size < limit + 1) picks.add(Math.floor(r() * word.length));
        for (const p of picks) bad[p] ^= 1;
        const res = code(bad);
        expect(res.ok && res.data.join('') === word.join('')).toBe(false);
        // and within the limit it does correct
        const ok = word.slice();
        for (const p of [...picks].slice(0, limit)) ok[p] ^= 1;
        const fixed = code(ok);
        expect(fixed.ok).toBe(true);
        expect(fixed.data.join('')).toBe(word.join(''));
      }
    }
  });
});
