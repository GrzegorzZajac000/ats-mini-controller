// Plain-Node assertions for the i18n message generator.
// Run: node scripts/test-messages.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  collectNamespaces, renderIndex, renderHelpIndex, checkParity, generateAll,
  isSdrNamespace, isHelpNamespace, isGlobalNamespace,
} from './generate-messages.mjs';

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`ok - ${name}`); }

function fixture(tree) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'msgfix-'));
  for (const [rel, contents] of Object.entries(tree)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof contents === 'string' ? contents : JSON.stringify(contents));
  }
  return root;
}

check('collectNamespaces returns basenames only, sorted, ignoring non-JSON', () => {
  const root = fixture({
    'en/ControlButtons.json': { a: '1' },
    'en/shareConfig.json': { b: '2' },
    'en/index.js': '// generated',
    'en/notes.txt': 'ignore me',
  });
  assert.deepEqual(collectNamespaces(path.join(root, 'en')), ['ControlButtons', 'shareConfig']);
});

check('renderIndex imports every namespace and exports it under its own name', () => {
  const out = renderIndex(['ControlButtons', 'shareConfig']);
  // Every namespace is imported with the JSON type attribute — without it the
  // plain-Node suite cannot load the module at all.
  for (const ns of ['ControlButtons', 'shareConfig']) {
    assert.ok(out.includes(`./${ns}.json`), `${ns} not imported`);
    assert.match(out, new RegExp(`\\./${ns}\\.json['"]\\s+with\\s*\\{\\s*type:\\s*['"]json['"]\\s*\\}`),
      `${ns} imported without the JSON type attribute`);
  }
  assert.ok(out.includes('export default'), 'no default export');
});

check('renderIndex output is deterministic', () => {
  assert.equal(renderIndex(['B', 'a', 'C']), renderIndex(['B', 'a', 'C']));
});

check('renderIndex marks the file as generated', () => {
  assert.match(renderIndex(['ControlButtons']), /generate-messages/);
});

check('checkParity accepts locales with identical key sets', () => {
  const shape = { Panel: { title: 'x', nested: { deep: 'y' } } };
  const result = checkParity({ en: shape, pl: shape, it: shape, de: shape });
  assert.equal(result.ok, true);
});

check('checkParity rejects a missing namespace and names it', () => {
  const full = { Panel: { title: 'x' }, Other: { a: 'b' } };
  const short = { Panel: { title: 'x' } };
  const result = checkParity({ en: full, pl: short });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(p => p.includes('pl') && p.includes('Other')),
    `problems did not name the locale and namespace: ${JSON.stringify(result.problems)}`);
});

check('checkParity rejects a missing NESTED key, which no current check catches', () => {
  const full = { Panel: { title: 'x', subtitle: 'y' } };
  const short = { Panel: { title: 'x' } };
  const result = checkParity({ en: full, de: short });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some(p => p.includes('subtitle')),
    `problems did not name the missing nested key: ${JSON.stringify(result.problems)}`);
});

check('checkParity is symmetric — an EXTRA key in one locale is also a divergence', () => {
  const base = { Panel: { title: 'x' } };
  const extra = { Panel: { title: 'x', stray: 'z' } };
  assert.equal(checkParity({ en: base, pl: extra }).ok, false);
});

// next-intl's rich-text tags are ICU tags: only paired <tag>…</tag> is
// parsed. A self-closing <tag/> is NOT recognised, is NOT an error, and
// reaches the DOM verbatim — a user saw "Settings <arrow/> USB Port" on
// screen. Nothing else catches this: onError never fires, parity passes,
// and the tag renderer looks correctly wired at the call site.
check('no message uses a self-closing rich-text tag, which next-intl renders literally', () => {
  const messagesDir = new URL('../src/i18n/messages/', import.meta.url);
  const selfClosing = /<[a-zA-Z][a-zA-Z0-9]*\s*\/>/;
  const offenders = [];

  for (const locale of fs.readdirSync(messagesDir)) {
    // Only the locale directories count.
    if (!fs.statSync(new URL(locale, messagesDir)).isDirectory()) continue;
    const localeDir = new URL(`${locale}/`, messagesDir);

    for (const file of fs.readdirSync(localeDir)) {
      if (!file.endsWith('.json')) continue;
      const walk = (node, keyPath) => {
        if (typeof node === 'string') {
          const hit = node.match(selfClosing);
          if (hit) offenders.push(`${locale}/${file} ${keyPath}: ${hit[0]}`);
          return;
        }
        if (node && typeof node === 'object') {
          for (const [k, v] of Object.entries(node)) walk(v, keyPath ? `${keyPath}.${k}` : k);
        }
      };
      walk(JSON.parse(fs.readFileSync(new URL(file, localeDir), 'utf8')), '');
    }
  }

  assert.deepEqual(offenders, [],
    `self-closing tags render as literal text — use <tag></tag>:\n  ${offenders.join('\n  ')}`);
});


