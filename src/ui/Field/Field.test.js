import { screen } from '@testing-library/react';
import { Search } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Input from '../Input/Input';
import Select from '../Select/Select';
import Field from './Field';

describe('Field + Input/Select', () => {
  it('labels the control and describes it with the hint', () => {
    renderWithIntl(<Field label="Frequency" hint="e.g. 9580 or 9.58 MHz">{p => <Input icon={Search} {...p} />}</Field>);
    const input = screen.getByRole('textbox', { name: 'Frequency' });
    expect(input).toHaveAccessibleDescription('e.g. 9580 or 9.58 MHz');
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('an error marks it invalid, is read first and is announced', () => {
    renderWithIntl(<Field label="Frequency" hint="kHz" error="Out of range">{p => <Input {...p} />}</Field>);
    const input = screen.getByRole('textbox', { name: 'Frequency' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Out of range kHz');
    expect(screen.getByRole('alert')).toHaveTextContent('Out of range');
  });

  it('a static validation message is not an alert', () => {
    renderWithIntl(<Field label="Name" error="Required" errorLive={false}>{p => <Input {...p} />}</Field>);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a visually hidden label still names the control', () => {
    renderWithIntl(<Field label="Search stations" labelHidden>{p => <Input {...p} />}</Field>);
    expect(screen.getByRole('textbox', { name: 'Search stations' })).toBeInTheDocument();
  });

  it('Select keeps native semantics', async () => {
    const { user } = renderWithIntl(
      <Field label="Band">{p => <Select {...p} defaultValue="31M"><option>VHF</option><option>31M</option></Select>}</Field>,
    );
    const select = screen.getByRole('combobox', { name: 'Band' });
    expect(select).toHaveValue('31M');
    await user.selectOptions(select, 'VHF');
    expect(select).toHaveValue('VHF');
  });
});
