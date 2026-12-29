/* Contract: the VFO's bandwidth is a number in kHz, not a
 * select. The spinbutton shows the stored width in the page's locale; ↑/↓
 * and − / + move to the mode's next wider / narrower preset (the old
 * select's options stay one press away), Home/End its narrowest / widest;
 * a typed width (kHz by default, Hz or MHz with the unit, either decimal
 * sign) commits on Enter or on leaving; an entry that is not a width or lies
 * outside 0.05–500 kHz keeps the value, marks the field invalid and says why
 * (3.3.1, 3.3.3); Escape puts the value back. */
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { bandwidthForMode } from '@/sdr/tuning';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider, useSdr } from '../SdrProvider/SdrProvider';
import BandwidthField, { BANDWIDTH_MAX_HZ, BANDWIDTH_MIN_HZ, parseBandwidthEntry, steppedBandwidth } from './BandwidthField';

function ActiveField(props) {
  const { activeVfo } = useSdr();
  return <BandwidthField vfo={activeVfo} {...props} />;
}
const renderField = props => renderWithDevice(<ActiveField {...props} />, { wrapper: SdrProvider });
const spin = () => screen.getByRole('spinbutton', { name: 'Bandwidth (BW)' });
const vfoA = () => sdrService.vfos.find(v => v.id === 'A');

describe('parseBandwidthEntry and steppedBandwidth', () => {
  it('reads kHz by default, Hz and MHz with their unit, either decimal sign', () => {
    expect(parseBandwidthEntry('12.5')).toBe(12_500);
    expect(parseBandwidthEntry('12,5')).toBe(12_500);
    expect(parseBandwidthEntry(' 9 kHz ')).toBe(9_000);
    expect(parseBandwidthEntry('9k')).toBe(9_000);
    expect(parseBandwidthEntry('500 Hz')).toBe(500);
    expect(parseBandwidthEntry('0.2 MHz')).toBe(200_000);
    expect(parseBandwidthEntry('.5')).toBe(500);
    for (const bad of ['', 'abc', '-5', '12.5.1', '5 dB', null]) expect(parseBandwidthEntry(bad)).toBeNull();
  });

  it('steps between the mode presets from any width, and stops past the ends', () => {
    const presets = bandwidthForMode('nfm').optionsHz;
    expect(steppedBandwidth('nfm', presets[0], 1)).toBe(presets[1]);
    expect(steppedBandwidth('nfm', presets[1], -1)).toBe(presets[0]);
    expect(steppedBandwidth('nfm', presets.at(-1), 1)).toBeNull();
    expect(steppedBandwidth('nfm', presets[0], -1)).toBeNull();
    // From a typed width between two presets: the neighbours.
    const between = Math.round((presets[1] + presets[2]) / 2);
    expect(steppedBandwidth('nfm', between, 1)).toBe(presets[2]);
    expect(steppedBandwidth('nfm', between, -1)).toBe(presets[1]);
  });
});

describe('the bandwidth field', () => {
  const saved = { vfos: JSON.parse(JSON.stringify(sdrService.vfos)), active: sdrService.activeVfoId };
  beforeEach(() => {
    sdrService.activeVfoId = 'A';
    sdrService.setVfoMode('A', 'nfm', 12_500);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
  });

  it('is a spinbutton (no select) showing the stored width in kHz', () => {
    renderField();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(spin()).toHaveValue('12.5 kHz');
    expect(spin()).toHaveAttribute('aria-valuenow', '12500');
    expect(spin()).toHaveAttribute('aria-valuetext', '12.5 kHz');
    expect(spin()).toHaveAttribute('aria-valuemin', String(BANDWIDTH_MIN_HZ));
    expect(spin()).toHaveAttribute('aria-valuemax', String(BANDWIDTH_MAX_HZ));
  });

  it('↑/↓ and + / − walk the presets; Home and End are the narrowest and widest; the ends are aria-disabled', () => {
    const presets = bandwidthForMode('nfm').optionsHz;
    renderField();
    fireEvent.keyDown(spin(), { key: 'ArrowUp' });
    expect(vfoA().bandwidth).toBe(steppedBandwidth('nfm', 12_500, 1));
    fireEvent.keyDown(spin(), { key: 'ArrowDown' });
    expect(vfoA().bandwidth).toBe(12_500);
    fireEvent.keyDown(spin(), { key: 'Home' });
    expect(vfoA().bandwidth).toBe(presets[0]);
    expect(screen.getByRole('button', { name: 'Narrower bandwidth', hidden: true })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Wider bandwidth', hidden: true }));
    expect(vfoA().bandwidth).toBe(presets[1]);
    fireEvent.keyDown(spin(), { key: 'End' });
    expect(vfoA().bandwidth).toBe(presets.at(-1));
    expect(screen.getByRole('button', { name: 'Wider bandwidth', hidden: true })).toHaveAttribute('aria-disabled', 'true');
  });

  it('a typed width commits on Enter and on leaving the field', async () => {
    const { user } = renderField();
    await user.click(spin());
    await user.keyboard('9{Enter}');
    expect(vfoA().bandwidth).toBe(9_000);
    await user.keyboard('{Control>}a{/Control}15,5');
    act(() => spin().blur());
    expect(vfoA().bandwidth).toBe(15_500);
  });

  it('an invalid entry keeps the value, is aria-invalid and says why; Escape puts the value back', async () => {
    const set = vi.spyOn(sdrService, 'setVfoBandwidth');
    const { user } = renderField();
    await user.click(spin());
    await user.keyboard('900{Enter}');
    expect(set).not.toHaveBeenCalled();
    expect(spin()).toHaveAttribute('aria-invalid', 'true');
    expect(spin()).toHaveAccessibleDescription('Type a width from 0.05 to 500 kHz.');
    await user.keyboard('{Escape}');
    expect(spin()).not.toHaveAttribute('aria-invalid');
    expect(spin()).toHaveValue('12.5 kHz');
    expect(vfoA().bandwidth).toBe(12_500);
  });

  it('a mode change from elsewhere shows the new width at once', () => {
    renderField();
    act(() => { sdrService.setVfoMode('A', 'am'); });
    expect(spin()).toHaveAttribute('aria-valuenow', String(bandwidthForMode('am').defaultHz));
  });
});
