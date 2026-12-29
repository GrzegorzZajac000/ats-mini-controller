/* Contract: below 640 px the centre column is the phone's Radio
 * view, in DOM order (WCAG 1.3.2: the reading order is the visual one, no CSS
 * `order`): the VFO section (the VFO tab row with Add and Remove, also
 * with one VFO; then the active VFO's tuning row), the spectrum, the Mode ·
 * Bandwidth · Step row, the VFO's actions (no Remove: it is in the tab row),
 * the volume row (the active VFO's mute, the master volume, "Receiver
 * settings") and the Output bar. Tablet and desktop keep today's column. */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { closeView, openView } from '@/features/controller/viewStore';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import SdrCenterColumn from '../SdrCenterColumn/SdrCenterColumn';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';

const renderColumn = () => renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });

// `a` comes before `b` in the document.
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('the phone Radio view (SdrCenterColumn below 640 px)', () => {
  const saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    status: sdrService.status,
    radio: sdrService.radio,
    volume: sdrService.settings.volume,
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
    recentTunes: sdrService.recentTunes.map(r => ({ ...r })),
    profileRecent: sdrService.profiles.recentTunes,
  };
  beforeEach(() => setMedia({ [MOBILE_QUERY]: true }));
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    vi.restoreAllMocks();
    resetMedia();
    resetLostStore();
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.status = saved.status;
    sdrService.radio = saved.radio;
    sdrService.settings.volume = saved.volume;
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
    sdrService.recentTunes = saved.recentTunes.map(r => ({ ...r }));
    sdrService.profiles.recentTunes = saved.profileRecent;
  });

  it('reads in the order of the screen: frequency, spectrum, Mode, actions, Volume, Output', () => {
    renderColumn();
    const freq = document.querySelector('[data-sdr-freq]');
    const spectrum = screen.getByTestId('sdr-spectrum-section');
    const mode = screen.getByRole('combobox', { name: 'Mode' });
    const actions = screen.getByRole('group', { name: 'VFO A actions' });
    const volume = screen.getByRole('slider', { name: 'Volume' });
    const output = screen.getByRole('region', { name: 'Output' });
    const chain = [freq, spectrum, mode, actions, volume, output];
    for (let i = 1; i < chain.length; i++) expect(before(chain[i - 1], chain[i]), `step ${i}`).toBe(true);
    // Bandwidth and Step follow Mode in the same row, before the actions.
    expect(before(mode, screen.getByRole('spinbutton', { name: 'Bandwidth (BW)' }))).toBe(true);
    expect(before(screen.getByRole('combobox', { name: 'Step' }), actions)).toBe(true);
  });

  // The tab row is there with one VFO too (the one place to add
  // and remove), and it wraps instead of scrolling sideways.
  it('one VFO: the tab row with its one tab, Add VFO and Remove VFO A after it', () => {
    renderColumn();
    const section = screen.getByTestId('sdr-tune-section');
    expect(section).toContainElement(document.querySelector('[data-sdr-freq]'));
    const tablist = within(section).getByRole('tablist', { name: 'VFOs' });
    expect(within(tablist).getAllByRole('tab')).toHaveLength(1);
    expect(within(tablist).queryAllByRole('button')).toEqual([]);
    const add = within(section).getByRole('button', { name: 'Add VFO' });
    const remove = within(section).getByRole('button', { name: 'Remove VFO A' });
    expect(add.closest('[data-sdr-vfo-buttons]')).toContainElement(remove);
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    // No sideways scroller (the old phone row is gone).
    expect(document.querySelector('[class*="tabScroller"]')).toBeNull();
    // The meter (with its squelch word) lives in the VFO section.
    const panel = within(section).getByRole('tabpanel');
    expect(within(panel).getByRole('meter', { name: 'Signal' })).toBeInTheDocument();
    expect(within(panel).getByText('No stream')).toBeInTheDocument();
  });

  it('a second VFO joins the tablist, Add and Remove stay after it', () => {
    renderColumn();
    act(() => { sdrService.addVfo(145_600_000, 'nfm'); });
    const tablist = screen.getByRole('tablist', { name: 'VFOs' });
    const [a, b, ...rest] = within(tablist).getAllByRole('tab');
    expect(rest).toEqual([]);
    expect(a).toHaveAccessibleName(expect.stringMatching(/^VFO A,/));
    expect(b).toHaveAccessibleName(expect.stringMatching(/^VFO B,/));
    expect(screen.getByRole('button', { name: 'Add VFO' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove VFO B' })).not.toHaveAttribute('aria-disabled');
    // The actions follow the active VFO (B, which Add made active).
    expect(screen.getByRole('group', { name: 'VFO B actions' })).toBeInTheDocument();
  });

  it('the mode row says "Step 12.5k"; the actions are the Preset menu, Record, bookmark and solo (no Remove)', () => {
    renderColumn();
    // 2.5.3: each control's name holds the word it shows ("BW", "Step"); the
    // width is a number field, its value in kHz.
    const bw = screen.getByRole('spinbutton', { name: 'Bandwidth (BW)' });
    expect(bw).toHaveAttribute('aria-valuetext', '12.5 kHz');
    expect(bw.closest('[data-sdr-bandwidth]')).toHaveTextContent(/^BW/);
    const step = screen.getByRole('combobox', { name: 'Step' });
    expect(within(step).getByRole('option', { name: 'Step 12.5k' }).selected).toBe(true);
    expect(within(step).getByRole('option', { name: 'Step 100 Hz' })).toBeInTheDocument();
    const actions = screen.getByRole('group', { name: 'VFO A actions' });
    expect(within(actions).getAllByRole('button').map(b => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Preset · Custom', 'Record', 'Recording settings', 'Add bookmark', 'Solo VFO A',
    ]);
  });

  it('the volume slider sets the master volume and shows its value', () => {
    const setVolume = vi.spyOn(sdrService, 'setVolume');
    sdrService.settings.volume = 60;
    renderColumn();
    const slider = screen.getByRole('slider', { name: 'Volume' });
    expect(slider).toHaveAttribute('aria-valuetext', '60');
    act(() => { fireEvent.change(slider, { target: { value: '35' } }); });
    expect(setVolume).toHaveBeenCalledWith(35);
    expect(slider).toHaveAttribute('aria-valuetext', '35');
    expect(slider.closest('[data-sdr-volume-row]')).toHaveTextContent('35');
    // The −/+ buttons move by 5 (the rail's Audio slider does the same).
    fireEvent.click(screen.getByRole('button', { name: 'Increase Volume' }));
    expect(setVolume).toHaveBeenLastCalledWith(40);
  });

  it('mute toggles the active VFO, pressed while muted', () => {
    renderColumn();
    const mute = screen.getByRole('button', { name: 'Mute VFO A' });
    expect(mute).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(mute);
    expect(sdrService.getActiveVfo().muted).toBe(true);
    expect(mute).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(mute);
    expect(sdrService.getActiveVfo().muted).toBe(false);
  });

  it('"Receiver settings" asks for the settings once (sdrOpenSettings)', () => {
    const opened = vi.fn();
    eventBus.on('sdrOpenSettings', opened);
    try {
      sdrService.status = SDR_STATUS.RUNNING;
      renderColumn();
      const button = screen.getByRole('button', { name: 'Receiver settings' });
      expect(button).toHaveAttribute('data-sdr-open-settings');
      expect(button).not.toHaveAttribute('aria-disabled');
      expect(button).not.toHaveAccessibleDescription();
      fireEvent.click(button);
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened).toHaveBeenCalledWith({});
    } finally {
      eventBus.off('sdrOpenSettings', opened);
    }
  });

  // It opens a modal sheet: a popup trigger, expanded while its sheet is
  // open (the view `settings`, which the workspace opens on its request), as
  // the BottomBar's sheet buttons are.
  it('"Receiver settings" is a dialog trigger, expanded while the settings sheet is open', () => {
    const start = window.location.href;
    try {
      sdrService.status = SDR_STATUS.RUNNING;
      renderColumn();
      const button = screen.getByRole('button', { name: 'Receiver settings' });
      expect(button).toHaveAttribute('aria-haspopup', 'dialog');
      expect(button).toHaveAttribute('aria-expanded', 'false');
      act(() => openView('settings'));
      expect(button).toHaveAttribute('aria-expanded', 'true');
      act(() => openView('scanner'));
      expect(button).toHaveAttribute('aria-expanded', 'false');
      act(() => { window.history.replaceState(null, '', start); window.dispatchEvent(new HashChangeEvent('hashchange')); });
      expect(button).toHaveAttribute('aria-expanded', 'false');
    } finally {
      window.history.replaceState(null, '', start);
      closeView();
    }
  });

  // The phone's settings are a sheet, and a sheet needs a streaming stick:
  // lost, reconnecting or stopping, the button would open nothing. It
  // stays focusable (a loss may land while focus is on it) and says why.
  it.each([
    ['lost', SDR_STATUS.ERROR],
    ['stopping', SDR_STATUS.STOPPING],
    ['reconnecting', SDR_STATUS.STARTING],
  ])('"Receiver settings" while %s: aria-disabled, focusable, the reason shown and named; a press opens nothing and says it', (_, status) => {
    const opened = vi.fn();
    eventBus.on('sdrOpenSettings', opened);
    try {
      sdrService.status = status;
      const start = window.location.href;
      // A #settings left in the address: no sheet opens without a stream.
      window.history.replaceState(null, '', '#settings');
      const { control } = renderColumn();
      const button = screen.getByRole('button', { name: 'Receiver settings' });
      window.history.replaceState(null, '', start);
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(button).not.toBeDisabled();
      button.focus();
      expect(button).toHaveFocus();
      const reason = 'Available while the receiver streams.';
      expect(button).toHaveAccessibleDescription(reason);
      expect(screen.getByText(reason)).toBeVisible();
      fireEvent.click(button);
      expect(opened).not.toHaveBeenCalled();
      expect(control.toast.showToast).toHaveBeenCalledWith(reason, 'info', expect.any(Number), null, { live: 'polite' });
    } finally {
      eventBus.off('sdrOpenSettings', opened);
    }
  });

  it('a typed commit remembers the tune; an arrow step does not', async () => {
    const remember = vi.spyOn(sdrService, 'rememberRecentTune');
    const { user } = renderColumn();
    const spin = screen.getByRole('spinbutton', { name: 'VFO A frequency' });
    spin.focus();
    await user.keyboard('{ArrowUp}');
    expect(remember).not.toHaveBeenCalled();
    await user.keyboard('145.5M{Enter}');
    expect(sdrService.getActiveVfo().freqHz).toBe(145_500_000);
    expect(remember).toHaveBeenCalledTimes(1);
    expect(remember).toHaveBeenCalledWith(145_500_000, 'nfm');
  });

  it('a refused typed tune is not remembered', async () => {
    const remember = vi.spyOn(sdrService, 'rememberRecentTune');
    vi.spyOn(sdrService, 'tune').mockRejectedValue(new Error('refused'));
    const { user } = renderColumn();
    screen.getByRole('spinbutton', { name: 'VFO A frequency' }).focus();
    await user.keyboard('146M{Enter}');
    expect(remember).not.toHaveBeenCalled();
  });

  it('Delete on the last but one tab leaves the one tab: focus goes to it, not <body>', () => {
    renderColumn();
    act(() => { sdrService.addVfo(145_600_000, 'nfm'); });
    const tabB = screen.getByRole('tab', { name: /^VFO B,/ });
    tabB.focus();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.keyDown(tabB, { key: 'Delete' });
      act(() => vi.advanceTimersByTime(1));
    } finally {
      vi.useRealTimers();
    }
    expect(screen.getByRole('tab', { name: /^VFO A,/ })).toHaveFocus();
  });

  it('Remove in the tab row removes the active VFO and keeps focus off <body>', () => {
    renderColumn();
    act(() => { sdrService.addVfo(145_600_000, 'nfm'); });
    const remove = screen.getByRole('button', { name: 'Remove VFO B' });
    remove.focus();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(remove);
      act(() => vi.advanceTimersByTime(1));
    } finally {
      vi.useRealTimers();
    }
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A']);
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('tab', { name: /^VFO A,/ })).toHaveFocus();
    // The last VFO's Remove stays focusable and says why it does nothing.
    expect(screen.getByRole('button', { name: 'Remove VFO A' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('while lost only the spectrum is inert: the rows below stay operable', () => {
    sdrService.status = SDR_STATUS.ERROR;
    renderWithDevice(<SdrCenterColumn frozen />, { wrapper: SdrProvider });
    expect(screen.getByTestId('sdr-spectrum-section')).toHaveAttribute('inert');
    for (const control of [
      screen.getByRole('combobox', { name: 'Mode' }),
      screen.getByRole('group', { name: 'VFO A actions' }),
      screen.getByRole('slider', { name: 'Volume' }),
      screen.getByRole('button', { name: 'Receiver settings' }),
    ]) {
      expect(control.closest('[inert]')).toBeNull();
    }
  });
});

describe('the centre column at tablet and desktop widths', () => {
  afterEach(() => resetMedia());

  it('keeps today’s card: the Tuning section with the tablist, no volume row', () => {
    renderColumn();
    expect(screen.getByRole('region', { name: 'Tuning' })).toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: 'VFOs' })).toBeInTheDocument();
    expect(screen.queryByRole('slider', { name: 'Volume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Receiver settings' })).toBeNull();
    expect(screen.queryByRole('group', { name: /actions$/ })).toBeNull();
    // The card's mute is in the VFO bar, named as before.
    expect(screen.getByRole('button', { name: 'Mute' })).toBeInTheDocument();
  });

  it('a phone turned to a tablet keeps the spectrum element (no remount across 640)', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderColumn();
    const spectrum = screen.getByTestId('sdr-spectrum-section');
    const output = screen.getByTestId('sdr-output-bar');
    act(() => setMedia({ [MOBILE_QUERY]: false }));
    expect(screen.getByRole('region', { name: 'Tuning' })).toBeInTheDocument();
    expect(screen.getByTestId('sdr-spectrum-section')).toBe(spectrum);
    expect(screen.getByTestId('sdr-output-bar')).toBe(output);
  });
});

