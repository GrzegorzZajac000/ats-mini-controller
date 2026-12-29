// App code (not a port). The device abstraction: the SDR panels outside the
// settings rail gate their rows and ranges on the source's capabilities
// (useSdrCapabilities), not on the RTL2832U, an R8xx tuner or a Blog V4.
// Each surface is rendered with a capabilities literal of a receiver that is
// not an RTL stick (three rates, no gain stages, no bias-T, no HF path, no
// tools, cs16 samples, tuning up to 6 GHz, reached over a network socket)
// and must drop or change what that receiver lacks; with the RTL
// descriptor each renders as before (the surfaces' own tests stay
// unchanged and green). The scan form's range
// is the last describe.
import { useContext } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { freezeCapabilities, validateCapabilities } from '@/sdr/sources/capabilities.js';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import { getSearchSources } from '@/shell/search/searchSources';
import { useMorePanels } from '@/shell/morePanelsStore';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { resetMedia, setMedia } from '../setup/browserStubs';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import { renderWithDevice } from '../utils/contexts';

// The capabilities the panels see: the live hook's answer, or the test's
// literal. The live hook still runs, so the hook order never changes.
const caps = vi.hoisted(() => ({ value: null }));
vi.mock('@/features/sdr/useSdrCapabilities', async original => {
  const real = await original();
  const useSdrCapabilities = () => {
    const live = real.useSdrCapabilities();
    return caps.value ?? live;
  };
  return { ...real, useSdrCapabilities, default: useSdrCapabilities };
});

// The driver catalog as the connect card reads it: the real one, or the
// real one plus the test's drivers.
const catalog = vi.hoisted(() => ({ extra: [] }));
vi.mock('@/sdr/sources/catalog.js', async original => {
  const real = await original();
  return {
    ...real,
    get DRIVERS() { return [...real.DRIVERS, ...catalog.extra]; },
  };
});

// The logbook panel, reduced to the control context the SDR dialog hands it.
const logbook = vi.hoisted(() => ({ ctx: null }));
vi.mock('@/components/LogbookPanel/LogbookPanel', async () => {
  const { DeviceControlContext } = await import('@/context/DeviceControlContext');
  return {
    default: function LogbookContext() {
      logbook.ctx = useContext(DeviceControlContext);
      return null;
    },
  };
});

const { DRIVERS } = await import('@/sdr/sources/catalog.js');
const { default: DeviceInfoDialog } = await import('@/features/sdr/SdrSettingsRail/DeviceInfoDialog');
const { default: SdrToolsMenu } = await import('@/features/sdr/SdrStatusBar/SdrToolsMenu');
const { default: SdrStatusBar, lowerRateFor } = await import('@/features/sdr/SdrStatusBar/SdrStatusBar');
const { default: SdrConnectionMenu } = await import('@/features/sdr/SdrStatusBar/SdrConnectionMenu');
const { default: SdrLogbookDialog } = await import('@/features/sdr/SdrStatusBar/SdrLogbookDialog');
const { default: SdrConnectCard } = await import('@/features/sdr/SdrConnectCard/SdrConnectCard');
const { useSdrMoreTiles } = await import('@/features/sdr/sdrSheets');
const { default: useSdrSearch } = await import('@/features/sdr/useSdrSearch');
const { default: ScanForm } = await import('@/features/sdr/SdrSidePanel/ScannerTab/ScanForm');
const { default: FreqSpinbutton } = await import('@/features/sdr/SdrTuning/FreqSpinbutton');
const { default: SdrTuneSheet } = await import('@/features/sdr/SdrTuneSheet/SdrTuneSheet');
const { default: BookmarkDialog } = await import('@/features/sdr/SdrSidePanel/BookmarkDialog');
const { default: CalibrateDialog } = await import('@/features/sdr/SdrSettingsRail/CalibrateDialog');

/** A receiver that is not an RTL stick. */
const OTHER = freezeCapabilities({
  driverId: 'other',
  transport: 'websocket',
  label: 'Acme One',
  chip: 'AD9361',
  basicMode: false,
  tunable: true,
  ranges: [{ fromHz: 1_000_000, toHz: 6_000_000_000 }],
  maxTuneHz: 6_000_000_000,
  sampleRates: [250_000, 1_000_000, 3_000_000],
  defaultSampleRate: 1_000_000,
  unstableAboveHz: null,
  sampleFormat: 'cs16',
  retuneSettleMs: 5,
  dcSpike: false,
  gain: { auto: false, manual: { minDb: 0, maxDb: 60, stepDb: 1 }, stages: [] },
  hf: null,
  biasT: null,
  ppm: false,
  digitalAgc: false,
  bandwidth: null,
  tcxo: false,
  tools: {},
  playback: null,
});

