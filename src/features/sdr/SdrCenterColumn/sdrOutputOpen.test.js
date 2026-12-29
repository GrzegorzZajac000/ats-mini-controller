import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import eventBus from '@/class/EventBus';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrCenterColumn from './SdrCenterColumn';

// On a phone, where the bar starts collapsed (from tablet up
// it is open for good; there the event only selects and focuses the tab).
describe('the Output bar opened from outside (sdrOpenOutput)', () => {
  beforeEach(() => setMedia({ [MOBILE_QUERY]: true }));
  afterEach(() => resetMedia());

  it('desktop: selects and focuses the tab of the open section', () => {
    setMedia({ [MOBILE_QUERY]: false });
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenOutput', { tab: 'recordings' }));
    const tab = screen.getByRole('tab', { name: /Recordings/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab).toHaveFocus();
  });

  it('expands on the Recordings tab and focuses it', () => {
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    expect(screen.queryByRole('tab', { name: /Recordings/ })).not.toBeInTheDocument();
    act(() => eventBus.emit('sdrOpenOutput', { tab: 'recordings' }));
    const tab = screen.getByRole('tab', { name: /Recordings/ });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(tab).toHaveFocus();
  });

  it('asking again for the tab that is already open focuses it again', () => {
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenOutput', { tab: 'recordings' }));
    const tab = screen.getByRole('tab', { name: /Recordings/ });
    act(() => tab.blur());
    expect(tab).not.toHaveFocus();
    act(() => eventBus.emit('sdrOpenOutput', { tab: 'recordings' }));
    expect(tab).toHaveFocus();
  });

  it('ignores a tab it does not have', () => {
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenOutput', { tab: 'nope' }));
    expect(screen.queryByRole('tab', { name: /Recordings/ })).not.toBeInTheDocument();
  });
});
