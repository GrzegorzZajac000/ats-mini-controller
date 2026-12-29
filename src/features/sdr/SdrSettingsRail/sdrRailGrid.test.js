/* Contract (WCAG 1.3.1, 2.5.3, 1.4.10, 1.4.12): the rail's
 * Source and Display sit on one grid. Labels wrap (no nowrap or ellipsis in
 * the rail's stylesheets), every select, input and slider is named by a
 * visible label, the explanations live in (i) tips that are the controls'
 * descriptions, the visible prose of Source is at most 30 words, the tools
 * are inline links in their rows' state lines, the source is one "USB"
 * readout, the summaries say at most two things, the phone's tablist is five
 * icon tabs that never scroll, a segmented control that does not fit turns
 * into a select, and the open section has no scroll box of its own. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities';
import messages from '@/i18n/messages/en/SdrSource.json';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import DisplayBody from './DisplayBody';
import SdrSettingsRail from './SdrSettingsRail';
import SourceBody from './SourceBody';

// The capabilities the panels read: the RTL static ones, or a Blog V4's
// (its TCXO note and notch row) where a case asks for them.
const mocks = vi.hoisted(() => ({ caps: null }));
vi.mock('../useSdrCapabilities', () => ({
  useSdrCapabilities: () => mocks.caps,
  default: () => mocks.caps,
}));

const V4 = { label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const V4_CAPS = rtlsdrCapabilities(V4, { hfMode: 'auto', converterOffsetMhz: 0 });
const RADIO = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };

const STYLES = ['RailRow', 'SourceBody', 'DisplayBody', 'SdrSettingsRail']
  .map(name => [name, readFileSync(path.join(process.cwd(), `src/features/sdr/SdrSettingsRail/${name}.module.scss`), 'utf8')]);
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const words = text => text.trim().split(/\s+/).filter(Boolean).length;

const saved = {
  status: sdrService.status,
  error: sdrService.error,
  deviceInfo: sdrService.deviceInfo,
  radio: sdrService.radio,
  settings: { ...sdrService.settings },
};

function streaming(deviceInfo = V4) {
  Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo, radio: RADIO });
}

const renderSource = () => renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
const renderDisplay = () => renderWithDevice(<DisplayBody />, { wrapper: SdrProvider });

/** The visible text that names `control`: aria-labelledby's elements, else its <label>s. */
function visibleLabelText(control) {
  const by = control.getAttribute('aria-labelledby');
  const labels = by
    ? by.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean)
    : [...(control.labels ?? [])];
  const shown = labels.filter(el => !/hidden/i.test(el.className) && !el.closest('[aria-hidden="true"], [hidden]'));
  return shown.map(el => el.textContent.trim()).join(' ').trim();
}

/** The text of the section's state lines (what the help budget counts), minus the inline tools. */
// The words of the state lines a sighted user reads as prose. Value
// readouts ("LNA 11 · Mixer 10 · VGA 8", marked data-rail-readout) are
// state, not prose, and do not count.
function visibleProse(root) {
  return [...root.querySelectorAll('[data-rail-help]')].map(line => {
    const copy = line.cloneNode(true);
    copy.querySelectorAll('button, [data-rail-readout]').forEach(el => el.remove());
    return copy.textContent;
  }).join(' ');
}

beforeEach(() => {
  mocks.caps = RTLSDR_STATIC_CAPABILITIES;
});

afterEach(() => {
  Object.assign(sdrService, saved, { settings: { ...saved.settings } });
  resetMedia();
  vi.restoreAllMocks();
});

