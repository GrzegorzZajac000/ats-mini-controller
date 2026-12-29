// App code (not a port).
// The card loads its
// now-playing panel as its own chunk; a chunk that fails to load (gone after
// a deploy) shows a message and "Try again", not a broken card.
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';

vi.mock('../SdrDecoderViews/AudioView', () => {
  throw new Error('chunk gone');
});
const output = { current: null };
vi.mock('./useDecoders', async () => ({
  ...(await vi.importActual('./useDecoders')),
  useDecoderOutput: () => output.current,
}));
const { default: DecoderCard } = await import('./DecoderCard');

describe('the lazy now-playing panel', () => {
  it('a failed load says so and offers Try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    output.current = { id: 'dab', legalClass: 'L0', status: 'decoding', atMs: 1, view: { table: { columns: [], rows: [] }, ensemble: null, nowPlaying: null } };
    const run = { id: 'dab', legalClass: 'L0', tap: 'captureIq', status: 'decoding', rateHz: 2_048_000, runsIn: 'worker', msgsPerSec: 0, drops: 0, cpuShare: 0, listen: false };
    const info = { id: 'dab', tap: 'captureIq', views: ['table', 'audio'], exports: [], needs: { tap: 'captureIq', rateHz: 2_048_000 } };
    renderWithIntl(<DecoderCard run={run} info={info} name="DAB+" target="211.648 MHz" onStop={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Now playing' }));
    expect(await screen.findByText('This panel could not be loaded.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
