/* Contract: with a long bookmark list, a tune that moves the Tuned badge
 * re-renders only the rows whose badge changed (the old match and the new
 * one), not every row: each row is memoised and gets stable handlers. */
import { act, screen } from '@testing-library/react';
import eventBus from '@/class/EventBus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSidePanel from './SdrSidePanel';

const renders = vi.hoisted(() => ({ byLabel: new Map() }));

// Every bookmark row owns exactly one "Tune to …" icon button, so its
// renders are the row's renders.
vi.mock('@/ui/IconButton/IconButton', async importOriginal => {
  const actual = await importOriginal();
  const Real = actual.default;
  return {
    ...actual,
    default: function CountedIconButton(props) {
      if (typeof props.label === 'string' && props.label.startsWith('Tune to ')) {
        renders.byLabel.set(props.label, (renders.byLabel.get(props.label) ?? 0) + 1);
      }
      return <Real {...props} />;
    },
  };
});

describe('bookmark rows and a tune', () => {
  const savedBookmarks = sdrService.bookmarks.map(b => ({ ...b }));
  const savedVfos = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  afterEach(() => {
    sdrService.bookmarks = savedBookmarks.map(b => ({ ...b }));
    sdrService.vfos = JSON.parse(JSON.stringify(savedVfos));
    sdrService.activeVfoId = savedActive;
    sdrService.persistBookmarks();
    renders.byLabel.clear();
  });

  it('with 200 bookmarks a tune re-renders at most the two rows whose Tuned badge changed', async () => {
    for (let i = 0; i < 200; i++) {
      sdrService.addBookmark({ freqHz: 100_000_000 + i * 100_000, mode: 'nfm', name: `B${i}`, group: 'G' });
    }
    await act(async () => { await sdrService.tune(sdrService.activeVfoId, 100_000_000); });
    renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
    expect(screen.getByText('Tuned')).toBeInTheDocument();
    expect(renders.byLabel.size).toBe(200);
    renders.byLabel.clear();

    await act(async () => { await sdrService.tune(sdrService.activeVfoId, 100_000_000 + 150 * 100_000); });

    expect(screen.getByRole('button', { name: /^Edit B150,/ }).closest('li')).toHaveTextContent('Tuned');
    const rerendered = [...renders.byLabel.keys()].sort();
    expect(rerendered.length).toBeLessThanOrEqual(2);
    expect(rerendered).toEqual(['Tune to B0', 'Tune to B150'].filter(l => renders.byLabel.has(l)));
  });

  // snapshotSettings() clones every bookmark, so a pan, a zoom or any setter
  // hands the rows new objects with the same content.
  it('a pan, a zoom and a plain settings emit re-render no row', async () => {
    for (let i = 0; i < 200; i++) {
      sdrService.addBookmark({ freqHz: 100_000_000 + i * 100_000, mode: 'nfm', name: `B${i}`, group: 'G' });
    }
    renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
    expect(renders.byLabel.size).toBe(200);
    renders.byLabel.clear();
    act(() => { sdrService.setViewCenter(sdrService.view.centerHz + 10_000); });
    act(() => { sdrService.zoomSpectrum('in'); });
    act(() => { eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
    expect(renders.byLabel.size).toBe(0);
  });

  it('a renamed bookmark still re-renders its own row', async () => {
    sdrService.addBookmark({ freqHz: 100_000_000, mode: 'nfm', name: 'Old', group: 'G' });
    renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
    expect(screen.getByRole('button', { name: /^Edit Old,/ })).toBeInTheDocument();
    const id = sdrService.bookmarks.at(-1).id;
    act(() => { sdrService.updateBookmark(id, { name: 'New', colour: 'warning', bandwidthHz: 9000 }); });
    expect(screen.getByRole('button', { name: /^Edit New,/ })).toBeInTheDocument();
    expect(screen.getByText(/9k$/)).toBeInTheDocument();
  });
});
