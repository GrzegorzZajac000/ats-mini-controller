import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Stepper from './Stepper';

describe('Stepper', () => {
  it('is a labelled group whose value is announced politely', () => {
    renderWithIntl(<Stepper label="Band" value="31M" onPrevious={() => {}} onNext={() => {}} />);
    const group = screen.getByRole('group', { name: 'Band' });
    const output = group.querySelector('output');
    expect(output).toHaveTextContent('31M');
    expect(output).toHaveAttribute('aria-live', 'polite');
  });

  it('can stay quiet for a value other people change: no output, no status role', () => {
    renderWithIntl(<Stepper label="Band" value="31M" live={false} onPrevious={() => {}} onNext={() => {}} />);
    const group = screen.getByRole('group', { name: 'Band' });
    expect(group).toHaveTextContent('31M');
    expect(group.querySelector('output, [aria-live]')).toBe(null);
    expect(screen.queryByRole('status')).toBe(null);
  });

  it('names its buttons from the label unless given better names', async () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    const { user, rerender } = renderWithIntl(<Stepper label="Step" value="5k" onPrevious={onPrevious} onNext={onNext} />);
    await user.click(screen.getByRole('button', { name: 'Step: previous' }));
    await user.click(screen.getByRole('button', { name: 'Step: next' }));
    expect([onPrevious.mock.calls.length, onNext.mock.calls.length]).toEqual([1, 1]);
    rerender(<Stepper label="Band" value="31M" previousLabel="Previous band" nextLabel="Next band" onPrevious={onPrevious} onNext={onNext} />);
    expect(screen.getByRole('button', { name: 'Previous band' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next band' })).toBeInTheDocument();
  });

  it('disabled disables both buttons', () => {
    renderWithIntl(<Stepper label="Mode" value="FM" disabled onPrevious={() => {}} onNext={() => {}} />);
    for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
  });
});
