/* Contract: the workspace shortcut engine tunes, modes, mutes, bookmarks,
 * zooms and opens its own reference — and stays out of text fields. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import MobileSheet from '@/features/controller/MobileSheet/MobileSheet';
import { closeView, openView, readView } from '@/features/controller/viewStore';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import eibiService from '@/services/EibiService';
import SearchPalette from '@/shell/search/SearchPalette';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import FreqSpinbutton from '../SdrTuning/FreqSpinbutton';
import SdrShortcuts from './SdrShortcuts';

function renderShortcuts(ui = <SdrShortcuts />) {
  return renderWithDevice(ui, { wrapper: SdrProvider });
}

function press(target, key, extra = {}) {
  fireEvent.keyDown(target, { key, ...extra });
}

describe('SdrShortcuts', () => {
  const saved = {
    status: sdrService.status,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    settings: { ...sdrService.settings },
    bookmarks: sdrService.bookmarks.map(b => ({ ...b })),
    armed: sdrService.armed,
    view: { ...sdrService.view },
  };
  afterEach(() => {
    vi.restoreAllMocks();
    sdrService.status = saved.status;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.settings = { ...saved.settings };
    sdrService.bookmarks = saved.bookmarks.map(b => ({ ...b }));
    sdrService.armed = saved.armed;
    sdrService.view = { ...saved.view };
  });

  function running() {
    sdrService.status = SDR_STATUS.RUNNING;
  }

  it('opens the reference on ? with four groups and the focus note', async () => {
    running();
    const { user } = renderShortcuts();
    press(document.body, '?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText('Tuning')).toBeInTheDocument();
    expect(screen.getByText('Modes')).toBeInTheDocument();
    expect(screen.getByText('Spectrum')).toBeInTheDocument();
    expect(screen.getByText('Audio and tools')).toBeInTheDocument();
    expect(screen.getByText(/Shortcuts only work when focus is not in a text field/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();
  });

  it('lists both keys that remove a VFO on its tab: Delete and Backspace (the Mac "delete")', async () => {
    running();
    renderShortcuts();
    press(document.body, '?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    const row = within(dialog).getByText('Remove the VFO (on its tab)').closest('li');
    expect([...row.querySelectorAll('kbd')].map(cap => cap.textContent)).toEqual(['Delete', 'Backspace']);
  });

  it.each(['en', 'pl', 'de', 'it'])('%s: the Delete row names two keys', locale => {
    const messages = JSON.parse(readFileSync(path.join(process.cwd(), `src/i18n/messages/${locale}/SdrShortcuts.json`), 'utf8'));
    const rows = messages.groups.find(group => group.id === 'tuning').rows;
    expect(rows.at(-1).keys).toHaveLength(2);
  });

  it('lists the D (Decoders) line now the decoders have landed', async () => {
    running();
    renderShortcuts();
    press(document.body, '?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect([...dialog.querySelectorAll('kbd')].map(cap => cap.textContent)).toContain('D');
  });

  // WCAG 2.1.1: on a short window the list scrolls, so the scroll
  // box is a named, focusable region a keyboard can scroll; the dialog's
  // own body no longer scrolls around it.
  it('the list sits in one focusable, named scroll region', async () => {
    running();
    renderShortcuts();
    press(document.body, '?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    const region = within(dialog).getByRole('region', { name: 'Keyboard shortcuts' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(within(region).getByText('Tuning')).toBeInTheDocument();
    expect(within(region).getByText(/Shortcuts only work when focus is not in a text field/)).toBeInTheDocument();
  });

  it('also opens from the tools-menu event', async () => {
    running();
    renderShortcuts();
    eventBus.emit('sdrOpenShortcuts');
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
  });

  it('switches mode, mutes, steps and bookmarks the active VFO', () => {
    running();
    renderShortcuts();
    const vfo = () => sdrService.getActiveVfo();
    press(document.body, 'w');
    expect(vfo().mode).toBe('wfm');
    press(document.body, 'U');
    expect(vfo().mode).toBe('usb');
    press(document.body, ' ');
    expect(vfo().muted).toBe(true);
    press(document.body, ' ');
    expect(vfo().muted).toBe(false);
    const step = vfo().stepHz;
    press(document.body, ']');
    expect(vfo().stepHz).toBeGreaterThan(step);
    press(document.body, '[');
    expect(vfo().stepHz).toBe(step);
    press(document.body, 'b');
    expect(sdrService.bookmarks).toHaveLength(saved.bookmarks.length + 1);
    // Disconnected the capture sits at 0 Hz: move the target into it first.
    vfo().freqHz = 100000;
    sdrService.setViewWidth(1200000);
    sdrService.setViewCenter(500000);
    press(document.body, 'c');
    expect(sdrService.view.centerHz).toBe(100000);
  });

  it('pages through VFOs with PgUp/PgDn', () => {
    running();
    sdrService.addVfo(101100000, 'wfm');
    renderShortcuts();
    expect(sdrService.activeVfoId).toBe('B');
    press(document.body, 'PageUp');
    expect(sdrService.activeVfoId).toBe('A');
    press(document.body, 'PageDown');
    expect(sdrService.activeVfoId).toBe('B');
  });

  it('ignores keys in text fields, dialogs and with modifiers', () => {
    running();
    const { container } = renderShortcuts(
      <>
        <input aria-label="probe" defaultValue="" onChange={() => {}} />
        <SdrShortcuts />
      </>,
    );
    const input = container.querySelector('input');
    const mode = sdrService.getActiveVfo().mode;
    press(input, 'w');
    expect(sdrService.getActiveVfo().mode).toBe(mode);
    press(document.body, 'w', { ctrlKey: true });
    expect(sdrService.getActiveVfo().mode).toBe(mode);
  });

  // A phone sheet is a `div role="dialog" aria-modal`, not
  // a native <dialog>, so the old `dialog[open]` guard let N, W, B, R, S…
  // act on the receiver behind an open sheet (a hardware keyboard on a
  // phone or a tablet in a phone-width window).
  it('an open phone sheet owns every key, like a native modal; a closed one owns none', async () => {
    running();
    setMedia({ [MOBILE_QUERY]: true });
    const opened = vi.fn();
    eventBus.on('sdrOpenSidePanel', opened);
    try {
      renderShortcuts(
        <>
          <MobileSheet views={['bookmarks']} title="Bookmarks" connected>
            <button type="button">In the sheet</button>
          </MobileSheet>
          <SdrShortcuts />
        </>,
      );
      const mode = sdrService.getActiveVfo().mode;
      // Closed: the shortcuts act.
      press(document.body, 'w');
      expect(sdrService.getActiveVfo().mode).toBe('wfm');
      act(() => { sdrService.setVfoMode(sdrService.activeVfoId, mode); });
      act(() => openView('bookmarks'));
      const sheet = screen.getByRole('dialog', { name: 'Bookmarks' });
      expect(sheet).toHaveAttribute('aria-modal', 'true');
      const inside = within(sheet).getByRole('button', { name: 'In the sheet' });
      for (const target of [inside, document.body]) {
        press(target, 'w');
        press(target, 's');
        press(target, 'b');
      }
      expect(sdrService.getActiveVfo().mode).toBe(mode);
      expect(opened).not.toHaveBeenCalled();
      expect(sdrService.bookmarks).toHaveLength(saved.bookmarks.length);
    } finally {
      eventBus.off('sdrOpenSidePanel', opened);
      // Closed the way the app closes it: Back over the entry openView
      // pushed (jsdom lands the popstate a task later), so no history entry
      // or hash outlives the test.
      if (readView() !== 'radio') {
        const back = new Promise(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
        act(() => closeView());
        await act(() => back);
      }
      resetMedia();
    }
    expect(window.location.hash).toBe('');
  });

  it('the open ⌘K palette owns every key too; a hidden aria-modal element owns none', async () => {
    running();
    vi.spyOn(eibiService, 'peek').mockResolvedValue([]);
    const mode = sdrService.getActiveVfo().mode;
    const { rerender } = renderShortcuts(
      <>
        <div role="dialog" aria-modal="true" aria-label="Gone" hidden />
        <SearchPalette open onClose={() => {}} />
        <SdrShortcuts />
      </>,
    );
    await screen.findByRole('combobox', { name: 'Search pages and stations' });
    press(document.body, 'w');
    expect(sdrService.getActiveVfo().mode).toBe(mode);
    rerender(
      <>
        <div role="dialog" aria-modal="true" aria-label="Gone" hidden />
        <SearchPalette open={false} onClose={() => {}} />
        <SdrShortcuts />
      </>,
    );
    press(document.body, 'w');
    expect(sdrService.getActiveVfo().mode).toBe('wfm');
  });

  it('S opens the side panel on the Scanner tab, once for a held key; D is unbound until the decoders land', () => {
    running();
    const opened = vi.fn();
    eventBus.on('sdrOpenSidePanel', opened);
    try {
      const { control } = renderShortcuts();
      press(document.body, 's');
      press(document.body, 's', { repeat: true });
      press(document.body, 's', { ctrlKey: true });
      expect(opened).toHaveBeenCalledTimes(1);
      expect(opened).toHaveBeenCalledWith({ tab: 'scanner' });
      press(document.body, 'd');
      expect(control.toast.showToast).not.toHaveBeenCalled();
    } finally {
      eventBus.off('sdrOpenSidePanel', opened);
    }
  });

  it('R toggles the recording and says why when it cannot', async () => {
    running();
    const toggle = vi.spyOn(sdrService, 'toggleRecording').mockResolvedValue({ ok: false, reason: 'iqNeedsFolder' });
    const { control } = renderShortcuts();
    press(document.body, 'r');
    // An expected refusal is polite: the warning look, the status region.
    await vi.waitFor(() => expect(control.toast.showToast).toHaveBeenCalledWith(
      'IQ captures need a folder — pick one above first.', 'warning', undefined, null, { live: 'polite' },
    ));
    expect(toggle).toHaveBeenCalledTimes(1);
    toggle.mockRestore();
  });

  it('a write failure on R stays an alert, and so does a toggle that throws', async () => {
    running();
    const toggle = vi.spyOn(sdrService, 'toggleRecording')
      .mockResolvedValueOnce({ ok: false, reason: 'writeError' })
      .mockRejectedValueOnce(new Error('engine'));
    const { control } = renderShortcuts();
    press(document.body, 'r');
    await vi.waitFor(() => expect(control.toast.showToast).toHaveBeenCalledTimes(1));
    press(document.body, 'r');
    await vi.waitFor(() => expect(control.toast.showToast).toHaveBeenCalledTimes(2));
    expect(control.toast.showToast.mock.calls).toEqual([
      ['Could not write the file.', 'warning'],
      ['Could not write the file.', 'warning'],
    ]);
    toggle.mockRestore();
  });

  it('a held R starts once: its auto-repeat is not start, stop, start', async () => {
    running();
    const toggle = vi.spyOn(sdrService, 'toggleRecording').mockResolvedValue({ ok: true, started: true });
    renderShortcuts();
    press(document.body, 'r');
    press(document.body, 'r', { repeat: true });
    press(document.body, 'r', { repeat: true });
    await Promise.resolve();
    expect(toggle).toHaveBeenCalledTimes(1);
    toggle.mockRestore();
  });

  it('R while a frequency is being typed keeps the entry and records nothing; R on the idle field records', async () => {
    running();
    const toggle = vi.spyOn(sdrService, 'toggleRecording').mockResolvedValue({ ok: true, started: true });
    const onCommit = vi.fn(() => true);
    renderShortcuts(
      <>
        <FreqSpinbutton vfoId="A" freqHz={145500000} stepHz={12500} mode="NFM" onTune={() => {}} onCommit={onCommit} />
        <SdrShortcuts />
      </>,
    );
    const spin = screen.getByRole('spinbutton', { name: 'VFO A frequency' });
    const muted = sdrService.getActiveVfo().muted;
    press(spin, '1');
    press(spin, '4');
    press(spin, 'r');
    press(spin, ' ');
    press(spin, 'w');
    press(spin, '5');
    expect(spin).toHaveAttribute('aria-valuetext', '145');
    expect(toggle).not.toHaveBeenCalled();
    expect(sdrService.getActiveVfo().muted).toBe(muted);
    expect(sdrService.getActiveVfo().mode).toBe('nfm');
    press(spin, 'Enter');
    expect(onCommit).toHaveBeenCalledWith(expect.objectContaining({ freqHz: 145000000 }));
    press(spin, 'r');
    await vi.waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
    toggle.mockRestore();
  });

  it('R that starts or stops a capture toasts nothing (the strip announces it), and R in a text field records nothing', async () => {
    running();
    const toggle = vi.spyOn(sdrService, 'toggleRecording').mockResolvedValue({ ok: true, started: true });
    const { container, control } = renderShortcuts(
      <>
        <input aria-label="probe" defaultValue="" onChange={() => {}} />
        <SdrShortcuts />
      </>,
    );
    press(container.querySelector('input'), 'r');
    press(document.body, 'r', { metaKey: true });
    expect(toggle).not.toHaveBeenCalled();
    press(document.body, 'R');
    await vi.waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(control.toast.showToast).not.toHaveBeenCalled();
    toggle.mockRestore();
  });

  it('zooms, resets, holds peaks, arms markers and bridges freeze/fullscreen with the spectrum focused', () => {
    running();
    const frozen = [];
    const full = [];
    const onFreeze = () => frozen.push(1);
    const onFull = () => full.push(1);
    eventBus.on('sdrFreezeToggle', onFreeze);
    eventBus.on('sdrFullscreenRequest', onFull);
    try {
      const { container } = renderShortcuts(
        <div data-sdr-spectrum="">
          <span data-testid="focusable" tabIndex={-1}>spectrum</span>
          <SdrShortcuts />
        </div>,
      );
      const target = container.querySelector('[data-testid="focusable"]');
      const width = sdrService.view.widthHz;
      press(target, '+');
      expect(sdrService.view.widthHz).toBeLessThan(width);
      press(target, '0');
      expect(sdrService.view.widthHz).toBe(sdrService.captureWidthHz());
      const peak = sdrService.snapshotSettings().peakHold;
      press(target, 'p');
      expect(sdrService.snapshotSettings().peakHold).toBe(!peak);
      press(target, 'm');
      expect(sdrService.armed).toBe('marker');
      press(target, 'z');
      press(target, 'f');
      expect(frozen).toHaveLength(1);
      expect(full).toHaveLength(1);
      // ...but not from outside the section.
      sdrService.setArmed(null);
      press(document.body, 'm');
      press(document.body, 'p');
      expect(sdrService.armed).toBeNull();
      expect(sdrService.snapshotSettings().peakHold).toBe(!peak);
    } finally {
      eventBus.off('sdrFreezeToggle', onFreeze);
      eventBus.off('sdrFullscreenRequest', onFull);
    }
  });

  it('focuses the frequency field on Enter', () => {
    running();
    const { container } = renderShortcuts(
      <>
        <div data-sdr-freq="" tabIndex={-1} data-testid="freq" />
        <SdrShortcuts />
      </>,
    );
    press(document.body, 'Enter');
    expect(document.activeElement).toBe(container.querySelector('[data-testid="freq"]'));
  });

  it('stays silent while idle', () => {
    renderShortcuts();
    const mode = sdrService.getActiveVfo().mode;
    press(document.body, 'w');
    press(document.body, '?');
    expect(sdrService.getActiveVfo().mode).toBe(mode);
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();
  });
});

/* Contract: in a file session K plays or pauses and J / L jump 10 s
 * back and forward; in a stick session K and L stay CW and LSB; on a
 * content page (the dock, which mounts no key engine) nothing answers them;
 * Space still mutes; the list names the three keys only in a file session. */
