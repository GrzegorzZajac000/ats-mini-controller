import { act, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Dialog from './Dialog';

function Harness({ onClose = () => {}, ...props }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open gallery</button>
      <Dialog
        open={open}
        onClose={() => { setOpen(false); onClose(); }}
        title="Screenshot gallery"
        description="18 captures"
        footer={<button type="button">Clear all</button>}
        {...props}
      >
        <p>content</p>
      </Dialog>
    </>
  );
}

const flushCloseEvent = () => act(() => new Promise(r => setTimeout(r, 0)));

describe('Dialog', () => {
  it('a bottom sheet opens straight onto its header: no drag handle, it cannot be resized', async () => {
    const { user } = renderWithIntl(<Harness variant="sheet" />);
    await user.click(screen.getByRole('button', { name: 'Open gallery' }));
    const panel = screen.getByRole('dialog', { name: 'Screenshot gallery' }).firstElementChild;
    expect(panel.firstElementChild.tagName).toBe('HEADER');
  });

  it('stays mounted but closed until opened', () => {
    renderWithIntl(<Harness />);
    const dialog = document.querySelector('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog.open).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens modally, named and described, with focus inside', async () => {
    const { user } = renderWithIntl(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Open gallery' }));
    const dialog = screen.getByRole('dialog', { name: 'Screenshot gallery' });
    expect(dialog).toHaveAccessibleDescription('18 captures');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('the close button closes it and focus returns to the opener', async () => {
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Open gallery' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await flushCloseEvent();
    expect(document.querySelector('dialog').open).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Open gallery' })).toHaveFocus();
  });

  it('Escape closes it through the native close event', async () => {
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Open gallery' }));
    await user.keyboard('{Escape}');
    await flushCloseEvent();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('dialog').open).toBe(false);
  });

  it('a click on the backdrop closes it; a drag that ends there does not', async () => {
    const onClose = vi.fn();
    const { user } = renderWithIntl(<Harness onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Open gallery' }));
    const dialog = document.querySelector('dialog');
    // Pressed inside the panel, released on the backdrop (a text selection).
    fireEvent.pointerDown(screen.getByText('content'));
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a confirmation can be an alertdialog', async () => {
    const { user } = renderWithIntl(<Harness role="alertdialog" title="Clear all screenshots?" />);
    await user.click(screen.getByRole('button', { name: 'Open gallery' }));
    expect(screen.getByRole('alertdialog', { name: 'Clear all screenshots?' })).toBeInTheDocument();
  });

  it('unmounted while open, it still hands focus back to the opener', async () => {
    function Unmounting() {
      const [open, setOpen] = useState(false);
      const [shown, setShown] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open</button>
          {shown && (
            <Dialog open={open} onClose={() => setOpen(false)} title="Seek">
              <button type="button" onClick={() => setShown(false)}>Go away</button>
            </Dialog>
          )}
        </>
      );
    }
    const { user } = renderWithIntl(<Unmounting />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Go away' }));
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });
});