const OTHER_INFO = Object.freeze({
  label: 'Acme One', manufacturer: 'Acme', serialNumber: 'A1', vendorId: 0x1d50, productId: 0x6089, tuner: 'AD9361', basicMode: false, biasTForced: null,
});
const V4_INFO = Object.freeze({
  label: 'Blog V4', manufacturer: 'RTLSDRBlog', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838, tuner: 'R828D', basicMode: false, biasTForced: null,
});
const V4 = rtlsdrCapabilities(V4_INFO, { hfMode: 'auto' });

const FIELDS = ['status', 'error', 'deviceInfo', 'radio'];
const saved = {};
beforeEach(() => {
  for (const field of FIELDS) saved[field] = sdrService[field];
  saved.settings = { ...sdrService.settings };
});
afterEach(() => {
  for (const field of FIELDS) sdrService[field] = saved[field];
  sdrService.settings = { ...saved.settings };
  caps.value = null;
  catalog.extra = [];
  logbook.ctx = null;
  eventBus.emit('sdrHealth', { stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } });
});

function running(info) {
  sdrService.status = SDR_STATUS.RUNNING;
  sdrService.error = null;
  sdrService.deviceInfo = { ...info };
  sdrService.radio = { isBiasTeeEnabled: () => false, getDevice: () => null, getSampleRate: () => sdrService.settings.sampleRate };
}

describe('the test literal', () => {
  it('should be a valid descriptor, unlike the RTL one in every gated field', () => {
    expect(() => validateCapabilities(OTHER)).not.toThrow();
    expect(OTHER.gain.stages).toEqual([]);
    expect([OTHER.hf, OTHER.biasT, OTHER.bandwidth]).toEqual([null, null, null]);
    expect(OTHER.tools).toEqual({});
    expect(RTLSDR_STATIC_CAPABILITIES.tools.calibrate).toBe(true);
  });
});

describe('DeviceInfoDialog', () => {
  const renderDialog = () => renderWithDevice(<DeviceInfoDialog open onClose={() => {}} />, { wrapper: SdrProvider });

  it('should show no USB test and no EEPROM for a source without those tools, and never run a sweep', async () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    const sweep = vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Acme One' });
    expect(sweep).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole('heading', { name: 'USB throughput test' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('table')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Run the test again' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Save EEPROM dump' })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/EEPROM/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('should list what the source reaches from its ranges, and none of the RTL front end\'s facts', async () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Acme One' });
    expect(within(dialog).getByText('1 MHz – 6.000 GHz')).toBeInTheDocument();
    for (const text of [/^HF via/, /^Bias-T/, /Auto notch/, /gain steps/, /offset tuning/, /^28\.8 MHz/]) {
      expect(within(dialog).queryByText(text), String(text)).not.toBeInTheDocument();
    }
    // The chip is the source's own.
    expect(within(dialog).getByText('AD9361')).toBeInTheDocument();
  });

  it('should keep the RTL dialog: the six-rate sweep, the EEPROM and the V4\'s lines', async () => {
    running(V4_INFO);
    caps.value = V4;
    const sweep = vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Blog V4' });
    await waitFor(() => expect(sweep).toHaveBeenCalledTimes(1));
    expect(within(dialog).getByRole('heading', { name: 'USB throughput test' })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('row')).toHaveLength(1 + RTLSDR_STATIC_CAPABILITIES.tools.usbTest.ratesHz.length);
    expect(within(dialog).getByRole('button', { name: 'Save EEPROM dump' })).toBeInTheDocument();
    for (const text of ['28.8 MHz · TCXO', 'Bias-T (4.5 V, GPIO0)', 'Auto notch filters', 'No offset tuning (low-IF)']) {
      expect(within(dialog).getByText(text)).toBeInTheDocument();
    }
  });
});

