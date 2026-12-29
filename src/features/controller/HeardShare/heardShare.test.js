import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { shareReception } from '@/hooks/useLogbook';
import { renderWithIntl } from '../../../../tests/utils/render';
import HeardShareButton from './HeardShareButton';
import HeardShareDialog from './HeardShareDialog';
import HeardShareHost, { resetSeen } from './HeardShareHost';

const demo = vi.hoisted(() => ({ on: false }));
const push = vi.hoisted(() => vi.fn());
vi.mock('@/demo/useDemo', () => ({ default: () => demo.on }));
vi.mock('@/hooks/useLogbook', () => ({ shareReception: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ push }) }));
// Plain vitest resolves the Pages Router's next/dynamic: use the dialog itself.
vi.mock('next/dynamic', () => ({ default: () => props => <HeardShareDialog {...props} /> }));

const strong = { frequencyHz: 9420000, mode: 'AM', rssi: 38, snr: 15 };
const weak = { ...strong, rssi: 3, snr: 0 };
const found = { status: strong, utc: 1000 };
const showToast = vi.fn();
const setup = (props = {}) => renderWithIntl(
  <>
    <HeardShareButton status={strong} found={found} {...props} />
    <HeardShareHost stations={[]} showToast={showToast} />
  </>,
);
const button = () => screen.queryByRole('button', { name: 'Share in recently heard' });
const dialog = () => screen.findByRole('dialog', { name: 'Share in recently heard' });
const setLocation = () => localStorage.setItem('ats-mini-location', JSON.stringify({ latitude: 52.23, longitude: 21.01 }));
const lastToast = () => showToast.mock.lastCall;

beforeEach(() => {
  demo.on = false;
  localStorage.clear();
  resetSeen();
  showToast.mockReset();
  push.mockReset();
  shareReception.mockReset().mockResolvedValue({ result: 'shared' });
});
afterEach(() => vi.restoreAllMocks());

describe('the button', () => {
  it('is not there in the FM broadcast band, or without a frame', () => {
    const { rerender } = setup({ status: { ...strong, frequencyHz: 103900000, mode: 'FM' } });
    expect(button()).toBeNull();
    rerender(<HeardShareButton status={null} />);
    expect(button()).toBeNull();
  });

  it('says why a weak signal cannot be shared, stays focusable and does nothing', async () => {
    const { user } = setup({ found: null });
    act(() => eventBus.emit('serialLog', weak));
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription('The signal is too weak to share.');
    button().focus();
    expect(button()).toHaveFocus();
    await user.click(button());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a good signal that has not held yet is being checked, not too weak', () => {
    setup({ found: null });
    act(() => eventBus.emit('serialLog', strong));
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription('Checking the signal…');
  });

  it('refuses in the demo, with the reason', async () => {
    demo.on = true;
    setLocation();
    const { user } = setup();
    await user.click(button());
    expect(lastToast()[0]).toBe('Needs a real radio');
    expect(shareReception).not.toHaveBeenCalled();
  });
});

describe('the first share', () => {
  it('asks first, and Cancel sends nothing', async () => {
    setLocation();
    const { user } = setup();
    await user.click(button());
    expect(await dialog()).toHaveTextContent(/KO02mf.*KO02/);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(shareReception).not.toHaveBeenCalled();
    await user.click(button());
    expect(await dialog()).toBeInTheDocument();
  });

  it('sends the reception of the press after the answer, and does not ask again', async () => {
    setLocation();
    const { user } = setup();
    await user.click(button());
    await dialog();
    await user.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(lastToast()?.[0]).toBe('Shared in recently heard.'));
    expect(shareReception).toHaveBeenCalledWith(expect.objectContaining({ ...found, location: { latitude: 52.23, longitude: 21.01 } }));
    lastToast()[3].onClick();
    expect(push).toHaveBeenCalledWith('/recently-heard');
    await user.click(button());
    await waitFor(() => expect(shareReception).toHaveBeenCalledTimes(2));
  });

  it('needs a location: empty and impossible coordinates are explained, good ones go out', async () => {
    const { user } = setup();
    await user.click(button());
    await dialog();
    const send = () => user.click(screen.getByRole('button', { name: 'Share' }));
    await send();
    expect(screen.getByText('Detect your location or enter both coordinates.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Latitude'), '95');
    await user.type(screen.getByLabelText('Longitude'), '21');
    await send();
    expect(shareReception).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText('Latitude'));
    await user.type(screen.getByLabelText('Latitude'), '52.23{Enter}');
    await waitFor(() => expect(shareReception).toHaveBeenCalledTimes(1));
    expect(shareReception.mock.lastCall[0].location).toEqual({ latitude: 52.23, longitude: 21 });
  });

  it('with storage blocked asks once per visit, not at every press', async () => {
    setLocation();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const { user } = setup();
    await user.click(button());
    await dialog();
    await user.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(shareReception).toHaveBeenCalledTimes(1));
    await user.click(button());
    await waitFor(() => expect(shareReception).toHaveBeenCalledTimes(2));
  });
});

it('someone who already publishes their logbook is not asked', async () => {
  setLocation();
  localStorage.setItem('ats-mini-logbook-sharing', 'true');
  const { user } = setup();
  await user.click(button());
  await waitFor(() => expect(shareReception).toHaveBeenCalledTimes(1));
});

it('is busy while a request runs, and one press is one request', async () => {
  setLocation();
  localStorage.setItem('ats-mini-heard-share-seen', '1');
  let answer;
  shareReception.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  const { user } = setup();
  await user.click(button());
  expect(button()).toHaveAttribute('aria-busy', 'true');
  await user.click(button());
  act(() => eventBus.emit('heard:share', found));
  await act(async () => answer({ result: 'failed', reason: 'rate-limited' }));
  expect(shareReception).toHaveBeenCalledTimes(1);
  expect(lastToast()[0]).toMatch(/too|limit|fast|rate/i);
  expect(button()).not.toHaveAttribute('aria-busy');
});
