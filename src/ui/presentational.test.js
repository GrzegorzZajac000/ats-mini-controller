import { screen, within } from '@testing-library/react';
import { Radio, Inbox } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../tests/utils/render';
import Badge from './Badge/Badge';
import Card from './Card/Card';
import EmptyState from './EmptyState/EmptyState';
import ExternalLink from './ExternalLink/ExternalLink';
import Kbd from './Kbd/Kbd';
import Readout, { ReadoutList } from './Readout/Readout';
import SignalMeter, { rssiToLevel } from './SignalMeter/SignalMeter';
import Skeleton from './Skeleton/Skeleton';
import StatusChip from './StatusChip/StatusChip';
import Spinner from './Spinner/Spinner';

// Display-only primitives: what they expose to assistive technology.

describe('display primitives', () => {
  it('Badge and StatusChip carry their meaning in text; the dot is decorative', () => {
    renderWithIntl(<><Badge tone="danger">Offline</Badge><StatusChip state="connecting">Connecting · USB</StatusChip></>);
    expect(screen.getByText('Offline')).toBeInTheDocument();
    const chip = screen.getByText('Connecting · USB').parentElement;
    expect(chip).toHaveAttribute('data-state', 'connecting');
    expect(chip.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
  });

  it('Kbd is a <kbd>', () => {
    renderWithIntl(<Kbd>⌘K</Kbd>);
    expect(screen.getByText('⌘K').tagName).toBe('KBD');
  });

  it('Card with a title is a region named by it, heading level configurable', () => {
    renderWithIntl(<Card title="Tune" titleAs="h3" actions={<button type="button">Share</button>}>body</Card>);
    const region = screen.getByRole('region', { name: 'Tune' });
    expect(within(region).getByRole('heading', { level: 3, name: 'Tune' })).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Share' })).toBeInTheDocument();
  });

  it('Card without a title is not a landmark', () => {
    renderWithIntl(<Card>plain</Card>);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('Readouts are term/definition pairs', () => {
    renderWithIntl(<ReadoutList><Readout label="RSSI" value="42 dBµV" /></ReadoutList>);
    const term = screen.getByRole('term');
    expect(term).toHaveTextContent('RSSI');
    expect(screen.getByRole('definition')).toHaveTextContent('42 dBµV');
  });

  it('SignalMeter is hidden from assistive technology and lights `level` bars', () => {
    const { container } = renderWithIntl(<SignalMeter level={3} />);
    const meter = container.firstChild;
    expect(meter).toHaveAttribute('aria-hidden', 'true');
    expect(meter.children).toHaveLength(5);
    expect([...meter.children].filter(b => b.className.includes('on'))).toHaveLength(3);
  });

  it('rssiToLevel maps RSSI onto 0–5 bars', () => {
    expect([0, 10, 20, 30, 40, 60, Number.NaN].map(rssiToLevel)).toEqual([0, 1, 2, 3, 4, 5, 0]);
  });

  it('Skeleton and Spinner are hidden from assistive technology', () => {
    const { container } = renderWithIntl(<><Skeleton /><Spinner /></>);
    for (const el of container.children) expect(el).toHaveAttribute('aria-hidden', 'true');
  });

  it('EmptyState is a heading plus help and an action', () => {
    renderWithIntl(<EmptyState icon={Inbox} title="No receptions yet" description="Log one from the controller." action={<button type="button">Open controller</button>} />);
    expect(screen.getByRole('heading', { level: 3, name: 'No receptions yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open controller' })).toBeInTheDocument();
  });

  it('ExternalLink opens a new tab safely and says so', () => {
    renderWithIntl(<ExternalLink href="https://github.com/esp32-si4732/ats-mini">Firmware <Radio aria-hidden="true" /></ExternalLink>);
    const link = screen.getByRole('link', { name: 'Firmware (opens in a new tab)' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
