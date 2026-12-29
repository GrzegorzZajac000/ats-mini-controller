/* Contract (WCAG 1.3.1, 2.4.3, 3.2.2):
 * the Radio section shows exactly the controls the active mode uses (the mode
 * table), hides the rest with no gap and says in one quiet line how many it
 * hides; nothing in it is aria-disabled for a mode; its first caption names
 * the mode. Mode, Bandwidth, Step and the squelch level live in the VFO bar,
 * not here; the Squelch group holds open on, tail and, in NFM, the CTCSS
 * tone, with no DCS option. A mode change that takes away the focused
 * control puts focus on the section's caption, never on <body>. Audio and
 * Recording sit on the rail's grid (sdrRailGrid.test.js's rules); Recording
 * offers the IQ containers of the receiver's native sample format and sizes
 * its hint from it; the Radio summary reads the squelch in dB; the built-in
 * presets use widths and steps the demodulators offer. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { computeAccessibleName } from 'dom-accessibility-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { BUILTIN_PRESETS } from '@/sdr/presets';
import { RTLSDR_STATIC_CAPABILITIES } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities';
import { STEP_OPTIONS_HZ, VFO_MODE_LABELS, VFO_MODE_ORDER, bandwidthForMode } from '@/sdr/tuning';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import AudioBody from './AudioBody';
import RadioBody from './RadioBody';
import RecordingBody from './RecordingBody';
import SdrSettingsRail from './SdrSettingsRail';

const mocks = vi.hoisted(() => ({ caps: null }));
vi.mock('../useSdrCapabilities', () => ({
  useSdrCapabilities: () => mocks.caps,
  default: () => mocks.caps,
}));

const MODES = [...VFO_MODE_ORDER, 'cwr', 'iq'];
const FILTER_MODES = ['am', 'sam', 'dsb', 'usb', 'lsb', 'cw', 'cwr'];
const RAW_MODES = ['raw', 'iq'];

// The mode table, row by row: the control (role + accessible name) and the modes
// that show it. Every other row of the Radio section is always there.
const ALWAYS = [['switch', 'Snap to step'], ['tuning', 'View while tuning'], ['radiogroup', 'Open on'], ['combobox', 'Tail']];
const BY_MODE = [
  [['radiogroup', 'Filter shape'], mode => !RAW_MODES.includes(mode)],
  [['textbox', 'Passband shift'], mode => FILTER_MODES.includes(mode)],
  [['combobox', 'CTCSS tone'], mode => mode === 'nfm'],
  [['switch', 'High-pass (hide CTCSS tone)'], mode => mode === 'nfm'],
  [['radiogroup', 'De-emphasis'], mode => mode === 'nfm' || mode === 'wfm'],
  [['radiogroup', 'FM deviation'], mode => mode === 'nfm'],
  [['switch', 'Stereo'], mode => mode === 'wfm'],
  [['combobox', 'RDS region'], mode => mode === 'wfm'],
  [['combobox', 'AGC'], mode => !RAW_MODES.includes(mode)],
  [['switch', 'Noise reduction'], mode => !RAW_MODES.includes(mode)],
  [['switch', 'Noise blanker'], mode => !RAW_MODES.includes(mode)],
  [['switch', 'Auto notch'], mode => !RAW_MODES.includes(mode)],
  // The manual notches open in a dialog: the rail shows its button.
  [['button', 'Manual notches…'], mode => !RAW_MODES.includes(mode)],
  [['textbox', 'CW pitch'], mode => mode === 'cw' || mode === 'cwr'],
  [['combobox', 'RAW output'], mode => RAW_MODES.includes(mode)],
];
// The Custom AGC disclosure goes and comes with AGC (it is AGC's own detail).
const COMPANIONS = { AGC: ['button', 'Custom AGC'] };
const HIDDEN_COUNT = { nfm: 5, wfm: 6, am: 8, sam: 8, dsb: 8, usb: 8, lsb: 8, cw: 7, cwr: 7, raw: 14, iq: 14 };

const STYLES = ['RadioBody', 'AudioBody', 'RecordingBody']
  .map(name => [name, readFileSync(path.join(process.cwd(), `src/features/sdr/SdrSettingsRail/${name}.module.scss`), 'utf8')]);
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const words = text => text.trim().split(/\s+/).filter(Boolean).length;

/** The visible text that names `control`: aria-labelledby's elements, else its <label>s (sdrRailGrid.test.js). */
function visibleLabelText(control) {
  const by = control.getAttribute('aria-labelledby');
  const labels = by
    ? by.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean)
    : [...(control.labels ?? [])];
  const shown = labels.filter(el => !/hidden/i.test(el.className) && !el.closest('[aria-hidden="true"], [hidden]'));
  return shown.map(el => el.textContent.trim()).join(' ').trim();
}

