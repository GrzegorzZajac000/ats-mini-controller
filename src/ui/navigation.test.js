import { screen, within } from '@testing-library/react';
import { BookOpen, Gauge, ScanLine } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../tests/utils/render';
import Breadcrumb from './Breadcrumb/Breadcrumb';
import FilterChips from './FilterChips/FilterChips';
import ListRow from './ListRow/ListRow';
import Tile from './Tile/Tile';
import ToolCard from './ToolCard/ToolCard';

describe('navigation primitives', () => {
  it('Breadcrumb: named nav, ordered list, current page is not a link', () => {
    renderWithIntl(<Breadcrumb items={[{ label: 'Guides', href: '/guides' }, { label: 'RDS' }]} />);
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(nav).getByRole('link', { name: 'Guides' })).toHaveAttribute('href', '/en/guides');
    const current = within(nav).getByText('RDS');
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current.closest('a')).toBeNull();
    expect(within(nav).getAllByRole('listitem')).toHaveLength(2);
  });

  it('ListRow is a link with href, a button without, and marks the current page', () => {
    renderWithIntl(<>
      <ListRow href="/guides" icon={BookOpen} label="Guides" current />
      <ListRow icon={Gauge} label="Propagation" onClick={() => {}} />
    </>);
    expect(screen.getByRole('link', { name: 'Guides' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Propagation' })).toHaveAttribute('type', 'button');
  });

  it('ToolCard: one action named by the title, described by the text', async () => {
    const onClick = vi.fn();
    const { user } = renderWithIntl(<ToolCard icon={ScanLine} title="Spectrum scanner" description="Sweep a band, see RSSI/SNR peaks" onClick={onClick} />);
    const action = screen.getByRole('button', { name: 'Spectrum scanner' });
    expect(action).toHaveAccessibleDescription('Sweep a band, see RSSI/SNR peaks');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await user.click(action);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('ToolCard with href is a single link', () => {
    renderWithIntl(<ToolCard href="/firmware" title="Firmware installer" description="Flash from the browser" />);
    expect(screen.getByRole('link', { name: 'Firmware installer' })).toHaveAttribute('href', '/en/firmware');
  });

  it('Tile is a named button, a toggle when pressed is given', () => {
    renderWithIntl(<Tile icon={Gauge} label="Propagation" pressed={false} />);
    expect(screen.getByRole('button', { name: 'Propagation', pressed: false })).toBeInTheDocument();
  });

  it('FilterChips: radiogroup, check glyph only on the selected chip', async () => {
    function Harness() {
      const [topic, setTopic] = useState('all');
      return <FilterChips label="Topic" value={topic} onChange={setTopic} options={[{ value: 'all', label: 'All' }, { value: 'basics', label: 'Getting started' }]} />;
    }
    const { user } = renderWithIntl(<Harness />);
    const group = screen.getByRole('radiogroup', { name: 'Topic' });
    const all = within(group).getByRole('radio', { name: 'All', checked: true });
    expect(all.querySelector('svg')).toBeInTheDocument();
    await user.click(within(group).getByRole('radio', { name: 'Getting started' }));
    expect(all).toHaveAttribute('aria-checked', 'false');
    expect(all.querySelector('svg')).toBeNull();
  });
});
