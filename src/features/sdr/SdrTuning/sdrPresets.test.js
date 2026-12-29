/* Contract: the VFO bar's Preset menu. It lists the
 * built-ins, then the saved presets, then "Save current settings as a
 * preset…" and "Manage presets…". Choosing one applies it to the active VFO
 * in one service call (never an unhandled rejection: a refusal is a polite
 * toast) and the polite toast "Airband applied to VFO A" follows the
 * service's `sdrPresetApplied`. The button reads the last applied preset
 * until a field it set changes, then "Custom". Save asks for a name
 * (required) and the parts (Demodulator by default); focus goes back to the
 * Preset button. At 50 saved, Save says why it is unavailable. Manage
 * renames and deletes saved presets with focus kept on a row or the list;
 * built-ins have no Rename and no Delete. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { MAX_PRESETS } from '@/sdr/presets';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider, useSdr } from '../SdrProvider/SdrProvider';
import PresetMenu, { resetAppliedPresets } from './PresetMenu';
import { VfoModeRow } from './VfoBar';

function ActiveMenu({ layout }) {
  const { activeVfo } = useSdr();
  return <PresetMenu vfo={activeVfo} layout={layout} />;
}
const renderMenu = (layout = 'card') => renderWithDevice(<ActiveMenu layout={layout} />, { wrapper: SdrProvider });
const trigger = () => document.querySelector('[data-sdr-preset-menu] > button');
const open = () => fireEvent.click(trigger());
const panel = () => document.getElementById(trigger().getAttribute('aria-controls'));
const saved = (id, name, demod = { mode: 'nfm', bandwidth: 12_500, squelchEnabled: true, squelchDbfs: -70 }) => ({
  id, name, parts: { demod, audio: null, display: null },
});
// Publish the service's presets as the store sees them.
const setPresets = list => act(() => {
  sdrService.presets = list;
  eventBus.emit('sdrSettings', sdrService.snapshotSettings());
});

describe('the Preset menu', () => {
  const keep = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    presets: sdrService.presets,
    profilePresets: sdrService.profiles.presets,
  };
  beforeEach(() => {
    sdrService.activeVfoId = 'A';
    resetAppliedPresets();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAppliedPresets();
    sdrService.vfos = JSON.parse(JSON.stringify(keep.vfos));
    sdrService.activeVfoId = keep.active;
    sdrService.presets = keep.presets;
    sdrService.profiles.presets = keep.profilePresets;
  });

  it('lists the built-ins, then the saved presets, then Save and Manage', () => {
    renderMenu();
    setPresets([saved('p1', 'Night NFM')]);
    expect(trigger()).toHaveAccessibleName('Preset Custom');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    open();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    const items = within(panel()).getAllByRole('button').map(b => b.querySelector('span span')?.textContent ?? b.textContent);
    expect(items).toEqual([
      'Broadcast FM', 'Airband', '2 m / 70 cm voice', 'PMR446', 'SSB voice', 'CW narrow',
      'Night NFM',
      'Save current settings as a preset…', 'Manage presets…',
    ]);
    const builtIn = within(panel()).getByRole('group', { name: 'Built-in' });
    expect(within(builtIn).getByRole('button', { name: 'Airband' })).toHaveAccessibleDescription('AM · 6 kHz · 8.33 kHz step');
    const savedGroup = within(panel()).getByRole('group', { name: 'Saved' });
    expect(within(savedGroup).getByRole('button', { name: 'Night NFM' })).toHaveAccessibleDescription('NFM · 12.5 kHz · squelch −70 dBFS');
  });

  it('choosing one applies it to the active VFO once, toasts politely, and the button follows until a field changes', async () => {
    const apply = vi.spyOn(sdrService, 'applyPreset');
    const { control } = renderMenu();
    open();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Airband' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalled());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith('builtin:air', 'A');
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).toHaveBeenCalledWith('Airband applied to VFO A', 'info', 6000, null, { live: 'polite' });
    // The list closed and focus is back on the button, which names the preset.
    expect(panel()).not.toBeVisible();
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAccessibleName('Preset Airband');
    open();
    expect(within(panel()).getByRole('button', { name: 'Airband' })).toHaveAttribute('aria-current', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    // A field the preset set changes: Custom (computed from the VFO).
    act(() => sdrService.setVfoBandwidth('A', 8_000));
    expect(trigger()).toHaveAccessibleName('Preset Custom');
  });

  it('a refused apply is one polite toast, never a rejection', async () => {
    vi.spyOn(sdrService, 'applyPreset').mockResolvedValue({ ok: false, reason: 'noVfo' });
    const { control } = renderMenu();
    open();
    fireEvent.click(within(panel()).getByRole('button', { name: 'CW narrow' }));
    await waitFor(() => expect(control.toast.showToast).toHaveBeenCalled());
    expect(control.toast.showToast).toHaveBeenCalledWith(
      'CW narrow could not be applied to VFO A.', 'warning', expect.any(Number), null, { live: 'polite' },
    );
    expect(trigger()).toHaveAccessibleName('Preset Custom');
  });

  it('Save: the name is required, the Demodulator part is on by default, Save saves and focus returns to the Preset button', async () => {
    const save = vi.spyOn(sdrService, 'savePreset');
    renderMenu();
    open();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Save current settings as a preset…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save a preset' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    expect(name).toBeRequired();
    expect(within(dialog).getByRole('switch', { name: 'Demodulator (mode, width, squelch, AGC…)' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('switch', { name: 'Audio' })).toHaveAttribute('aria-checked', 'false');
    expect(within(dialog).getByRole('switch', { name: 'Display' })).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(save).not.toHaveBeenCalled();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription('Give the preset a name.');
    expect(name).toHaveFocus();
    fireEvent.change(name, { target: { value: 'Night NFM' } });
    expect(name).not.toHaveAttribute('aria-invalid');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ name: 'Night NFM', parts: { demod: true, audio: false, display: false }, fromVfoId: 'A' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save a preset' })).toBeNull());
    expect(trigger()).toHaveFocus();
    open();
    expect(within(within(panel()).getByRole('group', { name: 'Saved' })).getByRole('button', { name: 'Night NFM' })).toBeInTheDocument();
  });

  it('a name a preset already has (a built-in\'s too) gets a hint that blocks nothing', async () => {
    const save = vi.spyOn(sdrService, 'savePreset');
    renderMenu();
    setPresets([saved('p1', 'Night NFM')]);
    open();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Save current settings as a preset…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save a preset' });
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: ' airband ' } });
    expect(name).toHaveAccessibleDescription('A preset with this name exists.');
    expect(name).not.toHaveAttribute('aria-invalid');
    fireEvent.change(name, { target: { value: 'NIGHT nfm' } });
    expect(name).toHaveAccessibleDescription('A preset with this name exists.');
    fireEvent.change(name, { target: { value: 'Dawn' } });
    expect(name).not.toHaveAccessibleDescription('A preset with this name exists.');
    fireEvent.change(name, { target: { value: 'Night NFM' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Night NFM' }));
  });

  it('with every part off Save says to choose one', async () => {
    const save = vi.spyOn(sdrService, 'savePreset');
    renderMenu();
    open();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Save current settings as a preset…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save a preset' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'Nothing' } });
    fireEvent.click(within(dialog).getByRole('switch', { name: 'Demodulator (mode, width, squelch, AGC…)' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(save).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose at least one part to keep.');
  });

  it(`at ${MAX_PRESETS} saved the Save item stays focusable, aria-disabled, with the reason`, () => {
    renderMenu();
    setPresets(Array.from({ length: MAX_PRESETS }, (_, i) => saved(`p${i}`, `Preset ${i}`)));
    open();
    const item = within(panel()).getByRole('button', { name: 'Save current settings as a preset…' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).not.toBeDisabled();
    expect(item).toHaveAccessibleDescription('Fifty presets is the most. Delete one first.');
    fireEvent.click(item);
    expect(screen.queryByRole('dialog', { name: 'Save a preset' })).toBeNull();
  });

  it('Manage renames and deletes saved presets, focus kept on a row or the list; built-ins have no such buttons', async () => {
    const rename = vi.spyOn(sdrService, 'renamePreset');
    const { control } = renderMenu();
    setPresets([saved('p1', 'Night NFM'), saved('p2', 'Marine VHF')]);
    open();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Manage presets…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Presets' });
    expect(within(dialog).getByText('Stored in this browser. 2 of 50 saved.')).toBeInTheDocument();
    // Built-ins: listed, read-only.
    const builtIns = within(dialog).getByRole('region', { name: 'Built-in' });
    expect(within(builtIns).getByText('Airband')).toBeInTheDocument();
    expect(within(builtIns).queryAllByRole('button')).toEqual([]);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename Night NFM' }));
    const field = within(dialog).getByRole('textbox', { name: 'New name for Night NFM' });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'Night NFM (scanner)' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(rename).toHaveBeenCalledWith('p1', 'Night NFM (scanner)');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Rename Night NFM (scanner)' })).toHaveFocus());

    // Rename: a name another preset has gets the hint; an empty one is an alert.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename Marine VHF' }));
    const marine = within(dialog).getByRole('textbox', { name: 'New name for Marine VHF' });
    fireEvent.change(marine, { target: { value: 'night nfm (SCANNER)' } });
    expect(marine).toHaveAccessibleDescription('A preset with this name exists.');
    fireEvent.change(marine, { target: { value: 'Marine VHF' } });
    expect(marine).not.toHaveAccessibleDescription('A preset with this name exists.');
    fireEvent.change(marine, { target: { value: '  ' } });
    fireEvent.keyDown(marine, { key: 'Enter' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Give the preset a name.');
    expect(marine).toHaveAttribute('aria-invalid', 'true');
    fireEvent.keyDown(marine, { key: 'Escape' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Rename Marine VHF' })).toHaveFocus());

    // Escape ends a rename, not the dialog.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename Marine VHF' }));
    fireEvent.keyDown(within(dialog).getByRole('textbox', { name: 'New name for Marine VHF' }), { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Presets' })).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Rename Marine VHF' })).toHaveFocus());

    // Delete the first: focus on the next row's Delete.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Night NFM (scanner)' }));
    expect(control.toast.showToast).toHaveBeenCalledWith('Night NFM (scanner) deleted', 'info', 6000, null, { live: 'polite' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Delete Marine VHF' })).toHaveFocus());
    // Delete the last: focus on the list.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Marine VHF' }));
    await waitFor(() => expect(document.querySelector('[data-sdr-preset-list]')).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
    expect(within(dialog).getByText('Stored in this browser. 0 of 50 saved.')).toBeInTheDocument();
    expect(sdrService.presets).toEqual([]);
  });

  it('the card puts Preset in the mode row with its overline; the phone says "Preset · Custom"', () => {
    renderWithDevice(<ModeRowCard />, { wrapper: SdrProvider });
    expect(screen.getByText('Preset', { selector: 'span' })).toBeInTheDocument();
    expect(trigger()).toHaveTextContent('Custom');
    expect(screen.getByRole('group', { name: 'Squelch' })).toBeInTheDocument();
  });

  it('the phone trigger reads "Preset · Custom"', () => {
    renderMenu('split');
    expect(trigger()).toHaveAccessibleName('Preset · Custom');
  });
});

function ModeRowCard() {
  const { activeVfo } = useSdr();
  return <VfoModeRow vfo={activeVfo} />;
}
