import { act, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRMWARE_RELEASES_PATH, FIRMWARE_UPDATE_DISMISSED_KEY, resetFirmwareUpdate } from '@/hooks/useFirmwareUpdate';
import { forgetRadio, noteRadio } from '@/const/radioTraits';
import serialService from '@/services/SerialService';
import { DETECTOR_STATUS } from '@/services/FirmwareDetector';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../../tests/utils/contexts';
import FirmwareUpdateBanner from './FirmwareUpdateBanner';

// The shape /api/firmware-releases serves (src/functions/githubReleases.js).
const release = tag => ({
  tag,
  version: tag.replace(/^v/, ''),
  publishedAt: '2026-09-29T10:00:00Z',
  url: `https://github.com/esp32-si4732/ats-mini/releases/tag/${tag}`,
  assets: [],
});

function stubReleases(respond) {
  const fetchMock = vi.fn(respond);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const serving = releases => stubReleases(async () => ({ ok: true, json: async () => releases }));

const connected = () => makeDeviceControl({ serial: { connected: true } });
// A version is only ever read from a status frame, so a radio with one has a
// live status too, until the radio is lost.
const radio = (deviceId, version, detectorStatus = DETECTOR_STATUS.CONFIRMED) =>
  makeDeviceStatus({ deviceId, version, detectorStatus, deviceStatus: version === null ? null : { version } });

// Lets the fetch promise chain and the state update after it settle.
const settle = () => act(async () => {});

beforeEach(() => {
  resetFirmwareUpdate();
  forgetRadio();
});

describe('FirmwareUpdateBanner', () => {
  it('tells an official 2.41 radio about 2.42, with the installer and the release notes', async () => {
    const fetchMock = serving([release('v2.42'), release('v2.41')]);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('Firmware 2.42 is available');
    expect(banner).toHaveTextContent('2.41');
    expect(screen.getByRole('link', { name: 'Open the firmware installer' })).toHaveAttribute('href', '/en/firmware');
    const notes = screen.getByRole('link', { name: /What’s new in 2\.42/ });
    expect(notes).toHaveAttribute('href', 'https://github.com/esp32-si4732/ats-mini/releases/tag/v2.42');
    expect(notes).toHaveAccessibleName(/opens in a new tab/);
    expect(fetchMock).toHaveBeenCalledWith(FIRMWARE_RELEASES_PATH);
  });

  it('says the update would replace a modified firmware: most forks look official', async () => {
    serving([release('v2.42')]);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    expect(await screen.findByRole('status')).toHaveTextContent('This update would replace it');
  });

  it.each([
    ['a CW mode', { mode: 'CW', band: '40M' }],
    ['a band of its own', { mode: 'AM', band: 'CB-PL' }],
  ])('a radio that has shown %s is a fork: no notice, nothing fetched', async (_name, seen) => {
    const fetchMock = serving([release('v2.42')]);
    noteRadio(seen);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  // The notice showed with no radio there. `version` and
  // `connected` last until the disconnect finishes; the live status is
  // cleared the moment the radio is lost.
  it('a lost radio whose disconnect has not finished hears nothing', async () => {
    serving([release('v2.42')]);
    const lost = { ...radio('official', 241), deviceStatus: null };
    renderWithDevice(<FirmwareUpdateBanner />, { status: lost, control: connected() });
    await settle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('says nothing to a radio already on the newest release', async () => {
    const fetchMock = serving([release('v2.42')]);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 242), control: connected() });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a git-describe build of the version the radio runs is not an update', async () => {
    serving([release('v2.41-3-g6b81d91')]);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    await settle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it.each([
    // Monster reports the upstream baseline it forked from, not a Monster version.
    ['monster', 233],
    // Berndt sends no status frame, so there is no version at all.
    ['berndt', null],
  ])('%s firmware never hears about official releases, and nothing is fetched', async (deviceId, version) => {
    const fetchMock = serving([release('v2.42')]);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio(deviceId, version), control: connected() });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('an identity not yet confirmed fetches nothing', async () => {
    const fetchMock = serving([release('v2.42')]);
    renderWithDevice(<FirmwareUpdateBanner />, {
      status: radio('official', 241, DETECTOR_STATUS.CANDIDATE),
      control: connected(),
    });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('a disconnected radio fetches nothing', async () => {
    const fetchMock = serving([release('v2.42')]);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241) });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['an upstream error', async () => ({ ok: false, json: async () => ({ error: 'upstream' }) })],
    ['a network failure', async () => { throw new TypeError('Failed to fetch'); }],
  ])('%s shows nothing', async (_, respond) => {
    stubReleases(respond);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    await settle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('asks the server once per page load, however often the controller remounts', async () => {
    const fetchMock = serving([release('v2.42')]);
    const first = renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    await screen.findByRole('status');
    first.unmount();
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    await screen.findByRole('status');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('hiding it remembers that version, and a newer release brings it back', async () => {
    serving([release('v2.42')]);
    const first = renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    await first.user.click(await screen.findByRole('button', { name: 'Hide the firmware update notice' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(localStorage.getItem(FIRMWARE_UPDATE_DISMISSED_KEY)).toBe('2.42');
    first.unmount();

    // The same release after a reload: still hidden.
    resetFirmwareUpdate();
    serving([release('v2.42')]);
    const second = renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    await settle();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    second.unmount();

    resetFirmwareUpdate();
    serving([release('v2.43'), release('v2.42')]);
    renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    expect(await screen.findByRole('status')).toHaveTextContent('Firmware 2.43 is available');
  });

  it('Escape inside it hides it and hands focus to the main landmark', async () => {
    serving([release('v2.42')]);
    const { user } = renderWithDevice(
      <>
        <FirmwareUpdateBanner />
        <main id="main-content" tabIndex={-1} />
      </>,
      { status: radio('official', 241), control: connected() },
    );
    await screen.findByRole('status');
    await user.tab();
    expect(screen.getByRole('link', { name: 'Open the firmware installer' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('never takes focus by appearing, and puts nothing on the wire', async () => {
    const sendCommand = vi.spyOn(serialService, 'sendCommand');
    const writeRaw = vi.spyOn(serialService, 'writeRaw');
    serving([release('v2.42')]);
    const { user } = renderWithDevice(<FirmwareUpdateBanner />, { status: radio('official', 241), control: connected() });
    const banner = await screen.findByRole('status');
    expect(banner.contains(document.activeElement)).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Hide the firmware update notice' }));
    expect(sendCommand).not.toHaveBeenCalled();
    expect(writeRaw).not.toHaveBeenCalled();
  });
});

