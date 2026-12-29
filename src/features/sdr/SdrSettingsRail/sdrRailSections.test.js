/* Contract (after a manual Chrome
 * test): the rail keeps Source, Radio and Audio (Display moves
 * next to the spectrum, Recording next to Record; both bodies stay exported
 * for the hosts that mount them); Source has no Device info button beside
 * the receiver's name (Radio tools and the chip menu keep it); the manual
 * notches and the advanced gain stages open in modal dialogs from a button;
 * the set-once options (background play, keep the screen awake) leave the
 * Audio section for a Preferences dialog opened by `sdrOpenPreferences`;
 * the rail's selects and inputs are 32 px on a fine pointer; a unit inside
 * any Input sits 12 px from the box end (the primitive itself). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { RTLSDR_STATIC_CAPABILITIES } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import DisplayBody from './DisplayBody';
import RecordingBody from './RecordingBody';
import SdrSettingsRail, { SETTINGS_SECTIONS } from './SdrSettingsRail';

const mocks = vi.hoisted(() => ({ caps: null }));
vi.mock('../useSdrCapabilities', () => ({
  useSdrCapabilities: () => mocks.caps,
  default: () => mocks.caps,
}));

const RADIO = { getSampleRate: () => 2400000, isBiasTeeEnabled: () => false, getDevice: () => null };
const DEVICE = { label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };
const read = file => readFileSync(path.join(process.cwd(), file), 'utf8');
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const saved = {
  status: sdrService.status,
  error: sdrService.error,
  deviceInfo: sdrService.deviceInfo,
  radio: sdrService.radio,
  settings: { ...sdrService.settings },
};

const renderRail = () => renderWithDevice(<SdrSettingsRail onCollapse={() => {}} />, { wrapper: SdrProvider });
const trigger = name => screen.getByRole('button', { name: new RegExp(`^${name}`) });
// The open section is remembered across mounts: open it only if it is shut.
const openSection = name => {
  const button = trigger(name);
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
};

beforeEach(() => {
  mocks.caps = RTLSDR_STATIC_CAPABILITIES;
  Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: DEVICE, radio: RADIO });
});

afterEach(() => {
  Object.assign(sdrService, saved, { settings: { ...saved.settings } });
  vi.restoreAllMocks();
});

describe('the rail keeps Source, Radio and Audio', () => {
  it('should offer exactly three sections, in order', () => {
    expect(SETTINGS_SECTIONS.map(s => s.id)).toEqual(['source', 'radio', 'audio']);
    renderRail();
    const triggers = [...document.querySelectorAll('[data-sdr-rail-trigger]')].map(b => b.dataset.sdrRailTrigger);
    expect(triggers).toEqual(['source', 'radio', 'audio']);
  });

  it('should open nothing for a request naming a section the rail no longer has', () => {
    // A stale section id (an old shortcut, a remembered tab) leaves the rail as it is.
    renderWithDevice(<SdrSettingsRail section={{ id: 'display', n: 1 }} onCollapse={() => {}} />, { wrapper: SdrProvider });
    expect(document.getElementById('sdr-sec-display')).toBeNull();
    expect(document.querySelectorAll('[data-sdr-rail-trigger]')).toHaveLength(3);
  });

  it('should keep DisplayBody and RecordingBody as standalone components', () => {
    const display = renderWithDevice(<DisplayBody />, { wrapper: SdrProvider });
    expect(display.container.querySelector('select, input')).not.toBeNull();
    display.unmount();
    const recording = renderWithDevice(<RecordingBody />, { wrapper: SdrProvider });
    expect(recording.container.querySelector('button, select, input')).not.toBeNull();
  });
});

describe('Source', () => {
  it('should not show a Device info button beside the receiver name', () => {
    renderRail();
    openSection('Source');
    const region = document.getElementById('sdr-sec-source');
    expect(within(region).queryByRole('button', { name: /device info/i })).toBeNull();
  });

  it('should open the gain stages in a modal dialog from a "Gain stages…" button', () => {
    sdrService.settings = { ...sdrService.settings, gainMode: 'manual' };
    renderRail();
    openSection('Source');
    const region = document.getElementById('sdr-sec-source');
    // No stage slider in the rail itself.
    expect(within(region).queryByRole('slider', { name: /^LNA/ })).toBeNull();
    const open = within(region).getByRole('button', { name: /^Gain stages…/ });
    expect(open).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog', { name: 'Gain stages' });
    expect(within(dialog).getAllByRole('slider').length).toBe(RTLSDR_STATIC_CAPABILITIES.gain.stages.length);
  });
});

describe('Radio: manual notches in a dialog', () => {
  it('should list no notch field in the rail and open a dialog that adds one', () => {
    const add = vi.spyOn(sdrService, 'addManualNotch').mockImplementation(() => {});
    renderRail();
    openSection('Radio');
    const region = document.getElementById('sdr-sec-radio');
    expect(region.querySelector('[data-sdr-notch-add]:not(dialog *)')).toBeNull();
    const open = within(region).getByRole('button', { name: /^Manual notches…/ });
    expect(open).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(open);
    const dialog = screen.getByRole('dialog', { name: 'Manual notches' });
    fireEvent.click(within(dialog).getByRole('button', { name: /add/i }));
    expect(add).toHaveBeenCalledWith(sdrService.getActiveVfo().id, 1000);
  });
});

describe('Preferences', () => {
  it('should not show background play or keep-awake in the Audio section', () => {
    renderRail();
    openSection('Audio');
    const region = document.getElementById('sdr-sec-audio');
    expect(within(region).queryByRole('switch', { name: /background/i })).toBeNull();
    expect(within(region).queryByRole('switch', { name: /screen awake/i })).toBeNull();
  });

  it('should open a Preferences dialog on sdrOpenPreferences whose switches write the service', () => {
    vi.spyOn(sdrService, 'isBackgroundPlaySupported').mockReturnValue(true);
    vi.spyOn(sdrService, 'isWakeLockSupported').mockReturnValue(true);
    const bg = vi.spyOn(sdrService, 'setBackgroundPlay').mockImplementation(() => {});
    const awake = vi.spyOn(sdrService, 'setScreenAwake').mockImplementation(() => {});
    renderRail();
    expect(screen.queryByRole('dialog', { name: 'Preferences' })).toBeNull();
    act(() => eventBus.emit('sdrOpenPreferences'));
    const dialog = screen.getByRole('dialog', { name: 'Preferences' });
    fireEvent.click(within(dialog).getByRole('switch', { name: /background/i }));
    fireEvent.click(within(dialog).getByRole('switch', { name: /screen awake/i }));
    expect(bg).toHaveBeenCalledWith(!sdrService.settings.backgroundPlay);
    expect(awake).toHaveBeenCalledWith(!sdrService.settings.screenAwake);
  });

  it('should open the dialog even while the rail itself is collapsed (outside the hidden card)', () => {
    renderWithDevice(<SdrSettingsRail open={false} onCollapse={() => {}} />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenPreferences'));
    const dialog = screen.getByRole('dialog', { name: 'Preferences' });
    expect(dialog.closest('[hidden]')).toBeNull();
  });
});

describe('stylesheets', () => {
  it('should size the rail selects and input boxes to 32 px on a fine pointer', () => {
    const css = stripComments(read('src/features/sdr/SdrSettingsRail/SdrSettingsRail.module.scss'));
    expect(css).toMatch(/\.body select:not\(dialog \*\) \{\s*@include control-height\(32px\);/);
    expect(css).toMatch(/\.body div:not\(dialog \*\):has\(> input[^{]*\{\s*@include control-height\(32px\);/);
  });

  it('should keep a text unit in the Input end slot 12 px from the box end (no lean into the padding)', () => {
    const css = stripComments(read('src/ui/Input/Input.module.scss'));
    // The lean (a negative end margin) is only for an embedded control.
    const end = css.match(/\.end \{[^}]*\}/)[0];
    expect(end).not.toMatch(/margin-right|margin-inline-end/);
    expect(css).toMatch(/\.end:has\(button, \[role='radiogroup'\]\) \{\s*margin-inline-end: calc\(var\(--space-3\) \* -1 \+ 3px\);/);
  });

  it('should draw three distinct levels: section title, group caption, option label', () => {
    const rail = stripComments(read('src/features/sdr/SdrSettingsRail/SdrSettingsRail.module.scss'));
    const row = stripComments(read('src/features/sdr/SdrSettingsRail/RailRow.module.scss'));
    // The section's title is a heading step (16 px semibold), not the 14 px label.
    expect(rail).toMatch(/\.sectionTitle \{\s*@include type\('heading-h4'\);/);
    // Rows sit tighter inside a group (12 px) than groups sit apart.
    expect(row).toMatch(/\.group \{[^}]*gap: var\(--space-3\);/);
    // A group after another opens with a rule and room above its caption.
    expect(row).toMatch(/\.group \+ \.group,[^{]*\{[^}]*border-top: 1px solid var\(--color-border-default\);/);
    for (const body of ['SourceBody', 'RadioBody', 'AudioBody']) {
      const css = stripComments(read(`src/features/sdr/SdrSettingsRail/${body}.module.scss`));
      expect(css, body).toMatch(/\.body \{[^}]*gap: var\(--space-6\);/);
    }
  });
});
