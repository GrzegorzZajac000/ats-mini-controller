// @vitest-environment node
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The Worker (worker.ts: the BridgeRoom Durable Object and the bridge route
// next to OpenNext) relays signaling only. CPace, @noble and the WebRTC
// helpers are browser code (the rule for
// src/bridge/server/**), and every byte of them would count against the
// free plan's 3 MiB Worker cap. wrangler bundles worker.ts through its
// relative imports; this walks the same graph in the source.
const ROOT = process.cwd();
const IMPORT = /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const isFile = rel => { try { return statSync(path.join(ROOT, rel)).isFile(); } catch { return false; } };
// A second, dumber count on the raw text: statements that begin a line with
// `import` (static or side effect), re-exports (`export … from`, over several
// lines too) and `import(` calls. strip() is a regex, not a parser: a string
// holding `/*` would make it swallow the code up to the next `*/`, imports
// included, and the walk would pass on a graph it never saw. Every file's
// IMPORT matches must equal this count.
const STATEMENTS = [/^\s*import\s*(?:[^;'"()]*?\bfrom\s*)?['"]/gm, /^\s*export\s[^;'"]*?\bfrom\s*['"]/gm, /\bimport\(\s*['"]/g];
const statementCount = text => STATEMENTS.reduce((n, re) => n + [...text.matchAll(re)].length, 0);

function walk(entry) {
  const files = new Set();
  const bare = new Set();
  const counts = []; // { file, matched, statements }
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (files.has(file)) continue;
    files.add(file);
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    const matches = [...strip(text).matchAll(IMPORT)];
    counts.push({ file, matched: matches.length, statements: statementCount(text) });
    for (const m of matches) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith('./.open-next/')) continue; // the generated OpenNext handler
      if (!spec.startsWith('.') && !spec.startsWith('@/')) { bare.add(spec); continue; }
      const target = spec.startsWith('@/') ? path.join('src', spec.slice(2)) : path.join(path.dirname(file), spec);
      const resolved = [target, `${target}.js`, path.join(target, 'index.js')].find(isFile);
      if (!resolved) throw new Error(`${file}: cannot resolve ${spec}`);
      stack.push(path.normalize(resolved));
    }
  }
  return { files: [...files].sort(), bare: [...bare].sort(), counts };
}

describe('the Worker bundle', () => {
  const { files, bare, counts } = walk('worker.ts');

  it('reaches the Durable Object, the room logic and the bridge route (the walk is not vacuous)', () => {
    for (const f of ['src/bridge/server/BridgeRoom.js', 'src/bridge/server/roomCore.js', 'src/bridge/server/turn.js', 'src/bridge/server/route.js', 'src/bridge/messages.js']) {
      expect(files).toContain(f);
    }
  });

  it('read every import of every file it walked (comment stripping swallowed none)', () => {
    expect(counts.filter(c => c.matched !== c.statements)).toEqual([]);
    // Not vacuous either: worker.ts alone imports or re-exports seventeen modules.
    expect(counts.find(c => c.file === 'worker.ts')).toMatchObject({ matched: 17, statements: 17 });
  });

  it('carries no CPace, @noble, WebRTC helper, host or guest code', () => {
    expect(files.filter(f => /^src\/bridge\/(cpace|rtc|handshake)\.js$|^src\/bridge\/(host|guest)\//.test(f))).toEqual([]);
    expect(bare.filter(spec => spec.startsWith('@noble/'))).toEqual([]);
  });
});