describe('SdrShortcuts in a file session', () => {
  const saved = {
    status: sdrService.status,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
  };
  const PLAYING = {
    playing: true, ended: false, durationSec: 60, loop: false, speed: 1, speeds: [1],
    canSeek: true, seekReason: null, speedReason: null, seekEpoch: 0, positionSec: 5,
  };
  afterEach(() => {
    vi.restoreAllMocks();
    sdrService.status = saved.status;
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
  });

  function transport(file) {
    sdrService.status = SDR_STATUS.RUNNING;
    vi.spyOn(sdrService, 'getPlaybackState').mockReturnValue(file ? { ...PLAYING } : null);
    return {
      toggle: vi.spyOn(sdrService, 'togglePlayback').mockResolvedValue({ ok: true }),
      skip: vi.spyOn(sdrService, 'skipPlayback').mockResolvedValue({ ok: true }),
    };
  }

  it('K toggles playback (once for a held key), J and L jump 10 s; the mode stays', () => {
    const calls = transport(true);
    renderShortcuts();
    const mode = sdrService.getActiveVfo().mode;
    press(document.body, 'k');
    expect(calls.toggle).toHaveBeenCalledTimes(1);
    press(document.body, 'k', { repeat: true });
    expect(calls.toggle).toHaveBeenCalledTimes(1);
    press(document.body, 'J');
    expect(calls.skip).toHaveBeenLastCalledWith(-10);
    press(document.body, 'l');
    expect(calls.skip).toHaveBeenLastCalledWith(10);
    press(document.body, 'l', { repeat: true });
    expect(calls.skip).toHaveBeenCalledTimes(3);
    expect(sdrService.getActiveVfo().mode).toBe(mode);
    // Space still mutes; other letters keep their meaning.
    press(document.body, ' ');
    expect(sdrService.getActiveVfo().muted).toBe(true);
    press(document.body, ' ');
    press(document.body, 'w');
    expect(sdrService.getActiveVfo().mode).toBe('wfm');
    // Not in a text field.
    const input = document.createElement('input');
    document.body.appendChild(input);
    press(input, 'k');
    expect(calls.toggle).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it('a refused jump says why, once', async () => {
    const calls = transport(true);
    calls.skip.mockResolvedValue({ ok: false, reason: 'recording' });
    const { control } = renderShortcuts();
    await act(async () => { press(document.body, 'l'); });
    await act(async () => { press(document.body, 'l'); });
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast.mock.calls[0][0]).toBe('Stop the recording to seek in the file.');
  });

  it('in a stick session K is CW and L is LSB, and nothing plays', () => {
    const calls = transport(false);
    renderShortcuts();
    press(document.body, 'k');
    expect(sdrService.getActiveVfo().mode).toBe('cw');
    press(document.body, 'l');
    expect(sdrService.getActiveVfo().mode).toBe('lsb');
    press(document.body, 'j');
    expect(calls.toggle).not.toHaveBeenCalled();
    expect(calls.skip).not.toHaveBeenCalled();
  });

  it('on a content page, with the dock and its shortcuts list mounted, K J L do nothing', async () => {
    const calls = transport(true);
    const { default: SdrDock } = await import('../SdrDock/SdrDock');
    const { makeDockHost } = await import('../../../../tests/unit/helpers/sdrDockHost');
    const { host } = makeDockHost();
    renderWithDevice(<><main id="main-content" /><SdrDock host={host} state="live" /></>, { wrapper: SdrProvider });
    const mode = sdrService.getActiveVfo().mode;
    for (const key of ['k', 'j', 'l', 'K', 'L']) press(document.body, key);
    expect(calls.toggle).not.toHaveBeenCalled();
    expect(calls.skip).not.toHaveBeenCalled();
    expect(sdrService.getActiveVfo().mode).toBe(mode);
  });

  it('the list names K, J and L only in a file session, and gives up K and L in the mode rows', async () => {
    transport(true);
    const view = renderShortcuts();
    press(document.body, '?');
    let dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    const playback = within(dialog).getByRole('region', { name: 'Playing a file' });
    const caps = el => [...el.querySelectorAll('kbd')].map(cap => cap.textContent);
    expect(caps(playback)).toEqual(['K', 'J', 'L']);
    const modes = within(dialog).getByRole('region', { name: 'Modes' });
    expect(caps(modes)).not.toContain('K');
    expect(caps(modes)).not.toContain('L');
    expect(within(modes).getByText('USB')).toBeInTheDocument();
    expect(within(dialog).getByText(/K and L control playback/)).toBeInTheDocument();
    view.unmount();

    vi.restoreAllMocks();
    transport(false);
    renderShortcuts();
    press(document.body, '?');
    dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(dialog).queryByRole('region', { name: 'Playing a file' })).toBeNull();
    expect(caps(within(dialog).getByRole('region', { name: 'Modes' }))).toEqual(['N', 'W', 'A', 'U', 'L', 'K', 'X']);
    expect(within(dialog).queryByText(/K and L control playback/)).toBeNull();
  });

  it.each(['en', 'pl', 'de', 'it'])('%s: the playback group and the mode rows\' file forms are there', locale => {
    const messages = JSON.parse(readFileSync(path.join(process.cwd(), `src/i18n/messages/${locale}/SdrShortcuts.json`), 'utf8'));
    expect(messages.fileGroup.rows.map(row => row.keys)).toEqual([['K'], ['J', 'L']]);
    const modes = messages.groups.find(group => group.id === 'modes').rows;
    expect(modes.find(row => row.keys.includes('K')).fileHidden).toBe(true);
    expect(modes.find(row => row.keys.includes('L')).fileKeys).toEqual(['U']);
    expect(messages.fileNote).toMatch(/K/);
  });
});
