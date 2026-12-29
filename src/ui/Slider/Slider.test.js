import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Slider from './Slider';

function Harness({ initial = 35 }) {
  const [v, setV] = useState(initial);
  return <Slider label="Volume" min={0} max={63} value={v} onChange={setV} />;
}

describe('Slider', () => {
  it('is a labelled range with a spoken value "35 of 63"', () => {
    renderWithIntl(<Harness />);
    const slider = screen.getByRole('slider', { name: 'Volume' });
    expect(slider).toHaveAttribute('aria-valuetext', '35 of 63');
  });

  it('− / + are the non-drag alternative (WCAG 2.5.7) and stop at the ends', async () => {
    const { user } = renderWithIntl(<Harness initial={62} />);
    const plus = screen.getByRole('button', { name: 'Increase Volume' });
    await user.click(plus);
    expect(screen.getByRole('slider')).toHaveValue('63');
    await user.click(screen.getByRole('button', { name: 'Decrease Volume' }));
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '62 of 63');
  });

  it('at an end its button stays focusable: aria-disabled, focus kept, a press does nothing', async () => {
    const onChange = vi.fn();
    function Spy({ initial }) {
      const [v, setV] = useState(initial);
      return <Slider label="Volume" min={0} max={63} value={v} onChange={(next, source) => { onChange(next, source); setV(next); }} />;
    }
    const { user } = renderWithIntl(<Spy initial={62} />);
    const plus = screen.getByRole('button', { name: 'Increase Volume' });
    await user.click(plus);
    expect(screen.getByRole('slider')).toHaveValue('63');
    // Native disabled would drop focus on <body> under the finger.
    expect(plus).toHaveFocus();
    expect(plus).not.toBeDisabled();
    expect(plus).toHaveAttribute('aria-disabled', 'true');
    onChange.mockClear();
    await user.click(plus);
    expect(onChange).not.toHaveBeenCalled();
    expect(plus).toHaveFocus();
    // The other end the same way; leaving an end takes the attribute off.
    const minus = screen.getByRole('button', { name: 'Decrease Volume' });
    expect(minus).not.toHaveAttribute('aria-disabled');
    await user.click(minus);
    expect(plus).not.toHaveAttribute('aria-disabled');
  });

  it('at the minimum − is aria-disabled and a no-op', async () => {
    const onChange = vi.fn();
    const { user } = renderWithIntl(<Slider label="Volume" min={0} max={63} value={0} onChange={onChange} />);
    const minus = screen.getByRole('button', { name: 'Decrease Volume' });
    expect(minus).toHaveAttribute('aria-disabled', 'true');
    expect(minus).not.toBeDisabled();
    await user.click(minus);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a caller\'s aria-disabled (the shared radio\'s volume lock) still reaches onChange off the ends: the caller refuses and says why', async () => {
    const onChange = vi.fn();
    const { user } = renderWithIntl(
      <Slider label="Volume" min={0} max={63} value={47} onChange={onChange} buttonProps={{ 'aria-disabled': true }} />,
    );
    const plus = screen.getByRole('button', { name: 'Increase Volume' });
    expect(plus).toHaveAttribute('aria-disabled', 'true');
    await user.click(plus);
    expect(onChange).toHaveBeenCalledWith(48, 'increase');
  });

  it('the whole slider disabled keeps native disabled on everything', () => {
    renderWithIntl(<Slider label="Volume" min={0} max={63} value={30} onChange={() => {}} disabled />);
    expect(screen.getByRole('button', { name: 'Increase Volume' })).toBeDisabled();
    expect(screen.getByRole('slider')).toBeDisabled();
  });

  it('dragging/keys on the range update the value', () => {
    renderWithIntl(<Harness />);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '10' } });
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '10 of 63');
  });

  it('labelledOutside renders no label of its own: the row labels the range, the −/+ keep their names', () => {
    renderWithIntl(
      <>
        <label htmlFor="avg">Averaging</label>
        <Slider label="Averaging" labelledOutside min={0} max={1} step={0.1} value={0.3} onChange={() => {}} rangeProps={{ id: 'avg' }} />
      </>,
    );
    expect(document.querySelectorAll('label')).toHaveLength(1);
    expect(screen.getByRole('slider', { name: 'Averaging' })).toHaveAttribute('id', 'avg');
    expect(screen.getByRole('button', { name: 'Decrease Averaging' })).toBeInTheDocument();
  });
});
