import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { act, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import messagesDe from '@/i18n/messages/de/index.js';
import messagesDeSdr from '@/i18n/messages/de/sdr.js';
import { sdrFormatter } from '@/functions/sdrFormat';
import sdrService from '@/sdr/SdrService';
import { formatBwShort } from '@/features/sdr/SdrSidePanel/BookmarksList';
import { listProblem } from '@/features/sdr/SdrSidePanel/ScannerTab/ScanForm';
import { startErrorText } from '@/features/sdr/SdrSidePanel/ScannerTab/ScannerTab';
import { formatViewInfo, formatViewInfoShort } from '@/features/sdr/SdrSpectrum/SpectrumToolbar';
import { shortWidth } from '@/features/sdr/SdrSpectrum/VfoFlags';
import { placeholderFor } from '@/features/sdr/SdrTuneSheet/SdrTuneSheet';
import { presetSummary } from '@/features/sdr/SdrTuning/PresetMenu';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import SdrTuning from '@/features/sdr/SdrTuning/SdrTuning';
import { renderWithDevice } from '../utils/contexts';

// The SDR UI writes fractions in the page's locale
// (de "12,5 kHz", "145,500 MHz") and keeps the radio's digit groups in the
// frequency readout ("0145.500.000") and every machine format as they are.

const ROOT = path.resolve(__dirname, '../..');
const SDR_UI = path.join(ROOT, 'src/features/sdr');

function sources(dir) {
  return readdirSync(dir).flatMap(name => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sources(file);
    return /\.js$/.test(name) && !/\.test\.js$/.test(name) ? [file] : [];
  });
}
const rel = file => path.relative(ROOT, file);
// Comments explain old forms ("toFixed gave…"): match code only.
const code = file => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

// The formatters that write a fraction. A component that imported one
// directly would write it in English whatever the page's language.
const LOCALE_FORMATTERS = [
  'formatNumber', 'formatCompactHz', 'formatRate', 'formatFreqMhz', 'formatFreqMhzExact',
  'formatSigned', 'formatDbfs', 'formatPlus', 'formatPct', 'formatBytes',
];

// toFixed left in SDR UI code, each a machine format or a CSS value, never
// text a person reads: a new one goes through useSdrFormat() instead.
const TO_FIXED_ALLOWED = {
  // A CSS gradient's stop positions.
  'src/features/sdr/SdrSpectrum/SpectrumScreen.js': 1,
  // The EiBi search matches typed digits against the kHz value; the query
  // is normalised to a point first.
  'src/features/sdr/SdrSidePanel/StationsTab/useStationsList.js': 1,
};

// From '@/functions/sdrFormat' or a relative '../functions/sdrFormat', with
// or without '.js': a named import of a LOCALE_FORMATTERS name (renamed or
// not), or any namespace import (it reaches all of them).
const SDR_FORMAT_FROM = String.raw`from\s*'(?:@\/|(?:\.\.\/)+)functions\/sdrFormat(?:\.js)?'`;
function importsLocaleFormatter(text) {
  if (new RegExp(String.raw`import\s*\*\s*as\s+\w+\s*` + SDR_FORMAT_FROM).test(text)) return true;
  const named = [...text.matchAll(new RegExp(String.raw`import\s*\{([^}]*)\}\s*` + SDR_FORMAT_FROM, 'g'))];
  return named.some(([, names]) => names.split(',').map(n => n.trim().split(/\s+as\s+/)[0]).some(n => LOCALE_FORMATTERS.includes(n)));
}

