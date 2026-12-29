/* Contract: activating an out-of-capture VFO asks, unless told never to. */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrTuning from './SdrTuning';

function fakeRadio() {
  return {
    tunedHz: 0,
    getSampleRate: () => 2400000,
    async setFrequency(hz) { this.tunedHz = hz; },
    async setDirectSamplingMethod() {},
    isBiasTeeEnabled: () => false,
    getDevice: () => null,
  };
}

describe('Recapture dialog', () => {
  const saved = {
    status: sdrService.status,
    radio: sdrService.radio,
    capture: sdrService.captureCenterHz,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    settings: { ...sdrService.settings },
  };
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    sdrService.status = saved.status;
    sdrService.radio = saved.radio;
    sdrService.captureCenterHz = saved.capture;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.settings = { ...saved.settings };
  });

  function running() {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = fakeRadio();
    sdrService.captureCenterHz = 145500000;
    sdrService.vfos = [
      { ...sdrService.vfos[0], id: 'A', freqHz: 145500000 },
      { ...sdrService.vfos[0], id: 'B', freqHz: 156800000 },
    ];
    sdrService.activeVfoId = 'A';
  }

  async function openDialog() {
    running();
    const { user } = renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    const tablist = screen.getByRole('tablist', { name: 'VFOs' });
    await user.click(within(tablist).getByRole('tab', { name: /VFO B/ }));
    await screen.findByRole('alertdialog', { name: 'Leave the other VFOs behind?' });
    return user;
  }

  it('names the target, the capture and who stays behind', async () => {
    await openDialog();
    const dialog = screen.getByRole('alertdialog', { name: 'Leave the other VFOs behind?' });
    expect(within(dialog).getByText(/VFO B → 156\.800 MHz is outside the 2\.4 MHz/)).toBeInTheDocument();
    expect(within(dialog).getByText(/VFO A \(145\.500 MHz\) can’t follow/)).toBeInTheDocument();
    expect(sdrService.activeVfoId).toBe('A');
  });

  it('recentres on confirm and remembers "always"', async () => {
    const user = await openDialog();
    await user.click(screen.getByRole('checkbox', { name: 'Always re-centre without asking' }));
    await user.click(screen.getByRole('button', { name: /Re-centre on 156\.800 MHz/ }));
    expect(sdrService.settings.autoRecentre).toBe(true);
    // The recenter awaits the hardware; drain it before the next test.
    await waitFor(() => expect(sdrService.activeVfoId).toBe('B'));
    // The capture follows B a quarter of the rate off DC.
    expect(sdrService.captureCenterHz).toBe(156800000 - 600000);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('stays put on cancel', async () => {
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: /Cancel/ }));
    expect(sdrService.activeVfoId).toBe('A');
    expect(sdrService.captureCenterHz).toBe(145500000);
    expect(sdrService.settings.autoRecentre).toBe(false);
  });

  it('skips the dialog once "always" is set', async () => {
    running();
    sdrService.settings.autoRecentre = true;
    const { user } = renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    const tablist = screen.getByRole('tablist', { name: 'VFOs' });
    await user.click(within(tablist).getByRole('tab', { name: /VFO B/ }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(sdrService.activeVfoId).toBe('B'));
  });

  // "Re-centre here" lives on the bar of a VFO outside the capture; a
  // re-centre that lands brings the VFO back inside, the next meter tick says
  // so, and the row with the button goes. Focus must not go with it.
  const OUTSIDE = { dbfs: -120, open: false, floor: -100, stereo: false, outside: true };
  const INSIDE = { dbfs: -80, open: false, floor: -96, stereo: false, outside: false };
  const freqField = () => screen.getByRole('spinbutton', { name: 'VFO B frequency' });

  it('a re-centre that lands moves focus from "Re-centre here" to the frequency field', async () => {
    running();
    // B alone, active and outside: nobody is left behind, so no dialog.
    sdrService.vfos = sdrService.vfos.filter(v => v.id === 'B');
    sdrService.activeVfoId = 'B';
    const { user } = renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrLevels', { B: OUTSIDE }));
    await user.click(screen.getByRole('button', { name: 'Re-centre here' }));
    await waitFor(() => expect(sdrService.captureCenterHz).toBe(156800000 - 600000)); // off DC
    act(() => eventBus.emit('sdrLevels', { B: INSIDE }));
    expect(screen.queryByRole('button', { name: 'Re-centre here' })).not.toBeInTheDocument();
    expect(freqField()).toHaveFocus();
  });

  it('through the dialog too: the dialog hands focus back to the button, and the landed re-centre moves it on', async () => {
    running();
    // B active and outside, A inside: A would be left behind, so it asks.
    sdrService.activeVfoId = 'B';
    const { user } = renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrLevels', { A: INSIDE, B: OUTSIDE }));
    await user.click(screen.getByRole('button', { name: 'Re-centre here' }));
    await user.click(await screen.findByRole('button', { name: /Re-centre on 156\.800 MHz/ }));
    await waitFor(() => expect(sdrService.captureCenterHz).toBe(156800000 - 600000)); // off DC
    expect(screen.getByRole('button', { name: 'Re-centre here' })).toHaveFocus();
    act(() => eventBus.emit('sdrLevels', { A: OUTSIDE, B: INSIDE }));
    expect(freqField()).toHaveFocus();
  });

  it('a refused re-centre leaves the button, and focus, where they were', async () => {
    running();
    sdrService.radio.setFrequency = async () => { throw new Error('PLL not locked'); };
    sdrService.vfos = sdrService.vfos.filter(v => v.id === 'B');
    sdrService.activeVfoId = 'B';
    const { user } = renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrLevels', { B: OUTSIDE }));
    const button = screen.getByRole('button', { name: 'Re-centre here' });
    await user.click(button);
    await waitFor(() => expect(sdrService.captureCenterHz).toBe(145500000));
    act(() => eventBus.emit('sdrLevels', { B: OUTSIDE }));
    expect(button).toHaveFocus();
  });
});
