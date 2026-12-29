/* Contract: the Bias-T switch confirms once per stick, then flips directly. */
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SourceBody from './SourceBody';

describe('Bias-T confirmation flow', () => {
  const savedSettings = { ...sdrService.settings };
  const savedProfiles = JSON.parse(JSON.stringify(sdrService.profiles));
  const savedKey = sdrService.profileKey;
  const savedRadio = sdrService.radio;
  afterEach(() => {
    sdrService.settings = { ...savedSettings };
    sdrService.profiles = JSON.parse(JSON.stringify(savedProfiles));
    sdrService.profileKey = savedKey;
    sdrService.radio = savedRadio;
    vi.restoreAllMocks();
  });

  function renderBody() {
    return renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
  }

  it('asks before the first enable and remembers the opt-out', async () => {
    sdrService.profileKey = '0:0:';
    const biasT = vi.spyOn(sdrService, 'setBiasT');
    const { user } = renderBody();
    await user.click(screen.getByRole('switch', { name: 'Bias-T' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Turn on bias-T?' });
    expect(dialog).toBeInTheDocument();
    expect(biasT).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox', { name: 'Don’t ask again for this stick' }));
    await user.click(screen.getByRole('button', { name: 'Turn on bias-T' }));
    expect(biasT).toHaveBeenCalledWith(true);
    expect(sdrService.settings.biasTConfirmed).toBe(true);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('flips directly once the stick is confirmed, and off without asking', async () => {
    sdrService.settings.biasTConfirmed = true;
    const tee = {
      on: false,
      async enableBiasTee(value) { this.on = value; },
      isBiasTeeEnabled() { return this.on; },
    };
    sdrService.radio = tee;
    const { user } = renderBody();
    const flip = () => screen.getByRole('switch', { name: 'Bias-T' });
    expect(flip()).toHaveAttribute('aria-checked', 'false');
    await user.click(flip());
    expect(tee.on).toBe(true);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(flip()).toHaveAttribute('aria-checked', 'true');
    await user.click(flip());
    expect(tee.on).toBe(false);
  });

  it('cancel leaves bias-T off and asks again next time', async () => {
    const biasT = vi.spyOn(sdrService, 'setBiasT');
    const { user } = renderBody();
    await user.click(screen.getByRole('switch', { name: 'Bias-T' }));
    await screen.findByRole('alertdialog', { name: 'Turn on bias-T?' });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(biasT).not.toHaveBeenCalled();
    expect(sdrService.settings.biasTConfirmed).toBe(false);
    await user.click(screen.getByRole('switch', { name: 'Bias-T' }));
    expect(await screen.findByRole('alertdialog', { name: 'Turn on bias-T?' })).toBeInTheDocument();
  });
});