describe('DeviceInfoDialog: identity and edge cases', () => {
  const renderDialog = () => renderWithDevice(<DeviceInfoDialog open onClose={() => {}} />, { wrapper: SdrProvider });
  const R820T_INFO = Object.freeze({ ...V4_INFO, label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T' });

  it('should keep the capability lines of the stick it opened on when the stick goes under the open dialog', async () => {
    running(V4_INFO);
    caps.value = V4;
    vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Blog V4' });
    // The stick is lost: the session forgets it, and the live descriptor
    // falls back to the static one (a classic stick from 0 Hz).
    act(() => {
      caps.value = RTLSDR_STATIC_CAPABILITIES;
      sdrService.radio = null;
      sdrService.deviceInfo = null;
      sdrService.setStatus(SDR_STATUS.ERROR, { code: 'lost', at: '2026-10-16T12:00:00.000Z', recordingSaved: false });
    });
    expect(within(dialog).queryByText(/^0 MHz/)).not.toBeInTheDocument();
    expect(within(dialog).queryByText('HF via direct sampling')).not.toBeInTheDocument();
    for (const text of ['24 MHz – 1.766 GHz', 'HF via upconverter (0.5–28.8 MHz)', '28.8 MHz · TCXO', 'Auto notch filters']) {
      expect(within(dialog).getByText(text)).toBeInTheDocument();
    }
  });

  it('should show an R820T stick without the V4\'s bias-T and notch lines, its crystal plain', async () => {
    running(R820T_INFO);
    caps.value = rtlsdrCapabilities(R820T_INFO, { hfMode: 'auto' });
    vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'RTL2838UHIDIR' });
    expect(within(dialog).queryByText('Bias-T (4.5 V, GPIO0)')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Auto notch filters')).not.toBeInTheDocument();
    expect(within(dialog).getByText('28.8 MHz')).toBeInTheDocument();
    for (const text of ['24 MHz – 1.766 GHz', 'HF via direct sampling', '29 gain steps, 0–49.6 dB', 'No offset tuning (low-IF)']) {
      expect(within(dialog).getByText(text)).toBeInTheDocument();
    }
  });

  it('should give another driver none of the RTL lines, even with a TCXO, a bias-T and an R820T2 front end', async () => {
    running({ ...OTHER_INFO, tuner: 'R820T2' });
    caps.value = freezeCapabilities({ ...OTHER, chip: 'R820T2', tcxo: true, biasT: { forced: null } });
    vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Acme One' });
    expect(within(dialog).getByText('1 MHz – 6.000 GHz')).toBeInTheDocument();
    for (const text of [/^Bias-T/, /Auto notch/, /gain steps/, /offset tuning/, /^28\.8 MHz/]) {
      expect(within(dialog).queryByText(text), String(text)).not.toBeInTheDocument();
    }
  });
});

describe('the strip\'s PPM readout', () => {
  it('should be hidden for a source without a frequency correction', () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    const bar = screen.getByTestId('sdr-status-bar');
    expect(within(bar).getByText('RATE')).toBeInTheDocument();
    expect(within(bar).queryByText('PPM')).not.toBeInTheDocument();
  });

  it('should stay for an RTL stick', () => {
    running(V4_INFO);
    caps.value = V4;
    renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    expect(within(screen.getByTestId('sdr-status-bar')).getByText('PPM')).toBeInTheDocument();
  });
});

describe('the drop toast\'s "Use {rate}"', () => {
  it('should propose a lower rate from the source\'s own list and default', () => {
    expect(lowerRateFor(3_000_000, OTHER)).toBe(1_000_000);
    expect(lowerRateFor(1_000_000, OTHER)).toBe(250_000);
    expect(lowerRateFor(250_000, OTHER)).toBeNull();
  });

  it('should keep the RTL rates when no capabilities are given', () => {
    // Above the stable default (1.8 MS/s): the default itself.
    expect(lowerRateFor(2_400_000)).toBe(1_800_000);
    expect(lowerRateFor(2_400_000, RTLSDR_STATIC_CAPABILITIES)).toBe(1_800_000);
  });

  it('should offer the source\'s lower rate in the strip\'s warning', () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    sdrService.settings = { ...sdrService.settings, sampleRate: 1_000_000 };
    const { control } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', { stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } }));
    act(() => eventBus.emit('sdrHealth', { stats: null, streamHealth: { dropping: true, dropped: 0, pct: 50, lostPerSec: 1 } }));
    expect(control.toast.showToast).toHaveBeenCalledWith(
      expect.any(String), 'warning', 8000,
      { label: 'Use 250 kS/s', onClick: expect.any(Function) }, { live: 'polite' },
    );
  });
});

describe('Radio tools', () => {
  const open = async () => {
    const view = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    await view.user.click(screen.getByRole('button', { name: 'Radio tools' }));
    return view;
  };
  const labels = () => within(screen.getByRole('list')).getAllByRole('listitem').map(li => li.textContent);

  it('should offer no Calibrate for a source without the tool, and keep Device info', async () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    await open();
    expect(labels().some(text => /^Calibrate/.test(text))).toBe(false);
    expect(labels().some(text => /^Device info/.test(text))).toBe(true);
  });

  it('should open nothing when asked for Calibrate by event on a source without it', async () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    renderWithDevice(<SdrToolsMenu trigger={false} />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrOpenTool', { tool: 'calibrate' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('should offer Calibrate for an RTL stick', async () => {
    running(V4_INFO);
    caps.value = V4;
    await open();
    expect(labels().some(text => /^Calibrate frequency/.test(text))).toBe(true);
  });
});

describe('the More sheet\'s Radio tools', () => {
  function Tiles() {
    useSdrMoreTiles({ running: true, showGrid: true });
    const tiles = useMorePanels();
    return <ul>{tiles.map(tile => <li key={tile.id}>{tile.id}</li>)}</ul>;
  }
  const ids = () => screen.queryAllByRole('listitem').map(li => li.textContent);

  it('should have no Calibrate tile for a source without the tool', () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    renderWithDevice(<Tiles />, { wrapper: SdrProvider });
    expect(ids()).not.toContain('calibrate');
    expect(ids()).toEqual(expect.arrayContaining(['recordings', 'deviceInfo', 'stations', 'logbook']));
  });

  it('should keep the Calibrate tile for an RTL stick', () => {
    running(V4_INFO);
    caps.value = V4;
    renderWithDevice(<Tiles />, { wrapper: SdrProvider });
    expect(ids()).toEqual(['decoders', 'recordings', 'calibrate', 'deviceInfo', 'stations', 'preferences', 'logbook']);
  });
});