describe('SDR UI numbers go through the locale formatters (source pins)', () => {
  const files = sources(SDR_UI);

  it('should find the SDR UI sources (positive control)', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(rel)).toContain('src/features/sdr/SdrTuning/VfoBar.js');
  });

  it('should recognise every way of importing a formatter (the pin\'s own check)', () => {
    expect(importsLocaleFormatter("import { formatRate } from '@/functions/sdrFormat';")).toBe(true);
    expect(importsLocaleFormatter("import { formatRate as rate } from '../../functions/sdrFormat.js';")).toBe(true);
    expect(importsLocaleFormatter("import {\n  formatDuration,\n  formatPct,\n} from '../functions/sdrFormat';")).toBe(true);
    expect(importsLocaleFormatter("import * as F from '@/functions/sdrFormat';")).toBe(true);
    expect(importsLocaleFormatter("import * as F from '../../../functions/sdrFormat.js';")).toBe(true);
    expect(importsLocaleFormatter("import { formatDuration, sdrFormatter } from '@/functions/sdrFormat';")).toBe(false);
    expect(importsLocaleFormatter("import { formatRate } from '@/functions/otherFormat';")).toBe(false);
  });

  it('should import no fraction-writing formatter directly (only useSdrFormat / sdrFormatter)', () => {
    const offenders = files.filter(file => importsLocaleFormatter(code(file))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('should call toFixed only for the listed machine formats', () => {
    const counts = Object.fromEntries(files
      .map(file => [rel(file), (code(file).match(/\.toFixed\(/g) ?? []).length])
      .filter(([, n]) => n > 0));
    expect(counts).toEqual(TO_FIXED_ALLOWED);
  });
});

const deMessages = { ...messagesDe, ...messagesDeSdr };
const German = ({ children }) => (
  <SdrProvider>
    <NextIntlClientProvider locale="de" messages={deMessages} timeZone="UTC">{children}</NextIntlClientProvider>
  </SdrProvider>
);

describe('the VFO bar in German', () => {
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
  });

  function renderDe() {
    const vfo = sdrService.getActiveVfo();
    Object.assign(vfo, { freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500 });
    return { vfo, ...renderWithDevice(<SdrTuning />, { wrapper: German }) };
  }

  it('should read the frequency with a decimal comma and keep the readout digits grouped with dots', () => {
    const { vfo } = renderDe();
    const spin = screen.getByRole('spinbutton', { name: `Frequenz von VFO ${vfo.id}` });
    expect(spin).toHaveAttribute('aria-valuetext', '145,500 MHz, NFM');
    expect(spin.textContent.replace(/\s/g, '')).toContain('0145.500.000');
  });

  it('should write the bandwidth field and the step options with a decimal comma', () => {
    renderDe();
    // The bandwidth is a number field.
    const bandwidth = screen.getByRole('spinbutton', { name: 'Bandbreite' });
    const step = screen.getByRole('combobox', { name: 'Schritt' });
    expect(bandwidth).toHaveValue('12,5 kHz');
    expect(bandwidth).toHaveAttribute('aria-valuetext', '12,5 kHz');
    expect(within(step).getByRole('option', { selected: true }).textContent).toBe('12,5 kHz');
    expect([...step.options].map(o => o.textContent).join(' ')).not.toMatch(/\d\.\d/);
  });
});

describe('the helpers that take the page formatter', () => {
  const de = sdrFormatter('de');
  const en = sdrFormatter('en');
  const tDe = namespace => createTranslator({ locale: 'de', messages: deMessages, namespace });

  it('should write the spectrum view info in German', () => {
    const t = tDe('SdrSpectrum');
    expect(formatViewInfo(t, de, { viewWidthHz: 600_000, captureWidthHz: 2_400_000, rbwHz: 292.97 })).toBe('600 kHz von 2,4 MHz · RBW 293 Hz');
    expect(formatViewInfoShort(t, de, { viewWidthHz: 1_200_000, rbwHz: 293 })).toBe('1,2 MHz · RBW 293 Hz');
  });

  it('should write the short widths of the flags and the bookmark rows', () => {
    expect(shortWidth(12_500, de)).toBe('12,5k');
    expect(shortWidth(12_500, en)).toBe('12.5k');
    expect(formatBwShort(12_500, de)).toBe('12,5k');
    expect(formatBwShort(2_700, en)).toBe('2.7k');
  });

  it('should write a preset summary in German', () => {
    const preset = { parts: { demod: { mode: 'nfm', bandwidth: 12_500, stepHz: 6_250 } } };
    expect(presetSummary(tDe('SdrPresets'), preset, de)).toBe('NFM · 12,5 kHz · Schritt 6,25 kHz');
  });

  it('should name a suggested rate in a refused scan start', () => {
    const text = startErrorText(tDe('SdrScanner'), { reason: 'stepTooFine', suggestRate: 2_400_000 }, 'A', de);
    expect(text).toContain('2,4 MS/s');
  });

  it('should name the untunable line of a typed scan list with a comma', () => {
    const problem = listProblem('145,5M\n1900,25M', 1_766_000_000, de);
    expect(problem).toEqual({ key: 'list.untunable', values: { line: 2, freq: '1900,250', max: 1766 } });
  });

  it('should write the tune sheet placeholder with a comma that reads back', () => {
    expect(placeholderFor(446_006_250, 'MHz', de)).toBe('446,00625');
    expect(placeholderFor(446_006_250, 'kHz', de)).toBe('446006,25');
    expect(placeholderFor(446_006_250, 'MHz')).toBe('446.00625');
  });
});