describe('a presentation flip across 640 px never drops focus on <body>', () => {
  const saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
  };
  afterEach(() => {
    resetMedia();
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
  });
  const flip = phone => act(() => setMedia({ [MOBILE_QUERY]: phone }));
  const field = () => document.querySelector('[data-sdr-freq]');
  const notBody = () => {
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.isConnected).toBe(true);
  };

  it('the frequency field stays the same element, focused, both ways', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderColumn();
    const spin = field();
    spin.focus();
    flip(false);
    expect(field()).toBe(spin);
    expect(spin).toHaveFocus();
    flip(true);
    expect(field()).toBe(spin);
    expect(spin).toHaveFocus();
  });

  it('a half-typed entry survives the flip', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderColumn();
    const spin = field();
    spin.focus();
    fireEvent.keyDown(spin, { key: '1' });
    fireEvent.keyDown(spin, { key: '4' });
    expect(spin).toHaveAttribute('aria-valuetext', '14');
    flip(false);
    expect(field()).toHaveFocus();
    expect(field()).toHaveAttribute('aria-valuetext', '14');
  });

  it('Mode: the same-named select takes focus on the other side, both ways', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderColumn();
    screen.getByRole('combobox', { name: 'Mode' }).focus();
    flip(false);
    notBody();
    expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveFocus();
    flip(true);
    notBody();
    expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveFocus();
  });

  it('a control the other side does not have (Mute VFO A, Receiver settings, the card\'s Mute) hands focus to the frequency field', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderColumn();
    for (const name of ['Mute VFO A', 'Receiver settings']) {
      screen.getByRole('button', { name }).focus();
      flip(false);
      notBody();
      expect(field()).toHaveFocus();
      flip(true);
      notBody();
    }
    flip(false);
    screen.getByRole('button', { name: 'Mute' }).focus();
    flip(true);
    notBody();
    expect(field()).toHaveFocus();
  });

  it('focus outside the column stays where it is', () => {
    setMedia({ [MOBILE_QUERY]: true });
    renderWithDevice(<><button type="button">Elsewhere</button><SdrCenterColumn /></>, { wrapper: SdrProvider });
    screen.getByRole('combobox', { name: 'Mode' }).focus();
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    elsewhere.focus();
    flip(false);
    expect(elsewhere).toHaveFocus();
  });
});

