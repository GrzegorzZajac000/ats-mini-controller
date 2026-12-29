/* Contract: no developer wording, no dead controls. The decoders are
 * built now: the production registry offers seven, so every decoder entry
 * point shows (the Output tab, Radio tools, the More tile, "Decode here",
 * the D key and its line, the connect card's line), and each one's empty
 * state is still not pending; with nothing to offer they hide again (the
 * negative control). The probe stays e2e-only.
 * Original contract: "Arrives later in this delivery" (`SdrStatus.pending`) has left
 * the product: the key is gone from the four locales and no SDR file reads
 * it. Features not built yet are hidden until they are built: the Output
 * tabs Decoder and Signal history, Radio tools' Decoders, Wideband survey,
 * Signal history and Share, the matching More tiles, the actions menu's
 * "Decode here", the D shortcut and its line, Calibrate's reference list,
 * and the connect card's "Open an IQ file" (with its wrong toast,
 * `SdrConnect.usbOnlyNote`). */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { useMorePanels } from '@/shell/morePanelsStore';
import { setMedia } from '../setup/browserStubs';
import { renderWithDevice } from '../utils/contexts';
import { DECODERS, visibleDecoders } from '@/sdr/decoders/registry';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import SdrCenterColumn from '@/features/sdr/SdrCenterColumn/SdrCenterColumn';
import SdrConnectCard from '@/features/sdr/SdrConnectCard/SdrConnectCard';
import CalibrateDialog from '@/features/sdr/SdrSettingsRail/CalibrateDialog';
import SdrShortcuts from '@/features/sdr/SdrShortcuts/SdrShortcuts';
import SpectrumActions from '@/features/sdr/SdrSpectrum/SpectrumActions';
import SdrToolsMenu from '@/features/sdr/SdrStatusBar/SdrToolsMenu';
import SdrWorkspace from '@/features/sdr/SdrWorkspace/SdrWorkspace';

const ROOT = process.cwd();
const LOCALES = ['en', 'pl', 'de', 'it'];
const messages = (locale, ns) => JSON.parse(readFileSync(path.join(ROOT, `src/i18n/messages/${locale}/${ns}.json`), 'utf8'));
// Comment-stripped: prose explaining a removed read cannot satisfy the pin.
const read = rel => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const sourceFiles = dir => readdirSync(path.join(ROOT, dir)).flatMap(name => {
  const rel = path.join(dir, name);
  if (statSync(path.join(ROOT, rel)).isDirectory()) return sourceFiles(rel);
  return /\.js$/.test(name) && !/\.test\.js$/.test(name) ? [rel] : [];
});

// What a hidden feature would show, at the start of a control's or a list
// item's text. No word boundary after it: a menu item's text runs straight
// into its description ("DecodersADS-B, AIS…"), where \b never matches.
const HIDDEN = [/^Signal history/, /^Wideband survey/, /^Share this receiver/];
const DECODER_ENTRY = [/^Decoders?/, /^Decode here/];
const PRODUCTION_IDS = ['cw', 'rtty', 'sstv', 'ft8', 'tones', 'aprs', 'ais', 'adsb', 'navtex', 'dsc', 'dscHf', 'wefax', 'psk31', 'ft4', 'ism', 'wspr', 'dab', 'meteor', 'vor', 'sarsat', 'elt', 'packet9600', 'ncdxf',
  'aviationSelcal', 'twoTone', 'same', 'timeSignal',
  // The former L1 group is a production group like any other (no flag).
  'dtmf', 'pocsag', 'acars', 'vdl2', 'selcall', 'dmr', 'tetra', 'dpmr', 'dstar'];
const PENDING = 'Arrives later in this delivery';

const savedService = { status: sdrService.status, error: sdrService.error, radio: sdrService.radio };
afterEach(() => {
  Object.assign(sdrService, savedService);
  delete navigator.userAgentData;
});

const running = () => {
  sdrService.status = SDR_STATUS.RUNNING;
  sdrService.error = null;
  sdrService.radio = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
};
const names = () => [...document.querySelectorAll('button, [role="tab"], [role="menuitem"], li, [data-id]')]
  .map(el => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim());
