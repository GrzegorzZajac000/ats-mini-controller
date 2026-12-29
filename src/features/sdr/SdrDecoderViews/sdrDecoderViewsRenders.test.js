// App code (not a port).
// A view inside a hidden surface does
// not render its rows for new output; shown, it does (the positive
// control). Counted through useSdrFormat, which only the views' bodies
// call (the React 19 <Profiler> lesson: count with a pass-through mock).
import { act } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';
import { TABLE_COLUMNS, imageInProgress, listRows, mapView, tableRows } from '../../../../tests/unit/helpers/decoderOutputFixtures';
import { SurfaceShownProvider } from '../surfaceShown';

const counts = vi.hoisted(() => ({ n: 0 }));
vi.mock('@/features/sdr/useSdrFormat', async importOriginal => {
  const original = await importOriginal();
  const counted = () => {
    counts.n += 1;
    return original.useSdrFormat();
  };
  return { ...original, useSdrFormat: counted, default: counted };
});
vi.mock('./map/MapCanvas', () => ({ default: () => <div data-testid="fake-map" /> }));
vi.mock('./map/mapData', () => ({ loadMapData: () => Promise.resolve(null) }));

const { default: MessageList } = await import('./MessageList');
const { default: DecoderTable } = await import('./DecoderTable');
const { default: ImageView } = await import('./ImageView');
const { default: MapView } = await import('./MapView');

const VIEWS = {
  list: n => <MessageList rows={listRows(n)} dropped={0} labelledBy="cap" />,
  table: n => <DecoderTable columns={TABLE_COLUMNS} rows={tableRows(n)} labelledBy="cap" />,
  image: n => <ImageView image={imageInProgress({ lines: n })} />,
  map: n => <MapView map={{ ...mapView(), points: mapView().points.slice(0, n % 5 + 1) }} receiver={null} />,
};

// Updates come from inside the tree (as the output store's hook would
// bring them), not through rerender(): a rerender re-renders the intl
// provider, whose new context value wakes every reader, memo or not.
const control = {};
function Harness({ view }) {
  const [state, setState] = useState({ shown: false, n: 10 });
  control.set = setState;
  return <><h3 id="cap">Out</h3><SurfaceShownProvider value={state.shown}>{view(state.n)}</SurfaceShownProvider></>;
}

describe.each(Object.keys(VIEWS))('%s view', name => {
  it('renders nothing for new output while hidden, and renders when shown', async () => {
    renderWithIntl(<Harness view={VIEWS[name]} />);
    await act(async () => { await Promise.resolve(); });
    const hidden = counts.n;
    for (let n = 11; n < 21; n++) act(() => control.set({ shown: false, n }));
    expect(counts.n - hidden).toBe(0);
    // Positive control: the same updates on a shown surface render.
    act(() => control.set({ shown: true, n: 21 }));
    const shown = counts.n;
    expect(shown).toBeGreaterThan(hidden);
    for (let n = 22; n < 32; n++) act(() => control.set({ shown: true, n }));
    expect(counts.n - shown).toBeGreaterThan(0);
  });
});
