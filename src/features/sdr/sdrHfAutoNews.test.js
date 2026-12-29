/* Contract: a tune through 30 MHz that switched the HF
 * path or the VFO's mode (SdrService#hfAutoCrossing, `sdrHfAutoSwitched`)
 * is said once, politely, wherever the stick plays (useSdrNews), naming the
 * new mode when one changed. */
import { act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import { renderWithDevice } from '../../../tests/utils/contexts';
import useSdrNews from './useSdrNews';

function News() {
  useSdrNews();
  return null;
}

describe('the 30 MHz auto-switch news', () => {
  it('one polite toast per crossing, with the mode it switched to', () => {
    const { control } = renderWithDevice(<News />);
    act(() => eventBus.emit('sdrHfAutoSwitched', { band: 'hf', vfoId: 'A', mode: 'am' }));
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).toHaveBeenLastCalledWith('Below 30 MHz: HF reception on, AM.', 'info', undefined, null, { live: 'polite' });
    act(() => eventBus.emit('sdrHfAutoSwitched', { band: 'vhf', vfoId: 'A', mode: 'wfm' }));
    expect(control.toast.showToast).toHaveBeenLastCalledWith('Above 30 MHz again: VHF settings back, WFM.', 'info', undefined, null, { live: 'polite' });
    act(() => eventBus.emit('sdrHfAutoSwitched', { band: 'vhf', vfoId: 'A', mode: null }));
    expect(control.toast.showToast).toHaveBeenLastCalledWith('Above 30 MHz again: VHF settings back.', 'info', undefined, null, { live: 'polite' });
    expect(control.toast.showToast).toHaveBeenCalledTimes(3);
  });
});
