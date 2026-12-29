// App code (not a port).
// The `audio` view, a
// now-playing panel for a decoder that plays (DAB+). Facts as text, the
// Listen switch (role="switch"), the DLS text in a plain paragraph with no
// live region and a "Read the text" button that gives a copy that does not
// change, the slideshow as an image named by the service. Render counts
// through a pass-through useSdrFormat (the React 19 <Profiler> lesson), with
// positive controls.
import { act, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';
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

const { default: AudioView } = await import('./AudioView');

const NOW = Object.freeze({
  serviceId: 0x3201, label: 'Radio Jeden', dls: 'Now: The Artist – A Song', codec: 'aac',
  sampleRateHz: 48_000, sbr: true, ps: true, status: 'playing',
});
const ROW = Object.freeze({
  key: 's3201', serviceId: 0x3201,
  cells: Object.freeze({ label: 'Radio Jeden', ensembleLabel: 'ATS MUX', pty: 'Pop Music', bitrateKbps: 48, codec: 'aac', encrypted: false }),
  action: Object.freeze({ key: 'service', value: 0x3201, labelKey: 'SdrDecoderDab.listen' }),
});
const ENSEMBLE = Object.freeze({ ensembleLabel: 'ATS MUX' });

const view = (props = {}) => (
  <AudioView nowPlaying={NOW} row={ROW} ensemble={ENSEMBLE} listen={false} canListen onListen={() => {}} name="DAB+ (digital radio)" {...props} />
);

afterEach(() => { counts.n = 0; });

describe('the audio view', () => {
  it('shows the service, ensemble, PTY, bit rate, codec and status as text, the DLS in a plain paragraph, no live region', () => {
    const { container } = renderWithIntl(view());
    expect(screen.getByRole('heading', { name: 'Now playing' })).toBeInTheDocument();
    const facts = container.querySelector('dl');
    expect(facts).toHaveTextContent('Radio Jeden');
    expect(facts).toHaveTextContent('ATS MUX');
    expect(facts).toHaveTextContent('Pop Music');
    expect(facts).toHaveTextContent('48 kbit/s');
    expect(facts).toHaveTextContent('HE-AAC v2 · 48 kHz');
    expect(facts).toHaveTextContent('Playing');
    expect(screen.getByText('Now: The Artist – A Song').tagName).toBe('P');
    expect(container.querySelector('[aria-live], [role="status"], [role="alert"], [role="log"]')).toBeNull();
  });

  it('names the codec by what the stream uses: AAC-LC, HE-AAC, HE-AAC v2', () => {
    const { rerender } = renderWithIntl(view({ nowPlaying: { ...NOW, sbr: false, ps: false, sampleRateHz: 32_000 } }));
    expect(screen.getByText('AAC-LC · 32 kHz')).toBeInTheDocument();
    rerender(view({ nowPlaying: { ...NOW, ps: false } }));
    expect(screen.getByText('HE-AAC · 48 kHz')).toBeInTheDocument();
  });

  it('the Listen switch is a role="switch" that reports its state and asks for the other one', () => {
    const onListen = vi.fn();
    const { rerender } = renderWithIntl(view({ onListen }));
    const sw = screen.getByRole('switch', { name: 'Listen to Radio Jeden' });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    expect(onListen).toHaveBeenCalledWith(true);
    rerender(view({ onListen, listen: true }));
    expect(screen.getByRole('switch', { name: 'Listen to Radio Jeden' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('switch'));
    expect(onListen).toHaveBeenLastCalledWith(false);
  });

  it('a service that cannot play keeps the switch focusable, aria-disabled, with the reason; a press does nothing', () => {
    const onListen = vi.fn();
    renderWithIntl(view({ onListen, canListen: false, nowPlaying: { ...NOW, status: 'encrypted' } }));
    const sw = screen.getByRole('switch');
    expect(sw).toHaveAttribute('aria-disabled', 'true');
    expect(sw).not.toBeDisabled();
    expect(sw).toHaveAccessibleDescription('Encrypted: cannot be played');
    fireEvent.click(sw);
    expect(onListen).not.toHaveBeenCalled();
  });

  it('"Read the text" puts a copy that stays as it was in a focused paragraph', () => {
    const { rerender } = renderWithIntl(view());
    fireEvent.click(screen.getByRole('button', { name: 'Read the text' }));
    const copy = screen.getByTestId('sdr-audio-text-copy');
    expect(copy).toHaveTextContent('Now: The Artist – A Song');
    expect(copy).toHaveFocus();
    rerender(view({ nowPlaying: { ...NOW, dls: 'Next: News' } }));
    expect(screen.getByTestId('sdr-audio-text-copy')).toHaveTextContent('Now: The Artist – A Song');
    expect(screen.getByText('Next: News')).toBeInTheDocument();
  });

  it('a slideshow is an image named by the service', () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4).fill(200);
    renderWithIntl(view({ nowPlaying: { ...NOW, slideshow: { width: 4, height: 4, rgba } } }));
    expect(screen.getByRole('img', { name: 'Radio Jeden slideshow' })).toBeInTheDocument();
  });

  it('with nothing chosen it says how to start', () => {
    renderWithIntl(view({ nowPlaying: null, row: null }));
    expect(screen.getByText('Choose a service in the table and press Listen.')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

// Updates come from inside the tree (as the output store would bring them), not through rerender.
const control = {};
function Harness() {
  const [state, setState] = useState({ shown: false, dls: 'a' });
  control.set = setState;
  return (
    <SurfaceShownProvider value={state.shown}>
      <AudioView nowPlaying={state.dls === null ? { ...NOW } : { ...NOW, dls: state.dls }} row={ROW} ensemble={ENSEMBLE} listen={false} canListen onListen={noop} name="DAB+" />
    </SurfaceShownProvider>
  );
}
const noop = () => {};

describe('the audio view\'s renders', () => {
  it('renders nothing for new output while hidden, renders when shown (positive control), and nothing for the same values again', async () => {
    renderWithIntl(<Harness />);
    await act(async () => { await Promise.resolve(); });
    const hidden = counts.n;
    for (let i = 0; i < 10; i++) act(() => control.set({ shown: false, dls: `hidden ${i}` }));
    expect(counts.n - hidden).toBe(0);
    act(() => control.set({ shown: true, dls: 'shown 0' }));
    const shown = counts.n;
    expect(shown).toBeGreaterThan(hidden);
    for (let i = 1; i < 5; i++) act(() => control.set({ shown: true, dls: `shown ${i}` }));
    expect(counts.n - shown).toBeGreaterThan(0);
    // The same values as a new object each publish (the snapshot is new every time): no render of the facts.
    act(() => control.set({ shown: true, dls: null }));
    const same = counts.n;
    for (let i = 0; i < 5; i++) act(() => control.set({ shown: true, dls: null, tick: i }));
    expect(counts.n - same).toBe(0);
  });
});
