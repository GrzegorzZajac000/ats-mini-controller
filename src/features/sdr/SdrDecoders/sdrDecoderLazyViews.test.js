// App code (not a port).
// The card's one lazy-views table. An `image`
// whose output has planes renders the lazy LrptView, an `image`
// without planes stays on the static ImageView (SSTV, WEFAX unchanged), and
// `passes` renders the lazy PassView with the stored elements and the
// service's setters. The views get the card's own ImageView, DecoderTable
// and LocatorForm as props (no new shared chunk).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';

const read = name => readFileSync(join(dirname(fileURLToPath(import.meta.url)), name), 'utf8');
const seen = vi.hoisted(() => ({ lrpt: null, passes: null, channels: null }));
vi.mock('../SdrDecoderViews/LrptView', () => ({
  default: props => {
    seen.lrpt = props;
    return <button type="button" onClick={() => props.onSave?.(new Blob(['x']), 'rgb')}>lrpt stub</button>;
  },
}));
vi.mock('../SdrDecoderViews/PassView', () => ({
  default: props => {
    seen.passes = props;
    return <p>passes stub</p>;
  },
}));
vi.mock('./ChannelList', () => ({
  default: props => {
    seen.channels = props;
    return <p>channels stub</p>;
  },
}));
const output = { current: null };
vi.mock('./useDecoders', async () => ({
  ...(await vi.importActual('./useDecoders')),
  useDecoderOutput: () => output.current,
}));
const { default: DecoderCard } = await import('./DecoderCard');
const { default: ImageView } = await import('../SdrDecoderViews/ImageView');
const { default: DecoderTable } = await import('../SdrDecoderViews/DecoderTable');
const { LocatorForm } = await import('../SdrDecoderViews/MapView');
const { default: S } = await import('./DecodersTab.module.scss');
const { DECODERS } = await import('@/sdr/decoders/registry');

const RUN = Object.freeze({ id: 'meteor', legalClass: 'L0', tap: 'iq', status: 'decoding', rateHz: 150_000, runsIn: 'worker', msgsPerSec: 0, drops: 0, cpuShare: 0 });
const INFO = Object.freeze({ id: 'meteor', tap: 'iq', family: 'weather', views: ['image', 'passes'], exports: ['png', 'csv'], needs: { tap: 'iq', rateHz: 150_000, orbit: true } });
const PLANES = Object.freeze({ apid64: Object.freeze({ width: 8, lines: 8, data: new Uint8Array(64) }) });
const TABLE = Object.freeze({ columns: [{ key: 'satellite', labelKey: 'SdrDecoderMeteor.columns.satellite', kind: 'text' }], rows: [] });

afterEach(() => {
  seen.lrpt = null;
  seen.passes = null;
  seen.channels = null;
  vi.restoreAllMocks();
});

const card = (props = {}) => (
  <DecoderCard run={RUN} info={INFO} name="Meteor-M LRPT" target="VFO A · 137.900 MHz" receiverGrid="KO02md" onSetReceiver={() => {}} onStop={() => {}} {...props} />
);

describe('the lazy views map', () => {
  it('an image with planes loads LrptView with the planes, the state and the card\'s ImageView', async () => {
    output.current = { id: 'meteor', legalClass: 'L0', status: 'decoding', atMs: 1, view: { lrpt: { status: 'decoding' }, table: TABLE }, planes: PLANES, truncated: true };
    renderWithIntl(card());
    expect(await screen.findByRole('button', { name: 'lrpt stub' })).toBeInTheDocument();
    expect(seen.lrpt.planes).toBe(PLANES);
    expect(seen.lrpt.truncated).toBe(true);
    expect(seen.lrpt.lrpt).toEqual({ status: 'decoding' });
    expect(seen.lrpt.Picture).toBe(ImageView);
    expect(seen.lrpt.name).toBe('Meteor-M LRPT');
  });

  it('a composite saves as ats-sdr-meteor-<composite>-<stamp>.png', async () => {
    output.current = { id: 'meteor', legalClass: 'L0', status: 'decoding', atMs: 1, view: { lrpt: { status: 'decoding' } }, planes: PLANES };
    globalThis.URL.createObjectURL ??= () => 'blob:x';
    globalThis.URL.revokeObjectURL ??= () => {};
    const names = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() { names.push(this.download); });
    const { unmount } = renderWithIntl(card());
    fireEvent.click(await screen.findByRole('button', { name: 'lrpt stub' }));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^ats-sdr-meteor-rgb-\d{8}T\d{6}Z\.png$/);
    unmount();
  });

  it('an image without planes stays on the static ImageView (SSTV unchanged)', () => {
    output.current = { id: 'sstv', legalClass: 'L0', status: 'decoding', atMs: 1, view: { image: { width: 4, height: 4, lines: 2, rgba: new Uint8ClampedArray(64), meta: { mode: 'Robot 36' } } } };
    renderWithIntl(card({ run: { ...RUN, id: 'sstv', runsIn: 'main' }, info: { ...INFO, id: 'sstv', views: ['image'] }, name: 'SSTV' }));
    expect(screen.getByRole('img')).toHaveAccessibleName(/^SSTV\. Robot 36 image/);
    expect(seen.lrpt).toBeNull();
  });

  it('passes loads PassView with the table, the receiver, the elements and the setters', async () => {
    output.current = { id: 'meteor', legalClass: 'L0', status: 'decoding', atMs: 1234, view: { table: TABLE, receiver: { grid: 'KO02md' }, tle: { count: 1, oldestEpochMs: 1 } } };
    const onSetTle = vi.fn();
    const onFetchTle = vi.fn();
    renderWithIntl(card({ tleText: '1 …', onSetTle, onFetchTle }));
    fireEvent.click(screen.getByRole('button', { name: 'Passes' }));
    expect(await screen.findByText('passes stub')).toBeInTheDocument();
    expect(seen.passes).toMatchObject({ table: TABLE, receiver: { grid: 'KO02md' }, tle: { count: 1, oldestEpochMs: 1 }, receiverGrid: 'KO02md', tleText: '1 …', nowMs: 1234 });
    expect(seen.passes.onSetTle).toBe(onSetTle);
    expect(seen.passes.onFetchTle).toBe(onFetchTle);
    expect(seen.passes.Table).toBe(DecoderTable);
    expect(seen.passes.Locator).toBe(LocatorForm);
  });
});

