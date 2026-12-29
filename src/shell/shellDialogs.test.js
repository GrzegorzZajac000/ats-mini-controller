import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { getShortcutsEnabled, setShortcutsEnabled } from '@/functions/shortcutsEnabled';
import { startDemo } from '@/demo/startDemo';
import { WELCOME_DISMISSED_KEY } from '@/hooks/overlays/overlayKeys';
import { usePathname } from '@/i18n/navigation';
import { renderWithIntl } from '../../tests/utils/render';
import { resetDeviceIdentity } from './deviceIdentityStore';
import ShellDialogs from './ShellDialogs/ShellDialogs';

// The dialogs stay mounted while closed; find each by its heading (a closed
// <dialog> hides the text its accessible name comes from).
const dialogTitled = name => screen.getByRole('heading', { name, hidden: true }).closest('dialog');

vi.mock('@/demo/startDemo', () => ({ startDemo: vi.fn() }));

beforeEach(() => { vi.mocked(startDemo).mockClear(); resetDeviceIdentity(); });
afterEach(() => { delete navigator.serial; });
beforeEach(() => vi.mocked(usePathname).mockReturnValue('/'));
afterEach(() => setShortcutsEnabled(true));

describe('Welcome', () => {
  const TITLE = 'Welcome to ATS Mini Controller';

  it('opens by itself on a first visit with the way to connect and the way to the installer', () => {
    Object.defineProperty(navigator, 'serial', { value: {}, configurable: true });
    renderWithIntl(<ShellDialogs />);
    const dialog = dialogTitled(TITLE);
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).getByRole('button', { name: /Get started/ })).toHaveFocus();
    expect(within(dialog).getByText(/USB Port/)).toHaveTextContent('Ad hoc');
    expect(within(dialog).getByText(/Settings.*Bluetooth/)).toHaveTextContent('Ad hoc');
    expect(within(dialog).getByRole('link', { name: /Install firmware.*opens in a new tab/ })).toHaveAttribute('href', expect.stringMatching(/\/firmware$/));
    expect(within(dialog).getByRole('link', { name: /Guides.*opens in a new tab/ })).toHaveAttribute('href', expect.stringMatching(/\/guides$/));
  });

  describe('“Try it without a radio”', () => {
    const demo = dialog => within(dialog).queryByRole('button', { name: 'Try it without a radio' });

    it('is the main button, with focus, where the browser cannot connect to a radio', () => {
      renderWithIntl(<ShellDialogs />);
      expect(demo(dialogTitled(TITLE))).toHaveFocus();
    });

    it('starts the demo, and counts as closing Welcome', async () => {
      const { user } = renderWithIntl(<ShellDialogs />);
      const dialog = dialogTitled(TITLE);
      await user.click(demo(dialog));
      expect(startDemo).toHaveBeenCalledOnce();
      expect(dialog).not.toHaveAttribute('open');
      expect(localStorage.getItem(WELCOME_DISMISSED_KEY)).toBe('true');
    });

    it('is not offered over a connected radio', () => {
      renderWithIntl(<ShellDialogs />);
      act(() => eventBus.emit('connectionChange', true));
      expect(demo(dialogTitled(TITLE))).toBeNull();
      act(() => eventBus.emit('connectionChange', false));
      expect(demo(dialogTitled(TITLE))).not.toBeNull();
    });

    it('a link to /#demo leaves Welcome shut: the button it points at is under it', () => {
      window.history.replaceState(null, '', '#demo');
      renderWithIntl(<ShellDialogs />);
      expect(dialogTitled(TITLE)).not.toHaveAttribute('open');
      window.history.replaceState(null, '', window.location.pathname);
    });
  });

  it.each([
    ['Get started', async (user, dialog) => user.click(within(dialog).getByRole('button', { name: /Get started/ }))],
    ['the close button', async (user, dialog) => user.click(within(dialog).getByRole('button', { name: 'Close' }))],
  ])('closed with %s, it does not come back on the next visit', async (_, close) => {
    const { user, unmount } = renderWithIntl(<ShellDialogs />);
    const dialog = dialogTitled(TITLE);
    expect(localStorage.getItem(WELCOME_DISMISSED_KEY)).toBeNull();
    await close(user, dialog);
    expect(dialog).not.toHaveAttribute('open');
    expect(localStorage.getItem(WELCOME_DISMISSED_KEY)).toBe('true');
    unmount();
    renderWithIntl(<ShellDialogs />);
    expect(dialogTitled(TITLE)).not.toHaveAttribute('open');
  });

  it('stays shut on other pages, and the Help menu opens it anywhere', () => {
    vi.mocked(usePathname).mockReturnValue('/guides');
    renderWithIntl(<ShellDialogs />);
    const dialog = dialogTitled('Welcome to ATS Mini Controller');
    expect(dialog).not.toHaveAttribute('open');
    act(() => eventBus.emit('welcome:open'));
    expect(dialog).toHaveAttribute('open');
  });
});

describe('Keyboard shortcuts', () => {
  beforeEach(() => localStorage.setItem(WELCOME_DISMISSED_KEY, 'true'));

  it('lists the keys from the shortcut map, D and the search chord, and switches single keys off', async () => {
    const { user } = renderWithIntl(<ShellDialogs />);
    act(() => eventBus.emit('shortcuts:open'));
    const dialog = dialogTitled('Keyboard shortcuts');
    expect(dialog).toHaveAttribute('open');
    const terms = within(dialog).getAllByRole('term').map(el => el.textContent);
    expect(terms[0]).toBe('←→');
    expect(terms).toContain('BN');
    expect(terms).toContain('D');
    expect(terms.at(-1)).toMatch(/^(⌘K|Ctrl\+K)$/);
    expect(within(dialog).getByText('Next / previous band').tagName).toBe('DD');
    const toggle = within(dialog).getByRole('switch', { name: 'Enable keyboard shortcuts' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(getShortcutsEnabled()).toBe(false);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
  });
});
