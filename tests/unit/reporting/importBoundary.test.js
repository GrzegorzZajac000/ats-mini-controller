// @vitest-environment node
// The error reporter (ClientErrorListener) and the report dialog (ReportRoot)
// are layout roots of their own. If either reaches the trackers (connection,
// friction, SDR), the bundler copies those modules into every root's chunk
// group: measured, one extra chunk of about 7 KB gzip on every page. The
// shared helpers live in a leaf module instead.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const importsOf = file => [...strip(readFileSync(join(root, file), 'utf8')).matchAll(/from\s+'([^']+)'/g)].map(m => m[1]);
const TRACKERS = /(^|\/)(frictionTracker|connectionTracker|sdrTracker|AnalyticsRoot)$/;

describe('the reporting roots do not pull in the trackers', () => {
  it.each([
    'src/reporting/clientErrors.js',
    'src/reporting/buildReport.js',
    'src/reporting/ClientErrorListener.js',
    'src/reporting/ui/ReportRoot.js',
    'src/reporting/ui/ReportDialog.js',
    'src/shell/IslandBoundary/IslandBoundary.js',
  ])('%s imports no tracker', file => {
    const bad = importsOf(file).filter(spec => TRACKERS.test(spec));
    expect(bad).toEqual([]);
  });

  it('errorSource.js, read by the layout-level reporter, imports nothing at all', () => {
    const text = strip(readFileSync(join(root, 'src/reporting/errorSource.js'), 'utf8'));
    expect(text).not.toMatch(/\bimport\b|\brequire\(/);
    expect(importsOf('src/reporting/clientErrors.js')).toContain('./errorSource');
  });

  // Every static importer of clientErrors.js gets its own copy of it, and of
  // all it imports, in its chunk group (measured: about 4.5 KB gzip a page for
  // global-error.js's). The island boundaries and global-error therefore
  // reach the reporter without a static import.
  it('the island boundary does not import the reporter, and global-error only lazily', () => {
    expect(importsOf('src/shell/IslandBoundary/IslandBoundary.js').filter(spec => /reporting\/(clientErrors|errorSource)$/.test(spec))).toEqual([]);
    const globalError = strip(readFileSync(join(root, 'src/app/global-error.js'), 'utf8'));
    expect(importsOf('src/app/global-error.js').filter(spec => /clientErrors/.test(spec))).toEqual([]);
    expect(globalError).toMatch(/import\('@\/reporting\/clientErrors'\)/);
  });

  it('the leaf is the one source of the helpers, and the trackers still export them', async () => {
    const leaf = await import('@/analytics/errorClass');
    const friction = await import('@/analytics/frictionTracker');
    expect(friction.classifyError).toBe(leaf.classifyError);
    expect(friction.durationBucket).toBe(leaf.durationBucket);
    expect(leaf.classifyError({ name: 'NetworkError', message: 'secret' })).toBe('NetworkError');
    expect(leaf.durationBucket(2500)).toBe('1to3s');
  });
});
