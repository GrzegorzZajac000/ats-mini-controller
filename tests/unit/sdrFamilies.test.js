// App code (not a port). The device abstraction: the receiver families the
// device switcher offers are one frozen table, src/devices/families.js, and
// the shell reads it instead of naming 'ats' and 'rtlsdr' itself. The
// stored ids stay 'ats' / 'rtlsdr' (ats-mini-device-family, listed in the
// privacy policy); the family's `kind` says which session a switch stops
// (serial: the ATS port; iq: the SDR session) and `profileDeviceId` which
// ConnectionService profile it applies (null: the default, re-detected on
// the next serial connect).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '@/const/config';
import { DEFAULT_DEVICE_ID, DEVICE_IDS } from '@/devices/registry';
import { renderWithIntl } from '../utils/render';

// The SDR session as the light store hands it to the shell: a stand-in
// whose disconnect the switch must (or must not) call.
const sdr = vi.hoisted(() => ({ service: null }));
vi.mock('@/sdr/sdrStore', async original => ({ ...(await original()), getService: () => sdr.service }));

const { DEVICE_FAMILIES, familyById, familyOfProfile } = await import('@/devices/families.js');
const { default: connectionService } = await import('@/services/ConnectionService');
const { switchDeviceFamily } = await import('@/shell/deviceFamily');
const { readDeviceFamily, resetDeviceFamilyStore, setDeviceFamily } = await import('@/shell/deviceFamilyStore');
const { default: DeviceOptions } = await import('@/shell/DeviceSwitcher/DeviceOptions');

const KEY = config.sdr.familyStorageKey;

beforeEach(() => {
  sdr.service = { disconnect: vi.fn(async () => {}) };
});
afterEach(() => {
  localStorage.removeItem(KEY);
  resetDeviceFamilyStore();
  connectionService.setProfile(DEFAULT_DEVICE_ID, { silent: true });
  sdr.service = null;
});

describe('DEVICE_FAMILIES', () => {
  it('should be a frozen table of frozen entries with the stored ids ats and rtlsdr, in the switcher\'s order', () => {
    expect(Object.isFrozen(DEVICE_FAMILIES)).toBe(true);
    for (const family of DEVICE_FAMILIES) expect(Object.isFrozen(family), family.id).toBe(true);
    expect(DEVICE_FAMILIES.map(f => f.id)).toEqual(['ats', 'rtlsdr']);
  });

  it('should say which session each family runs and which profile it applies', () => {
    expect(familyById('ats')).toMatchObject({ kind: 'serial', profileDeviceId: null, titleKey: 'atsMini', icon: 'radio' });
    expect(familyById('rtlsdr')).toMatchObject({ kind: 'iq', profileDeviceId: DEVICE_IDS.RTL_SDR, titleKey: 'rtlSdr', icon: 'satellite' });
  });

  it('should keep the stored ids equal to the config default and the RTL-SDR device id', () => {
    expect(familyById(config.sdr.familyDefault)?.id).toBe('ats');
    expect(familyById('rtlsdr').profileDeviceId).toBe('rtlsdr');
  });

  it('should answer null for an id it does not know', () => {
    expect(familyById('hackrf')).toBeNull();
    expect(familyById(undefined)).toBeNull();
    expect(familyById(null)).toBeNull();
  });
});

describe('familyOfProfile', () => {
  it('should give the RTL-SDR family for the rtlsdr profile', () => {
    expect(familyOfProfile('rtlsdr')).toBe(familyById('rtlsdr'));
  });

  it.each(['official', 'monster', 'berndt', undefined, null, 'unknown'])('should give the ATS family for the profile %s', id => {
    expect(familyOfProfile(id)).toBe(familyById('ats'));
  });
});

