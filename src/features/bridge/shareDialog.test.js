import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { qrMatrix } from '@/bridge/host/qr';
import { useRouter } from '@/i18n/navigation';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import ShareDialog from './ShareDialog/ShareDialog';
import StopDialog from './StopDialog';
import QrImage from './parts/QrImage';
import SecretField from './parts/SecretField';

// The level meter needs Web Audio, which jsdom lacks: each test states the level.
const level = vi.hoisted(() => ({ value: null, calls: [] }));
vi.mock('./useInputLevel', () => ({ default: (...args) => { level.calls.push(args); return level.value; } }));

const FRAME = { version: 242, frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 35, rssi: 42, snr: 18 };
const LINK = 'https://atsminiradio.test/en/remote#Usxh8pRpCcE4iSik0cXOTw';
const PW = 'k7m2q9xd4tpew8hn';
const confirmed = (extra = {}) => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed', ...extra });
const lineIn = { kind: 'audioinput', deviceId: 'usb', label: 'USB Audio CODEC' };
const connected = (audio = {}) => makeDeviceControl({
  serial: { connected: true, transport: 'ble' },
  audio: { audioActive: true, inputDevices: [lineIn], inputId: 'usb', ...audio },
});
const actions = () => ({
  openDialog: vi.fn(), closeDialog: vi.fn(), start: vi.fn(), cancel: vi.fn(), askStop: vi.fn(), askFirmware: vi.fn(),
  dismissConfirm: vi.fn(), stop: vi.fn(async () => {}), setControl: vi.fn(), takeControlBack: vi.fn(), kick: vi.fn(),
  togglePanel: vi.fn(), closePanel: vi.fn(),
});
const view = (over = {}) => ({
  dialogOpen: true, panelOpen: false, confirm: null, stage: 'setup', steps: { volume: 'todo', session: 'todo', link: 'todo' },
  volume: null, error: null, link: null, password: null, control: false, session: null, ...over,
});
const sharing = (over = {}) => view({
  stage: 'active', link: LINK, password: PW, steps: { volume: 'done', session: 'done', link: 'done' },
  session: { phase: 'sharing', signaling: 'online', turn: 'ok', control: false, lockedOut: false, radioLost: false, audioLost: false, guests: [] },
  ...over,
});

beforeEach(() => {
  Object.defineProperty(navigator, 'userAgentData', { value: { mobile: false }, configurable: true });
  level.value = { db: null, silent: false, clipping: false, measuring: false };
});

