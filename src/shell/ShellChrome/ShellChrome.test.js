import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DeviceSession from '@/features/controller/DeviceSession/DeviceSession';
import { usePathname } from '@/i18n/navigation';
import { renderWithIntl } from '../../../tests/utils/render';
import { BARE_ROUTES, isBareRoute } from '../bareRoute';
import ShellChrome from './ShellChrome';

describe('bare routes', () => {
  it('are the remote bridge’s guest page and nothing else', () => {
    expect(BARE_ROUTES).toEqual(['/remote']);
    expect(isBareRoute('/remote')).toBe(true);
    for (const path of ['/', '/guides', '/firmware', '/remote/x', '/remotes']) expect(isBareRoute(path)).toBe(false);
  });

  it('get no site chrome; every other page keeps it', () => {
    vi.mocked(usePathname).mockReturnValue('/remote');
    const { rerender } = renderWithIntl(<ShellChrome><p>chrome</p></ShellChrome>);
    expect(screen.queryByText('chrome')).toBe(null);
    vi.mocked(usePathname).mockReturnValue('/guides');
    rerender(<ShellChrome><p>chrome</p></ShellChrome>);
    expect(screen.getByText('chrome')).toBeInTheDocument();
  });

  it('get no radio session and no dock', () => {
    vi.mocked(usePathname).mockReturnValue('/remote');
    const { container } = renderWithIntl(<DeviceSession><p>page</p></DeviceSession>);
    expect(screen.getByText('page')).toBeInTheDocument();
    expect(container.querySelector('[data-shell]')).toBe(null);
  });
});
