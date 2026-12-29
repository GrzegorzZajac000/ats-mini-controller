// Playwright starts Chromium with its own `--disable-features=…` list and
// appends a project's `launchOptions.args` after it. Chromium keeps only the
// LAST value of a repeated switch, so a project that passes a
// `--disable-features` of its own silently turns every Playwright default back
// on: MediaRouter (Cast / DIAL discovery, i.e. traffic on the local
// network), HttpsUpgrades, OptimizationHints…
//
// So a project that needs a feature off passes ONE switch: Playwright's list,
// read from the playwright-core that @playwright/test really launches with
// (no copy here that an upgrade could leave behind), plus its own.
// tests/unit/bridge/e2eHarness.test.js pins the result.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export function playwrightDisabledFeatures() {
  const fromPlaywright = createRequire(createRequire(import.meta.url).resolve('playwright'));
  const file = fromPlaywright.resolve('playwright-core/lib/coreBundle');
  const literal = readFileSync(file, 'utf8').match(/\bdisabledFeatures = (\[[\s\S]*?\])\.filter\(Boolean\)/);
  if (!literal) {
    throw new Error(`${file} no longer defines disabledFeatures as this file expects: read its chromiumSwitches and update e2e/support/chromiumFeatures.mjs`);
  }
  // An array of plain strings with `//` comments between them. Parsed as
  // JSON once the comments are gone, never evaluated: anything that is not a
  // plain string (a conditional entry, say) fails the parse loudly instead of
  // being skipped.
  const json = literal[1].replace(/\/\/[^\n]*/g, '').replace(/,\s*\]$/, ']');
  let features;
  try {
    features = JSON.parse(json);
  } catch (err) {
    throw new Error(`${file}: disabledFeatures is no longer a plain list of strings (${err.message}): update e2e/support/chromiumFeatures.mjs`);
  }
  return features.filter(Boolean);
}

/** One `--disable-features` switch: Playwright's defaults plus `extra`. */
export function disableFeaturesSwitch(...extra) {
  return `--disable-features=${[...new Set([...playwrightDisabledFeatures(), ...extra])].join(',')}`;
}