// Three ways a rich-text tag reaches the screen as text instead of markup,
// all of them silent in ordinary use. Proven against next-intl 4.14:
//   1. a self-closing <tag/>        -> printed verbatim (the check above)
//   2. any tag read with t()        -> printed verbatim
//   3. t.rich() missing a renderer  -> the whole message renders as its KEY
// The user sees "Settings <arrow/> USB Port" or "ConnectionPanel.someKey".
// Nothing else catches these: key parity passes, onError is silent for 1 and
// 2, and the call site looks correctly wired.
check('every message with a rich-text tag is read richly, with a renderer for each tag', () => {
  const messagesRoot = new URL('../src/i18n/messages/', import.meta.url);
  const srcRoot = new URL('../src/', import.meta.url);
  const TAG_RE = /<([a-zA-Z][a-zA-Z0-9]*)(?:\s[^>]*)?\/?>/g;

  const sources = [];
  const walkDir = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
      if (entry.isDirectory()) { if (entry.name !== 'messages') walkDir(child); continue; }
      if (/\.jsx?$/.test(entry.name)) sources.push({ path: entry.name, text: fs.readFileSync(child, 'utf8') });
    }
  };
  walkDir(srcRoot);

  const tagged = [];
  for (const locale of fs.readdirSync(messagesRoot)) {
    if (!fs.statSync(new URL(locale, messagesRoot)).isDirectory()) continue;
    const localeDir = new URL(locale + '/', messagesRoot);
    for (const file of fs.readdirSync(localeDir)) {
      if (!file.endsWith('.json')) continue;
      const ns = file.replace(/\.json$/, '');
      const walk = (node, keyPath) => {
        if (typeof node === 'string') {
          const tags = [...new Set([...node.matchAll(TAG_RE)].map(m => m[1]))];
          if (tags.length) tagged.push({ locale, ns, key: keyPath, tags, text: node });
          return;
        }
        if (node && typeof node === 'object') {
          for (const [k, v] of Object.entries(node)) walk(v, keyPath ? `${keyPath}.${k}` : k);
        }
      };
      walk(JSON.parse(fs.readFileSync(new URL(file, localeDir), 'utf8')), '');
    }
  }

  const problems = [];
  for (const m of tagged) {
    // Only files that actually bind this namespace can be the call site —
    // without this the scan matches a same-named key in another namespace.
    const nsRe = new RegExp(`(?:useTranslations|getTranslations)\\(\\s*['"\`]${m.ns}['"\`]`);
    const owners = sources.filter(f => nsRe.test(f.text));
    if (!owners.length) continue;

    const leaf = m.key.split('.').pop();
    let rich = false, plain = false;
    const providers = new Set();
    for (const f of owners) {
      for (const cand of new Set([m.key, leaf])) {
        const esc = cand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const richRe = new RegExp(`t\\.rich\\(\\s*['"\`]${esc}['"\`]([\\s\\S]{0,700})`, 'g');
        let hit;
        while ((hit = richRe.exec(f.text))) {
          rich = true;
          // `tag: chunks => …`, `tag: (c) => …`, `tag: render(…)` and the
          // shorthand `{ tag }` / `{ tag, other }` (a renderer defined above).
          const args = hit[1].slice(0, hit[1].indexOf('})') + 1 || undefined);
          for (const p of args.matchAll(/([a-zA-Z][a-zA-Z0-9]*)\s*:\s*[\w(]/g)) providers.add(p[1]);
          for (const p of args.matchAll(/[{,]\s*([a-zA-Z][a-zA-Z0-9]*)\s*(?=[,}])/g)) providers.add(p[1]);
        }
        if (new RegExp(`[^.\\w]t\\(\\s*['"\`]${esc}['"\`]`).test(f.text)) plain = true;
      }
    }

    if (plain && !rich) {
      problems.push(`${m.locale}/${m.ns}.${m.key}: has <${m.tags.join('>, <')}> but is read with t() — the tags print verbatim`);
      continue;
    }
    if (rich) {
      const missing = m.tags.filter(tag => !providers.has(tag));
      if (missing.length) {
        problems.push(`${m.locale}/${m.ns}.${m.key}: no renderer for <${missing.join('>, <')}> — the whole message renders as its key`);
      }
    }
  }

  assert.deepEqual(problems, [], `tags that would reach the screen as text:\n  ${problems.join('\n  ')}`);
});