describe('Share dialog: setup', () => {
  it('starts on the audio input, lists readiness in words and shows the password as one string', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: connected() });
    const dialog = screen.getByRole('dialog', { name: 'Share radio' });
    expect(screen.getByRole('combobox', { name: 'Audio input' })).toHaveFocus();
    const list = within(dialog).getAllByRole('listitem').map(li => li.textContent);
    expect(list[0]).toMatch(/Radio connected.*firmware 2\.42 · Bluetooth/);
    expect(list[1]).toMatch(/Official firmware reports the volume/);
    expect(within(dialog).getByRole('meter', { name: 'Level' })).toHaveAttribute('aria-valuetext', 'silence');
    expect(screen.getByTestId('bridge-password').textContent).toMatch(/^[0-9a-z]{16}$/);
    // One text node, no spans: the groups of four were CSS-only spans with the same textContent.
    expect(screen.getByTestId('bridge-password').children).toHaveLength(0);
  });

  it('copies the password without spaces and says so', async () => {
    const control = connected();
    const { user } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control });
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(await navigator.clipboard.readText()).toMatch(/^[0-9a-z]{16}$/);
    // Inside the modal dialog, never a toast (it would sit under the backdrop).
    expect(control.toast.showToast).not.toHaveBeenCalled();
    // The name stays "Copy password"; only the icon says it worked
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy password' }).querySelector('svg').getAttribute('class')).toContain('lucide-check'));
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
  });

  it('tells the host, as plain text, that guests will see the IP address', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: connected() });
    const note = screen.getByText('People who join will see your IP address, and you will see theirs.');
    expect(note.closest('[aria-live], [role="alert"], [role="status"]')).toBeNull();
  });

  it('starts with the generated password and the control choice', async () => {
    const a = actions();
    const { user } = renderWithDevice(<ShareDialog view={view()} actions={a} />, { status: confirmed(), control: connected() });
    await user.click(screen.getByRole('switch', { name: 'Guests can control the radio' }));
    await user.click(screen.getByRole('button', { name: 'Start sharing' }));
    expect(a.start).toHaveBeenCalledWith({ password: expect.stringMatching(/^[0-9a-z]{16}$/), control: true });
  });

  it('keeps Start focusable but unavailable without a live input, and says why', async () => {
    const a = actions();
    const { user } = renderWithDevice(<ShareDialog view={view()} actions={a} />, { status: confirmed(), control: connected({ audioActive: false }) });
    const start = screen.getByRole('button', { name: 'Start sharing' });
    expect(start).toHaveAttribute('aria-disabled', 'true');
    expect(start).toHaveAccessibleDescription('Choose an audio input that has sound.');
    await user.click(start);
    expect(a.start).not.toHaveBeenCalled();
  });

  it('explains the hardware when only built-in microphones exist', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, {
      status: confirmed(),
      control: connected({ inputDevices: [{ kind: 'audioinput', deviceId: 'mic', label: 'Mikrofon (MacBook Pro) (Built-in)' }], inputId: 'mic' }),
    });
    expect(screen.getByText('Only built-in microphones are available.')).toBeInTheDocument();
    expect(screen.getByText(/UCA202-class device/)).toBeInTheDocument();
  });

  it('a microphone-like label (Windows names line-ins that way) warns but does not block, in any language', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, {
      status: confirmed(),
      control: connected({ inputDevices: [{ kind: 'audioinput', deviceId: 'usb', label: 'Mikrofon (USB Audio CODEC)' }], inputId: 'usb' }),
    });
    expect(screen.getByText('This input looks like a microphone, not a line-in.')).toBeInTheDocument();
    expect(screen.getByText(/UCA202-class device/)).toBeInTheDocument();
    expect(screen.queryByText('Only built-in microphones are available.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start sharing' })).not.toHaveAttribute('aria-disabled');
  });

  it('silence alone (a line-in before the ramp brings the volume up) warns but does not block', () => {
    level.value = { db: -80, silent: true, clipping: false, measuring: true };
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: connected() });
    expect(screen.getByText('The level stays at silence.')).toBeInTheDocument();
    expect(screen.getByText(/UCA202-class device/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start sharing' })).not.toHaveAttribute('aria-disabled');
  });

  it('only built-in microphones and silence: no line input, Start unavailable', () => {
    level.value = { db: -80, silent: true, clipping: false, measuring: true };
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, {
      status: confirmed(),
      control: connected({ inputDevices: [{ kind: 'audioinput', deviceId: 'mic', label: 'MacBook Pro Microphone (Built-in)' }], inputId: 'mic' }),
    });
    expect(screen.getByText('No line input found')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start sharing' })).toHaveAccessibleDescription('Choose an audio input that has sound.');
    expect(screen.getByRole('meter', { name: 'Level' })).toHaveAttribute('aria-valuetext', 'silence');
  });

  it('validates an own password on blur, as an alert on an invalid field', async () => {
    const a = actions();
    const { user } = renderWithDevice(<ShareDialog view={view()} actions={a} />, { status: confirmed(), control: connected() });
    await user.click(screen.getByRole('button', { name: 'Use my own' }));
    const field = screen.getByLabelText('Your password for guests', { selector: 'input' });
    await user.type(field, 'radio-garden-24');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Use at least 16 characters.');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getByRole('button', { name: 'Start sharing' }));
    expect(a.start).not.toHaveBeenCalled();
    await user.type(field, '6');
    await user.click(screen.getByRole('button', { name: 'Start sharing' }));
    expect(a.start).toHaveBeenCalledWith({ password: 'radio-garden-246', control: false });
  });
});