describe('the rail grid: stylesheets', () => {
  it.each(STYLES)('%s.module.scss keeps nothing on one line: no nowrap, no ellipsis', (name, css) => {
    const rules = stripComments(css);
    expect(rules).not.toMatch(/white-space:\s*nowrap/);
    expect(rules).not.toMatch(/text-overflow/);
  });

  it('the open section has no scroll box of its own; the rail scrolls as one', () => {
    const css = stripComments(STYLES.find(([name]) => name === 'SdrSettingsRail')[1]);
    const block = selector => css.match(new RegExp(`(^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[2] ?? '';
    expect(block('.body')).not.toMatch(/overflow/);
    expect(block('.sectionOpen')).not.toMatch(/flex:\s*1/);
    expect(block('.rail')).toMatch(/overflow-y:\s*auto/);
  });
});

describe('the rail grid: Source', () => {
  it('names every select, input and slider by a visible label', () => {
    streaming();
    mocks.caps = V4_CAPS;
    act(() => { sdrService.settings.gainMode = 'manual'; });
    renderSource();
    const controls = [...document.querySelectorAll('select, input:not([type="radio"])')];
    expect(controls.length).toBeGreaterThan(5);
    for (const control of controls) expect(visibleLabelText(control), control.outerHTML.slice(0, 80)).not.toBe('');
    expect(screen.getByRole('slider', { name: 'Gain' })).toBeInTheDocument();
  });

  it('puts each explanation in its row\'s tip, the control\'s description, never in a visible line', () => {
    streaming();
    mocks.caps = V4_CAPS;
    const { container } = renderSource();
    const prose = visibleProse(container);
    const tips = [
      ['sampleRate.note', 'sdr-sample-rate', messages.sampleRate.note.replace('{max}', '2.56 MS/s')],
      ['rtlAgc.hint', 'sdr-rtl-agc', messages.rtlAgc.hint],
      ['correction.tcxoNote', 'sdr-correction', messages.correction.tcxoNote],
      ['tunerBw.needsMeasure', 'sdr-tuner-bw', messages.tunerBw.needsMeasure],
      ['hf.hint', 'sdr-hf', messages.hf.hint],
      ['biasT.note', 'sdr-bias-t', messages.biasT.note],
      ['converter.hint', 'sdr-converter', messages.converter.hint],
      ['notch.note', 'sdr-notch', messages.notch.note],
    ];
    for (const [key, id, text] of tips) {
      const tip = document.getElementById(`${id}-tip`);
      expect(tip, key).not.toBeNull();
      expect(tip, key).toHaveTextContent(text);
      expect(tip.closest('[data-rail-help]'), key).toBeNull();
      expect(prose, key).not.toContain(text);
      expect(document.getElementById(id), key).toHaveAccessibleDescription(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      // Its (i) names the row.
      expect(screen.getAllByRole('button', { name: /^About / }).some(b => b.getAttribute('aria-controls') === `${id}-tip-pop`), key).toBe(true);
    }
    expect(screen.getByRole('button', { name: 'About Sample rate' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the visible prose of a streaming stick within 30 words (en)', () => {
    streaming();
    mocks.caps = V4_CAPS;
    const { container } = renderSource();
    const prose = visibleProse(container);
    expect(words(prose), prose).toBeLessThanOrEqual(30);
  });

  it('without a stick: one shared line at the top says why, and the two stick-only tools point at it', () => {
    mocks.caps = V4_CAPS;
    const { container } = renderSource();
    const shared = messages.device.needsStick;
    expect(screen.getAllByText(shared)).toHaveLength(1);
    const line = screen.getByText(shared).closest('[data-rail-help]');
    expect(container.querySelector('[data-rail-help]')).toBe(line);
    // No Device info button beside the name any more.
    for (const name of ['Test USB', 'Measure tuner filter…']) {
      const button = screen.getByRole('button', { name });
      expect(button, name).toHaveAttribute('aria-disabled', 'true');
      expect(button, name).toHaveAccessibleDescription(shared);
    }
    expect(words(visibleProse(container))).toBeLessThanOrEqual(30);
  });

  // The budget leaves the manual-gain stage readout out, and
  // still catches help text added to a state line.
  it('counts no value readout, and still catches added help text', () => {
    mocks.caps = V4_CAPS;
    sdrService.settings = { ...sdrService.settings, gainMode: 'manual' };
    const { container } = renderSource();
    const readout = container.querySelector('[data-rail-help] [data-rail-readout]');
    expect(readout).toHaveTextContent(/^LNA \d+ · Mixer \d+ · VGA \d+$/);
    expect(visibleProse(container)).not.toMatch(/LNA/);
    const before = words(visibleProse(container));
    expect(before).toBeLessThanOrEqual(30);
    // Positive control: one more sentence of help on the readout's own line counts.
    const extra = document.createElement('span');
    extra.textContent = 'Set these once for your antenna and leave them alone afterwards, unless the input clips again later on.';
    readout.closest('[data-rail-help]').append(extra);
    expect(words(visibleProse(container))).toBe(before + 18);
    expect(words(visibleProse(container))).toBeGreaterThan(30);
  });

  it('hides Offset tuning on a tuner without it (no dead control)', () => {
    streaming();
    mocks.caps = V4_CAPS;
    renderSource();
    expect(screen.queryByRole('switch', { name: /Offset tuning/ })).toBeNull();
    expect(messages.offset).toEqual({ label: 'Offset tuning' });
  });

  it('a slider on the grid has one label, the row\'s', () => {
    streaming();
    mocks.caps = V4_CAPS;
    act(() => { sdrService.settings.gainMode = 'manual'; });
    const source = renderSource();
    const display = renderDisplay();
    for (const label of document.querySelectorAll('label[for]')) {
      expect(document.getElementById(label.htmlFor), label.outerHTML.slice(0, 80)).not.toBeNull();
    }
    for (const range of document.querySelectorAll('input[type="range"]')) {
      expect((range.labels?.length ?? 0) + (range.hasAttribute('aria-labelledby') ? 1 : 0), range.id).toBe(1);
    }
    source.unmount();
    display.unmount();
  });

  it('Test USB, Calibrate and Measure tuner filter are inline links in their rows\' state lines', () => {
    streaming();
    mocks.caps = V4_CAPS;
    renderSource();
    for (const [name, row] of [['Test USB', 'sdr-sample-rate'], ['Calibrate', 'sdr-correction'], ['Measure tuner filter…', 'sdr-tuner-bw']]) {
      const button = screen.getByRole('button', { name });
      const line = button.closest('[data-rail-help]');
      expect(line, name).not.toBeNull();
      // The line belongs to the row of its control.
      expect(line.parentElement.contains(document.getElementById(row)), name).toBe(true);
    }
  });

  it('shows the source as one "USB" readout: no IQ file segment, no source switch', () => {
    renderSource();
    expect(screen.queryByRole('radiogroup', { name: 'Source' })).toBeNull();
    expect(screen.queryByText('IQ file')).toBeNull();
    expect(screen.getAllByText('USB')).toHaveLength(1);
  });

  it('gates rows on the capabilities: no notch row and no TCXO note without a TCXO', () => {
    streaming({ ...V4, label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T' });
    renderSource();
    expect(screen.queryByRole('switch', { name: /Notch filter/ })).toBeNull();
    // The row still explains the correction, without the TCXO sentence.
    expect(document.getElementById('sdr-correction-tip')).toHaveTextContent(messages.correction.tip);
    expect(document.getElementById('sdr-correction-tip')).not.toHaveTextContent(messages.correction.tcxoNote);
    // Direct sampling is offered where the receiver has it.
    expect(within(screen.getByRole('combobox', { name: 'HF (0–28.8 MHz)' })).getByRole('option', { name: 'Direct sampling Q' })).toBeInTheDocument();
  });
});

describe('the rail grid: Display', () => {
  it('names every select, input and slider by a visible label, and keeps its prose short', () => {
    const { container } = renderDisplay();
    const controls = [...document.querySelectorAll('select, input')];
    for (const control of controls) expect(visibleLabelText(control), control.outerHTML.slice(0, 80)).not.toBe('');
    expect(screen.getByRole('textbox', { name: 'dB range top' })).toBeInTheDocument();
    expect(words(visibleProse(container))).toBeLessThanOrEqual(20);
    for (const id of ['sdr-display-lowcpu', 'sdr-display-dbm']) {
      expect(document.getElementById(`${id}-tip`)?.closest('[data-rail-help]')).toBeNull();
    }
  });

  it('a segmented control that does not fit its column turns into a select with the same options, and back', () => {
    const observers = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() {}
      disconnect() {}
    });
    let column = 248;
    const widths = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function scrollWidth() {
      return this.getAttribute('role') === 'radiogroup' ? 300 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function clientWidth() {
      return this.getAttribute('role') === 'radiogroup' ? Math.min(column, 300) : column;
    });
    renderDisplay();
    const select = screen.getByRole('combobox', { name: 'dB range' });
    expect(within(select).getAllByRole('option').map(o => o.textContent)).toEqual(['Auto', 'Once', 'Manual']);
    expect(screen.queryByRole('radiogroup', { name: 'dB range' })).toBeNull();
    // A choice in the select is the same choice.
    const setDbMode = vi.spyOn(sdrService, 'setDbMode');
    fireEvent.change(select, { target: { value: 'manual' } });
    expect(setDbMode).toHaveBeenCalledWith('manual');
    // The column grows past what the segments need: they come back.
    column = 400;
    act(() => observers.forEach(o => o.callback([])));
    expect(screen.getByRole('radiogroup', { name: 'dB range' })).toBeInTheDocument();
    widths.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe('the rail grid: summaries and the phone sheet', () => {
  const trigger = name => screen.getByRole('button', { name: new RegExp(`^${name}`) });
  const summaryItems = name => {
    const text = trigger(name).textContent.replace(new RegExp(`^${name}`), '');
    return text.split(' · ');
  };

  it('the Source summary holds at most two items, also with manual gain and on an HF path', () => {
    act(() => {
      sdrService.settings.gainMode = 'manual';
      sdrService.settings.gain = 32.8;
    });
    renderWithDevice(<SdrSettingsRail onCollapse={() => {}} />, { wrapper: SdrProvider });
    fireEvent.click(trigger('Radio'));
    expect(summaryItems('Source')).toEqual([expect.stringMatching(/MS\/s$/), '32.8 dB']);
  });

  it('on a phone the sheet\'s tablist is three tabs, each an icon over its short word, with no scroll box', () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { container } = renderWithDevice(<SdrSettingsRail presentation="sheet" />, { wrapper: SdrProvider });
    const tabs = [...container.querySelectorAll('[role="tab"]')];
    // Display and Recording left the rail.
    expect(tabs).toHaveLength(3);
    expect(tabs.map(tab => tab.textContent)).toEqual(['Source', 'Radio', 'Audio']);
    for (const tab of tabs) expect(tab.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(tabs[0]).toHaveAccessibleName('Source');
    // The primitive's sideways scroll is off for this list, and the tabs share the row.
    const css = stripComments(STYLES.find(([name]) => name === 'SdrSettingsRail')[1]);
    const sheetTabs = css.slice(css.indexOf('.sheetTabs {'));
    expect(sheetTabs.slice(0, sheetTabs.indexOf('\n}'))).toMatch(/overflow:\s*visible/);
    expect(sheetTabs).toMatch(/\[role='tab'\] \{[^}]*flex:\s*1 1 0/);
    expect(sheetTabs).not.toMatch(/overflow-x:\s*auto/);
  });
});
