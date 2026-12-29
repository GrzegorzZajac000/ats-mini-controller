import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = rel => readFileSync(path.join(process.cwd(), rel), 'utf8');
const strip = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('Stop buttons: a circled stop, never a plain square (it reads as a checkbox)', () => {
  const files = [
    'src/features/overlays/SeekDialog/SeekDialog.js',
    'src/features/overlays/ScannerDialog/SpectrumTab.js',
    'src/features/overlays/ScannerDialog/StationsTab.js',
  ];
  for (const file of files) {
    it(file, () => {
      const src = strip(read(file));
      expect(src).toMatch(/\bCircleStop\b/);
      expect(src).not.toMatch(/\bSquare\b/);
    });
  }
});

describe('the sharing chip', () => {
  it('is solid amber: bg-support fill, fg-on-support text, a fg-warning border (the faint look failed contrast)', () => {
    const scss = strip(read('src/features/bridge/SharingChip/SharingChip.module.scss'));
    const chip = scss.match(/\.chip \{([\s\S]*?)\n  &:hover/)[1];
    expect(chip).toMatch(/background: var\(--color-bg-support\);/);
    expect(chip).toMatch(/color: var\(--color-fg-on-support\);/);
    expect(chip).toMatch(/border: 1px solid var\(--color-fg-warning\);/);
  });

  it('draws its open-state ring in fg-on-support: fg-warning on bg-support is 1.00:1 in dark', () => {
    const scss = read('src/features/bridge/SharingChip/SharingChip.module.scss');
    const ring = scss.match(/aria-expanded='true'\]\s*\{([^}]*)\}/)[1];
    expect(ring).toContain('var(--color-fg-on-support)');
    expect(ring).not.toContain('fg-warning');
  });
});

describe('frequency digits shrink with their length, not for every value', () => {
  for (const file of [
    'src/features/remote/GuestDisplay.module.scss',
    'src/features/controller/RadioDisplayCard/RadioDisplayCard.module.scss',
    'src/features/overlays/Cockpit/Cockpit.module.scss',
  ]) {
    it(file, () => {
      const scss = read(file);
      expect(scss).toMatch(/font-size: min\([^;]*--chars/);
      expect(scss).not.toMatch(/\/ 5\.5\)/);
    });
  }
  for (const file of ['src/features/overlays/Cockpit/Cockpit.js', 'src/features/controller/RadioDisplayCard/LcdScreen.js', 'src/features/remote/GuestDisplay.js']) {
    it(`${file} sets --chars`, () => expect(read(file)).toContain('--chars'));
  }
});

describe('the LCDs keep their container and their frequency on one line', () => {
  const rule = (scss, selector) => strip(scss).match(new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`))[1];
  it('GuestDisplay .lcd is a size container (cqi falls back to the viewport without it)', () => {
    expect(rule(read('src/features/remote/GuestDisplay.module.scss'), '.lcd')).toMatch(/container-type: inline-size;/);
  });
  it('RadioDisplayCard .lcd is a size container', () => {
    expect(rule(read('src/features/controller/RadioDisplayCard/RadioDisplayCard.module.scss'), '.lcd')).toMatch(/container-type: inline-size;/);
  });
  it('RadioDisplayCard .lcdFreq (the digits and the unit) never wraps', () => {
    expect(rule(read('src/features/controller/RadioDisplayCard/RadioDisplayCard.module.scss'), '.lcdFreq')).toMatch(/white-space: nowrap;/);
  });
});