// --check must report drift without touching the tree (before the flag
// existed a `--check` run silently regenerated every aggregator).
{
  const root = fixture({ 'en/A.json': { a: '1' }, 'en/SdrX.json': { x: '1' } });
  const first = await generateAll({ messagesDir: root, write: false, check: true });
  check('generateAll check mode writes nothing and lists missing aggregators as stale', () => {
    assert.deepEqual(first.written, []);
    for (const file of ['index.js', 'sdr.js', 'help.js']) {
      assert.equal(fs.existsSync(path.join(root, 'en', file)), false, `${file} was written in check mode`);
    }
    // Every aggregator is missing, so every one is stale (help.js too, though
    // this tree has no Help* namespace: HelpMessages imports all four files).
    assert.deepEqual(first.stale.map(f => path.basename(f)).sort(), ['help.js', 'index.js', 'sdr.js']);
  });
  await generateAll({ messagesDir: root, write: true });
  const clean = await generateAll({ messagesDir: root, write: false, check: true });
  fs.writeFileSync(path.join(root, 'en', 'B.json'), JSON.stringify({ b: '2' }));
  const before = fs.readFileSync(path.join(root, 'en', 'index.js'), 'utf8');
  const drift = await generateAll({ messagesDir: root, write: false, check: true });
  check('generateAll check mode is clean after a write and flags a new namespace as drift', () => {
    assert.deepEqual(clean.stale, []);
    assert.deepEqual(drift.stale.map(f => path.basename(f)), ['index.js']);
    assert.equal(fs.readFileSync(path.join(root, 'en', 'index.js'), 'utf8'), before);
  });
}

// ---- Help* namespaces: help.js, loaded lazily by src/shell/HelpMessages ----

check('isHelpNamespace routes by the Help prefix; a namespace is global, SDR or help, never two', () => {
  for (const ns of ['HelpConnect', 'HelpBluetooth']) assert.equal(isHelpNamespace(ns), true, ns);
  // Case matters (like Sdr*): a camelCase "help…" namespace is an ordinary one.
  for (const ns of ['Controller', 'ConnectionPanel', 'helpCenter', 'SdrHelp', 'AppShell']) {
    assert.equal(isHelpNamespace(ns), false, ns);
  }
  for (const ns of ['HelpConnect', 'SdrStatus', 'SdrHelp', 'Controller', 'helpCenter']) {
    const homes = [isGlobalNamespace(ns), isSdrNamespace(ns), isHelpNamespace(ns)].filter(Boolean);
    assert.equal(homes.length, 1, `${ns} belongs to ${homes.length} aggregators`);
  }
});

check('renderHelpIndex imports every Help namespace with the JSON attribute and marks the file generated', () => {
  const out = renderHelpIndex(['HelpA', 'HelpB']);
  for (const ns of ['HelpA', 'HelpB']) {
    assert.match(out, new RegExp(`\\./${ns}\\.json['"]\\s+with\\s*\\{\\s*type:\\s*['"]json['"]\\s*\\}`),
      `${ns} not imported with the JSON type attribute`);
  }
  assert.match(out, /generate-messages/);
  assert.equal(renderHelpIndex(['HelpA', 'HelpB']), out, 'not deterministic');
});