describe('⌘K actions', () => {
  function Search() {
    useSdrSearch();
    return null;
  }
  const actions = () => getSearchSources().find(source => source.group === 'actions')?.items ?? [];
  const action = id => actions().find(item => item.id === `sdr-tool:${id}`);

  it('should offer no Calibrate for a source without it, and find Device info by neither EEPROM nor USB test', () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    renderWithDevice(<Search />, { wrapper: SdrProvider });
    expect(action('calibrate')).toBeUndefined();
    expect(action('deviceInfo')).toBeDefined();
    expect(action('deviceInfo').keywords ?? []).not.toEqual(expect.arrayContaining(['eeprom']));
    expect(action('deviceInfo').keywords ?? []).not.toEqual(expect.arrayContaining(['usb test']));
  });

  it('should keep Calibrate and the EEPROM and USB test keywords for an RTL stick', () => {
    running(V4_INFO);
    caps.value = V4;
    renderWithDevice(<Search />, { wrapper: SdrProvider });
    expect(action('calibrate')).toBeDefined();
    expect(action('deviceInfo').keywords).toEqual(expect.arrayContaining(['eeprom', 'usb test']));
  });
});

describe('the connect card\'s "Works with"', () => {
  const chips = () => within(screen.getByRole('list', { name: 'Works with' })).getAllByRole('listitem').map(li => li.textContent);
  beforeEach(() => {
    Object.assign(sdrService, { status: SDR_STATUS.IDLE, error: null, deviceInfo: null, radio: null });
  });

  it('should list every driver\'s hardware from the catalog, the basic-mode ones marked', () => {
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    const expected = [
      ...DRIVERS.flatMap(d => d.worksWith),
      ...DRIVERS.flatMap(d => d.worksWithBasic ?? []).map(name => `${name} (fewer options)`),
    ];
    expect(expected.length).toBeGreaterThan(1);
    expect(chips()).toEqual(expected);
  });

  it('should list a second driver\'s hardware too', () => {
    catalog.extra = [{ id: 'other', transport: 'websocket', worksWith: ['Acme One'], worksWithBasic: ['Acme Zero'], staticCapabilities: OTHER, load: async () => ({}) }];
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    expect(chips()).toContain('Acme One');
    expect(chips()).toContain('Acme Zero (fewer options)');
    // Every driver's full list before any basic one.
    expect(chips().indexOf('Acme One')).toBeLessThan(chips().findIndex(text => text.endsWith('(fewer options)')));
  });
});

describe('the connection chip', () => {
  it('should name the device without "USB" for a source reached another way', () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    renderWithDevice(<SdrConnectionMenu />, { wrapper: SdrProvider });
    expect(screen.getByRole('button', { name: /Acme One/ })).toHaveTextContent(/^Acme One$/);
  });

  // The chip SHOWS "USB" alone; its name keeps "USB · {device}".
  it('should be named "USB · {device}" and show "USB" for a USB source', () => {
    running(V4_INFO);
    caps.value = V4;
    renderWithDevice(<SdrConnectionMenu />, { wrapper: SdrProvider });
    expect(screen.getByRole('button', { name: /: USB · Blog V4$/ })).toHaveTextContent(/^USB$/);
  });
});

describe('the logbook\'s retune', () => {
  const tuneFrom = async hz => {
    const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
    vi.spyOn(sdrService, 'setVfoMode').mockImplementation(() => {});
    renderWithDevice(<SdrLogbookDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    await waitFor(() => expect(logbook.ctx).not.toBeNull());
    act(() => logbook.ctx.tuning.tuneToFreqHz(hz, 'AM'));
    const vfo = sdrService.getActiveVfo().id;
    return { tune, vfo };
  };

  it('should clamp an entry to the source\'s own top, not the RTL stick\'s', async () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    const { tune, vfo } = await tuneFrom(2_400_000_000);
    expect(tune).toHaveBeenCalledWith(vfo, 2_400_000_000);
  });

  it('should clamp an entry above the source\'s top to it', async () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    const { tune, vfo } = await tuneFrom(7_000_000_000);
    expect(tune).toHaveBeenCalledWith(vfo, 6_000_000_000);
  });

  it('should keep the RTL clamp at 1766 MHz', async () => {
    running(V4_INFO);
    caps.value = V4;
    const { tune, vfo } = await tuneFrom(2_400_000_000);
    expect(tune).toHaveBeenCalledWith(vfo, 1_766_000_000);
  });
});

