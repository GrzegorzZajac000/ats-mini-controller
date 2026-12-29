import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BLOG_V4L_TUNER_NAME } from '@/sdr/tuner/blogV4';
import { knownChip, knownTuner, SDR_CHIPS, SDR_TUNERS } from './sdrModels';

describe('the model allow-lists', () => {
  it('hold every tuner name the drivers declare', () => {
    const declared = new Set([BLOG_V4L_TUNER_NAME]);
    for (const file of ['src/sdr/tuner/r820t.js', 'src/sdr/tuner/r8xx-base.js']) {
      for (const [, name] of readFileSync(file, 'utf8').matchAll(/name: '([A-Z0-9]+)'/g)) declared.add(name);
    }
    expect(declared.size).toBeGreaterThan(1); // the scan found something
    for (const name of declared) expect(SDR_TUNERS, name).toContain(name);
    expect(SDR_CHIPS).toContain('RTL2832U');
  });

  it('turn anything else into "other", keep non-strings out', () => {
    expect(knownTuner('R820T')).toBe('R820T');
    expect(knownTuner('E4000')).toBe('other');
    expect(knownTuner('R820T serial 1')).toBe('other');
    expect(knownChip('RTL2832U')).toBe('RTL2832U');
    expect(knownChip('x')).toBe('other');
    expect(knownTuner(5)).toBeUndefined();
  });

  it('is plain data: it imports nothing, so the Worker can load it', () => {
    expect(readFileSync('src/const/sdrModels.js', 'utf8').replace(/\/\/[^\n]*/g, '')).not.toMatch(/\bimport\b/);
    expect(readFileSync('src/functions/reportsStore.js', 'utf8')).toMatch(/from '\.\.\/const\/sdrModels\.js'/);
  });
});
