import { screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Segmented from './Segmented';

const OPTIONS = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function Harness({ options = OPTIONS, onChange = () => {} }) {
  const [value, setValue] = useState('dark');
  return <Segmented label="Appearance" options={options} value={value} onChange={v => { setValue(v); onChange(v); }} />;
}

describe('Segmented', () => {
  it('is a named radiogroup with one tab stop, on the checked option', async () => {
    const { user } = renderWithIntl(<><button type="button">before</button><Harness /></>);
    expect(screen.getByRole('radiogroup', { name: 'Appearance' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
    await user.tab();
    await user.tab();
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveFocus();
    await user.tab();
    expect(document.body).toHaveFocus();
  });

  it('arrows move focus and select, wrapping; Home/End jump', async () => {
    const onChange = vi.fn();
    const { user } = renderWithIntl(<Harness onChange={onChange} />);
    screen.getByRole('radio', { name: 'Dark' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'System' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{End}');
    expect(screen.getByRole('radio', { name: 'Dark', checked: true })).toHaveFocus();
    await user.keyboard('{Home}{ArrowLeft}');
    expect(onChange.mock.calls.map(c => c[0])).toEqual(['system', 'dark', 'system', 'dark']);
  });

  it('skips a disabled option', async () => {
    const options = [OPTIONS[0], { ...OPTIONS[1], disabled: true }, OPTIONS[2]];
    const { user } = renderWithIntl(<Harness options={options} />);
    screen.getByRole('radio', { name: 'Dark' }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: 'System' })).toHaveFocus();
  });

  it('while ariaDisabled: arrows neither select nor move focus, and the reason is on the group only', async () => {
    const onChange = vi.fn();
    const { user } = renderWithIntl(
      <>
        <p id="why">Someone else is tuning</p>
        <Segmented label="Unit" options={OPTIONS} value="dark" onChange={onChange} ariaDisabled describedBy="why" />
      </>,
    );
    expect(screen.getByRole('radiogroup', { name: 'Unit' })).toHaveAttribute('aria-describedby', 'why');
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).toHaveAttribute('aria-disabled', 'true');
      expect(radio).not.toHaveAttribute('aria-describedby');
    }
    screen.getByRole('radio', { name: 'Dark' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{Home}{End}{ArrowLeft}');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveFocus();
  });

  it('while ariaDisabled: a click is ignored too', async () => {
    const onChange = vi.fn();
    const { user } = renderWithIntl(<Segmented label="Unit" options={OPTIONS} value="dark" onChange={onChange} ariaDisabled />);
    await user.click(screen.getByRole('radio', { name: 'Light' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
  });
});