describe('the scan form\'s range', () => {
  const setRange = async (view, value) => {
    const to = screen.getByRole('textbox', { name: 'To' });
    await view.user.clear(to);
    await view.user.type(to, `${value}{Enter}`);
    return to;
  };
  const enterList = async (view, text) => {
    await view.user.click(screen.getByRole('radio', { name: 'List' }));
    const list = screen.getByRole('textbox', { name: 'Frequencies' });
    await view.user.clear(list);
    await view.user.type(list, text);
    list.blur();
    return list;
  };
  // The service judges with the source it has: for these cases the test's.
  const serveOther = () => {
    const rtl = sdrService.driver;
    sdrService.driver = Object.freeze({ ...rtl, capabilitiesFor: () => OTHER });
    return () => { sdrService.driver = rtl; };
  };

  it('should name the source\'s own top ("up to 6000 MHz"), in the range and in a list line', async () => {
    running(OTHER_INFO);
    caps.value = OTHER;
    const view = renderWithDevice(<ScanForm />, { wrapper: SdrProvider });
    const to = await setRange(view, '0');
    expect(to).toHaveAccessibleDescription(/^Out of range: the receiver tunes up to 6000 MHz\./);
    const list = await enterList(view, '145.5M{Enter}0M');
    expect(list).toHaveAccessibleDescription(/^Line 2: 0\.000 MHz is outside what the receiver tunes \(up to 6000 MHz\)\./);
  });

  it('should take a range and a list line above the RTL top when the source tunes there', async () => {
    const restore = serveOther();
    try {
      running(OTHER_INFO);
      caps.value = OTHER;
      const view = renderWithDevice(<ScanForm />, { wrapper: SdrProvider });
      const to = await setRange(view, '1900');
      expect(to).not.toHaveAttribute('aria-invalid');
      expect(sdrService.settings.scanner.toHz).toBe(1_900_000_000);
      const list = await enterList(view, '145.5M{Enter}1900M');
      expect(list).not.toHaveAttribute('aria-invalid');
      expect(sdrService.settings.scanner.list.map(e => e.freqHz)).toEqual([145_500_000, 1_900_000_000]);
    } finally {
      restore();
    }
  });

  it('should keep the RTL top at 1766 MHz', async () => {
    running(V4_INFO);
    caps.value = V4;
    const view = renderWithDevice(<ScanForm />, { wrapper: SdrProvider });
    const to = await setRange(view, '1800');
    expect(to).toHaveAccessibleDescription(/^Out of range: the receiver tunes up to 1766 MHz\./);
    const list = await enterList(view, '145.5M{Enter}1800M');
    expect(list).toHaveAccessibleDescription(/^Line 2: 1800\.000 MHz is outside what the receiver tunes \(up to 1766 MHz\)\./);
  });
});

