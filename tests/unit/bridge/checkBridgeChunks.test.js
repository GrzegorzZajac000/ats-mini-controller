// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// scripts/check-bridge-chunks.mjs against synthetic builds: the two client
// reference manifests in the format Next writes them, and a few chunks under
// static/chunks/. A real build is checked by the script itself; these pin what
// the script does when the build is not what it expects.

const MARKER = 'CPaceRistretto255';
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function manifest(route, entryJSFiles) {
  return [
    'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};',
    `globalThis.__RSC_MANIFEST[${JSON.stringify(route)}] = ${JSON.stringify({ moduleLoading: { prefix: '' }, entryJSFiles })};`,
  ].join('\n');
}

/** A build whose entries are `entries` (file names as listed) and whose chunks are `chunks` (name → text). */
function build({ entries, chunks }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bridge-chunks-'));
  dirs.push(dir);
  const app = path.join(dir, 'server/app/[locale]');
  mkdirSync(path.join(app, 'remote'), { recursive: true });
  writeFileSync(path.join(app, 'page_client-reference-manifest.js'), manifest('/[locale]/page', {
    '[project]/src/app/[locale]/layout': entries.layout,
    '[project]/src/app/[locale]/page': entries.page,
  }));
  writeFileSync(path.join(app, 'remote/page_client-reference-manifest.js'), manifest('/[locale]/remote/page', {
    '[project]/src/app/[locale]/layout': entries.layout,
    '[project]/src/app/[locale]/remote/page': entries.remote,
  }));
  mkdirSync(path.join(dir, 'static/chunks'), { recursive: true });
  for (const [name, text] of Object.entries(chunks)) writeFileSync(path.join(dir, 'static/chunks', name), text);
  return dir;
}

function check(dir) {
  const run = spawnSync(process.execPath, ['scripts/check-bridge-chunks.mjs'], {
    env: { ...process.env, NEXT_DIST_DIR: dir },
    encoding: 'utf8',
  });
  return { status: run.status, out: `${run.stdout}${run.stderr}` };
}

const ENTRIES = { layout: ['static/chunks/a.js'], page: ['static/chunks/p.js'], remote: ['static/chunks/r.js'] };
const CLEAN = { 'a.js': 'layout', 'p.js': 'page', 'r.js': '"ats-mini-bridge/v1"' };

describe('check-bridge-chunks on synthetic builds', () => {
  it('passes when the marker sits only in a chunk no entry lists', () => {
    const run = check(build({ entries: ENTRIES, chunks: { ...CLEAN, 'lazy.js': MARKER } }));
    expect(run.status, run.out).toBe(0);
  });

  it('fails, naming the file, when the marker is in a layout or guest page entry chunk', () => {
    const layout = check(build({ entries: ENTRIES, chunks: { ...CLEAN, 'a.js': MARKER } }));
    expect(layout.status).toBe(1);
    expect(layout.out).toContain('static/chunks/a.js');
    const remote = check(build({ entries: ENTRIES, chunks: { ...CLEAN, 'r.js': MARKER } }));
    expect(remote.status).toBe(1);
    expect(remote.out).toContain('static/chunks/r.js');
  });

  it('fails when no chunk carries the marker (a stale marker would pass anything)', () => {
    const run = check(build({ entries: ENTRIES, chunks: CLEAN }));
    expect(run.status).toBe(1);
  });

  it('fails when the entry files are not named as the chunk files are (a path format change would hide a leak)', () => {
    // The leak is real (a.js carries the marker), but listed as Next lists
    // clientModules chunks, so a plain name comparison finds nothing.
    const entries = { layout: ['/_next/static/chunks/a.js'], page: ['/_next/static/chunks/p.js'], remote: ['/_next/static/chunks/r.js'] };
    const run = check(build({ entries, chunks: { ...CLEAN, 'a.js': MARKER } }));
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain('/_next/static/chunks/a.js');
  });
});
