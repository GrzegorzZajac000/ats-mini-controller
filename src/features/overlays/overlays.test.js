import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import Cockpit from './Cockpit/Cockpit';
import GalleryDialog from './GalleryDialog/GalleryDialog';
import PipPanel from './PipPanel/PipPanel';
import SeekDialog from './SeekDialog/SeekDialog';
import SoundDialog from './SoundDialog/SoundDialog';
import ThemeEditorDialog from './ThemeEditorDialog/ThemeEditorDialog';
import ToastStack from './ToastStack/ToastStack';

const FRAME = {
  version: 238, frequencyHz: 9580000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k',
  agcIdx: 0, volume: 35, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02', tuningCapacitor: 0,
};
const connected = (extra = {}) => makeDeviceControl({ serial: { connected: true, transport: 'usb', baudRate: 115200 }, ...extra });
const live = (extra = {}) => makeDeviceStatus({ version: 238, deviceStatus: FRAME, ...extra });

// Every 'command' the component emits, in order.
function recordCommands() {
  const seen = [];
  const handler = payload => seen.push(payload);
  eventBus.on('command', handler);
  return { seen, stop: () => eventBus.off('command', handler) };
}

describe('ToastStack', () => {
  it('puts info and success in the polite region, warnings and errors in the alert one', () => {
    const control = makeDeviceControl({
      toast: { toasts: [{ id: 1, message: 'Saved', type: 'success' }, { id: 2, message: 'Lost the radio', type: 'error' }] },
    });
    renderWithDevice(<ToastStack />, { control });
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    expect(screen.getByRole('status')).not.toHaveTextContent('Lost the radio');
    expect(screen.getByRole('alert')).toHaveTextContent('Lost the radio');
  });

  it('keeps both live regions mounted while empty', () => {
    renderWithDevice(<ToastStack />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  });

  it('pauses on hover and focus, resumes when both leave; dismiss and action act on that toast', async () => {
    const onClick = vi.fn();
    const control = makeDeviceControl({ toast: { toasts: [{ id: 7, message: 'Station found', type: 'info', action: { label: 'Tune', onClick } }] } });
    const { user } = renderWithDevice(<ToastStack />, { control });
    const toast = screen.getByText('Station found').parentElement;
    await user.hover(toast);
    expect(control.toast.pauseToast).toHaveBeenCalledWith(7);
    await user.unhover(toast);
    expect(control.toast.resumeToast).toHaveBeenCalledWith(7);
    await user.click(screen.getByRole('button', { name: 'Tune' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(control.toast.dismissToast).toHaveBeenCalledWith(7);
    await user.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(control.toast.dismissToast).toHaveBeenCalledTimes(2);
  });
});

// A modal <dialog> makes everything outside it inert and
// draws over it from the top layer, so a toast raised while one is open (a
// dialog action's "Saved", a refusal) went unseen and its action could not
// be reached. The stack moves into the topmost open modal dialog, as it
// moves into a full-screen card, and back when it closes.
describe('ToastStack above an open modal dialog', () => {
  const stackEl = () => document.querySelector('[data-toast-stack]');
  const flush = () => act(async () => {});
  const shots = [{ data: 'data:image/bmp;base64,AA==', timestamp: Date.UTC(2026, 8, 27, 18, 40, 51) }];

  function Harness({ open, control }) {
    return (
      <>
        <GalleryDialog open={open} onClose={vi.fn()} screenshots={shots} onRemove={vi.fn()} onClear={vi.fn()} />
        <ToastStack />
      </>
    );
  }

  it('moves into an ATS dialog while it is open, its action still works there, and comes back when it closes', async () => {
    const onClick = vi.fn();
    const control = makeDeviceControl({ toast: { toasts: [{ id: 3, message: 'Capture saved', type: 'info', action: { label: 'Open', onClick } }] } });
    const view = renderWithDevice(<Harness open={false} />, { control });
    const home = stackEl().parentElement;
    expect(stackEl().closest('dialog')).toBeNull();

    view.rerender(<Harness open />);
    await flush();
    const dialog = screen.getByRole('dialog', { name: 'Screenshot gallery' });
    expect(dialog.contains(stackEl())).toBe(true);
    // Still one stack, both live regions with it, nothing mirrored.
    expect(document.querySelectorAll('[data-toast-stack]')).toHaveLength(1);
    expect(within(dialog).getByRole('status')).toHaveTextContent('Capture saved');
    await view.user.click(within(dialog).getByRole('button', { name: 'Open' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(control.toast.dismissToast).toHaveBeenCalledWith(3);

    view.rerender(<Harness open={false} />);
    await flush();
    expect(stackEl().closest('dialog')).toBeNull();
    expect(stackEl().parentElement).toBe(home);
  });

  it('follows the topmost of two open dialogs, and a dialog removed while open lets it go', async () => {
    const outer = document.createElement('dialog');
    const inner = document.createElement('dialog');
    document.body.append(outer, inner);
    renderWithDevice(<ToastStack />);
    outer.showModal();
    await flush();
    expect(outer.contains(stackEl())).toBe(true);
    inner.showModal();
    await flush();
    expect(inner.contains(stackEl())).toBe(true);
    inner.close();
    await flush();
    expect(outer.contains(stackEl())).toBe(true);
    // Unmounted while open (useModalDialog's callers do this): no close steps run.
    outer.remove();
    await flush();
    expect(stackEl()).not.toBeNull();
    expect(stackEl().isConnected).toBe(true);
    expect(stackEl().closest('dialog')).toBeNull();
    inner.remove();
  });

  it('a modal dialog over a full-screen card takes the stack; closing it hands it back to the card', async () => {
    const card = document.createElement('div');
    card.setAttribute('data-toast-host', '');
    document.body.append(card);
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => card });
    try {
      renderWithDevice(<ToastStack />);
      act(() => document.dispatchEvent(new Event('fullscreenchange')));
      expect(card.contains(stackEl())).toBe(true);
      dialog.showModal();
      await flush();
      expect(dialog.contains(stackEl())).toBe(true);
      dialog.close();
      await flush();
      expect(card.contains(stackEl())).toBe(true);
    } finally {
      delete document.fullscreenElement;
      card.remove();
      dialog.remove();
    }
  });
});

// A toast's action or Dismiss removes the toast under the
// focus it holds; inside a modal dialog that dropped focus on <body>. Focus
// goes back where it came from (the element focused before the toast), if
// that is still there and usable; else the host dialog's first enabled
// button; else the page's main region.
describe('ToastStack focus after an action or Dismiss', () => {
  const shots = [{ data: 'data:image/bmp;base64,AA==', timestamp: Date.UTC(2026, 8, 27, 18, 40, 51) }];
  const flush = () => act(async () => {});
  const toastWith = action => makeDeviceControl({ toast: { toasts: [{ id: 5, message: 'Capture saved', type: 'info', action } ] } });

  function Harness({ extra = null }) {
    return (
      <>
        <GalleryDialog open onClose={vi.fn()} screenshots={shots} onRemove={vi.fn()} onClear={vi.fn()} />
        {extra}
        <ToastStack />
      </>
    );
  }

  it('Dismiss inside a dialog returns focus to the control focused before the toast', async () => {
    const control = toastWith(null);
    const { user } = renderWithDevice(<Harness />, { control });
    await flush();
    const dialog = screen.getByRole('dialog', { name: 'Screenshot gallery' });
    const before = within(dialog).getByRole('button', { name: /Remove screenshot/ });
    await user.click(before);
    await user.click(within(dialog).getByRole('button', { name: 'Dismiss notification' }));
    expect(control.toast.dismissToast).toHaveBeenCalledWith(5);
    expect(document.activeElement).toBe(before);
  });

  it('an action that leaves focus in the toast returns it the same way; one that moved focus keeps its choice', async () => {
    let target = null;
    const control = toastWith({ label: 'Open', onClick: () => target?.focus() });
    const { user } = renderWithDevice(<Harness />, { control });
    await flush();
    const dialog = screen.getByRole('dialog', { name: 'Screenshot gallery' });
    const before = within(dialog).getByRole('button', { name: /Remove screenshot/ });
    await user.click(before);
    await user.click(within(dialog).getByRole('button', { name: 'Open' }));
    expect(document.activeElement).toBe(before);

    target = within(dialog).getByRole('button', { name: /Clear all/ });
    await user.click(within(dialog).getByRole('button', { name: 'Open' }));
    expect(document.activeElement).toBe(target);
  });

  it('when that control is gone, the dialog\'s first enabled button takes focus', async () => {
    const control = toastWith(null);
    const { user } = renderWithDevice(<Harness extra={<button type="button">Outside</button>} />, { control });
    await flush();
    const dialog = screen.getByRole('dialog', { name: 'Screenshot gallery' });
    const before = within(dialog).getByRole('button', { name: /Remove screenshot/ });
    await user.click(before);
    const dismiss = within(dialog).getByRole('button', { name: 'Dismiss notification' });
    act(() => dismiss.focus());
    before.remove();
    await user.click(dismiss);
    const first = [...dialog.querySelectorAll('button')].find(b => !b.disabled && !b.closest('[data-toast-stack]'));
    expect(first).toBeDefined();
    expect(document.activeElement).toBe(first);
  });

  it('with no dialog and no control to return to, focus goes to the main region', async () => {
    const control = toastWith(null);
    const { user } = renderWithDevice(
      <>
        <main id="main-content" tabIndex={-1}><button type="button">Tune</button></main>
        <ToastStack />
      </>,
      { control },
    );
    const tune = screen.getByRole('button', { name: 'Tune' });
    await user.click(tune);
    const dismiss = screen.getByRole('button', { name: 'Dismiss notification' });
    act(() => dismiss.focus());
    tune.remove();
    await user.click(dismiss);
    expect(document.activeElement).toBe(document.getElementById('main-content'));
  });
});

describe('GalleryDialog', () => {
  const shots = [
    { data: 'data:image/bmp;base64,AA==', timestamp: Date.UTC(2026, 8, 27, 18, 40, 51) },
    { data: 'data:image/bmp;base64,AQ==', timestamp: Date.UTC(2026, 8, 27, 18, 42, 7) },
  ];

  it('lists captures newest first, each with a UTC time, download and remove', async () => {
    const onRemove = vi.fn();
    const { user } = renderWithDevice(<GalleryDialog open onClose={vi.fn()} screenshots={shots} onRemove={onRemove} onClear={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Screenshot gallery' });
    const images = within(dialog).getAllByRole('img');
    expect(images.map(img => img.getAttribute('alt'))).toEqual(['Radio screen at 18:42:07 UTC', 'Radio screen at 18:40:51 UTC']);
    expect(within(dialog).getByText('2 of 50')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Remove screenshot taken at 18:40:51 UTC' }));
    expect(onRemove).toHaveBeenCalledWith(shots[0].timestamp);
  });

  it('asks before clearing everything, in an alertdialog that starts on Cancel', async () => {
    const onClear = vi.fn();
    const { user } = renderWithDevice(<GalleryDialog open onClose={vi.fn()} screenshots={shots} onRemove={vi.fn()} onClear={onClear} />);
    await user.click(screen.getByRole('button', { name: 'Clear all…' }));
    const confirm = screen.getByRole('alertdialog', { name: 'Clear all screenshots?' });
    expect(confirm).toHaveAccessibleDescription(/All 2 screenshots are removed/);
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(confirm).getByRole('button', { name: 'Clear all' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('says how to fill it when empty, and offers no Clear', () => {
    renderWithDevice(<GalleryDialog open onClose={vi.fn()} screenshots={[]} onRemove={vi.fn()} onClear={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'No screenshots yet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear all…' })).not.toBeInTheDocument();
  });
});

describe('SoundDialog', () => {
  it('explains the cabling, continues, and reports a refused microphone as an alert', async () => {
    const onContinue = vi.fn();
    const { user, rerender } = renderWithDevice(<SoundDialog open micError={null} onContinue={onContinue} onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Connect sound' });
    expect(within(dialog).getByRole('link', { name: /Audio streaming guide.*opens in a new tab/ })).toHaveAttribute('target', '_blank');
    expect(within(dialog).getByRole('alert')).toBeEmptyDOMElement();
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
    rerender(<SoundDialog open micError="Permission denied" onContinue={onContinue} onClose={vi.fn()} />);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Permission denied');
  });
});

describe('ThemeEditorDialog', () => {
  const THEME = `Color theme Default: ${'x0000xFFFF'.repeat(22)}`;

  it('fills 44 labelled colour inputs from the radio’s theme line', () => {
    renderWithDevice(<ThemeEditorDialog open onClose={vi.fn()} connected />, { control: connected() });
    expect(screen.getByRole('heading', { name: 'No theme loaded' })).toBeInTheDocument();
    act(() => eventBus.emit('themeData', THEME));
    const inputs = screen.getAllByLabelText(/^Colour \d\d$/);
    expect(inputs).toHaveLength(44);
    expect(inputs[1]).toHaveValue('#ffffff');
    expect(inputs[1]).toHaveAccessibleDescription('0xFFFF · #FFFFFF');
    expect(screen.getByText('44 slots')).toBeInTheDocument();
  });

  it('shows the latest screenshot as the preview, or says how to get one', () => {
    const { unmount } = renderWithDevice(<ThemeEditorDialog open onClose={vi.fn()} connected />, { control: connected() });
    expect(screen.getByText(/latest screenshot shows here/)).toBeInTheDocument();
    unmount();
    renderWithDevice(<ThemeEditorDialog open onClose={vi.fn()} connected />, {
      control: connected({ screenshot: { screenshot: 'data:image/bmp;base64,AA==' } }),
    });
    expect(screen.getByRole('img', { name: 'Latest screenshot of the radio' })).toBeInTheDocument();
  });

  it('needs a radio to get or preview a theme', () => {
    renderWithDevice(<ThemeEditorDialog open onClose={vi.fn()} connected={false} />);
    expect(screen.getByRole('button', { name: 'Get current theme' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Preview on radio' })).toBeDisabled();
  });
});

describe('SeekDialog', () => {
  it('shows the readouts, steps a threshold from its default and seeks only with a radio', async () => {
    const { user } = renderWithDevice(
      <SeekDialog open onClose={vi.fn()} connected={false} showToast={vi.fn()} profile={makeDeviceStatus().device} />,
      { status: live() },
    );
    const dialog = screen.getByRole('dialog', { name: 'Seek station' });
    expect(within(dialog).getByText('9 580.000 kHz')).toBeInTheDocument();
    const rssi = within(dialog).getByRole('group', { name: 'RSSI threshold · default 10' });
    expect(within(rssi).getByRole('status')).toHaveTextContent('10');
    await user.click(within(rssi).getByRole('button', { name: /next/ }));
    expect(within(rssi).getByRole('status')).toHaveTextContent('11');
    expect(within(dialog).getByRole('button', { name: 'Seek up' })).toBeDisabled();
  });

  it('says why an SSB mode cannot seek', () => {
    renderWithDevice(
      <SeekDialog open onClose={vi.fn()} connected showToast={vi.fn()} profile={makeDeviceStatus().device} />,
      { status: live({ deviceStatus: { ...FRAME, mode: 'USB' } }), control: connected() },
    );
    expect(screen.getByText(/not available in SSB modes/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Seek down' })).toBeDisabled();
  });
});

describe('Cockpit', () => {
  let commands;
  beforeEach(() => { commands = recordCommands(); });
  afterEach(() => commands.stop());

  const renderCockpit = (options = {}) => renderWithDevice(<Cockpit open onClose={options.onClose ?? vi.fn()} />, {
    status: live(), control: connected(), ...options,
  });

  it('is a labelled modal with the frequency, a meter and the controls the firmware has', () => {
    renderCockpit();
    const cockpit = screen.getByRole('dialog', { name: 'Cockpit' });
    expect(within(cockpit).getByRole('meter', { name: 'Signal strength (RSSI)' })).toHaveAttribute('aria-valuenow', '42');
    expect(within(cockpit).getByRole('group', { name: 'Band' })).toHaveTextContent('31M');
    expect(within(cockpit).getByRole('button', { name: 'Mute, volume 35 of 63' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('the knob is a slider: arrows one step, Page Up five, and the page shortcuts never see those keys', () => {
    const windowKeys = vi.fn();
    window.addEventListener('keydown', windowKeys);
    renderCockpit();
    const knob = screen.getByRole('slider', { name: 'Tuning knob' });
    // Focus starts on the knob, the cockpit's main control.
    expect(knob).toHaveFocus();
    expect(knob.getAttribute('aria-valuetext')).toMatch(/^9\s580\.000 kHz$/);
    expect(knob).toHaveAttribute('aria-valuenow', '9580');
    expect(knob).toHaveAttribute('aria-valuemin', '9000');
    fireEvent.keyDown(knob, { key: 'ArrowRight' });
    fireEvent.keyDown(knob, { key: 'PageDown' });
    expect(commands.seen).toEqual([
      { command: 'right', screenshot: false },
      ...Array(5).fill({ command: 'left', screenshot: false }),
    ]);
    expect(windowKeys).not.toHaveBeenCalled();
    window.removeEventListener('keydown', windowKeys);
  });

  it('←/→ and Page Up/Down tune from anywhere in the cockpit, and the page shortcuts never see them', () => {
    const windowKeys = vi.fn();
    window.addEventListener('keydown', windowKeys);
    renderCockpit();
    // Focus on a button (after any click): the page's arrow handler skips
    // buttons and has no Page keys, so the cockpit answers them itself.
    const button = screen.getByRole('button', { name: 'Previous band' });
    fireEvent.keyDown(button, { key: 'ArrowLeft', code: 'ArrowLeft' });
    fireEvent.keyDown(button, { key: 'PageUp', code: 'PageUp' });
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Cockpit' }), { key: 'ArrowRight', code: 'ArrowRight' });
    expect(commands.seen).toEqual([
      { command: 'left', screenshot: false },
      ...Array(5).fill({ command: 'right', screenshot: false }),
      { command: 'right', screenshot: false },
    ]);
    expect(windowKeys).not.toHaveBeenCalled();
    window.removeEventListener('keydown', windowKeys);
    // The main knob's dial turned with them: −1 + 5 + 1 = 5 detents of 18°.
    const dial = screen.getByRole('slider', { name: 'Tuning knob' }).querySelector('[style*="rotate"]:not([class*="tick"])');
    expect(dial.style.transform).toBe('rotate(90deg)');
  });

  it('the step knob replaces the step buttons and tunes one step per key', () => {
    renderCockpit();
    expect(screen.queryByRole('button', { name: /one step/ })).not.toBeInTheDocument();
    const stepKnob = screen.getByRole('slider', { name: /^Step knob, step / });
    fireEvent.keyDown(stepKnob, { key: 'ArrowLeft' });
    fireEvent.keyDown(stepKnob, { key: 'ArrowRight' });
    expect(commands.seen).toEqual([
      { command: 'left', screenshot: false },
      { command: 'right', screenshot: false },
    ]);
  });

  it('D and the Exit button both leave', async () => {
    const onClose = vi.fn();
    const { user } = renderCockpit({ onClose });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Previous band' }), { key: 'd', code: 'KeyD' });
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getAllByRole('button', { name: 'Exit cockpit' })[0]);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('mute ramps the volume down one press at a time', async () => {
    const { user } = renderCockpit();
    await user.click(screen.getByRole('button', { name: 'Mute, volume 35 of 63' }));
    expect(commands.seen).toHaveLength(35);
    expect(commands.seen.every(c => c.command === 'volumeDown' && c.screenshot === false)).toBe(true);
  });

  it('quick recall tunes a slot and names the one on air', async () => {
    const tuneToFreqHz = vi.fn();
    const recallSlot = vi.fn(async () => false);
    const slots = [
      { slotNumber: 2, band: '41M', frequency: 7440000, mode: 'AM' },
      { slotNumber: 1, band: '31M', frequency: 9580000, mode: 'AM' },
    ];
    const { user } = renderCockpit({
      control: connected({ memory: { memorySlots: slots, recallSlot }, tuning: { tuneToFreqHz } }),
    });
    const recall = screen.getByRole('region', { name: 'Memory' });
    const buttons = within(recall).getAllByRole('button', { name: /^Tune to/ });
    expect(buttons[0]).toHaveAttribute('aria-current', 'true');
    await user.click(buttons[1]);
    expect(recallSlot).toHaveBeenCalledWith(slots[0]);
    expect(tuneToFreqHz).toHaveBeenCalledWith(7440000, 'AM');
  });

  it('a firmware that has not been verified gets no tuning or setting controls', () => {
    renderCockpit({ status: live({ deviceId: 'berndt' }) });
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });
});

describe('PipPanel', () => {
  it('shows the frequency and one group per command pair, sending without auto-screenshots', async () => {
    const commands = recordCommands();
    const { user } = renderWithDevice(<PipPanel connected />, { status: live(), control: connected() });
    expect(screen.getByRole('img', { name: 'Radio connected' })).toBeInTheDocument();
    for (const name of ['Tune', 'Band', 'Mode', 'Step', 'Volume']) expect(screen.getByRole('group', { name })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next band' }));
    expect(commands.seen).toEqual([{ command: 'nextBand', screenshot: false }]);
    commands.stop();
  });
});

describe('DecoderDialog', () => {
  it('without audio: explains, and Connect audio opens the sound dialog', async () => {
    const { default: DecoderDialog } = await import('./DecoderDialog/DecoderDialog');
    const onOpenSound = vi.fn();
    const { user } = renderWithDevice(<DecoderDialog open onClose={vi.fn()} audioStreamRef={{ current: null }} onOpenSound={onOpenSound} />);
    const dialog = screen.getByRole('dialog', { name: 'Digital decoder' });
    expect(within(dialog).getByText('Experimental')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['CW', 'RTTY', 'FT8', 'SSTV']);
    await user.click(within(dialog).getByRole('tab', { name: 'RTTY' }));
    expect(within(dialog).getByRole('tab', { name: 'RTTY' })).toHaveAttribute('aria-selected', 'true');
    await user.click(within(dialog).getByRole('button', { name: 'Connect audio' }));
    expect(onOpenSound).toHaveBeenCalledTimes(1);
  });
});

describe('ScannerDialog', () => {
  it('offers Spectrum and Stations, and the stations source with its count', async () => {
    const { default: ScannerDialog } = await import('./ScannerDialog/ScannerDialog');
    const slots = [{ slotNumber: 1, band: '31M', frequency: 9580000, mode: 'AM' }];
    const { user } = renderWithDevice(
      <ScannerDialog open onClose={vi.fn()} initialTab="stations" initialSource="memory" connected memorySlots={slots} tuneToFreqHz={vi.fn()} showToast={vi.fn()} />,
      { status: live(), control: connected() },
    );
    const dialog = screen.getByRole('dialog', { name: 'Scanner' });
    expect(within(dialog).getByRole('tab', { name: 'Stations' })).toHaveAttribute('aria-selected', 'true');
    const source = within(dialog).getByRole('combobox', { name: 'Scan source' });
    expect(source).toHaveDisplayValue('Memory slots · 1');
    await user.selectOptions(source, 'eibi');
    expect(within(dialog).getByText(/filter the list/)).toBeInTheDocument();
  });

  it('stations: shows the list it will walk, the firmware thresholds and a Ready state', async () => {
    const { default: ScannerDialog } = await import('./ScannerDialog/ScannerDialog');
    const slots = [
      { slotNumber: 1, band: '31M', frequency: 9580000, mode: 'AM' },
      { slotNumber: 2, band: 'VHF', frequency: 101200000, mode: 'FM' },
    ];
    renderWithDevice(
      <ScannerDialog open onClose={vi.fn()} initialTab="stations" initialSource="memory" connected memorySlots={slots} tuneToFreqHz={vi.fn()} showToast={vi.fn()} />,
      { status: live(), control: connected() },
    );
    const dialog = screen.getByRole('dialog', { name: 'Scanner' });
    const list = within(dialog).getByRole('region', { name: 'In this list' });
    expect(within(list).getByText('2 stations')).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual(['#01 · 31M9.580 MHzAM', '#02 · VHF101.200 MHzFM']);
    // Two families in the list: both threshold rows, then the hold time.
    expect(within(dialog).getByText('AM: RSSI ≥ 10 · SNR ≥ 3')).toBeInTheDocument();
    expect(within(dialog).getByText('FM: RSSI ≥ 5 · SNR ≥ 2 · holds 5 s')).toBeInTheDocument();
    expect(within(dialog).getByText('Ready')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Start scan' })).toBeEnabled();
  });

  it('spectrum: says to pick a band, then previews the grid before any sweep', async () => {
    const { default: ScannerDialog } = await import('./ScannerDialog/ScannerDialog');
    const { user } = renderWithDevice(
      <ScannerDialog open onClose={vi.fn()} initialTab="spectrum" connected memorySlots={[]} tuneToFreqHz={vi.fn()} showToast={vi.fn()} />,
      { status: live(), control: connected() },
    );
    const dialog = screen.getByRole('dialog', { name: 'Scanner' });
    expect(within(dialog).getByText('Pick a band')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Start scan' })).toBeDisabled();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Band' }), '31M');
    expect(within(dialog).getByRole('spinbutton', { name: 'Start (MHz)' })).toHaveValue(9);
    expect(within(dialog).getByText('No sweep yet')).toBeInTheDocument();
    expect(within(dialog).getByRole('img', { name: /Spectrum scan chart/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Start scan' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'PNG' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'CSV' })).toBeDisabled();
  });

  it('a firmware without the spectrum sweep has no Spectrum tab, even when asked for it', async () => {
    const { default: ScannerDialog } = await import('./ScannerDialog/ScannerDialog');
    renderWithDevice(
      <ScannerDialog open onClose={vi.fn()} initialTab="spectrum" connected memorySlots={[]} tuneToFreqHz={vi.fn()} showToast={vi.fn()} />,
      { status: live({ deviceId: 'berndt' }), control: connected() },
    );
    expect(screen.queryByRole('tab', { name: 'Spectrum' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Stations' })).toHaveAttribute('aria-selected', 'true');
  });
});