describe('Share dialog: starting and sharing on', () => {
  it('shows the ramp as a progressbar and the steps in words', () => {
    renderWithDevice(<ShareDialog view={view({ stage: 'starting', volume: 32, steps: { volume: 'busy', session: 'todo', link: 'todo' } })} actions={actions()} />, { status: confirmed(), control: connected() });
    expect(screen.getByRole('progressbar', { name: 'Volume' })).toHaveAttribute('aria-valuetext', '32 of 63 → 47');
    expect(screen.getByText(/Setting the radio volume to 75%/).textContent).toContain('in progress');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('sharing on: status, read-only link, hidden password, QR of the link only', async () => {
    const a = actions();
    const { user } = renderWithDevice(<ShareDialog view={sharing({ dialogOpen: true })} actions={a} />, { status: confirmed(), control: connected() });
    expect(screen.getByRole('dialog', { name: 'Sharing is on' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Your radio is shared/);
    expect(screen.getByRole('textbox', { name: 'Link' })).toHaveAttribute('readonly');
    expect(screen.getByRole('textbox', { name: 'Link' })).toHaveValue(LINK);
    expect(screen.queryByText(PW)).toBeNull();
    const qr = screen.getByRole('img', { name: 'QR code for the share link' });
    const svg = decodeURIComponent(qr.getAttribute('src').split(',')[1]);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).not.toContain(PW);
    await user.click(screen.getByRole('button', { name: 'Stop sharing' }));
    expect(a.askStop).toHaveBeenCalled();
  });

  it('the QR image is the same in the dark and the light theme', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    const { unmount } = renderWithDevice(<ShareDialog view={sharing()} actions={actions()} />, { status: confirmed(), control: connected() });
    const dark = screen.getByRole('img', { name: 'QR code for the share link' }).getAttribute('src');
    unmount();
    document.documentElement.setAttribute('data-theme', 'light');
    renderWithDevice(<ShareDialog view={sharing()} actions={actions()} />, { status: confirmed(), control: connected() });
    expect(screen.getByRole('img', { name: 'QR code for the share link' }).getAttribute('src')).toBe(dark);
  });
});

describe('Stop confirmations', () => {
  it('Stop sharing? is an alertdialog that starts on Keep sharing', async () => {
    const a = actions();
    const { user } = renderWithDevice(<StopDialog view={sharing({ confirm: { kind: 'stop' }, session: { guests: [{}, {}] } })} actions={a} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Stop sharing?' });
    expect(dialog).toHaveAccessibleDescription(/2 guests will be disconnected/);
    expect(screen.getByRole('button', { name: 'Keep sharing' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Stop sharing' }));
    expect(a.stop).toHaveBeenCalled();
  });

  it('D: the confirming Stop button carries the circle-stop icon', () => {
    renderWithDevice(<StopDialog view={sharing({ confirm: { kind: 'stop' }, session: { guests: [{}] } })} actions={actions()} />);
    const icon = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Stop sharing' }).querySelector('svg');
    expect(icon.getAttribute('class')).toContain('lucide-circle-stop');
  });

  it('before the installer: stop, then open it', async () => {
    const a = actions();
    const { user } = renderWithDevice(<StopDialog view={sharing({ confirm: { kind: 'firmware', href: '/firmware' }, session: { guests: [{}] } })} actions={a} />);
    expect(screen.getByRole('alertdialog', { name: 'Stop sharing first?' })).toHaveAccessibleDescription(/1 guest will be disconnected/);
    expect(screen.getByRole('button', { name: 'Stay here' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Stop and open installer' }));
    expect(a.stop).toHaveBeenCalled();
    expect(vi.mocked(useRouter)().push).toHaveBeenCalledWith('/firmware');
  });

  it('already on the installer: the safe choice is "Keep sharing" (it leaves the page), back to the page before', async () => {
    const a = actions();
    const router = vi.mocked(useRouter)();
    router.replace.mockClear();
    const { user } = renderWithDevice(<StopDialog view={sharing({ confirm: { kind: 'firmware', href: null, returnTo: '/guides' }, session: { guests: [{}] } })} actions={a} />);
    const keep = screen.getByRole('button', { name: 'Keep sharing' });
    expect(keep).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Stay here' })).toBeNull();
    await user.click(keep);
    expect(a.dismissConfirm).toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/guides');
  });
});

describe('QR image', () => {
  it('is 4 CSS px per module, quiet zone included, whatever the link’s length (whole pixels)', () => {
    // A longer origin (a preview deployment) needs QR version 5 or more.
    const long = 'https://ats-mini-controller.preview-branch.example.workers.dev/en/remote#Usxh8pRpCcE4iSik0cXOTw';
    expect(qrMatrix(LINK).size).toBe(33);
    expect(qrMatrix(long).size).toBeGreaterThan(33);
    for (const [link, px] of [[LINK, 164], [long, (qrMatrix(long).size + 8) * 4]]) {
      const { unmount } = renderWithDevice(<QrImage link={link} />);
      const img = screen.getByRole('img', { name: 'QR code for the share link' });
      expect(img).toHaveAttribute('width', String(px));
      expect(img).toHaveAttribute('height', String(px));
      unmount();
    }
  });
});

describe('Share dialog: details', () => {
  it('a new share gets a new generated password after Stop', () => {
    const control = connected();
    const status = confirmed();
    const { rerender } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status, control });
    const first = screen.getByTestId('bridge-password').textContent;
    rerender(<ShareDialog view={sharing()} actions={actions()} />);
    rerender(<ShareDialog view={view()} actions={actions()} />);
    expect(screen.getByTestId('bridge-password').textContent).not.toBe(first);
  });

  it('before the first status frame the list says it is waiting, not that the volume is missing', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: makeDeviceStatus({ version: 242, deviceStatus: null, detectorStatus: 'confirmed' }), control: connected() });
    const items = within(screen.getByRole('dialog', { name: 'Share radio' })).getAllByRole('listitem').map(li => li.textContent);
    expect(items[0]).toMatch(/^Radio connected/);
    expect(items[1]).toContain("Waiting for the radio's status");
    expect(items[1]).not.toContain('does not report its volume');
  });

  it('QR: at least 164 px, with the link also as selectable text and a Copy button', async () => {
    const { user } = renderWithDevice(<ShareDialog view={sharing()} actions={actions()} />, { status: confirmed(), control: connected() });
    const qr = screen.getByRole('img', { name: 'QR code for the share link' });
    expect(Number(qr.getAttribute('width'))).toBeGreaterThanOrEqual(164);
    expect(screen.getByRole('textbox', { name: 'Link' })).toHaveValue(LINK);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(LINK);
  });

  it('a11y: the password toggle is pressed state, and focus moves to the heading on a stage change', async () => {
    const control = connected();
    const status = confirmed();
    const { user, rerender } = renderWithDevice(<ShareDialog view={sharing()} actions={actions()} />, { status, control });
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    rerender(<ShareDialog view={view({ stage: 'starting', steps: { volume: 'busy', session: 'todo', link: 'todo' } })} actions={actions()} />);
    expect(screen.getByRole('heading', { name: 'Share radio', level: 2 })).toHaveFocus();
    rerender(<ShareDialog view={sharing()} actions={actions()} />);
    expect(screen.getByRole('heading', { name: 'Sharing is on', level: 2 })).toHaveFocus();
  });

  it('the level meter is told which input is selected', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: connected() });
    expect(level.calls.at(-1)[3]).toBe('usb');
  });
});

describe('Share dialog: edge cases', () => {
  const idle = (extra = {}) => connected({ audioActive: false, inputDevices: [], inputId: '', ...extra });

  it('1: no inputs yet is unknown, not "only built-in microphones"; the select offers Choose…', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: idle() });
    expect(screen.queryByText('Only built-in microphones are available.')).not.toBeInTheDocument();
    expect(screen.queryByText(/UCA202-class device/)).not.toBeInTheDocument();
    const select = screen.getByRole('combobox', { name: 'Audio input' });
    expect(select).toHaveValue('');
    expect(within(select).getByRole('option', { name: 'Choose an input…' })).toBeInTheDocument();
  });

  it('1: shows the capture error in words and an alert', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: idle({ micError: 'Microphone access was denied.' }) });
    expect(screen.getByRole('alert')).toHaveTextContent('Microphone access was denied.');
  });

  it('1: after the audio error the current input can be picked again', async () => {
    const control = connected();
    const { user } = renderWithDevice(<ShareDialog view={view({ stage: 'error', error: 'audio' })} actions={actions()} />, { status: confirmed(), control });
    const select = screen.getByRole('combobox', { name: 'Audio input' });
    expect(select).toHaveValue('');
    await user.selectOptions(select, 'usb');
    expect(control.audio.selectInput).toHaveBeenCalledWith('usb');
  });

  it('1: reopening the dialog asks for the input again', () => {
    const control = idle();
    const status = confirmed();
    const { rerender } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status, control });
    expect(control.audio.selectInput).toHaveBeenCalledTimes(1);
    rerender(<ShareDialog view={view({ dialogOpen: false })} actions={actions()} />);
    rerender(<ShareDialog view={view()} actions={actions()} />);
    expect(control.audio.selectInput).toHaveBeenCalledTimes(2);
  });

  it('9: Cancel stops a capture the dialog started, and not one that was already running', async () => {
    const a = actions();
    const started = idle();
    const first = renderWithDevice(<ShareDialog view={view()} actions={a} />, { status: confirmed(), control: started });
    await first.user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(started.audio.stopAudio).toHaveBeenCalledTimes(1);
    expect(a.closeDialog).toHaveBeenCalled();
    first.unmount();
    const running = connected();
    const second = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: running });
    await second.user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(running.audio.stopAudio).not.toHaveBeenCalled();
  });

  it('2: an own password does not survive Stop', async () => {
    const control = connected();
    const status = confirmed();
    const { user, rerender } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status, control });
    await user.click(screen.getByRole('button', { name: 'Use my own' }));
    await user.type(screen.getByLabelText('Your password for guests', { selector: 'input' }), 'radio-garden-246');
    rerender(<ShareDialog view={sharing()} actions={actions()} />);
    rerender(<ShareDialog view={view()} actions={actions()} />);
    expect(screen.queryByLabelText('Your password for guests', { selector: 'input' })).toBeNull();
    expect(screen.getByTestId('bridge-password').textContent).toMatch(/^[0-9a-z]{16}$/);
  });

  it('6: the hidden password is a standard read-only password input, the shown one is plain text', async () => {
    const { user, container } = renderWithDevice(<SecretField label="Password" value={PW} onCopy={() => {}} />);
    const input = screen.getByTestId('bridge-password');
    expect(input.tagName).toBe('INPUT');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('readonly');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveValue(PW);
    expect(screen.getByLabelText('Password', { selector: 'input' })).toBe(input);
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('input')).toBeNull();
    expect(screen.getByTestId('bridge-password').textContent).toBe(PW);
    expect(screen.getByTestId('bridge-password').children).toHaveLength(0);
  });

  it('D: the hidden password tells password managers to leave it alone', () => {
    renderWithDevice(<SecretField label="Password" value={PW} onCopy={() => {}} />);
    const input = screen.getByTestId('bridge-password');
    expect(input).toHaveAttribute('data-1p-ignore');
    expect(input).toHaveAttribute('data-lpignore', 'true');
    expect(input).toHaveAttribute('data-bwignore');
    expect(input).toHaveAttribute('data-form-type', 'other');
  });

  it('G: SecretField tells its owner whether the password is shown when it copies', async () => {
    const onCopy = vi.fn();
    const { user } = renderWithDevice(<SecretField label="Password" value={PW} onCopy={onCopy} />);
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(onCopy).toHaveBeenLastCalledWith(PW, false);
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(onCopy).toHaveBeenLastCalledWith(PW, true);
  });

  it('3: a shown 128-character password is one unbroken string that wraps anywhere (the row cannot overflow)', async () => {
    const { user, container } = renderWithDevice(<SecretField label="Password" value={'a1b2'.repeat(32)} onCopy={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByTestId('bridge-password').textContent).toBe('a1b2'.repeat(32));
    expect(container.querySelectorAll('[class*="group"]')).toHaveLength(0);
    const scss = readFileSync(path.resolve(__dirname, 'parts/parts.module.scss'), 'utf8');
    expect(scss).toMatch(/\.plain \{[^}]*overflow-wrap: anywhere;/);
  });

  it('at 320 px the setup password wraps, and the link and its QR code stack', () => {
    const scss = readFileSync(path.resolve(__dirname, 'ShareDialog/ShareDialog.module.scss'), 'utf8');
    expect(scss).toMatch(/\.plain \{[^}]*overflow-wrap: anywhere;/);
    expect(scss).toMatch(/\.plain \{[^}]*min-width: 0;/);
    expect(scss).toMatch(/\.linkQr \{[^}]*flex-wrap: wrap;/);
    expect(scss).toMatch(/\.labelRow \{[^}]*flex-wrap: wrap;/);
  });

  it('5: Berndt reads as unavailable firmware, an unconfirmed identity as waiting', () => {
    const berndt = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: makeDeviceStatus({ deviceId: 'berndt', deviceStatus: FRAME, detectorStatus: 'confirmed' }), control: connected() });
    expect(within(screen.getByRole('dialog', { name: 'Share radio' })).getAllByRole('listitem')[1].textContent).toContain('Not available for this firmware');
    berndt.unmount();
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'detecting' }), control: connected() });
    expect(within(screen.getByRole('dialog', { name: 'Share radio' })).getAllByRole('listitem')[1].textContent).toContain('Waiting for the firmware to be confirmed');
  });

  it('5: a frame without a volume and a missing radio get their own reasons', () => {
    const noVol = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed({ deviceStatus: { ...FRAME, volume: undefined } }), control: connected() });
    expect(within(screen.getByRole('dialog', { name: 'Share radio' })).getAllByRole('listitem')[1].textContent).toContain('does not report its volume');
    noVol.unmount();
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: makeDeviceControl({ serial: { connected: false } }) });
    const rows = within(screen.getByRole('dialog', { name: 'Share radio' })).getAllByRole('listitem').map(li => li.textContent);
    expect(rows[0]).toContain('No radio connected');
    // No radio: no "firmware — · USB", no advice about the USB cable.
    expect(rows[0]).not.toMatch(/firmware|USB|Bluetooth|interference/);
    expect(rows[1]).not.toContain('Connect a radio first');
  });

  it('6, 7: the own-password alert text changes only on blur; no autofill of an old password', async () => {
    const { user } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: connected() });
    await user.click(screen.getByRole('button', { name: 'Use my own' }));
    const field = screen.getByLabelText('Your password for guests', { selector: 'input' });
    expect(field).toHaveAttribute('autocomplete', 'new-password');
    await user.type(field, 'abc');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('Use at least 16 characters.');
    await user.clear(field);
    await user.type(field, 'a'.repeat(20));
    expect(screen.getByRole('alert')).toHaveTextContent('Use at least 16 characters.');
    await user.tab();
    expect(screen.getByRole('alert')).toHaveTextContent('A single repeated character');
  });

  it('8: no fixed element ids in the dialog parts (two instances cannot clash)', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: connected() });
    expect(document.getElementById('bridge-ready')).toBeNull();
    expect(document.getElementById('bridge-password')).toBeNull();
    expect(screen.getByTestId('bridge-password')).toBeInTheDocument();
    for (const stage of ['starting']) {
      renderWithDevice(<ShareDialog view={view({ stage })} actions={actions()} />, { status: confirmed(), control: connected() });
    }
    expect(document.getElementById('bridge-volume-progress')).toBeNull();
  });
});

