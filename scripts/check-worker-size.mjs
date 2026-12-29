#!/usr/bin/env node
// Measures the gzipped Worker bundle and compares it with
// worker-size-budget.json.
//
// The Workers free plan rejects a Worker over 3072 KiB gzip at upload time,
// and pushing to main deploys, so an oversize bundle would surface as a
// failed production build. The bundle must also stay within `tolerance` of
// its recorded baseline, so a sudden jump is noticed before it gets close.
//
//   node scripts/check-worker-size.mjs            # build + measure, compare
//   node scripts/check-worker-size.mjs --update   # … and record the numbers

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = process.cwd();
const budgetPath = path.join(root, 'worker-size-budget.json');
const budget = JSON.parse(readFileSync(budgetPath, 'utf8'));
const update = process.argv.includes('--update');

function run(cmd, args) {
  return execFileSync(cmd, args, {
    cwd: root,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

console.log('opennextjs-cloudflare build …');
run('yarn', ['opennextjs-cloudflare', 'build']);
const outdir = mkdtempSync(path.join(tmpdir(), 'ats-worker-'));
let size;
try {
  console.log('wrangler deploy --dry-run …');
  const out = run('npx', ['wrangler', 'deploy', '--dry-run', '--outdir', outdir]);
  // "Total Upload: 5321.12 KiB / gzip: 1180.44 KiB"
  const m = /Total Upload:\s*([\d.]+)\s*KiB\s*\/\s*gzip:\s*([\d.]+)\s*KiB/.exec(out);
  if (!m) throw new Error(`could not find "Total Upload" in wrangler output:\n${out.slice(-2000)}`);
  size = { rawKiB: Number(m[1]), gzipKiB: Number(m[2]) };
} finally {
  rmSync(outdir, { recursive: true, force: true });
}

const problems = [];
const recorded = budget.gzipKiB;
const delta = recorded ? ((size.gzipKiB - recorded) / recorded) * 100 : null;
console.log(
  `${size.gzipKiB} KiB gzip (${size.rawKiB} KiB raw) — cap ${budget.capKiB} KiB` +
    (recorded ? `, baseline ${recorded} KiB (${delta >= 0 ? '+' : ''}${delta.toFixed(1)}%)` : ', no baseline'),
);
if (size.gzipKiB > budget.capKiB) problems.push(`${size.gzipKiB} KiB gzip exceeds the ${budget.capKiB} KiB cap`);
if (!update && recorded && budget.tolerance != null && size.gzipKiB > recorded * (1 + budget.tolerance)) {
  problems.push(`${size.gzipKiB} KiB gzip is more than ${budget.tolerance * 100}% over the ${recorded} KiB baseline`);
}

if (update) {
  Object.assign(budget, { gzipKiB: size.gzipKiB, rawKiB: size.rawKiB, measuredOn: new Date().toISOString().slice(0, 10) });
  writeFileSync(budgetPath, `${JSON.stringify(budget, null, 2)}\n`);
  console.log(`recorded in ${path.relative(root, budgetPath)}`);
}

if (problems.length) {
  for (const p of problems) console.error(`check-worker-size: ${p}`);
  process.exit(1);
}
console.log('check-worker-size: OK');