// The ISM sensor control and the channel list are lazy
// parts in the same table. The card imports neither; each is its own chunk,
// mounted only when the card needs it, and gets the card's stylesheet
// module as a prop (the lazy-part import trap: a lazy part must not import a module
// only the decoders chunk has).
describe('the lazy parts', () => {
  const ISM_RUN = Object.freeze({ ...RUN, id: 'ism', runsIn: 'main' });
  const ISM_INFO = Object.freeze({ id: 'ism', tap: 'iq', family: 'ism', views: ['list'], exports: [], needs: { tap: 'iq', rateHz: 250_000 } });
  const NAV_RUN = Object.freeze({ ...RUN, id: 'navtex', runsIn: 'main', channels: Object.freeze([Object.freeze({ freqHz: 518_000, outside: false })]) });
  const NAV_INFO = Object.freeze({ id: 'navtex', tap: 'iq', family: 'maritime', views: ['list'], exports: [], needs: { tap: 'iq', rateHz: 2000, channels: { max: 3, spanHz: 60_000 } } });

  it('the ISM card mounts no "mine" control and the card takes no ismMine props', async () => {
    output.current = { id: 'ism', legalClass: 'L0', status: 'decoding', atMs: 1, view: { list: { rows: [{ key: 'a', atMs: 1, text: 'x' }], dropped: 0 } } };
    renderWithIntl(card({ run: ISM_RUN, info: ISM_INFO, name: 'ISM' }));
    await new Promise(r => { setTimeout(r, 30); });
    expect(document.querySelector('[data-decoder-id="ism"]')).not.toBeNull();
    expect(screen.queryByText(/\bmine\b/i)).toBeNull();
    const src = read('DecoderCard.js');
    expect(src).not.toMatch(/ismMine|IsmMine/);
  });

  it('channels: a multi-channel run with channels mounts the lazy list with S, the channels, info and a Remove that names the run', async () => {
    output.current = { id: 'navtex', legalClass: 'L0', status: 'decoding', atMs: 1, view: { list: { rows: [], dropped: 0 } } };
    const onRemoveChannel = vi.fn();
    renderWithIntl(card({ run: NAV_RUN, info: NAV_INFO, name: 'NAVTEX', onRemoveChannel }));
    expect(await screen.findByText('channels stub')).toBeInTheDocument();
    expect(seen.channels.S).toBe(S);
    expect(seen.channels.channels).toBe(NAV_RUN.channels);
    expect(seen.channels.info).toBe(NAV_INFO);
    expect(seen.channels.name).toBe('NAVTEX');
    seen.channels.onRemove(518_000);
    expect(onRemoveChannel).toHaveBeenCalledWith('navtex', 518_000);
  });

  it('channels: no needs.channels, or no channels yet, loads nothing', async () => {
    output.current = { id: 'navtex', legalClass: 'L0', status: 'decoding', atMs: 1, view: { list: { rows: [], dropped: 0 } } };
    renderWithIntl(card({ run: NAV_RUN, info: { ...NAV_INFO, needs: { tap: 'iq', rateHz: 2000 } }, name: 'A' }));
    renderWithIntl(card({ run: { ...NAV_RUN, channels: [] }, info: NAV_INFO, name: 'B' }));
    await new Promise(r => { setTimeout(r, 30); });
    expect(seen.channels).toBeNull();
  });

  it('the card imports no part statically; both are in the lazy table (the ISM control is gone)', () => {
    const src = read('DecoderCard.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/^import .* from '\.\/(ChannelList|DecoderSettings)'/m);
    expect(src).toMatch(/settings: \(\) => import\('\.\/DecoderSettings'\)/);
    expect(src).toMatch(/channels: \(\) => import\('\.\/ChannelList'\)/);
    expect(src).not.toMatch(/IsmMineControl/);
  });
});

describe('the lazy-part import trap (the lazy parts import nothing only the decoders chunk has)', () => {
  const strip = name => read(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const specs = name => [...strip(name).matchAll(/(?:import\s[^;]*?from\s*|import\()\s*'([^']+)'/g)].map(m => m[1]);
  const ALLOWED = new Set(['react', 'next-intl', 'lucide-react', '@/ui/Button/Button', '../useSdrFormat']);

  it.each(['ChannelList.js', 'DecoderSettings.js'])('%s imports only shared modules', name => {
    const bad = specs(name).filter(s => !ALLOWED.has(s));
    expect(bad).toEqual([]);
  });

  it('positive control: the same reader sees the card\'s stylesheet and the join rule\'s home', () => {
    expect(specs('DecoderCard.js')).toContain('./DecodersTab.module.scss');
    expect(specs('AddDecoderMenu.js')).toContain('./channelJoin');
    expect(specs('AddDecoderMenu.js')).not.toContain('./ChannelList');
  });

  it('channelJoin.js is pure (no imports)', () => {
    expect(specs('channelJoin.js')).toEqual([]);
  });
});

describe('the namespace\'s own notes (generic)', () => {
  const VOR_RUN = Object.freeze({ ...RUN, id: 'vor', runsIn: 'main' });
  const VOR_INFO = Object.freeze({ id: 'vor', tap: 'iq', family: 'aviation', views: ['list'], exports: [], needs: { tap: 'iq', rateHz: 250_000 } });
  const NEED = /Set your locator to see the station name and distance/;

  it('needLocator shows while the receiver locator is empty, and not once it is set', () => {
    output.current = null;
    const { unmount } = renderWithIntl(card({ run: VOR_RUN, info: VOR_INFO, name: 'VOR', receiverGrid: '' }));
    expect(screen.getByText(NEED)).toBeInTheDocument();
    unmount();
    renderWithIntl(card({ run: VOR_RUN, info: VOR_INFO, name: 'VOR', receiverGrid: 'JO91ab' }));
    expect(screen.queryByText(NEED)).toBeNull();
  });

  it('no card shows a live-only note any more (sarsat, pocsag, dmr)', () => {
    output.current = null;
    for (const id of ['sarsat', 'pocsag', 'dmr']) {
      const { unmount } = renderWithIntl(card({ run: { ...VOR_RUN, id }, info: { ...VOR_INFO, id }, name: id }));
      expect(screen.queryByText(/shown here only|live only|not exported/i)).toBeNull();
      unmount();
    }
  });

  it('an entry whose namespace has neither shows neither (aprs); needLocator is not shown to an entry without the key (sarsat)', () => {
    output.current = null;
    renderWithIntl(card({ run: { ...VOR_RUN, id: 'aprs' }, info: { ...VOR_INFO, id: 'aprs' }, name: 'APRS', receiverGrid: '' }));
    expect(screen.queryByText(NEED)).toBeNull();
    expect(screen.queryByText(/shown here only/i)).toBeNull();
  });
});

describe('Export on every run, the former L1 group included', () => {
  it.each(['pocsag', 'dmr', 'tetra', 'dtmf'])('%s: the card has an Export menu with CSV and JSON', async id => {
    const entry = DECODERS.find(e => e.id === id);
    expect(entry.exports).toEqual(expect.arrayContaining(['csv', 'json']));
    output.current = { id, legalClass: 'L0', status: 'decoding', atMs: 1, view: { list: { rows: [{ key: 'r1', atMs: 1_700_000_000_000, freqHz: 466_075_000, text: 'msg' }], dropped: 0 } } };
    const info = { id, tap: entry.needs.tap, family: entry.family, views: entry.views, exports: entry.exports, needs: entry.needs };
    renderWithIntl(card({ run: { ...RUN, id, runsIn: entry.runsIn, tap: entry.needs.tap }, info, name: id }));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByRole('button', { name: /^CSV/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^JSON/ })).toBeInTheDocument();
  });
});
