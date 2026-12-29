import { screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import Tabs, { TabPanel } from './Tabs';

function Harness() {
  const [tab, setTab] = useState('memory');
  const tabs = [{ value: 'memory', label: 'Memory', count: 12 }, { value: 'stations', label: 'Stations' }];
  return (
    <>
      <Tabs label="Sidebar" idBase="side" tabs={tabs} value={tab} onChange={setTab} />
      <TabPanel idBase="side" value="memory" active={tab === 'memory'}>slots</TabPanel>
      <TabPanel idBase="side" value="stations" active={tab === 'stations'}>eibi</TabPanel>
    </>
  );
}

describe('Tabs', () => {
  it('links tabs and panels both ways; only the active panel is shown', () => {
    renderWithIntl(<Harness />);
    const memory = screen.getByRole('tab', { name: 'Memory 12', selected: true });
    const panel = screen.getByRole('tabpanel', { name: 'Memory 12' });
    expect(memory).toHaveAttribute('aria-controls', panel.id);
    expect(screen.getByText('eibi')).not.toBeVisible();
    expect(screen.getByRole('tablist', { name: 'Sidebar' })).toBeInTheDocument();
  });

  it('arrow keys select the next tab (automatic activation), one tab stop', async () => {
    const { user } = renderWithIntl(<Harness />);
    await user.tab();
    expect(screen.getByRole('tab', { name: 'Memory 12' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Stations', selected: true })).toHaveFocus();
    expect(screen.getByText('eibi')).toBeVisible();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Memory 12', selected: true })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('tabpanel')).toHaveFocus();
  });

  it('skips disabled tabs with arrows and clicks, keeping the reason', async () => {
    const { user } = renderWithIntl(<HarnessDisabled />);
    await user.tab();
    expect(screen.getByRole('tab', { name: 'Memory 12' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Stations', selected: true })).toHaveFocus();
    const decoder = screen.getByRole('tab', { name: 'Decoder' });
    expect(decoder).toHaveAttribute('aria-disabled', 'true');
    expect(decoder).toHaveAttribute('tabindex', '-1');
    expect(decoder).toHaveAttribute('title', 'Later');
    await user.click(decoder);
    expect(decoder).toHaveAttribute('aria-selected', 'false');
  });
});

function HarnessDisabled() {
  const [tab, setTab] = useState('memory');
  const tabs = [
    { value: 'memory', label: 'Memory', count: 12 },
    { value: 'decoder', label: 'Decoder', disabled: true, title: 'Later' },
    { value: 'stations', label: 'Stations' },
  ];
  return <Tabs label="Sidebar" idBase="side" tabs={tabs} value={tab} onChange={setTab} />;
}
