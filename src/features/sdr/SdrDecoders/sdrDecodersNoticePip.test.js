// App code (not a port). The one responsibility notice, any decoder:
// a notice asked from the PiP Output window opens in that window (its
// own modal), not on the page behind it; Cancel puts focus back on that
// window's Add decoder; the window closing cancels the notice, which never
// opens on the page. The PiP window is an iframe's document here.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_SDR_DECODER_PROBE = '1'; });
const pipState = vi.hoisted(() => ({ container: null, setContainer: null }));
vi.mock('@/hooks/useDocumentPip', async () => {
  const { useState } = await vi.importActual('react');
  return {
    default: function useFakePip() {
      const [container, setContainer] = useState(pipState.container);
      pipState.setContainer = setContainer;
      return { supported: true, isOpen: container !== null, container, open: () => {}, close: () => {}, toggle: () => {} };
    },
  };
});
vi.mock('@/sdr/radio/radio.js', () => import('../../../../tests/unit/helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('../../../../tests/unit/helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');
const { renderWithDevice } = await import('../../../../tests/utils/contexts');
const { SdrProvider } = await import('../SdrProvider/SdrProvider');
const { default: SdrCenterColumn } = await import('../SdrCenterColumn/SdrCenterColumn');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'DEC-U1', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });

let pipDoc;
beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  // An iframe's document: a second document with a window of its own, as
  // the PiP window's (focus needs a browsing context in jsdom).
  const frame = document.body.appendChild(document.createElement('iframe'));
  pipDoc = frame.contentDocument;
  // The page's dialog polyfill (tests/setup/dialogPolyfill.js), for the frame's realm too.
  const ours = HTMLDialogElement.prototype;
  const theirs = frame.contentWindow.HTMLDialogElement.prototype;
  for (const key of ['show', 'showModal', 'close']) theirs[key] = ours[key];
  Object.defineProperty(theirs, 'returnValue', Object.getOwnPropertyDescriptor(ours, 'returnValue'));
  pipState.container = pipDoc.body.appendChild(pipDoc.createElement('div'));
});
afterEach(async () => {
  await act(async () => { await sdrService.disconnect(); });
  sdrService.profiles.sticks = {};
  sdrService.decoderPrefs = { noticeAck: 0, receiverGrid: null };
  sdrService.recordingEngine.disarmSchedule();
  delete navigator.usb;
  pipState.container = null;
  document.querySelectorAll('iframe').forEach(f => f.remove());
  vi.restoreAllMocks();
});

async function askInPip() {
  expect(await sdrService.connect({ ...STICK })).toBe(true);
  const { user } = renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
  await user.click(screen.getByRole('tab', { name: 'Decoders' }));
  const pip = pipState.container;
  const add = await waitFor(() => {
    const button = pip.querySelector('[data-sdr-decoders-add] button');
    expect(button).not.toBeNull();
    return button;
  }, { timeout: 5000 });
  act(() => { add.click(); });
  const item = await waitFor(() => {
    const found = [...pip.querySelectorAll('button')].find(b => /^Test decoder in a worker/.test(b.textContent));
    expect(found).toBeTruthy();
    return found;
  });
  await act(async () => { item.click(); });
  return { pip, add };
}

describe('the responsibility notice from the PiP Output window', () => {
  it('opens in that window, not on the page; Cancel starts nothing and focuses that window\'s Add decoder', async () => {
    const { pip, add } = await askInPip();
    const dialog = await waitFor(() => {
      const open = pip.querySelector('dialog[open]');
      expect(open).not.toBeNull();
      return open;
    });
    expect(dialog.ownerDocument).toBe(pipDoc);
    expect(dialog.textContent).toContain('Your responsibility');
    expect(document.querySelector('dialog[open]')).toBeNull();
    await act(async () => { [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Cancel').click(); });
    await waitFor(() => expect(pip.querySelector('dialog[open]')).toBeNull());
    await waitFor(() => expect(pipDoc.activeElement).toBe(add));
    expect(sdrService.getDecoderRuns()).toEqual([]);
  });

  it('the window closing cancels it: it never opens on the page', async () => {
    const { pip } = await askInPip();
    await waitFor(() => expect(pip.querySelector('dialog[open]')).not.toBeNull());
    act(() => pipState.setContainer(null));
    await waitFor(() => expect(document.querySelector('dialog[open]')).toBeNull());
    // Nothing comes back later either.
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(sdrService.getDecoderRuns()).toEqual([]);
  });

  it('a notice asked from the page still opens on the page', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const { user } = renderWithDevice(<SdrCenterColumn />, { wrapper: SdrProvider });
    await user.click(screen.getByRole('tab', { name: 'Decoders' }));
    const main = await screen.findByTestId('sdr-decoders', {}, { timeout: 5000 });
    await user.click(within(main).getByRole('button', { name: /^Add decoder/ }));
    await user.click(within(main).getByRole('button', { name: /^Test decoder in a worker/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Your responsibility' });
    expect(dialog.ownerDocument).toBe(document);
    expect(pipState.container.querySelector('dialog[open]')).toBeNull();
  });
});
