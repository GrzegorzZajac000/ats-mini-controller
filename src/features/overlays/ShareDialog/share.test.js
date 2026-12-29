import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import ShareDialog from './ShareDialog';
import ShareHost from './ShareHost';
import eventBus from '@/class/EventBus';
import { drawShareImage } from '@/share/drawShareImage';
import scheduledStation from '@/share/scheduledStation';

vi.mock('@/share/drawShareImage', () => ({ SHARE_WIDTH: 1080, SHARE_HEIGHT: 720, drawShareImage: vi.fn() }));
vi.mock('@/share/scheduledStation', () => ({ default: vi.fn() }));

const item = { image: 'data:image/bmp;base64,AA', freqHz: 9420000, mode: 'AM', bandName: '31M', rssi: 40, snr: 20, utc: Date.UTC(2026, 11, 22, 14, 32) };
const drawn = () => drawShareImage.mock.lastCall[0];
const define = (key, value) => Object.defineProperty(navigator, key, { configurable: true, value });

beforeEach(() => {
  drawShareImage.mockReset().mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
  scheduledStation.mockReset().mockResolvedValue('Voice of Greece');
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picture');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
});
afterEach(() => {
  delete navigator.share;
  delete navigator.canShare;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = async (extra = {}) => {
  const view = renderWithDevice(<ShareDialog open item={{ ...item, ...extra }} onClose={vi.fn()} />);
  await screen.findByRole('img');
  return view;
};
const buttons = () => screen.getAllByRole('button').map(b => b.textContent).filter(Boolean);

describe('Share reception', () => {
  it('draws the station as the schedule’s word, and leaves it out when switched off', async () => {
    const { user } = await open();
    await waitFor(() => expect(drawn().station).toBe('Voice of Greece (per the EiBi schedule)'));
    await user.click(screen.getByRole('switch', { name: 'Show the station' }));
    await waitFor(() => expect(drawn().station).toBe(''));
    expect(await screen.findByRole('img')).not.toHaveAccessibleName(/Greece/);
  });

  it('a logbook entry is a card of its own words; neither note nor locator reaches the picture', async () => {
    await open({ image: undefined, station: 'Radio X', notes: 'SECRET', grid6: 'KO02md' });
    expect(scheduledStation).not.toHaveBeenCalled();
    expect(drawn()).toMatchObject({ image: undefined, band: '31M', signal: 'RSSI 40 dBµV · SNR 20 dB' });
    expect(JSON.stringify(drawn())).not.toMatch(/SECRET|KO02md/);
  });

  it('leads with the share sheet where it takes files, and a closed sheet says nothing', async () => {
    define('canShare', () => true);
    define('share', vi.fn().mockRejectedValue(new DOMException('closed', 'AbortError')));
    const { user } = await open();
    expect(buttons()).toContain('Share…');
    await user.click(screen.getByRole('button', { name: 'Share…' }));
    const sent = navigator.share.mock.calls[0][0];
    expect(sent.files[0].type).toBe('image/png');
    expect(sent.text).toMatch(/\?f=9420&mode=AM$/);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    navigator.share.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    await user.click(screen.getByRole('button', { name: 'Share…' }));
    expect(screen.getByRole('status')).toHaveTextContent('Try Download PNG');
  });

  it('without a share sheet or an image clipboard, Download is there', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    await open();
    expect(buttons()).toEqual(['Download PNG', 'Copy link']);
  });

  it('a picture that cannot be drawn says so and keeps the link', async () => {
    drawShareImage.mockRejectedValue(new Error('no canvas'));
    renderWithDevice(<ShareDialog open item={item} onClose={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('You can still copy the link');
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeEnabled();
  });

  it('refuses a reception of the simulated radio', async () => {
    const showToast = vi.fn();
    renderWithDevice(<ShareHost showToast={showToast} />);
    act(() => { eventBus.emit('share:open', { ...item, demo: true }); });
    expect(showToast).toHaveBeenCalledWith('Needs a real radio', 'info');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
