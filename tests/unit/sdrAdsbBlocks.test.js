// App code (not a port). The ICAO 24-bit address blocks:
// public/data/icao/v1/blocks.json holds the State rows of ICAO Annex 10
// Vol. III Table 9-1 (193 rows; the blocks ICAO keeps for itself are left
// out). Sorted, disjoint, ISO codes Intl.DisplayNames knows, ≤ 4 KB gzip,
// equal to the table (tests/unit/fixtures/icaoAddressBlocks.md) row for row,
// fetched once and lazily.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOCKS_URL, countryOf, loadBlocks, resetBlocks, validBlocks } from '@/sdr/decoders/adsb/blocks.js';

const FILE = join(process.cwd(), 'public', 'data', 'icao', 'v1', 'blocks.json');
const TABLE = join(process.cwd(), 'tests', 'unit', 'fixtures', 'icaoAddressBlocks.md');
const rows = JSON.parse(readFileSync(FILE, 'utf8'));
afterEach(() => resetBlocks());

describe('blocks.json', () => {
  it('is sorted, disjoint, never holds 000000 or FFFFFF, and is ≤ 4 KB gzip', () => {
    expect(validBlocks(rows)).toBe(true);
    expect(rows).toHaveLength(193);
    expect(rows[0][0]).toBeGreaterThan(0);
    expect(rows.at(-1)[1]).toBeLessThan(0xffffff);
    for (const [s, e] of rows) {
      const size = e - s + 1;
      expect([2048, 4096, 8192, 32_768, 262_144, 1_048_576]).toContain(size);
      expect(s % size).toBe(0);
    }
    expect(gzipSync(readFileSync(FILE), { level: 9 }).length).toBeLessThanOrEqual(4096);
  });

  it('every ISO code is one Intl.DisplayNames names', () => {
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    for (const [, , iso] of rows) expect(names.of(iso), iso).toBeTruthy();
    expect(new Set(rows.map(r => r[2])).size).toBe(193);
  });

  it('equals the rows of Table 9-1, the ICAO blocks left out', () => {
    const spec = [];
    for (const line of readFileSync(TABLE, 'utf8').split('\n')) {
      const m = line.match(/^\| ([0-9A-F]{6}) \| ([0-9A-F]{6}) \| (\d+) \| [^|]+ \| ([A-Z]{2}|—) \|$/);
      if (m && m[4] !== '—') spec.push([parseInt(m[1], 16), parseInt(m[2], 16), m[4]]);
    }
    expect(rows).toEqual(spec);
  });

  it('looks addresses up by binary search', () => {
    expect(countryOf(rows, 0x489a3c)).toBe('PL');
    expect(countryOf(rows, 0xa00000)).toBe('US');
    expect(countryOf(rows, 0xafffff)).toBe('US');
    expect(countryOf(rows, 0x004000)).toBe('ZW');
    expect(countryOf(rows, 0x0047ff)).toBe('ZW');
    expect(countryOf(rows, 0x004800)).toBeNull();
    expect(countryOf(rows, 0x000001)).toBeNull();
    expect(countryOf(rows, 0xf00000)).toBeNull(); // ICAO1
    expect(countryOf(rows, 0xfffffe)).toBeNull();
    expect(countryOf(null, 0x489a3c)).toBeNull();
  });
});

describe('loadBlocks', () => {
  it('fetches once, keeps it in module scope, and forgets a failure', async () => {
    const ok = vi.fn(async () => rows);
    const [a, b] = await Promise.all([loadBlocks(ok), loadBlocks(ok)]);
    expect(a).toBe(rows);
    expect(b).toBe(rows);
    expect(await loadBlocks(ok)).toBe(rows);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(ok).toHaveBeenCalledWith(BLOCKS_URL);
    resetBlocks();
    const bad = vi.fn(async () => { throw new Error('offline'); });
    expect(await loadBlocks(bad)).toBeNull();
    expect(await loadBlocks(async () => [[2, 1, 'PL']])).toBeNull();
    expect(await loadBlocks(ok)).toBe(rows);
  });
});