describe('Share dialog: more edge cases', () => {
  const idle = () => connected({ audioActive: false });
  const starting = view({ stage: 'starting', steps: { volume: 'busy', session: 'todo', link: 'todo' } });

  it('1: after a failed start, Cancel still stops the capture the dialog started', async () => {
    const control = idle();
    const status = confirmed();
    const { user, rerender } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status, control });
    rerender(<ShareDialog view={starting} actions={actions()} />);
    rerender(<ShareDialog view={view({ stage: 'error', error: 'server' })} actions={actions()} />);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(control.audio.stopAudio).toHaveBeenCalledTimes(1);
  });

  it('1: Cancel during starting, then X in setup, stops the dialog\'s capture', async () => {
    const control = idle();
    const status = confirmed();
    const { user, rerender } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status, control });
    rerender(<ShareDialog view={starting} actions={actions()} />);
    rerender(<ShareDialog view={view()} actions={actions()} />);
    await user.click(within(screen.getByRole('dialog', { name: 'Share radio' })).getByRole('button', { name: 'Close' }));
    expect(control.audio.stopAudio).toHaveBeenCalledTimes(1);
  });

  it('1: X during starting releases it too; a capture running before the dialog is never stopped', async () => {
    const a = actions();
    const own = idle();
    const first = renderWithDevice(<ShareDialog view={view()} actions={a} />, { status: confirmed(), control: own });
    first.rerender(<ShareDialog view={starting} actions={a} />);
    await first.user.click(screen.getByRole('button', { name: 'Close' }));
    expect(own.audio.stopAudio).toHaveBeenCalledTimes(1);
    first.unmount();
    const running = connected();
    const second = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: running });
    second.rerender(<ShareDialog view={starting} actions={actions()} />);
    second.rerender(<ShareDialog view={view({ stage: 'error', error: 'server' })} actions={actions()} />);
    await second.user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(running.audio.stopAudio).not.toHaveBeenCalled();
  });

  it('2: an audio error does not re-open the input by itself; picking one does', async () => {
    const control = idle();
    const status = confirmed();
    const { user, rerender } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status, control });
    expect(control.audio.selectInput).toHaveBeenCalledTimes(1);
    rerender(<ShareDialog view={starting} actions={actions()} />);
    rerender(<ShareDialog view={view({ stage: 'error', error: 'audio' })} actions={actions()} />);
    expect(control.audio.selectInput).toHaveBeenCalledTimes(1);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Audio input' }), 'usb');
    expect(control.audio.selectInput).toHaveBeenCalledTimes(2);
    expect(control.audio.selectInput).toHaveBeenLastCalledWith('usb');
  });

  it('3: with no radio the firmware row stays neutral', () => {
    renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control: makeDeviceControl({ serial: { connected: false } }) });
    const rows = within(screen.getByRole('dialog', { name: 'Share radio' })).getAllByRole('listitem').map(li => li.textContent);
    expect(rows[1]).toBe('Firmware supports sharing');
  });
});