// The typed entries take the source's own top
// (capabilities.maxTuneHz), so a 6 GHz source tunes 3 GHz and the RTL stick
// (1766 MHz) refuses it as before.
describe('the typed entries\' top', () => {
  const typeIn = (spin, text) => {
    for (const k of text) fireEvent.keyDown(spin, { key: k });
    fireEvent.keyDown(spin, { key: 'Enter' });
  };
  const renderSpin = () => {
    const onCommit = vi.fn(() => true);
    renderWithDevice(<FreqSpinbutton vfoId="A" freqHz={145_500_000} stepHz={12_500} mode="nfm" onTune={() => {}} onCommit={onCommit} />);
    return { onCommit, spin: screen.getByRole('spinbutton', { name: 'VFO A frequency' }) };
  };

  it('FreqSpinbutton: should commit 3 GHz from a 6 GHz source and name its top', () => {
    caps.value = OTHER;
    const { onCommit, spin } = renderSpin();
    expect(spin).toHaveAttribute('aria-valuemax', '6000000000');
    typeIn(spin, '3G');
    expect(onCommit).toHaveBeenCalledWith({ freqHz: 3_000_000_000, bandwidthHz: null });
  });

  it('FreqSpinbutton: should refuse 3 GHz (and 1800 MHz) on the RTL stick', () => {
    caps.value = V4;
    const { onCommit, spin } = renderSpin();
    expect(spin).toHaveAttribute('aria-valuemax', '1766000000');
    // A refused entry keeps its buffer: Escape drops it before the next.
    typeIn(spin, '3G');
    fireEvent.keyDown(spin, { key: 'Escape' });
    typeIn(spin, '1800');
    fireEvent.keyDown(spin, { key: 'Escape' });
    expect(onCommit).not.toHaveBeenCalled();
    typeIn(spin, '1766');
    expect(onCommit).toHaveBeenCalledWith({ freqHz: 1_766_000_000, bandwidthHz: null });
  });

  describe('the tune keypad', () => {
    const START = window.location.href;
    const keep = { vfos: null, active: null };
    beforeEach(() => {
      keep.vfos = JSON.parse(JSON.stringify(sdrService.vfos));
      keep.active = sdrService.activeVfoId;
      keep.recent = sdrService.recentTunes;
      keep.profileRecent = sdrService.profiles.recentTunes;
      window.history.pushState(null, '', START);
      window.location.hash = '#tune';
      setMedia({ [MOBILE_QUERY]: true });
      sdrService.activeVfoId = 'A';
      sdrService.vfos = [{ ...keep.vfos[0], id: 'A', freqHz: 100_000_000, mode: 'wfm', bandwidth: 200_000, stepHz: 100_000, muted: false }];
    });
    afterEach(() => {
      vi.restoreAllMocks();
      resetMedia();
      sdrService.vfos = keep.vfos;
      sdrService.activeVfoId = keep.active;
      sdrService.recentTunes = keep.recent;
      sdrService.profiles.recentTunes = keep.profileRecent;
      window.history.replaceState(null, '', START);
    });
    const submit = text => {
      const sheet = screen.getByRole('dialog', { name: 'Tune' });
      const field = within(sheet).getByRole('textbox', { name: 'Frequency' });
      fireEvent.change(field, { target: { value: text } });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Tune' }));
      return field;
    };

    it('should tune 3 GHz on a 6 GHz source', () => {
      running(OTHER_INFO);
      caps.value = OTHER;
      const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
      renderWithDevice(<SdrTuneSheet />, { wrapper: SdrProvider });
      const field = submit('3000');
      expect(tune).toHaveBeenCalledWith('A', 3_000_000_000);
      expect(field).not.toHaveAttribute('aria-invalid');
    });

    it('should refuse 3 GHz on the RTL stick, naming its top', () => {
      running(V4_INFO);
      caps.value = V4;
      const tune = vi.spyOn(sdrService, 'tune').mockResolvedValue(undefined);
      renderWithDevice(<SdrTuneSheet />, { wrapper: SdrProvider });
      const field = submit('3000');
      expect(tune).not.toHaveBeenCalled();
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAccessibleDescription(/type 0–1766 MHz, e\.g\./);
    });

    it('should name the 6 GHz source\'s top when it refuses 7 GHz', () => {
      running(OTHER_INFO);
      caps.value = OTHER;
      renderWithDevice(<SdrTuneSheet />, { wrapper: SdrProvider });
      expect(submit('7000')).toHaveAccessibleDescription(/type 0–6000 MHz, e\.g\./);
    });
  });

  it('ScanForm: should take a 3000 MHz top from a 6 GHz source and refuse it on the RTL stick', async () => {
    const rtl = sdrService.driver;
    sdrService.driver = Object.freeze({ ...rtl, capabilitiesFor: () => OTHER });
    try {
      running(OTHER_INFO);
      caps.value = OTHER;
      const view = renderWithDevice(<ScanForm />, { wrapper: SdrProvider });
      const to = screen.getByRole('textbox', { name: 'To' });
      await view.user.clear(to);
      await view.user.type(to, '3000{Enter}');
      expect(to).not.toHaveAttribute('aria-invalid');
      expect(sdrService.settings.scanner.toHz).toBe(3_000_000_000);
      view.unmount();
    } finally {
      sdrService.driver = rtl;
    }
    running(V4_INFO);
    caps.value = V4;
    const view = renderWithDevice(<ScanForm />, { wrapper: SdrProvider });
    const to = screen.getByRole('textbox', { name: 'To' });
    await view.user.clear(to);
    await view.user.type(to, '3000{Enter}');
    expect(to).toHaveAccessibleDescription(/^Out of range: the receiver tunes up to 1766 MHz\./);
  });
});

