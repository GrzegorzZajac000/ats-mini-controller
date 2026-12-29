/* Contract of useNonModalOverlay (src/features/sdr/useNonModalOverlay.js),
 * the dismissal rules of the tablet settings overlay and side drawer
 * (the radio dock's tablet panel, SideDock, follows the same): non-modal
 * (nothing inert, no focus trap), so it closes whenever it would be left
 * covering what the user moved on to (WCAG 2.4.11), and focus never lands
 * on <body>. A small fixture: an opener, a panel with two buttons, an
 * outside button. */
import { act, screen, waitFor } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import useNonModalOverlay from '@/features/sdr/useNonModalOverlay';
import { renderWithIntl } from '../utils/render';

const frame = () => act(() => new Promise(requestAnimationFrame));

function Fixture({ onClose, initiallyOpen = true, exempt, nested = null, strip = false }) {
  const [open, setOpen] = useState(initiallyOpen);
  const panelRef = useRef(null);
  const openerRef = useRef(null);
  const { onKeyDown, onBlur } = useNonModalOverlay({
    open,
    panelRef,
    openerRef,
    exempt,
    onClose: () => {
      onClose?.();
      setOpen(false);
    },
  });
  return (
    <>
      <button type="button" ref={openerRef} onClick={() => setOpen(true)}>Opener</button>
      <div ref={panelRef} data-testid="panel" hidden={!open} onKeyDown={onKeyDown} onBlur={onBlur}>
        <button type="button">First</button>
        <button type="button">Second</button>
        {nested}
      </div>
      <button type="button">Outside</button>
      <button type="button" data-exempt="">Exempt</button>
      {/* A strip of exempt buttons with room between them (the tablet strip's gaps). */}
      {strip && (
        <div data-exempt="" data-testid="strip">
          <button type="button">Strip button</button>
        </div>
      )}
    </>
  );
}

