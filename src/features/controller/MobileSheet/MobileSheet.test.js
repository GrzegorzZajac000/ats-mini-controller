import { act, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithIntl } from '../../../../tests/utils/render';
import { closeView, openView, readView, viewFromHash } from '../viewStore';
import MobileSheet, { useInMobileSheet } from './MobileSheet';

let mounts = 0;
function Probe() {
  const inSheet = useInMobileSheet();
  useEffect(() => { mounts += 1; }, []);
  return <input aria-label="Frequency" data-in-sheet={String(inSheet)} />;
}
const frame = () => act(() => new Promise(requestAnimationFrame));
// A sheet the app opened closes through Back, which jsdom lands two tasks
// later: wait for it, so a late popstate never lands in the next test.
const popped = () => act(() => new Promise(resolve => window.addEventListener('popstate', () => resolve(), { once: true })));
const page = (connected = true) => (
  <>
    <button type="button">Opener</button>
    <MobileSheet views={['tune']} title="Tune" connected={connected}><Probe /></MobileSheet>
    <p>Outside</p>
  </>
);

afterEach(() => { mounts = 0; window.history.replaceState(null, '', '/en'); });

describe('MobileSheet', () => {
  it('phone: hidden until its view opens, then a named modal dialog; the page behind is inert', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderWithIntl(page());
    expect(screen.queryByRole('dialog')).toBeNull();
    screen.getByRole('button', { name: 'Opener' }).focus();
    act(() => openView('tune'));
    const dialog = screen.getByRole('dialog', { name: 'Tune' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('Outside').closest('[inert]')).not.toBeNull();
    await frame();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Frequency' })).toHaveAttribute('data-in-sheet', 'true');
  });

  it('phone: Escape closes it and focus goes back to the opener', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { user } = renderWithIntl(page());
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    act(() => openView('tune'));
    await frame();
    const back = popped();
    await user.keyboard('{Escape}');
    await back;
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  const sheetWith = children => (
    <MobileSheet views={['tune']} title="Tune" connected>{children}</MobileSheet>
  );
  const settle = () => act(() => new Promise(r => setTimeout(r, 20)));

  it('phone: Escape in a field that keeps its keys to itself still closes the sheet', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { user } = renderWithIntl(sheetWith(<input aria-label="Frequency" onKeyDown={e => e.stopPropagation()} />));
    act(() => openView('tune'));
    await user.click(screen.getByRole('textbox', { name: 'Frequency' }));
    const back = popped();
    await user.keyboard('{Escape}');
    await back;
    expect(screen.queryByRole('dialog', { name: 'Tune' })).toBeNull();
  });

  it('phone: Escape inside a dialog within the sheet is that dialog\'s, not the sheet\'s', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { user } = renderWithIntl(sheetWith(<dialog open aria-label="Delete slot 01?"><button type="button">Cancel</button></dialog>));
    act(() => openView('tune'));
    // The sheet takes focus on the frame after it opens; the user moves on from there.
    await frame();
    screen.getByRole('button', { name: 'Cancel', hidden: true }).focus();
    await user.keyboard('{Escape}');
    await settle();
    expect(window.location.hash).toBe('#tune');
  });

  it('phone: an Escape that an open menu takes leaves the sheet open', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    function OpenMenu() {
      useEffect(() => {
        const onKeyDown = e => { if (e.key === 'Escape') e.preventDefault(); };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, []);
      return <button type="button" aria-expanded="true">Recent</button>;
    }
    const { user } = renderWithIntl(sheetWith(<OpenMenu />));
    act(() => openView('tune'));
    screen.getByRole('button', { name: 'Recent' }).focus();
    await user.keyboard('{Escape}');
    await settle();
    expect(window.location.hash).toBe('#tune');
  });

  it('phone: the close button closes it', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { user } = renderWithIntl(page());
    act(() => openView('tune'));
    const back = popped();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await back;
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('never opens without a radio', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderWithIntl(page(false));
    act(() => openView('tune'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('tablet and desktop: its children inline, no dialog, whatever the hash', () => {
    renderWithIntl(page());
    act(() => openView('tune'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Frequency' })).toHaveAttribute('data-in-sheet', 'false');
  });

  it('nothing inside remounts across open, close and the breakpoint', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderWithIntl(page());
    act(() => openView('tune'));
    act(() => setMedia({ [MOBILE_QUERY]: false }));
    act(() => setMedia({ [MOBILE_QUERY]: true }));
    expect(mounts).toBe(1);
  });
});

// The RTL-SDR's phone sheets: Bookmarks, Scanner and Receiver settings
// join the ATS names in the same store, with the same one-entry history rule.
describe('the SDR sheets', () => {

  it('openView("bookmarks") sets #bookmarks with one history entry, and closeView goes back', async () => {
    // A Back in an earlier test leaves a forward entry, which the push below
    // would replace: start from a fresh entry, so the count means something.
    window.history.pushState(null, '', '/en');
    const before = window.history.length;
    act(() => openView('bookmarks'));
    expect(window.location.hash).toBe('#bookmarks');
    expect(readView()).toBe('bookmarks');
    expect(window.history.length).toBe(before + 1);
    const back = popped();
    act(() => closeView());
    await back;
    expect(window.location.hash).toBe('');
    expect(readView()).toBe('radio');
  });

  it('switching from Bookmarks to Scanner or Settings replaces the entry', () => {
    act(() => openView('bookmarks'));
    const length = window.history.length;
    act(() => openView('scanner'));
    expect(readView()).toBe('scanner');
    act(() => openView('settings'));
    expect(readView()).toBe('settings');
    expect(window.history.length).toBe(length);
  });

  it('an unknown hash is still the Radio view', () => {
    expect(viewFromHash('#bookmarks')).toBe('bookmarks');
    expect(viewFromHash('#scanner')).toBe('scanner');
    expect(viewFromHash('#settings')).toBe('settings');
    expect(viewFromHash('#receiver')).toBe('radio');
    expect(viewFromHash('#Bookmarks')).toBe('radio');
  });

  it.each([['bookmarks', 'Bookmarks'], ['scanner', 'Scanner'], ['settings', 'Receiver settings']])(
    'phone: a sheet for #%s opens as a named dialog and its close button closes it',
    async (view, title) => {
      setMedia({ [MOBILE_QUERY]: true });
      const { user } = renderWithIntl(
        <MobileSheet views={[view]} title={title} connected><Probe /></MobileSheet>,
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      act(() => openView(view));
      expect(screen.getByRole('dialog', { name: title })).toHaveAttribute('aria-modal', 'true');
      const back = popped();
      await user.click(screen.getByRole('button', { name: 'Close' }));
      await back;
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(window.location.hash).toBe('');
    },
  );
});
