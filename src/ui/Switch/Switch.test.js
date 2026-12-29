import { screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Switch from './Switch';

function Harness() {
  const [on, setOn] = useState(false);
  return <Switch label="Auto screenshot" description="After every change" checked={on} onChange={setOn} />;
}

describe('Switch', () => {
  it('is a labelled switch with a description; the label toggles it too', async () => {
    const { user } = renderWithIntl(<Harness />);
    const sw = screen.getByRole('switch', { name: 'Auto screenshot' });
    expect(sw).toHaveAccessibleDescription('After every change');
    expect(sw).toHaveAttribute('aria-checked', 'false');
    await user.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByText('Auto screenshot'));
    expect(sw).toHaveAttribute('aria-checked', 'false');
    sw.focus();
    await user.keyboard(' ');
    expect(sw).toHaveAttribute('aria-checked', 'true');
  });
});
