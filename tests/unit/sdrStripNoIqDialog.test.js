// The SDR
// status strip's entry is a lazy chunk group that StatusBar (initial load)
// mounts. When the chip menu called useOpenIqFile itself, the strip's group
// reached the open dialog (SdrIqFile/IqFileDialog, its Field / Input /
// Select / Segmented and their CSS), and Turbopack re-partitioned the CSS
// chunks /en references: one more <link rel="stylesheet"> (+62 B of /en
// HTML gzip) and about +8.6 KB gzip of CSS on /en, none of it shown by the
// JS-only sumgz. The chip menu now asks the workspace for the picker
// (`sdrOpenIqFile { from }`, answered by SdrWorkspace/IqFileRequests.js), so
// nothing the strip entry imports reaches src/features/sdr/SdrIqFile/.
// Every import form counts (a lazy group changes the partition just the
// same). The resolver is sdrInitialChunkImports.test.js's (comments
// stripped, '@/x' -> src/x, extension and /index optional).
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const specsOf = source => [
  ...[...source.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]),
];
const isFile = rel => { try { return statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };
const resolveSpec = (fromFile, spec) => {
  let base;
  if (spec.startsWith('@/')) base = path.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.join(path.dirname(fromFile), spec);
  else return null;
  return [base, `${base}.js`, path.join(base, 'index.js')].find(isFile) ?? base;
};
const reachFrom = start => {
  const via = new Map([[start, null]]);
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.shift();
    if (!file.endsWith('.js') || !isFile(file)) continue;
    for (const spec of specsOf(read(file))) {
      const target = resolveSpec(file, spec);
      if (target && !via.has(target)) {
        via.set(target, file);
        queue.push(target);
      }
    }
  }
  return via;
};
const chain = (via, file) => {
  const out = [];
  for (let at = file; at; at = via.get(at)) out.unshift(at);
  return out.join(' -> ');
};
const IQ_DIR = `src/features/sdr/SdrIqFile${path.sep}`;
const iqFilesIn = via => [...via.keys()].filter(file => file.startsWith(IQ_DIR));

describe('the SDR strip entry and the IQ open dialog', () => {
  it('nothing the strip entry reaches is under SdrIqFile/', () => {
    const via = reachFrom('src/features/sdr/SdrStatusBar/SdrStatusBarEntry.js');
    expect(via.has('src/features/sdr/SdrStatusBar/SdrConnectionMenu.js')).toBe(true);
    expect(iqFilesIn(via).map(file => chain(via, file))).toEqual([]);
  });

  it('positive probe: the connect card does reach the open dialog', () => {
    const via = reachFrom('src/features/sdr/SdrConnectCard/SdrConnectCard.js');
    expect(via.has('src/features/sdr/SdrIqFile/IqFileDialog.js')).toBe(true);
  });
});