/** The section's visible state lines (the help budget), minus the inline tools (sdrRailGrid.test.js). */
function visibleProse(root) {
  return [...root.querySelectorAll('[data-rail-help]')].map(line => {
    const copy = line.cloneNode(true);
    copy.querySelectorAll('button').forEach(button => button.remove());
    return copy.textContent;
  }).join(' ');
}

/** Every control the user can operate in `root`: [role, name] (the (i) tips and segment radios left out). */
function controlsIn(root) {
  const out = [];
  for (const el of root.querySelectorAll('button, select, input, [role="radiogroup"]')) {
    if (el.closest('[role="radiogroup"]') && el.getAttribute('role') !== 'radiogroup') continue;
    if (el.matches('[aria-controls$="-tip-pop"]')) continue;
    if (el.type === 'radio' || el.type === 'file' || el.hidden) continue;
    const role = el.getAttribute('role') ?? (el.tagName === 'SELECT' ? 'combobox' : el.tagName === 'INPUT' ? 'textbox' : 'button');
    out.push([role, computeAccessibleName(el)]);
  }
  return out;
}

const saved = {
  status: sdrService.status,
  radio: sdrService.radio,
  vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
  activeVfoId: sdrService.activeVfoId,
  settings: JSON.parse(JSON.stringify(sdrService.settings)),
};

beforeEach(() => {
  mocks.caps = RTLSDR_STATIC_CAPABILITIES;
  act(() => {
    sdrService.getActiveVfo().manualNotches = [];
    sdrService.setVfoSquelchEnabled(sdrService.activeVfoId, false);
  });
});

afterEach(() => {
  Object.assign(sdrService, {
    status: saved.status,
    radio: saved.radio,
    vfos: JSON.parse(JSON.stringify(saved.vfos)),
    activeVfoId: saved.activeVfoId,
    settings: JSON.parse(JSON.stringify(saved.settings)),
  });
  vi.restoreAllMocks();
});

const setMode = mode => act(() => { sdrService.setVfoMode(sdrService.activeVfoId, mode); });
const renderRadio = () => renderWithDevice(<RadioBody />, { wrapper: SdrProvider });