// The bookmark editor and the calibration reference take the
// source's top as well, and the bookmark copy names it.
describe('the other frequency fields\' top', () => {
  const bookmark = {
    id: 'b1', name: 'APRS', freqHz: 144_800_000, mode: 'nfm', bandwidthHz: null, squelchDb: null,
    group: 'Favourites', tags: [], colour: 'accent', notes: '', showOnSpectrum: true, includeInScan: true,
  };
  const renderBookmark = () => renderWithDevice(
    <BookmarkDialog open onClose={() => {}} bookmark={bookmark} groups={['Favourites']} onSave={() => {}} onDelete={() => {}} />,
    { wrapper: SdrProvider },
  );
  const typeFreq = async (view, value) => {
    const field = screen.getByRole('textbox', { name: 'Frequency' });
    await view.user.clear(field);
    await view.user.type(field, value);
    return field;
  };

  it('BookmarkDialog: should keep 3000 MHz for a 6 GHz source', async () => {
    caps.value = OTHER;
    const view = renderBookmark();
    const field = await typeFreq(view, '3000');
    expect(field).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(/Enter a frequency up to/)).toBeNull();
  });

  it('BookmarkDialog: should refuse 1800 MHz on the RTL stick and say "up to 1766 MHz"', async () => {
    caps.value = V4;
    const view = renderBookmark();
    const field = await typeFreq(view, '1800');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription('Enter a frequency up to 1766 MHz.');
  });

  it('CalibrateDialog: should take a 3000 MHz reference from a 6 GHz source, not on the RTL stick', async () => {
    caps.value = OTHER;
    const view = renderWithDevice(<CalibrateDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    const ref = screen.getByRole('textbox', { name: 'Reference' });
    await view.user.clear(ref);
    await view.user.type(ref, '3000');
    expect(ref).not.toHaveAttribute('aria-describedby');
    view.unmount();
    caps.value = V4;
    const again = renderWithDevice(<CalibrateDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    const ref2 = screen.getByRole('textbox', { name: 'Reference' });
    await again.user.clear(ref2);
    await again.user.type(ref2, '1800');
    expect(ref2).toHaveAttribute('aria-describedby');
  });
});

// A recording as the source. A FILE literal (cu8, a fixed
// centre, `tunable: false`, a transport) gates every panel: the Source
// panel names the file and none of the stick's rows, Radio tools has no
// Calibrate and says "File info", the frequency field is bounded by the
// recording's band, a VFO has no "Re-centre here" and the Radio section no
// "View while tuning". The RTL and OTHER cases above are unchanged.
describe('a recording as the source', () => {
  const FILE_INFO = Object.freeze({
    driverId: 'iqfile',
    label: 'capture.wav',
    file: Object.freeze({
      container: 'wav', sampleFormat: 'cu8', sampleRate: 1_024_000, centreHz: 145_000_000,
      centreApprox: false, startedAt: '2026-10-24T12:10:42.000Z', durationSec: 4, sizeBytes: 8_192_100,
    }),
  });
  const FILE = freezeCapabilities({
    ...OTHER,
    driverId: 'iqfile',
    transport: 'file',
    label: 'capture.wav',
    chip: null,
    tunable: false,
    ranges: [{ fromHz: 144_488_000, toHz: 145_512_000 }],
    maxTuneHz: 145_512_000,
    sampleRates: [1_024_000],
    defaultSampleRate: 1_024_000,
    sampleFormat: 'cu8',
    retuneSettleMs: 0,
    dcSpike: true,
    gain: { auto: false, manual: null, stages: [] },
    playback: { seek: true, loop: true, speeds: [0.5, 1, 2] },
  });

  it('is a valid descriptor', () => {
    expect(() => validateCapabilities(FILE)).not.toThrow();
  });

  it('Source: "Connection · File" with the file\'s rows, no gain, HF, bias-T, PPM or tuner bandwidth', async () => {
    const { default: SourceBody } = await import('@/features/sdr/SdrSettingsRail/SourceBody');
    running(FILE_INFO);
    caps.value = FILE;
    renderWithDevice(<SourceBody />, { wrapper: SdrProvider });
    expect(screen.getByText('Connection').closest('[class*="row"]')).toHaveTextContent(/^Connection\s*File$/);
    expect(screen.getByText('capture.wav')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Centre frequency' })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Gain' })).not.toBeInTheDocument();
    for (const name of [/^HF/, /^Bias-T/, /^Tuner bandwidth/, /^Decimation/, /^Sample rate/]) {
      expect(screen.queryByRole('combobox', { name }), String(name)).not.toBeInTheDocument();
      expect(screen.queryByRole('switch', { name }), String(name)).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('textbox', { name: /^Correction|^Converter/ })).not.toBeInTheDocument();
  });

  it('Radio tools: no Calibrate, and "File info" for Device info', async () => {
    running(FILE_INFO);
    caps.value = FILE;
    const view = renderWithDevice(<SdrToolsMenu />, { wrapper: SdrProvider });
    await view.user.click(screen.getByRole('button', { name: 'Radio tools' }));
    const items = within(screen.getByRole('list')).getAllByRole('listitem').map(li => li.textContent);
    expect(items.some(text => /^Calibrate/.test(text))).toBe(false);
    expect(items.some(text => /^File info/.test(text))).toBe(true);
    expect(items.some(text => /^Device info/.test(text))).toBe(false);
  });

  it('File info: the recording\'s lines, no USB test, no EEPROM, no USB identity', async () => {
    running(FILE_INFO);
    caps.value = FILE;
    const sweep = vi.spyOn(sdrService, 'runUsbTest').mockResolvedValue([]);
    renderWithDevice(<DeviceInfoDialog open onClose={() => {}} />, { wrapper: SdrProvider });
    const dialog = await screen.findByRole('dialog', { name: 'capture.wav' });
    expect(sweep).not.toHaveBeenCalled();
    expect(within(dialog).getByText('WAV · cu8')).toBeInTheDocument();
    expect(within(dialog).getByText('144.488–145.512 MHz')).toBeInTheDocument();
    expect(within(dialog).queryByText('USB ID')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Save EEPROM dump' })).not.toBeInTheDocument();
  });

  it('the frequency field: bounded by the recording\'s band, a step out of it tunes nothing', () => {
    caps.value = FILE;
    const onTune = vi.fn();
    renderWithDevice(<FreqSpinbutton vfoId="A" freqHz={145_500_000} stepHz={12_500} mode="nfm" onTune={onTune} />);
    const spin = screen.getByRole('spinbutton', { name: 'VFO A frequency' });
    expect(spin).toHaveAttribute('aria-valuemin', '144488000');
    expect(spin).toHaveAttribute('aria-valuemax', '145512000');
    // The 100 kHz digit up: 145.600 is outside the band.
    fireEvent.keyDown(spin, { key: 'Home' });
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(spin, { key: 'ArrowRight' });
    fireEvent.keyDown(spin, { key: 'ArrowUp' });
    expect(onTune).not.toHaveBeenCalled();
    // The 10 kHz digit up stays inside it (positive control).
    fireEvent.keyDown(spin, { key: 'ArrowRight' });
    fireEvent.keyDown(spin, { key: 'ArrowUp' });
    expect(onTune).toHaveBeenCalledWith(145_510_000);
  });

  it('no "Re-centre here" for a VFO the meter calls outside, and the RTL stick keeps it', async () => {
    const { VfoTuningRow } = await import('@/features/sdr/SdrTuning/VfoBar');
    const outside = { dbfs: -120, open: false, floor: -100, stereo: false, outside: true };
    running(FILE_INFO);
    caps.value = FILE;
    const vfo = sdrService.getActiveVfo();
    const view = renderWithDevice(<VfoTuningRow vfo={vfo} />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrLevels', { [vfo.id]: outside }));
    expect(screen.queryByRole('button', { name: 'Re-centre here' })).not.toBeInTheDocument();
    view.unmount();
    caps.value = V4;
    running(V4_INFO);
    renderWithDevice(<VfoTuningRow vfo={vfo} />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrLevels', { [vfo.id]: outside }));
    expect(screen.getByRole('button', { name: 'Re-centre here' })).toBeInTheDocument();
  });

  it('the "leave the others behind?" question never opens for a recording; the RTL stick asks it', async () => {
    const { default: SdrTuning } = await import('@/features/sdr/SdrTuning/SdrTuning');
    running(FILE_INFO);
    caps.value = FILE;
    const vfo = sdrService.getActiveVfo();
    const view = renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrRecaptureAsk', { vfoId: vfo.id }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    view.unmount();
    caps.value = V4;
    running(V4_INFO);
    renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrRecaptureAsk', { vfoId: vfo.id }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('Radio: no "View while tuning" row (nothing follows a recording), the RTL stick keeps it', async () => {
    const { default: RadioBody } = await import('@/features/sdr/SdrSettingsRail/RadioBody');
    running(FILE_INFO);
    caps.value = FILE;
    const view = renderWithDevice(<RadioBody />, { wrapper: SdrProvider });
    expect(screen.queryByRole('radiogroup', { name: 'View while tuning' })).not.toBeInTheDocument();
    expect(screen.queryByText('View while tuning')).not.toBeInTheDocument();
    view.unmount();
    caps.value = V4;
    renderWithDevice(<RadioBody />, { wrapper: SdrProvider });
    expect(screen.getByText('View while tuning')).toBeInTheDocument();
  });

  // The More sheet and ⌘K name the dialog as Radio tools
  // does, "File info" for a recording, "Device info" for a stick.
  it('the More sheet: a "File info" tile, and the RTL stick keeps "Device info"', () => {
    function Labels() {
      useSdrMoreTiles({ running: true, showGrid: true });
      const tiles = useMorePanels();
      return <ul>{tiles.map(tile => <li key={tile.id} data-id={tile.id}>{tile.label}</li>)}</ul>;
    }
    const info = () => document.querySelector('li[data-id="deviceInfo"]')?.textContent;
    running(FILE_INFO);
    caps.value = FILE;
    const view = renderWithDevice(<Labels />, { wrapper: SdrProvider });
    expect(info()).toBe('File info');
    view.unmount();
    running(V4_INFO);
    caps.value = V4;
    renderWithDevice(<Labels />, { wrapper: SdrProvider });
    expect(info()).toMatch(/^Device info/);
  });

  it('⌘K: "File info" for a recording, found by "file"; the RTL stick keeps "Device info"', () => {
    function Search() {
      useSdrSearch();
      return null;
    }
    const action = () => (getSearchSources().find(source => source.group === 'actions')?.items ?? [])
      .find(item => item.id === 'sdr-tool:deviceInfo');
    running(FILE_INFO);
    caps.value = FILE;
    const view = renderWithDevice(<Search />, { wrapper: SdrProvider });
    expect(action().title).toBe('File info');
    expect(action().keywords).toEqual(expect.arrayContaining(['file']));
    view.unmount();
    running(V4_INFO);
    caps.value = V4;
    renderWithDevice(<Search />, { wrapper: SdrProvider });
    expect(action().title).toMatch(/^Device info/);
    expect(action().keywords).not.toEqual(expect.arrayContaining(['file']));
  });
});