const expectNoHidden = (hidden = HIDDEN) => {
  for (const name of names()) for (const re of hidden) expect(name, `"${name}" is a hidden feature`).not.toMatch(re);
  expect(document.body).not.toHaveTextContent(PENDING);
};
const outputTabs = () => within(screen.getByRole('tablist', { name: 'Output' })).getAllByRole('tab').map(tab => tab.textContent.replace(/\s*\d+$/, ''));
const MORE_IDS = ['recordings', 'calibrate', 'deviceInfo', 'stations', 'preferences', 'logbook'];

describe('SdrStatus.pending is gone', () => {
  it.each(LOCALES)('%s: SdrStatus has no `pending` key', locale => {
    expect(messages(locale, 'SdrStatus')).not.toHaveProperty('pending');
  });

  it('no file under src/features/sdr reads it', () => {
    const readers = [];
    for (const file of sourceFiles('src/features/sdr')) {
      const source = read(file);
      if (/['"`]SdrStatus\.pending['"`]/.test(source)) readers.push(file);
      for (const [, name] of source.matchAll(/\b(\w+)\s*=\s*useTranslations\(\s*['"]SdrStatus['"]\s*\)/g)) {
        if (new RegExp(`\\b${name}(?:\\.raw)?\\(\\s*['"\`]pending['"\`]`).test(source)) readers.push(file);
      }
    }
    expect(readers).toEqual([]);
  });
});

describe('the production registry', () => {
  // Read as the unit tests load it (no e2e flag; resetting the module
  // registry here would split SdrProvider's context from the lazy tab's).
  it('offers every production decoder, all of class L0, and no probe without the e2e flag', () => {
    expect(process.env.NEXT_PUBLIC_SDR_DECODER_PROBE ?? '').not.toBe('1');
    expect(DECODERS.map(e => e.id)).toEqual(PRODUCTION_IDS);
    expect(visibleDecoders().map(e => e.id)).toEqual(PRODUCTION_IDS);
    expect(DECODERS.every(e => e.legalClass === 'L0')).toBe(true);
  });

  it('the L1 flag is gone (registry, next.config, package.json); the probe and gallery flags stay defined', () => {
    const raw = rel => readFileSync(path.join(ROOT, rel), 'utf8');
    for (const rel of ['src/sdr/decoders/registry.js', 'next.config.mjs', 'package.json']) {
      expect(raw(rel), rel).not.toContain('NEXT_PUBLIC_SDR_DECODER_L1');
    }
    // Turbopack folds process.env.X === '1' only when X is defined in next.config's env (docs/architecture/bundle-size.md).
    const config = read('next.config.mjs');
    expect(config).toMatch(/\bNEXT_PUBLIC_SDR_DECODER_PROBE\s*:/);
    expect(config).toMatch(/\bNEXT_PUBLIC_UI_GALLERY\s*:/);
  });

  it('the service lists them', () => {
    expect(sdrService.listDecoders().map(item => item.id)).toEqual(PRODUCTION_IDS);
  });
});

describe('the decoders are built: every entry point shows, and nothing is pending', () => {
  it('the Output bar has Decoders after RDS, no Signal history; the Decoders tab\'s empty state is not pending', async () => {
    // Collapsed only on a phone (open for good from tablet up).
    setMedia({ [MOBILE_QUERY]: true });
    const { user, unmount } = renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    expectNoHidden();
    await user.click(screen.getByRole('button', { name: 'Show output panel' }));
    expectNoHidden();
    unmount();
    setMedia({ [MOBILE_QUERY]: false });
    const second = renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    // Events is built: the waterfall marks' text twin.
    expect(outputTabs()).toEqual(['Signals in view', 'Events', 'RDS', 'Decoders', 'Recordings']);
    await second.user.click(screen.getByRole('tab', { name: 'Decoders' }));
    const tab = await screen.findByTestId('sdr-decoders', {}, { timeout: 5000 });
    expect(tab).toHaveTextContent('No decoder is running. Add one to read what this receiver hears.');
    expectNoHidden();
  });

  it('Radio tools lists Decoders right after Scanner, and no Wideband survey, Signal history or Share, even on a desktop', async () => {
    running();
    Object.defineProperty(navigator, 'userAgentData', { value: { mobile: false }, configurable: true });
    const { user } = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    await user.click(screen.getByRole('button', { name: 'Radio tools' }));
    expectNoHidden();
    const items = [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(name => /^(Scanner|Decoders)/.test(name));
    expect(items.map(name => name.match(/^(Scanner|Decoders)/)[1])).toEqual(['Scanner', 'Decoders']);
    // By each item's own name too (an available item's name is its label
    // and its description; an unavailable one's is its label).
    for (const name of [/^Wideband survey/, /^Signal history/, /^Share this receiver/]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('the phone More sheet begins with the decoders tile, then the others', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    running();
    function Probe() {
      const tiles = useMorePanels();
      return <ul>{tiles.map(tile => <li key={tile.id} data-id={tile.id}>{tile.label}{tile.disabledReason ?? ''}</li>)}</ul>;
    }
    renderWithDevice(<><Probe /><SdrWorkspace /></>, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    const ids = [...document.querySelectorAll('li[data-id]')].map(li => li.dataset.id);
    expect(ids).toEqual(['decoders', ...MORE_IDS]);
    expectNoHidden();
    setMedia({ [MOBILE_QUERY]: false });
  });

  it('the spectrum actions menu ends with "Decode here"', () => {
    renderWithDevice(
      <SpectrumActions open freqHz={145_500_000} anchor={{ x: 0, y: 0, bounds: { left: 0, top: 0, right: 1000, bottom: 600 } }} returnFocusRef={{ current: null }} onClose={() => {}} />,
      { wrapper: SdrProvider },
    );
    expect([...screen.getByTestId('sdr-spectrum-actions').querySelectorAll('button')].map(b => b.textContent)).toEqual([
      'Tune here', 'Add a VFO here', 'Bookmark 145.500 MHz', 'Add a marker here', 'Decode here',
    ]);
    expectNoHidden();
  });

  it('D opens the Decoders tab and the shortcuts list has its line', async () => {
    running();
    const seen = [];
    const onOpen = payload => seen.push(payload);
    eventBus.on('sdrOpenOutput', onOpen);
    renderWithDevice(<SdrShortcuts />, { wrapper: SdrProvider });
    fireEvent.keyDown(document.body, { key: 'd' });
    eventBus.off('sdrOpenOutput', onOpen);
    expect(seen).toEqual([{ tab: 'decoders' }]);
    act(() => eventBus.emit('sdrOpenShortcuts'));
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect([...dialog.querySelectorAll('kbd')].map(k => k.textContent)).toContain('D');
    expectNoHidden();
  });

  it.each(LOCALES)('%s: the shortcuts list carries no D row but the decoders\' own, flagged (shown only while a decoder exists)', locale => {
    const rows = messages(locale, 'SdrShortcuts').groups.flatMap(group => group.rows);
    expect(rows.filter(row => row.keys.includes('D') && row.decoders !== true)).toEqual([]);
    expect(rows.filter(row => row.decoders === true).map(row => row.keys)).toEqual([['D']]);
  });

  it('Calibrate offers only the known carrier: no reference list, no pending line', () => {
    running();
    renderWithDevice(<CalibrateDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    const dialog = screen.getByRole('dialog', { name: 'Calibrate frequency correction' });
    expect(within(dialog).queryByText('Paging / DAB / GSM list')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(PENDING);
    // The reference field is still the way in.
    expect(within(dialog).getByRole('textbox', { name: 'Reference' })).toBeInTheDocument();
  });
});

// The negative control: with nothing to offer (an empty list) every decoder
// entry point hides again.
describe('with no decoder to offer, every decoder entry point hides', () => {
  beforeEach(() => { vi.spyOn(sdrService, 'listDecoders').mockReturnValue(Object.freeze([])); });
  afterEach(() => vi.restoreAllMocks());
  const hiddenAll = [...HIDDEN, ...DECODER_ENTRY];

  it('no Decoders tab', () => {
    renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    expect(outputTabs()).toEqual(['Signals in view', 'Events', 'RDS', 'Recordings']);
    expectNoHidden(hiddenAll);
  });

  it('no Radio tools item, no More tile, no "Decode here", D unbound', async () => {
    running();
    const tools = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    await tools.user.click(screen.getByRole('button', { name: 'Radio tools' }));
    expect(screen.queryByRole('button', { name: /^Decoders/ })).not.toBeInTheDocument();
    tools.unmount();
    setMedia({ [MOBILE_QUERY]: true });
    function Probe() {
      const tiles = useMorePanels();
      return <ul>{tiles.map(tile => <li key={tile.id} data-id={tile.id}>{tile.label}</li>)}</ul>;
    }
    const more = renderWithDevice(<><Probe /><SdrWorkspace /></>, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    expect([...document.querySelectorAll('li[data-id]')].map(li => li.dataset.id)).toEqual(MORE_IDS);
    more.unmount();
    setMedia({ [MOBILE_QUERY]: false });
    const actions = renderWithDevice(
      <SpectrumActions open freqHz={145_500_000} anchor={{ x: 0, y: 0, bounds: { left: 0, top: 0, right: 1000, bottom: 600 } }} returnFocusRef={{ current: null }} onClose={() => {}} />,
      { wrapper: SdrProvider },
    );
    expectNoHidden(hiddenAll);
    actions.unmount();
    const { control } = renderWithDevice(<SdrShortcuts />, { wrapper: SdrProvider });
    const seen = [];
    const onOpen = payload => seen.push(payload);
    eventBus.on('sdrOpenOutput', onOpen);
    fireEvent.keyDown(document.body, { key: 'd' });
    eventBus.off('sdrOpenOutput', onOpen);
    expect(seen).toEqual([]);
    expect(control.toast.showToast).not.toHaveBeenCalled();
  });
});

describe('the connect card has no IQ-file dead end', () => {
  // The IQ-file button is a working way
  // in (the open flow, sdrIqFileDialog.test.js), never a pending one.
  it('"Open an IQ file" is a working button, and the what-is card lists the decoders that are built', () => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null });
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    expect(screen.getByRole('button', { name: 'Open an IQ file' })).not.toHaveAttribute('aria-disabled');
    expectNoHidden();
    const line = within(screen.getByTestId('sdr-connect')).getByText(/^Decoders:/);
    expect(line).toHaveTextContent('Decoders: CW, RTTY, SSTV, FT8, CTCSS and DCS tones, APRS, AIS, aircraft (ADS-B)');
    // The line is copy; it names only the decoders it lists today.
    expect(screen.getByTestId('sdr-connect')).not.toHaveTextContent(/POCSAG|ACARS|DAB/);
  });

  it.each(LOCALES)('%s: the what-is text and the decoders line name only what decodes (ADS-B; no POCSAG, ACARS or DAB)', locale => {
    const connect = messages(locale, 'SdrConnect');
    expect(connect.aboutBody).not.toMatch(/decod|ADS-B|AIS|DAB/i);
    for (const name of ['CW', 'RTTY', 'SSTV', 'FT8', 'CTCSS', 'DCS', 'APRS', 'AIS', 'ADS-B']) expect(connect.features.decoders).toContain(name);
    expect(connect.features.decoders).not.toMatch(/POCSAG|ACARS|DAB/);
  });

  it('nor in the no-WebUSB state: the alert points at the IQ-file way, which the card really offers', () => {
    // The alert once had to promise no IQ files (no dead end). A
    // file opens without WebUSB now, so the alert says so, and the promise
    // holds only if the card's own file button is there and usable.
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'no-usb' } });
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    const alert = screen.getByTestId('sdr-error-no-usb');
    expect(within(alert).queryByRole('button', { name: /IQ file/i })).not.toBeInTheDocument();
    expect(alert).toHaveTextContent('You can still open an IQ file.');
    const button = within(screen.getByTestId('sdr-connect')).getByRole('button', { name: 'Open an IQ file' });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-disabled');
  });

  it.each(LOCALES)('%s: SdrConnect.usbOnlyNote and openIq are gone', locale => {
    const connect = messages(locale, 'SdrConnect');
    expect(connect).not.toHaveProperty('usbOnlyNote');
    expect(connect).not.toHaveProperty('openIq');
  });
});
