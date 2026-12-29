import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Disclosure from './Disclosure';
import useDisclosure from './useDisclosure';

function Popover() {
  const { open, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });
  return (
    <>
      <div ref={rootRef}>
        <button type="button" {...triggerProps}>Learn</button>
        <div {...panelProps}><a href="#g">Guides</a></div>
      </div>
      <button type="button">elsewhere</button>
      <output>{String(open)}</output>
    </>
  );
}

describe('Disclosure', () => {
  it('button reports and controls the region it shows', async () => {
    const { user } = renderWithIntl(<Disclosure label="On this page · 6 sections" headingLevel={2}>toc</Disclosure>);
    const button = screen.getByRole('button', { name: 'On this page · 6 sections' });
    expect(button.closest('h2')).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('toc')).not.toBeVisible();
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(button.getAttribute('aria-controls'))).toBeVisible();
  });

  it('Escape closes and returns focus to the trigger', async () => {
    const { user } = renderWithIntl(<Popover />);
    await user.click(screen.getByRole('button', { name: 'Learn' }));
    screen.getByRole('link', { name: 'Guides' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Learn' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Learn' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('an open accordion leaves Escape alone (it belongs to dialogs and popovers)', async () => {
    const { user } = renderWithIntl(<Disclosure label="Tools" defaultOpen>links</Disclosure>);
    const seen = [];
    document.addEventListener('keydown', e => seen.push(e.defaultPrevented), { once: true });
    await user.keyboard('{Escape}');
    expect(seen).toEqual([false]);
    expect(screen.getByRole('button', { name: 'Tools' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('popover mode closes on a press or focus outside', async () => {
    const { user } = renderWithIntl(<Popover />);
    await user.click(screen.getByRole('button', { name: 'Learn' }));
    await user.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(screen.getByRole('status')).toHaveTextContent('false');
    await user.click(screen.getByRole('button', { name: 'Learn' }));
    await user.tab();
    await user.tab();
    expect(screen.getByRole('status')).toHaveTextContent('false');
  });
});