describe('Share dialog: copy feedback and layout inside the modal', () => {
  const open = (control = connected()) => renderWithDevice(<ShareDialog view={sharing({ dialogOpen: true })} actions={actions()} />, { status: confirmed(), control });

  it('4: Stop sharing carries the circle-stop icon, not the plain square', () => {
    open();
    const icon = screen.getByRole('button', { name: 'Stop sharing' }).querySelector('svg');
    expect(icon.getAttribute('class')).toContain('lucide-circle-stop');
  });

  it('5: copying the password and the link answers inside the dialog, never with a toast', async () => {
    const control = connected();
    const { user } = open(control);
    const dialog = screen.getByRole('dialog', { name: 'Sharing is on' });
    const live = within(dialog).getByTestId('bridge-copy-live');
    expect(live).toHaveAttribute('aria-live', 'polite');
    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }));
    await waitFor(() => expect(live).toHaveTextContent('Password copied'));
    expect(within(dialog).getByRole('button', { name: 'Copy password' }).querySelector('svg').getAttribute('class')).toContain('lucide-check');
    expect(within(dialog).queryByRole('button', { name: 'Copied' })).toBeNull();
    expect(await navigator.clipboard.readText()).toBe(PW);
    await user.click(within(dialog).getByRole('button', { name: 'Copy link' }));
    expect(live).toHaveTextContent('Link copied');
    expect(control.toast.showToast).not.toHaveBeenCalled();
  });

  it('5: the Copied state goes back to Copy after about two seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { user } = open();
      await user.click(screen.getByRole('button', { name: 'Copy password' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Copy password' }).querySelector('svg').getAttribute('class')).toContain('lucide-check'));
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      expect(screen.getByRole('button', { name: 'Copy password' }).querySelector('svg').getAttribute('class')).toContain('lucide-copy');
      expect(screen.getByTestId('bridge-copy-live')).toBeEmptyDOMElement();
    } finally { vi.useRealTimers(); }
  });

  it('5: a copy that fails is an inline alert in the dialog', async () => {
    const control = connected();
    const { user } = open(control);
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    const dialog = screen.getByRole('dialog', { name: 'Sharing is on' });
    // The password is a hidden field, so "select the text" cannot be done
    const first = await within(dialog).findByRole('alert');
    expect(first).toHaveTextContent('Could not copy. Show the password and copy it yourself.');
    expect(control.toast.showToast).not.toHaveBeenCalled();
    // the same failure again is a new alert, so it is announced again
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).not.toBe(first));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Show the password');
  });

  it('5: with the password shown, a failed copy says to select it (the show-first advice would be wrong)', async () => {
    const { user } = open(connected());
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Could not copy. Select the password and copy it yourself.");
  });

  it('G: the same copy twice in a row is announced twice (the live text alternates a zero-width space)', async () => {
    const { user } = open(connected());
    const live = screen.getByTestId('bridge-copy-live');
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    await waitFor(() => expect(live.textContent).toBe('Password copied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    await waitFor(() => expect(live.textContent).toBe('Password copied\u200b'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    await waitFor(() => expect(live.textContent).toBe('Password copied'));
  });

  it('B: a failed copy does not follow the dialog to the next stage, nor through a close and reopen', async () => {
    const control = connected();
    const { user, rerender } = renderWithDevice(<ShareDialog view={view()} actions={actions()} />, { status: confirmed(), control });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Select the password');
    rerender(<ShareDialog view={sharing()} actions={actions()} />);
    expect(screen.queryByRole('alert')).toBeNull();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    rerender(<ShareDialog view={sharing({ dialogOpen: false })} actions={actions()} />);
    rerender(<ShareDialog view={sharing({ dialogOpen: true })} actions={actions()} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('bridge-copy-live')).toBeEmptyDOMElement();
  });

  it('5: a link that cannot be copied keeps the generic text (the link is selectable)', async () => {
    const { user } = open(connected());
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not copy. Select the text and copy it yourself.');
  });

  it('6: the password spans the full dialog width, below the link and QR row', () => {
    open();
    const field = screen.getByRole('group', { name: 'Password' });
    expect(field.closest('[class*="linkQr"]')).toBeNull();
    const row = document.querySelector('[class*="linkQr"]');
    expect(row.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