describe('Radio: what each mode shows', () => {
  it.each(MODES)('%s: exactly the table\'s controls, none aria-disabled, and the hidden line', mode => {
    setMode(mode);
    const { container } = renderRadio();
    const expected = [...ALWAYS];
    for (const [control, shows] of BY_MODE) {
      if (!shows(mode)) continue;
      expected.push(control);
      if (COMPANIONS[control[1]]) expected.push(COMPANIONS[control[1]]);
    }
    // The tuning choice is segments, or a select where its words do not fit.
    const found = controlsIn(container).map(([role, name]) => (name === 'View while tuning' ? ['tuning', name] : [role, name]));
    const key = ([role, name]) => `${role}:${name}`;
    expect(found.map(key).sort()).toEqual(expected.map(key).sort());
    expect(container.querySelectorAll('[aria-disabled="true"]')).toHaveLength(0);
    const label = VFO_MODE_LABELS[mode];
    expect(screen.getByText(`${HIDDEN_COUNT[mode]} options for other modes are hidden in ${label}.`)).toBeInTheDocument();
    // Its first caption names the mode.
    const caption = container.querySelector('h3');
    expect(caption).toHaveTextContent(`Demodulator · ${label}`);
    expect(words(visibleProse(container)), mode).toBeLessThanOrEqual(20);
  });

  it.each(MODES)('%s: names every select, input and slider by a visible label', mode => {
    setMode(mode);
    renderRadio();
    for (const control of document.querySelectorAll('select, input:not([type="radio"]):not([type="file"])')) {
      expect(visibleLabelText(control), `${mode}: ${control.outerHTML.slice(0, 80)}`).not.toBe('');
    }
  });

  it('a mode that hides the focused control puts focus on the section caption, never <body>', () => {
    setMode('nfm');
    renderRadio();
    const ctcss = screen.getByRole('combobox', { name: 'CTCSS tone' });
    ctcss.focus();
    setMode('am');
    expect(screen.queryByRole('combobox', { name: 'CTCSS tone' })).toBeNull();
    const caption = screen.getByRole('heading', { name: 'Demodulator · AM' });
    expect(caption).toHaveAttribute('tabindex', '-1');
    expect(caption).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('a mode change leaves focus where it is when the focused control stays, or when focus is elsewhere', () => {
    setMode('nfm');
    renderWithDevice(<><button type="button">Outside</button><RadioBody /></>, { wrapper: SdrProvider });
    const tail = screen.getByRole('combobox', { name: 'Tail' });
    tail.focus();
    setMode('usb');
    expect(tail).toHaveFocus();
    // Focus on the VFO bar's Mode select (here: any control outside the
    // section), the CTCSS row going away under it takes nothing.
    setMode('nfm');
    screen.getByRole('combobox', { name: 'CTCSS tone' }).focus();
    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    setMode('am');
    expect(outside).toHaveFocus();
  });

  it('keeps Mode, Bandwidth, Step and the squelch level out of the rail', () => {
    setMode('nfm');
    renderWithDevice(<SdrSettingsRail onCollapse={() => {}} />, { wrapper: SdrProvider });
    fireEvent.click(screen.getByRole('button', { name: /^Radio/ }));
    const radio = screen.getByRole('region', { name: 'Radio' });
    const inRadio = within(radio);
    expect(inRadio.queryByRole('radiogroup', { name: 'Mode' })).toBeNull();
    expect(inRadio.queryByRole('combobox', { name: 'Mode' })).toBeNull();
    expect(inRadio.queryByRole('textbox', { name: 'Bandwidth' })).toBeNull();
    expect(inRadio.queryByRole('group', { name: 'Bandwidth' })).toBeNull();
    expect(inRadio.queryByRole('combobox', { name: 'Step' })).toBeNull();
    expect(inRadio.queryByRole('slider')).toBeNull();
    expect(inRadio.queryByRole('switch', { name: 'Squelch' })).toBeNull();
    expect(inRadio.queryByRole('button', { name: 'Auto' })).toBeNull();
  });

  it('groups open on, tail and (NFM) the CTCSS tone under "Squelch", with no DCS option', () => {
    setMode('nfm');
    renderRadio();
    const group = screen.getByRole('heading', { name: 'Squelch' }).parentElement;
    const inGroup = within(group);
    expect(inGroup.getByRole('radiogroup', { name: 'Open on' })).toBeInTheDocument();
    expect(inGroup.getByRole('combobox', { name: 'Tail' })).toBeInTheDocument();
    const ctcss = inGroup.getByRole('combobox', { name: 'CTCSS tone' });
    const options = within(ctcss).getAllByRole('option');
    expect(options).toHaveLength(51);
    expect(options[0]).toHaveTextContent('Off');
    expect(options.some(o => /DCS/.test(o.textContent))).toBe(false);
    expect(within(ctcss).queryAllByRole('option').filter(o => o.disabled)).toEqual([]);
  });

  it('the tuning modes read their plain names', () => {
    renderRadio();
    const group = screen.queryByRole('radiogroup', { name: 'View while tuning' });
    const names = group
      ? within(group).getAllByRole('radio').map(r => r.textContent)
      : within(screen.getByRole('combobox', { name: 'View while tuning' })).getAllByRole('option').map(o => o.textContent);
    expect(names).toEqual(['View stays, VFO moves', 'View moves at the edge', 'View follows the VFO']);
  });

  it('a hidden setting stays stored: the CTCSS tone survives a trip through AM', () => {
    setMode('nfm');
    renderRadio();
    fireEvent.change(screen.getByRole('combobox', { name: 'CTCSS tone' }), { target: { value: '100' } });
    expect(sdrService.getActiveVfo().ctcssHz).toBe(100);
    setMode('am');
    expect(screen.queryByRole('combobox', { name: 'CTCSS tone' })).toBeNull();
    expect(sdrService.getActiveVfo().ctcssHz).toBe(100);
    setMode('nfm');
    expect(screen.getByRole('combobox', { name: 'CTCSS tone' })).toHaveValue('100');
  });

  it('deleting a manual notch moves focus to the next row\'s delete, else the previous, else Add (never <body>)', () => {
    setMode('usb');
    act(() => { sdrService.getActiveVfo().manualNotches = [600, 1200, 1800]; });
    renderRadio();
    // The list lives in the "Manual notches" dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Manual notches…' }));
    const deletes = () => screen.getAllByRole('button', { name: /^Remove notch/ });
    // The middle one: the row that slides into its place.
    deletes()[1].focus();
    fireEvent.click(deletes()[1]);
    expect(sdrService.getActiveVfo().manualNotches).toEqual([600, 1800]);
    expect(deletes()[1]).toHaveFocus();
    expect(deletes()[1]).toHaveAccessibleName(/1.8 kHz/);
    // The last one: the row before it.
    fireEvent.click(deletes()[1]);
    expect(deletes()).toHaveLength(1);
    expect(deletes()[0]).toHaveFocus();
    // The only one: Add.
    fireEvent.click(deletes()[0]);
    expect(screen.queryAllByRole('button', { name: /^Remove notch/ })).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Add' })).toHaveFocus();
  });

  it('in WFM, a locked pilot is a state line under Stereo', () => {
    setMode('wfm');
    renderRadio();
    act(() => { sdrService.setVfoStereo(sdrService.activeVfoId, true); });
    expect(screen.queryByText('Pilot locked at 19 kHz.')).toBeNull();
    // The levels the service publishes at 10 Hz (stereo: the pilot locked).
    act(() => { eventBus.emit('sdrLevels', { [sdrService.activeVfoId]: { dbfs: -40, open: true, floor: -90, stereo: true, outside: false } }); });
    expect(screen.getByRole('switch', { name: 'Stereo' })).toHaveAccessibleDescription(/Pilot locked at 19 kHz\./);
    act(() => { eventBus.emit('sdrLevels', {}); });
  });
});

describe('Audio and Recording on the grid', () => {
  it.each(STYLES)('%s.module.scss keeps nothing on one line: no nowrap, no ellipsis', (_name, css) => {
    const rules = stripComments(css);
    expect(rules).not.toMatch(/white-space:\s*nowrap/);
    expect(rules).not.toMatch(/text-overflow/);
  });

  it('Audio: every control named by a visible label, captions over its groups, prose within 20 words', () => {
    // Chromium has all three (jsdom has none of them).
    for (const can of ['isOutputRoutingSupported', 'isBackgroundPlaySupported', 'isWakeLockSupported']) {
      vi.spyOn(sdrService, can).mockReturnValue(true);
    }
    const { container } = renderWithDevice(<AudioBody />, { wrapper: SdrProvider });
    for (const control of container.querySelectorAll('select, input')) {
      expect(visibleLabelText(control), control.outerHTML.slice(0, 80)).not.toBe('');
    }
    expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Bass' })).toBeInTheDocument();
    expect(container.querySelectorAll('h3').length).toBeGreaterThanOrEqual(3);
    // The per-VFO list is named by its caption.
    expect(screen.getByRole('list', { name: 'Per VFO' })).toBeInTheDocument();
    expect(words(visibleProse(container))).toBeLessThanOrEqual(20);
    // An explanation is the control's tip (its description), not a visible line.
    expect(screen.getByRole('combobox', { name: 'Filter' })).toHaveAccessibleDescription(/200–3400 Hz/);
  });

  it('Audio: a browser that cannot route the output says so in place, the select staying focusable', () => {
    vi.spyOn(sdrService, 'isOutputRoutingSupported').mockReturnValue(false);
    renderWithDevice(<AudioBody />, { wrapper: SdrProvider });
    const select = screen.getByRole('combobox', { name: 'Output' });
    expect(select).not.toBeDisabled();
    expect(select).toHaveAttribute('aria-disabled', 'true');
    expect(select).toHaveAccessibleDescription(/This browser cannot choose the output\./);
  });

  it('Recording: every control named by a visible label, prose within 20 words', () => {
    const { container } = renderWithDevice(<RecordingBody />, { wrapper: SdrProvider });
    for (const control of container.querySelectorAll('select, input:not([type="file"])')) {
      expect(visibleLabelText(control), control.outerHTML.slice(0, 80)).not.toBe('');
    }
    expect(words(visibleProse(container))).toBeLessThanOrEqual(20);
    expect(screen.getByRole('switch', { name: 'Only while squelch is open' })).toHaveAccessibleDescription(/one file per transmission/);
  });

  it('Recording: each format row shows only while its kind is recorded', () => {
    act(() => { sdrService.setRecordMode('audio'); });
    renderWithDevice(<RecordingBody />, { wrapper: SdrProvider });
    expect(screen.queryByRole('combobox', { name: 'IQ format' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Audio format' })).toBeInTheDocument();
    act(() => { sdrService.setRecordMode('iq'); });
    expect(screen.getByRole('combobox', { name: 'IQ format' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Audio format' })).toBeNull();
    act(() => { sdrService.setRecordMode('both'); });
    expect(screen.getByRole('combobox', { name: 'IQ format' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Audio format' })).toBeInTheDocument();
  });

  it('Recording: the IQ formats and the size hint follow the receiver\'s native sample format', () => {
    act(() => {
      sdrService.settings.sampleRate = 2400000;
      sdrService.setRecordMode('iq');
    });
    const { unmount } = renderWithDevice(<RecordingBody />, { wrapper: SdrProvider });
    const cu8 = within(screen.getByRole('combobox', { name: 'IQ format' })).getAllByRole('option').map(o => o.value);
    expect(cu8).toEqual(['wav-u8', 'wav-s16', 'rf64', 'sigmf']);
    expect(screen.getByText('About 4.8 MB/s at 2.4 MS/s.')).toBeInTheDocument();
    unmount();
    // A 16-bit source: no u8 WAV (it would lose bits), four bytes a sample.
    mocks.caps = { ...RTLSDR_STATIC_CAPABILITIES, sampleFormat: 'cs16' };
    renderWithDevice(<RecordingBody />, { wrapper: SdrProvider });
    const cs16 = within(screen.getByRole('combobox', { name: 'IQ format' })).getAllByRole('option').map(o => o.value);
    expect(cs16).toEqual(['wav-s16', 'rf64', 'sigmf']);
    expect(screen.getByText('About 9.6 MB/s at 2.4 MS/s.')).toBeInTheDocument();
  });
});

describe('the Radio summary reads the squelch in dB', () => {
  const trigger = name => screen.getByRole('button', { name: new RegExp(`^${name}`) });

  it('level, SNR, and AGC when the squelch is off', () => {
    const id = sdrService.activeVfoId;
    act(() => {
      sdrService.setVfoMode(id, 'nfm');
      sdrService.setVfoSquelchOpenOn(id, 'level');
      sdrService.setVfoSquelchDb(id, -73);
      sdrService.setVfoSquelchEnabled(id, true);
    });
    renderWithDevice(<SdrSettingsRail onCollapse={() => {}} />, { wrapper: SdrProvider });
    fireEvent.click(trigger('Audio'));
    expect(trigger('Radio').textContent).toMatch(/NFM · squelch −73 dBFS$/);
    act(() => {
      sdrService.setVfoSquelchOpenOn(id, 'snr');
      sdrService.setVfoSquelchSnrDb(id, 12);
    });
    expect(trigger('Radio').textContent).toMatch(/NFM · squelch \+12 dB SNR$/);
    act(() => {
      sdrService.setVfoSquelchEnabled(id, false);
      sdrService.setVfoAgcPreset(id, 'slow');
    });
    expect(trigger('Radio').textContent).toMatch(/NFM · AGC slow$/);
  });
});

describe('the built-in presets use what the demodulators offer', () => {
  it.each(BUILTIN_PRESETS.map(p => [p.id, p]))('%s', (_id, preset) => {
    const demod = preset.parts.demod;
    expect(MODES).toContain(demod.mode);
    if (demod.bandwidth !== undefined) expect(bandwidthForMode(demod.mode).optionsHz).toContain(demod.bandwidth);
    if (demod.stepHz !== undefined) expect(STEP_OPTIONS_HZ).toContain(demod.stepHz);
  });
});
