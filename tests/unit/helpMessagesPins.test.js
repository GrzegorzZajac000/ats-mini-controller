import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectNamespaces, renderIndex, renderSdrIndex, renderHelpIndex,
  isGlobalNamespace, isSdrNamespace, isHelpNamespace,
} from '../../scripts/generate-messages.mjs';
import { routing } from '@/i18n/routing';
import enGlobal from '@/i18n/messages/en/index.js';
import plGlobal from '@/i18n/messages/pl/index.js';
import deGlobal from '@/i18n/messages/de/index.js';
import itGlobal from '@/i18n/messages/it/index.js';
import enSdr from '@/i18n/messages/en/sdr.js';
import plSdr from '@/i18n/messages/pl/sdr.js';
import deSdr from '@/i18n/messages/de/sdr.js';
import itSdr from '@/i18n/messages/it/sdr.js';
import enHelp from '@/i18n/messages/en/help.js';
import plHelp from '@/i18n/messages/pl/help.js';
import deHelp from '@/i18n/messages/de/help.js';
import itHelp from '@/i18n/messages/it/help.js';

// jsdom gives import.meta.url an http: scheme; vitest runs from the repo root.
const ROOT = process.cwd();
const MESSAGES = path.join(ROOT, 'src/i18n/messages');
const HELP_MESSAGES = 'src/shell/HelpMessages/HelpMessages.js';
const GLOBAL = { en: enGlobal, pl: plGlobal, de: deGlobal, it: itGlobal };
const SDR = { en: enSdr, pl: plSdr, de: deSdr, it: itSdr };
const HELP = { en: enHelp, pl: plHelp, de: deHelp, it: itHelp };

// Comments out, so prose about an import never counts as one.
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8');
const walk = dir => readdirSync(path.join(ROOT, dir)).flatMap(name => {
  const rel = path.join(dir, name);
  return statSync(path.join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
});
const staticSpecs = src => [
  ...[...src.matchAll(/(?:^|[\s;}])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ...[...src.matchAll(/(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
];
const dynamicSpecs = src => [...src.matchAll(/\bimport\(\s*['"`]([^'"`]+)['"`]\s*\)/g)].map(m => m[1]);
const HELP_SPEC = /(^|\/)i18n\/messages\/[^/]+\/help(\.js)?$/;
const HELP_JSON_SPEC = /(^|\/)Help[^/]*\.json$/;

describe('the Help* namespaces stay out of the global message payload', () => {
  it('the aggregators split every namespace on disk into exactly one of index.js, sdr.js and help.js', () => {
    expect(Object.keys(GLOBAL).sort()).toEqual([...routing.locales].sort());
    for (const locale of Object.keys(GLOBAL)) {
      const onDisk = collectNamespaces(path.join(MESSAGES, locale));
      expect(Object.keys(GLOBAL[locale]).filter(isHelpNamespace), locale).toEqual([]);
      expect(Object.keys(GLOBAL[locale]).every(isGlobalNamespace), locale).toBe(true);
      expect(Object.keys(SDR[locale]).filter(isHelpNamespace), locale).toEqual([]);
      expect(Object.keys(HELP[locale]).sort(), locale).toEqual(onDisk.filter(isHelpNamespace));
      const all = [...Object.keys(GLOBAL[locale]), ...Object.keys(SDR[locale]), ...Object.keys(HELP[locale])];
      expect(all.sort(), locale).toEqual([...onDisk].sort());
    }
  });

  it('the generated files on disk are what the generator renders now (no stale aggregator)', () => {
    for (const locale of Object.keys(GLOBAL)) {
      const dir = path.join(MESSAGES, locale);
      const namespaces = collectNamespaces(dir);
      expect(read(path.relative(ROOT, path.join(dir, 'index.js'))), locale).toBe(renderIndex(namespaces.filter(isGlobalNamespace)));
      expect(read(path.relative(ROOT, path.join(dir, 'sdr.js'))), locale).toBe(renderSdrIndex(namespaces.filter(isSdrNamespace)));
      expect(read(path.relative(ROOT, path.join(dir, 'help.js'))), locale).toBe(renderHelpIndex(namespaces.filter(isHelpNamespace)));
    }
  });

  it('t.js and request.js (every page, the Worker) never read help.js', () => {
    const source = strip(read('src/i18n/t.js')) + strip(read('src/i18n/request.js'));
    expect(source).toMatch(/index\.js/);
    expect(source).not.toMatch(/help/i);
  });
});

describe('HelpMessages is the one way in', () => {
  it("its import() targets are exactly the four locales' help.js, and it imports nothing else of the app", () => {
    const source = strip(read(HELP_MESSAGES));
    const lazy = dynamicSpecs(source);
    expect([...lazy].sort()).toEqual(routing.locales.map(locale => `@/i18n/messages/${locale}/help`).sort());
    // Small, because initial-load components import it: only React and next-intl.
    expect([...new Set(staticSpecs(source))].sort()).toEqual(['next-intl', 'react']);
  });

  it('no other app file imports help.js, statically or lazily', () => {
    const offenders = walk('src')
      .filter(f => /\.(m?js|jsx|ts|tsx)$/.test(f) && f !== HELP_MESSAGES)
      .filter(f => !/\.test\.(m?js|jsx)$/.test(f))
      .filter(f => {
        const source = strip(read(f));
        return [...staticSpecs(source), ...dynamicSpecs(source)].some(spec => HELP_SPEC.test(spec));
      });
    expect(offenders).toEqual([]);
  });

  it('no app file imports a Help*.json directly (only the generated help.js may)', () => {
    const offenders = walk('src')
      .filter(f => /\.(m?js|jsx|ts|tsx)$/.test(f) && !/^src\/i18n\/messages\/[^/]+\/help\.js$/.test(f))
      .filter(f => !/\.test\.(m?js|jsx)$/.test(f))
      .filter(f => {
        const source = strip(read(f));
        return [...staticSpecs(source), ...dynamicSpecs(source)].some(spec => HELP_JSON_SPEC.test(spec));
      });
    expect(offenders).toEqual([]);
  });

  it('the pin sees an import of help.js when there is one (the walk is not vacuous)', () => {
    expect(walk('src').length).toBeGreaterThan(100);
    expect(walk('src')).toContain(HELP_MESSAGES);
    const caught = src => [...staticSpecs(src), ...dynamicSpecs(src)].some(spec => HELP_SPEC.test(spec));
    expect(caught("import help from '@/i18n/messages/en/help';")).toBe(true);
    expect(caught("import help from '../../i18n/messages/pl/help.js';")).toBe(true);
    expect(caught("const m = () => import('@/i18n/messages/de/help');")).toBe(true);
    expect(caught("import index from '@/i18n/messages/de/index.js';")).toBe(false);
    expect(caught("import x from '@/i18n/messages/de/HelpConnect.json';")).toBe(false);
    const json = src => [...staticSpecs(src), ...dynamicSpecs(src)].some(spec => HELP_JSON_SPEC.test(spec));
    expect(json("import x from '@/i18n/messages/de/HelpConnect.json';")).toBe(true);
    expect(json("import x from './HelpConnect.json' with { type: 'json' };")).toBe(true);
    expect(json("import x from '@/i18n/messages/de/ConnectionPanel.json';")).toBe(false);
  });
});
