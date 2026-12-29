/* Contract: calibration measures the live peak near the reference and
 * applies the physics-correct sign (peak above ⇒ negative ppm). */
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import CalibrateDialog from './CalibrateDialog';
import SourceBody from './SourceBody';

const FFT = 8192;
const RATE = 2400000;
const CENTER = 169650000;

function emitPeakAt(peakHz) {
  const db = new Float32Array(FFT).fill(-110);
  const cBin = ((peakHz - CENTER) * FFT) / RATE + FFT / 2;
  for (let b = Math.floor(cBin) - 12; b <= Math.ceil(cBin) + 12; b++) {
    db[b] = -110 + 60 * Math.exp(-(((b - cBin) / 3) ** 2));
  }
  act(() => {
    eventBus.emit('sdrSpectrum', { db, sampleRate: RATE, centerHz: CENTER, fftSize: FFT });
  });
}

describe('Calibrate dialog', () => {
  const savedSettings = { ...sdrService.settings };
  afterEach(() => {
    sdrService.settings = { ...savedSettings };
  });

  async function openDialog() {
    const { user } = renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    await user.click(screen.getByRole('button', { name: 'Calibrate' }));
    await screen.findByRole('dialog', { name: 'Calibrate frequency correction' });
    return user;
  }

  it('waits for the first frame, then measures and applies −0.8 ppm', async () => {
    const user = await openDialog();
    const measure = () => screen.getByRole('button', { name: 'Measure' });
    expect(measure()).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for the first spectrum frame…');

    emitPeakAt(CENTER + 140);
    await screen.findByRole('button', { name: 'Measure' });
    expect(measure()).toBeEnabled();
    await user.click(measure());
    // +140 Hz above the reference ⇒ the crystal runs slow ⇒ negative ppm.
    expect(screen.getByRole('button', { name: 'Apply −0.8 ppm' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Apply −0.8 ppm' }));
    expect(sdrService.settings.ppm).toBe(-0.8);
  });

  it('reports a reference outside the capture instead of measuring', async () => {
    const user = await openDialog();
    act(() => {
      eventBus.emit('sdrSpectrum', {
        db: new Float32Array(FFT).fill(-110),
        sampleRate: RATE,
        centerHz: 101100000,
        fftSize: FFT,
      });
    });
    await user.click(await screen.findByRole('button', { name: 'Measure' }));
    expect(screen.getByRole('status')).toHaveTextContent('outside the capture');
    expect(screen.getByRole('button', { name: 'Apply correction' })).toBeDisabled();
  });

  // The paging / DAB / GSM reference list arrives with a
  // calibration engine (not scheduled yet); until then the dialog offers the
  // known carrier only, with no choice that cannot be made.
  it('offers the known carrier only: no reference list, no pending line', () => {
    renderWithDevice(<CalibrateDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    const dialog = screen.getByRole('dialog', { name: 'Calibrate frequency correction' });
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByText('Paging / DAB / GSM list')).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('Arrives later in this delivery');
    expect(screen.getByText('1. Pick a signal whose frequency you trust')).toBeInTheDocument();
  });
});
