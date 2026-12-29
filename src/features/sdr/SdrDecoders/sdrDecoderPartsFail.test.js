// App code (not a port). A
// lazy part whose chunk is gone (after a deploy) says so and offers Try
// again; pressing it never leaves focus on <body>.
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';

vi.mock('./ChannelList', () => {
  throw new Error('chunk gone');
});
const output = { current: null };
vi.mock('./useDecoders', async () => ({
  ...(await vi.importActual('./useDecoders')),
  useDecoderOutput: () => output.current,
}));
const { default: DecoderCard } = await import('./DecoderCard');

describe('the lazy channel list', () => {
  it('a failed load says so; Try again keeps focus off <body>', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    output.current = { id: 'navtex', legalClass: 'L0', status: 'decoding', atMs: 1, view: { list: { rows: [], dropped: 0 } } };
    const run = { id: 'navtex', legalClass: 'L0', tap: 'iq', status: 'decoding', rateHz: 2000, runsIn: 'main', msgsPerSec: 0, drops: 0, cpuShare: 0, channels: [{ freqHz: 518_000, outside: false }] };
    const info = { id: 'navtex', tap: 'iq', views: ['list'], exports: [], needs: { tap: 'iq', rateHz: 2000, channels: { max: 3, spanHz: 60_000 } } };
    renderWithIntl(<DecoderCard run={run} info={info} name="NAVTEX" target="518 kHz" onStop={() => {}} />);
    expect(await screen.findByText('This panel could not be loaded.')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).not.toBe(document.body);
    expect(await screen.findByText('This panel could not be loaded.')).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
  });
});
