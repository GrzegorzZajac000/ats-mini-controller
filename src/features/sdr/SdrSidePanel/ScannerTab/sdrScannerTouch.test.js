/* Contract: the Scanner tab's segmented choices (Scan / Activity, what to
 * scan) take the primitive's touch size on a coarse pointer (48 px;
 * the `sm` size keeps 26 px segments on touch too). A fine pointer keeps
 * the compact `sm` look of the 340 px rail. */
import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderWithDevice } from '../../../../../tests/utils/contexts';
import { setMedia } from '../../../../../tests/setup/browserStubs';
import { SdrProvider } from '../../SdrProvider/SdrProvider';
import SdrSidePanel from '../SdrSidePanel';
import { resetScannerView } from './ScannerTab';

const COARSE = '(pointer: coarse)';
const groups = () => [
  screen.getByRole('radiogroup', { name: 'Scanner view' }),
  screen.getByRole('radiogroup', { name: 'Scan' }),
];
const render = () => renderWithDevice(<SdrSidePanel tab="scanner" onTabChange={() => {}} onCollapse={() => {}} />, { wrapper: SdrProvider });

describe('the Scanner tab\'s segmented choices', () => {
  beforeEach(() => resetScannerView());
  afterEach(() => resetScannerView());

  it('take the touch size on a coarse pointer', () => {
    setMedia({ [COARSE]: true });
    render();
    for (const group of groups()) {
      expect(group.className).toMatch(/_md_/);
      expect(group.className).not.toMatch(/_sm_/);
    }
  });

  it('stay compact with a mouse', () => {
    render();
    for (const group of groups()) expect(group.className).toMatch(/_sm_/);
  });
});