describe('src/devices/families.js', () => {
  it('should import nothing (plain Node, on every page, never src/sdr)', () => {
    const text = readFileSync(path.join(process.cwd(), 'src/devices/families.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    expect(text).not.toMatch(/\bimport\b|\brequire\(/);
  });
});

describe('deviceFamilyStore validates against the table', () => {
  it('should read a stored family the table knows', () => {
    localStorage.setItem(KEY, 'rtlsdr');
    expect(readDeviceFamily()).toBe('rtlsdr');
  });

  it('should reject an unknown stored id and fall back to the default', () => {
    localStorage.setItem(KEY, 'hackrf');
    expect(readDeviceFamily()).toBe(config.sdr.familyDefault);
  });

  it('should refuse to select an unknown family, leaving storage and the selection alone', () => {
    setDeviceFamily('rtlsdr');
    setDeviceFamily('hackrf');
    expect(readDeviceFamily()).toBe('rtlsdr');
    expect(localStorage.getItem(KEY)).toBe('rtlsdr');
  });
});

describe('switchDeviceFamily stops the session of the family it leaves, by kind', () => {
  it('should stop the serial session (the ATS port) when leaving a serial family, not the SDR one', async () => {
    vi.spyOn(connectionService, 'connected', 'get').mockReturnValue(true);
    const serialStop = vi.spyOn(connectionService, 'disconnect').mockResolvedValue(undefined);
    await expect(switchDeviceFamily('rtlsdr')).resolves.toBe(true);
    expect(serialStop).toHaveBeenCalledTimes(1);
    expect(sdr.service.disconnect).not.toHaveBeenCalled();
    expect(connectionService.profile.id).toBe(DEVICE_IDS.RTL_SDR);
    expect(readDeviceFamily()).toBe('rtlsdr');
  });

  it('should stop the IQ session (the SDR service) when leaving an iq family, not the serial one', async () => {
    connectionService.setProfile(DEVICE_IDS.RTL_SDR, { silent: true });
    const serialStop = vi.spyOn(connectionService, 'disconnect').mockResolvedValue(undefined);
    await expect(switchDeviceFamily('ats')).resolves.toBe(true);
    expect(sdr.service.disconnect).toHaveBeenCalledTimes(1);
    expect(serialStop).not.toHaveBeenCalled();
    expect(connectionService.profile.id).toBe(DEFAULT_DEVICE_ID);
    expect(readDeviceFamily()).toBe('ats');
  });

  it('should not stop a serial session that is not connected', async () => {
    const serialStop = vi.spyOn(connectionService, 'disconnect').mockResolvedValue(undefined);
    await switchDeviceFamily('rtlsdr');
    expect(serialStop).not.toHaveBeenCalled();
  });

  it('should leave both sessions alone when the family is already the active one', async () => {
    vi.spyOn(connectionService, 'connected', 'get').mockReturnValue(true);
    const serialStop = vi.spyOn(connectionService, 'disconnect').mockResolvedValue(undefined);
    await expect(switchDeviceFamily('ats')).resolves.toBe(true);
    expect(serialStop).not.toHaveBeenCalled();
    expect(sdr.service.disconnect).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBe('ats');
  });

  it('should refuse an unknown family and change nothing', async () => {
    const serialStop = vi.spyOn(connectionService, 'disconnect').mockResolvedValue(undefined);
    await expect(switchDeviceFamily('hackrf')).resolves.toBe(false);
    expect(serialStop).not.toHaveBeenCalled();
    expect(sdr.service.disconnect).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(connectionService.profile.id).toBe(DEFAULT_DEVICE_ID);
  });
});

describe('DeviceOptions maps the table', () => {
  it('should render one radio per family, the selected one checked', () => {
    renderWithIntl(<DeviceOptions labelledBy="t" idBase="dev" subtitle="Official 2.42" />);
    const radios = within(screen.getByRole('radiogroup')).getAllByRole('radio');
    expect(radios.map(r => r.getAttribute('aria-labelledby'))).toEqual(['dev-ats-title', 'dev-rtlsdr-title']);
    expect(screen.getByRole('radio', { name: 'ATS Mini' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'ATS Mini' })).toHaveAccessibleDescription('Official 2.42');
    expect(screen.getByRole('radio', { name: 'RTL-SDR Experimental' })).toHaveAccessibleDescription('USB software-defined radio');
  });

  it('should render a third family of the table as a third radio, with its own title, description and id', () => {
    const third = Object.freeze({ id: 'third', kind: 'iq', profileDeviceId: 'third', titleKey: 'atsMini', descriptionKey: 'rtlSdrDescription', icon: 'satellite' });
    renderWithIntl(<DeviceOptions labelledBy="t" idBase="dev" families={[...DEVICE_FAMILIES, third]} />);
    const radios = within(screen.getByRole('radiogroup')).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios[2]).toHaveAttribute('aria-labelledby', 'dev-third-title');
    expect(radios[2]).toHaveAttribute('aria-checked', 'false');
    expect(radios[2]).toHaveAccessibleDescription('USB software-defined radio');
  });

  it('should switch the family when a radio is chosen', async () => {
    const { user } = renderWithIntl(<DeviceOptions labelledBy="t" idBase="dev" />);
    await user.click(screen.getByRole('radio', { name: 'RTL-SDR Experimental' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'RTL-SDR Experimental' })).toHaveAttribute('aria-checked', 'true'));
    expect(readDeviceFamily()).toBe('rtlsdr');
    await act(async () => { await switchDeviceFamily('ats'); });
  });
});
