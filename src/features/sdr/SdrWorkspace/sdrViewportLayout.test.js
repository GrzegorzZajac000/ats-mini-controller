/* Contract: on a desktop
 * the workspace is a scrolling page. The grid carries its desktop class
 * (rails stretched to the row, sticky), the centre column says it fills
 * (`data-sdr-fill`: VFO bar, the spectrum card filling the first screen,
 * the Output section below), the rail's and the side panel's cells keep
 * their class. The Output section is open for good there:
 * the tablist in its row, no chevron. The phone's collapsed bar is one row:
 * its chevron sits in the tab row's last cell, after the tabs, never on a
 * line of its own. Tablets and phones keep the page flow. The real geometry
 * is e2e/specs/sdr/layout.spec.mjs. */
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOBILE_QUERY, TABLET_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import CC from '../SdrCenterColumn/SdrCenterColumn.module.scss';
import WS from './SdrWorkspace.module.scss';
import SdrWorkspace from './SdrWorkspace';

const saved = { status: sdrService.status, error: sdrService.error };
afterEach(() => Object.assign(sdrService, saved));

async function renderRunning() {
  Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
  const view = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
  await screen.findByTestId('sdr-workspace');
  return view;
}

const outputRow = () => screen.getByTestId('sdr-output-bar').querySelector(`.${CC.tabRow}`);

describe('desktop: the workspace fits the window', () => {
  it('the grid has the viewport-height class and the centre column fills it', async () => {
    await renderRunning();
    expect(screen.getByTestId('sdr-workspace')).toHaveClass(WS.fitViewport);
    expect(screen.getByTestId('sdr-center-column')).toHaveAttribute('data-sdr-fill');
    expect(screen.getByTestId('sdr-spectrum-section')).toHaveClass(CC.fill);
  });

  it('the rail and the side panel sit in single-scroll cells', async () => {
    await renderRunning();
    expect(screen.getByTestId('sdr-settings-rail').closest(`.${WS.start}`)).toHaveClass(WS.oneScroll);
    expect(screen.getByTestId('sdr-side-panel').closest(`.${WS.end}`)).toHaveClass(WS.oneScroll);
  });

  it('phone, collapsed, the Output bar is one row: label, tabs, then the chevron in the last cell', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    await renderRunning();
    const row = outputRow();
    expect(row).not.toBeNull();
    const last = row.lastElementChild;
    expect(last).toHaveClass(CC.rowEnd);
    const show = within(screen.getByTestId('sdr-output-bar')).getByRole('button', { name: 'Show output panel' });
    expect(last.contains(show)).toBe(true);
    expect(last.lastElementChild).toBe(show);
    // The tabs come first, in reading order (WCAG 1.3.2), inside the same row.
    const signals = within(row).getByRole('button', { name: /^Signals in view/ });
    expect(signals.compareDocumentPosition(show) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.contains(signals)).toBe(true);
  });

  it('open for good: the tablist in the row, no chevron', async () => {
    setMedia({ [MOBILE_QUERY]: false });
    await renderRunning();
    const row = outputRow();
    expect(within(row).getByRole('tablist', { name: 'Output' })).toBeInTheDocument();
    expect(row.lastElementChild).toHaveClass(CC.rowEnd);
    expect(within(row).queryByRole('button', { name: 'Hide output panel' })).toBeNull();
    expect(screen.getByTestId('sdr-output-bar')).toHaveClass(CC.open);
    expect(screen.getByTestId('sdr-output-bar')).toHaveClass(CC.always);
  });
});

describe.each([
  ['tablet', { [TABLET_QUERY]: true }],
  ['phone', { [MOBILE_QUERY]: true }],
])('%s: the page flow stays', (_, media) => {
  it('no viewport-height grid, no fill', async () => {
    setMedia(media);
    await renderRunning();
    expect(screen.getByTestId('sdr-workspace')).not.toHaveClass(WS.fitViewport);
    expect(screen.getByTestId('sdr-center-column')).not.toHaveAttribute('data-sdr-fill');
    expect(screen.getByTestId('sdr-spectrum-section')).not.toHaveClass(CC.fill);
  });
});