{
  const tree = {
    'en/A.json': { a: '1' }, 'en/SdrX.json': { x: '1' }, 'en/HelpY.json': { y: 'help en' },
    'pl/A.json': { a: '2' }, 'pl/SdrX.json': { x: '2' }, 'pl/HelpY.json': { y: 'help pl' },
  };
  const withHelp = fixture(tree);
  const withoutHelp = fixture(Object.fromEntries(Object.entries(tree).filter(([rel]) => !rel.includes('/Help'))));
  await generateAll({ messagesDir: withHelp, write: true });
  await generateAll({ messagesDir: withoutHelp, write: true });
  const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const helpModule = await import(`${pathToFileURL(path.join(withHelp, 'pl', 'help.js')).href}?with`);
  const emptyModule = await import(`${pathToFileURL(path.join(withoutHelp, 'pl', 'help.js')).href}?without`);
  const indexModule = await import(`${pathToFileURL(path.join(withHelp, 'pl', 'index.js')).href}?index`);

  check('a Help* namespace goes to help.js only: index.js and sdr.js are byte-identical to a tree without it', () => {
    for (const locale of ['en', 'pl']) {
      assert.equal(read(withHelp, `${locale}/index.js`), read(withoutHelp, `${locale}/index.js`), `${locale}/index.js changed`);
      assert.equal(read(withHelp, `${locale}/sdr.js`), read(withoutHelp, `${locale}/sdr.js`), `${locale}/sdr.js changed`);
      assert.ok(!read(withHelp, `${locale}/index.js`).includes('HelpY'), `${locale}/index.js names HelpY`);
      assert.ok(read(withHelp, `${locale}/help.js`).includes('./HelpY.json'), `${locale}/help.js misses HelpY`);
    }
    assert.deepEqual(Object.keys(indexModule.default), ['A']);
  });

  check('help.js loads under plain Node and exports exactly the Help* namespaces of its locale', () => {
    assert.deepEqual(helpModule.default, { HelpY: { y: 'help pl' } });
  });

  check('with no Help* namespace help.js still exists, loads and exports an empty object', () => {
    assert.deepEqual(emptyModule.default, {});
    assert.equal(fs.existsSync(path.join(withoutHelp, 'en', 'help.js')), true);
  });

  const clean = await generateAll({ messagesDir: withHelp, write: false, check: true });
  fs.writeFileSync(path.join(withHelp, 'en', 'HelpZ.json'), JSON.stringify({ z: '1' }));
  fs.writeFileSync(path.join(withHelp, 'pl', 'HelpZ.json'), JSON.stringify({ z: '2' }));
  const added = await generateAll({ messagesDir: withHelp, write: false, check: true });
  fs.rmSync(path.join(withHelp, 'en', 'HelpZ.json'));
  fs.rmSync(path.join(withHelp, 'pl', 'HelpZ.json'));
  fs.appendFileSync(path.join(withHelp, 'en', 'help.js'), '// hand edit\n');
  const edited = await generateAll({ messagesDir: withHelp, write: false, check: true });

  check('--check flags a stale help.js (a new Help* file, a hand edit) and nothing else', () => {
    assert.deepEqual(clean.stale, []);
    const rel = list => list.map(f => path.relative(withHelp, f)).sort();
    assert.deepEqual(rel(added.stale), ['en/help.js', 'pl/help.js']);
    assert.deepEqual(rel(edited.stale), ['en/help.js']);
  });
}

{
  const root = fixture({
    'en/A.json': { a: '1' }, 'en/HelpY.json': { title: 'x', steps: { one: 'y' } },
    'pl/A.json': { a: '2' }, 'pl/HelpY.json': { title: 'x' },
  });
  const { parity } = await generateAll({ messagesDir: root, write: false, check: true });
  check('parity covers Help* namespaces: a key missing in one locale fails and is named', () => {
    assert.equal(parity.ok, false);
    assert.ok(parity.problems.some(p => p.startsWith('pl:') && p.includes('HelpY.steps.one')),
      `problems did not name the Help key: ${JSON.stringify(parity.problems)}`);
  });
}

{
  // The real tree: the four locales hold the same namespaces and keys, Help*
  // ones included (generateAll's parity reads every JSON file), and the
  // aggregators on disk are current.
  const messagesDir = fileURLToPath(new URL('../src/i18n/messages/', import.meta.url));
  const real = await generateAll({ messagesDir, write: false, check: true });
  check('the real messages: four locales, key parity (Help* included), no stale aggregator', () => {
    const locales = fs.readdirSync(messagesDir).filter(d => fs.statSync(path.join(messagesDir, d)).isDirectory()).sort();
    assert.deepEqual(locales, ['de', 'en', 'it', 'pl']);
    assert.equal(real.parity.ok, true, `parity problems:\n  ${(real.parity.problems ?? []).join('\n  ')}`);
    assert.deepEqual(real.stale.map(f => path.relative(messagesDir, f)), [],
      'stale aggregator: run node scripts/generate-messages.mjs');
  });
}

console.log(`\n${passed} assertions passed`);