describe('useNonModalOverlay', () => {
  afterEach(() => vi.restoreAllMocks());

  it('Escape inside closes it and puts focus back on the opener', async () => {
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Fixture onClose={onClose} />);
    act(() => screen.getByRole('button', { name: 'First' }).focus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId('panel')).not.toBeVisible());
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a press on another control closes it and leaves focus there', async () => {
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Fixture onClose={onClose} />);
    act(() => screen.getByRole('button', { name: 'First' }).focus());
    const outside = screen.getByRole('button', { name: 'Outside' });
    await user.click(outside);
    expect(screen.getByTestId('panel')).not.toBeVisible();
    await frame();
    expect(outside).toHaveFocus();
    // The press closed it and the focus move that followed did not close it again.
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a press on blank space closes it and focus goes to the opener, never <body>', async () => {
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Fixture onClose={onClose} />);
    act(() => screen.getByRole('button', { name: 'Second' }).focus());
    await user.pointer({ keys: '[MouseLeft]', target: document.body });
    expect(screen.getByTestId('panel')).not.toBeVisible();
    await frame();
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Tab out of the panel closes it and leaves focus where it went; Tab inside does not', async () => {
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Fixture onClose={onClose} />);
    act(() => screen.getByRole('button', { name: 'First' }).focus());
    await user.tab();
    expect(screen.getByRole('button', { name: 'Second' })).toHaveFocus();
    expect(screen.getByTestId('panel')).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus();
    expect(screen.getByTestId('panel')).not.toBeVisible();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a press on an exempt control (the strip that toggles it) is not "outside": its own click acts', async () => {
    const onClose = vi.fn();
    const exempt = target => !!target.closest?.('[data-exempt]');
    const { user } = renderWithIntl(<Fixture onClose={onClose} exempt={exempt} />);
    act(() => screen.getByRole('button', { name: 'First' }).focus());
    await user.click(screen.getByRole('button', { name: 'Exempt' }));
    expect(screen.getByTestId('panel')).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('focus moved onto an exempt control by the keyboard has still left the overlay: it closes', async () => {
    const onClose = vi.fn();
    const exempt = target => !!target.closest?.('[data-exempt]');
    const { user } = renderWithIntl(<Fixture onClose={onClose} exempt={exempt} />);
    act(() => screen.getByRole('button', { name: 'Second' }).focus());
    // Second → Outside → Exempt: the first move closes it already; start
    // from Outside's neighbour instead, so the move lands on Exempt.
    act(() => screen.getByRole('button', { name: 'Outside' }).setAttribute('tabindex', '-1'));
    await user.tab();
    expect(screen.getByRole('button', { name: 'Exempt' })).toHaveFocus();
    expect(screen.getByTestId('panel')).not.toBeVisible();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a press exempts only the control it pressed, and only until a key is pressed: Tab onto it later closes', async () => {
    const onClose = vi.fn();
    const exempt = target => !!target.closest?.('[data-exempt]');
    const { user } = renderWithIntl(<Fixture onClose={onClose} exempt={exempt} />);
    act(() => screen.getByRole('button', { name: 'First' }).focus());
    // The pointer press on the strip button: its own click acts, the overlay stays.
    await user.click(screen.getByRole('button', { name: 'Exempt' }));
    expect(onClose).not.toHaveBeenCalled();
    // Back into the overlay, then the keyboard onto that same button, at once.
    act(() => screen.getByRole('button', { name: 'Second' }).focus());
    act(() => screen.getByRole('button', { name: 'Outside' }).setAttribute('tabindex', '-1'));
    await user.tab();
    expect(screen.getByRole('button', { name: 'Exempt' })).toHaveFocus();
    expect(screen.getByTestId('panel')).not.toBeVisible();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a press in the gap of an exempt strip focuses its focusable ancestor (<main tabindex=-1>): no strip button was pressed, so that focus move has left the overlay and it closes', async () => {
    const onClose = vi.fn();
    const exempt = target => !!target.closest?.('[data-exempt]');
    const { user } = renderWithIntl(
      <main tabIndex={-1} data-testid="main">
        <Fixture onClose={onClose} exempt={exempt} strip />
      </main>,
    );
    act(() => screen.getByRole('button', { name: 'First' }).focus());
    // The press lands on the strip itself, between its buttons: the browser
    // (and user-event) focuses the closest focusable ancestor, the main landmark.
    await user.click(screen.getByTestId('strip'));
    expect(screen.getByTestId('main')).toHaveFocus();
    expect(screen.getByTestId('panel')).not.toBeVisible();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('an Escape it handles goes no further: a window listener (the spectrum\'s armed placement) never sees it', async () => {
    const onWindow = vi.fn();
    window.addEventListener('keydown', onWindow);
    try {
      const { user } = renderWithIntl(<Fixture />);
      act(() => screen.getByRole('button', { name: 'First' }).focus());
      await user.keyboard('{Escape}');
      expect(screen.getByTestId('panel')).not.toBeVisible();
      expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
      expect(onWindow.mock.calls.filter(([event]) => event.key === 'Escape' && !event.defaultPrevented)).toHaveLength(0);
    } finally {
      window.removeEventListener('keydown', onWindow);
    }
  });

  it('closed while focus is in an open dialog inside it: focus stays in the dialog (its own close returns it)', async () => {
    function WithDialog() {
      const [open, setOpen] = useState(true);
      const panelRef = useRef(null);
      const openerRef = useRef(null);
      const { onKeyDown, onBlur } = useNonModalOverlay({ open, panelRef, openerRef, onClose: () => setOpen(false) });
      return (
        <>
          <button type="button" ref={openerRef}>Opener</button>
          <button type="button" onClick={() => setOpen(false)}>Back</button>
          <div ref={panelRef} data-testid="panel" hidden={!open} onKeyDown={onKeyDown} onBlur={onBlur}>
            <dialog open aria-label="Measure"><button type="button">In the dialog</button></dialog>
          </div>
        </>
      );
    }
    renderWithIntl(<WithDialog />);
    const inside = screen.getByRole('button', { name: 'In the dialog', hidden: true });
    act(() => inside.focus());
    // Back (the view goes) while the dialog is open: not the overlay's to move.
    act(() => screen.getByRole('button', { name: 'Back', hidden: true }).click());
    expect(inside).toHaveFocus();
  });

  it('an Escape a dialog inside it takes, or one already handled, is not the overlay\'s', async () => {
    const onClose = vi.fn();
    const nested = (
      <>
        <div role="dialog" aria-label="Inner"><button type="button">Inside the dialog</button></div>
        <input aria-label="Claims Escape" onKeyDown={event => { if (event.key === 'Escape') event.preventDefault(); }} />
      </>
    );
    const { user } = renderWithIntl(<Fixture onClose={onClose} nested={nested} />);
    act(() => screen.getByRole('button', { name: 'Inside the dialog' }).focus());
    await user.keyboard('{Escape}');
    act(() => screen.getByRole('textbox', { name: 'Claims Escape' }).focus());
    await user.keyboard('{Escape}');
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(screen.getByTestId('panel')).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closed, it leaves no document listener behind and a press outside does nothing', async () => {
    const added = vi.spyOn(document, 'addEventListener');
    const removed = vi.spyOn(document, 'removeEventListener');
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Fixture onClose={onClose} />);
    const listener = added.mock.calls.find(([type, , capture]) => type === 'pointerdown' && capture === true)?.[1];
    expect(listener).toBeTypeOf('function');
    act(() => screen.getByRole('button', { name: 'First' }).focus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId('panel')).not.toBeVisible());
    expect(removed.mock.calls.some(([type, fn, capture]) => type === 'pointerdown' && fn === listener && capture === true)).toBe(true);
    onClose.mockClear();
    await user.click(screen.getByRole('button', { name: 'Outside' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('never open, it listens to nothing', () => {
    const added = vi.spyOn(document, 'addEventListener');
    renderWithIntl(<Fixture initiallyOpen={false} />);
    expect(added.mock.calls.some(([type, , capture]) => type === 'pointerdown' && capture === true)).toBe(false);
  });

  it('closed by something else while focus is inside: focus goes to the opener', async () => {
    function Outer() {
      const [open, setOpen] = useState(true);
      const panelRef = useRef(null);
      const openerRef = useRef(null);
      const { onKeyDown, onBlur } = useNonModalOverlay({ open, panelRef, openerRef, onClose: () => setOpen(false) });
      return (
        <>
          <button type="button" ref={openerRef}>Opener</button>
          <div ref={panelRef} data-testid="panel" hidden={!open} onKeyDown={onKeyDown} onBlur={onBlur}>
            {/* Its own close button, inside the panel (the overlay's collapse button). */}
            <button type="button" onClick={() => setOpen(false)}>Close</button>
          </div>
        </>
      );
    }
    const { user } = renderWithIntl(<Outer />);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByTestId('panel')).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus();
  });
});
