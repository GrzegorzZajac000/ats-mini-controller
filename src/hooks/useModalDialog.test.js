import { useRef, useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import useModalDialog from './useModalDialog';

// Characterisation of the house dialog pattern before the redesign builds its
// Dialog primitive on top of it. Modality itself (focus trap, inert page) is a
// browser behaviour and is covered by Playwright; these tests pin the hook's
// own contract: showModal on open, onClose on the native close event, and focus
// returning to the trigger on every close path.

function Harness({ onClose: onCloseSpy = () => {}, disableTriggerOnClose = false }) {
  const [open, setOpen] = useState(false);
  const [triggerDisabled, setTriggerDisabled] = useState(false);
  const fallbackRef = useRef(null);
  const close = () => {
    onCloseSpy();
    if (disableTriggerOnClose) setTriggerDisabled(true);
    setOpen(false);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} disabled={triggerDisabled}>Open</button>
      <button type="button" ref={fallbackRef}>Fallback</button>
      {open && <Dialog onClose={close} fallbackRef={fallbackRef} />}
    </>
  );
}

function Dialog({ onClose, fallbackRef }) {
  const { dialogRef, onBackdropClick } = useModalDialog(true, onClose, fallbackRef);
  return (
    <dialog ref={dialogRef} aria-label="Test dialog" onClick={onBackdropClick}>
      <button type="button" onClick={onClose}>Close</button>
    </dialog>
  );
}

describe('useModalDialog', () => {
  it('opens as a modal and moves focus into the dialog', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = screen.getByRole('dialog', { name: 'Test dialog' });
    expect(dialog).toHaveAttribute('open');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('returns focus to the trigger when closed by a button (unmount path)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Open' });
    await user.click(trigger);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('forwards the native close event (Escape) to onClose', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.keyboard('{Escape}');
    // `close` is dispatched from a queued task, as in browsers.
    await act(() => new Promise(r => setTimeout(r, 0)));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on a click that lands on the dialog element itself (backdrop)', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('falls back to the fallback ref when the trigger was disabled by the action', async () => {
    const user = userEvent.setup();
    render(<Harness disableTriggerOnClose />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: 'Fallback' })).toHaveFocus();
  });
});