describe('the phone VFO section in its order', () => {
  const RDS = { pi: '3201', ps: 'RADIO 98', ptyCode: 10, region: 'europe', rt: 'Now playing', qualityPct: 90, groupsPerSec: 11, vfoId: 'A' };
  const saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    status: sdrService.status,
    radio: sdrService.radio,
    rds: sdrService.rds,
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
  };
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    resetMedia();
    Object.assign(sdrService, { status: saved.status, radio: saved.radio, rds: saved.rds, activeVfoId: saved.active });
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
  });

  it('frequency, the bookmark name, the RDS line, the S-meter with its squelch word', () => {
    setMedia({ [MOBILE_QUERY]: true });
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
    sdrService.activeVfoId = 'A';
    sdrService.vfos = [{ ...sdrService.vfos[0], id: 'A', freqHz: 98_800_000, mode: 'wfm', stepHz: 100_000, rdsRegion: 'europe' }];
    sdrService.bookmarks = [{ id: 'bm', name: 'Morning programme', freqHz: 98_800_000, mode: 'wfm', showOnSpectrum: false }];
    renderColumn();
    act(() => sdrService.setRds(RDS));
    const section = within(screen.getByTestId('sdr-tune-section')).getByRole('tabpanel');
    const chain = [
      section.querySelector('[data-sdr-freq]'),
      within(section).getByText('Morning programme'),
      within(section).getByText('RADIO 98 · Pop Music'),
      section.querySelector('[data-sdr-badge]'),
      within(section).getByRole('meter', { name: 'Signal' }),
    ];
    for (let i = 1; i < chain.length; i++) expect(before(chain[i - 1], chain[i]), `step ${i}`).toBe(true);
  });
});

