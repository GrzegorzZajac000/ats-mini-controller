// Decoder test harness — runs every decoder against synthetic signals.
//
//   node scripts/decoder-tests/run.mjs           # run everything
//   node scripts/decoder-tests/run.mjs cw rtty   # run a subset
//
// Each test module returns [{ name, required, pass, detail }]. Required
// failures exit non-zero; informational cases (SNR sweeps) never fail the run.

const SUITES = {
  cw: () => import('./test-cw.mjs'),
  rtty: () => import('./test-rtty.mjs'),
  sstv: () => import('./test-sstv.mjs'),
  ft8: () => import('./test-ft8.mjs'),
};

const requested = process.argv.slice(2).map(s => s.toLowerCase());
const names = requested.length > 0 ? requested : Object.keys(SUITES);

let failures = 0;
let total = 0;
let passed = 0;

for (const name of names) {
  const loader = SUITES[name];
  if (!loader) {
    console.error(`Unknown suite "${name}" (available: ${Object.keys(SUITES).join(', ')})`);
    process.exit(2);
  }
  console.log(`\n=== ${name.toUpperCase()} ===`);
  const started = Date.now();
  const { default: run } = await loader();
  const results = await run();
  for (const r of results) {
    total++;
    if (r.pass) passed++;
    const mark = r.pass ? 'PASS' : (r.required ? 'FAIL' : 'fail');
    if (!r.pass && r.required) failures++;
    console.log(`  [${mark}] ${r.name} — ${r.detail}`);
  }
  console.log(`  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

console.log(`\n${passed}/${total} passed, ${failures} required failure(s)`);
process.exit(failures > 0 ? 1 : 0);
