/* Contract: a scan hit re-renders the side panel's tab row (the Scanner
 * count), never the tab bodies: the bookmarks list is not virtualised, and
 * in log mode hits come often. */
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sdrService from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrSidePanel from './SdrSidePanel';

const renders = vi.hoisted(() => ({ bookmarks: 0 }));

// The real Bookmarks tab, counted each time the panel renders it.
vi.mock('./BookmarksTab', async importOriginal => {
  const actual = await importOriginal();
  const Real = actual.default;
  return {
    ...actual,
    default: function CountedBookmarksTab(props) {
      renders.bookmarks += 1;
      return <Real {...props} />;
    },
  };
});

const hit = i => ({ id: `h${i}`, at: '2026-10-15T12:43:02.000Z', key: String(145_000_000 + i * 12_500), freqHz: 145_000_000 + i * 12_500, dbfs: -58, label: null, bookmarkId: null });

describe('the side panel and the scan hits', () => {
  afterEach(() => {
    sdrService.scanHits = Object.freeze([]);
  });

  it('ten hits update the Scanner count and never re-render the Bookmarks tab', () => {
    renderWithDevice(<SdrSidePanel onCollapse={() => {}} />, { wrapper: SdrProvider });
    const before = renders.bookmarks;
    expect(before).toBeGreaterThan(0);
    const hits = [];
    for (let i = 1; i <= 10; i++) {
      hits.push(hit(i));
      act(() => { sdrService.onScanHits([...hits]); });
    }
    expect(screen.getByRole('tab', { name: 'Scanner 10' })).toBeInTheDocument();
    expect(renders.bookmarks).toBe(before);
  });
});
