// App code (not a port). A file session as the SDR panels see it:
// the service's driver is the IQ file entry and its identity carries the
// file (the shape openFileOnce gives it), so `capabilities` and every
// settings snapshot are the file's; no file source runs (the panels read
// the identity and the capabilities, the transport has its own tests).
import { act } from '@testing-library/react';
import eventBus from '@/class/EventBus';
import { SDR_STATUS } from '@/sdr/SdrService';
import { driverById } from '@/sdr/sources/catalog.js';
import { iqFileCapabilities } from '@/sdr/sources/file/iqFileCapabilities.js';

export const FILE_INFO = Object.freeze({
  driverId: 'iqfile',
  label: 'gqrx_20261024_121042_145000000_1024000_fc.raw',
  file: Object.freeze({
    container: 'raw',
    sampleFormat: 'cu8',
    sampleRate: 1_024_000,
    centreHz: 145_000_000,
    centreApprox: true,
    startedAt: '2026-10-24T12:10:42.000Z',
    durationSec: 605,
    sizeBytes: 1_239_040_000,
  }),
});

/** The descriptor the service publishes for FILE_INFO (144.488–145.512 MHz). */
export const FILE_CAPS = iqFileCapabilities(FILE_INFO);

const FIELDS = ['status', 'error', 'deviceInfo', 'radio', 'driver', 'captureCenterHz'];

/** Remembers what fileSession() changes; returns its undo. */
export function keepService(service) {
  const kept = Object.fromEntries(FIELDS.map(field => [field, service[field]]));
  kept.settings = { ...service.settings };
  return () => {
    // The driver first: the deviceInfo setter stamps the driver's id.
    service.driver = kept.driver;
    for (const field of FIELDS) if (field !== 'driver') service[field] = kept[field];
    service.settings = kept.settings;
  };
}

/**
 * Puts `service` in a file session: RUNNING (or `status`, `error`) on
 * `info`, its settings at the file's rate, published to the store.
 */
export function fileSession(service, { info = FILE_INFO, status = SDR_STATUS.RUNNING, error = null } = {}) {
  service.driver = driverById('iqfile');
  service.status = status;
  service.error = error;
  service.deviceInfo = { ...info, file: { ...info.file } };
  service.radio = status === SDR_STATUS.RUNNING ? { getSampleRate: () => info.file.sampleRate } : null;
  service.captureCenterHz = info.file.centreHz;
  service.settings = { ...service.settings, sampleRate: info.file.sampleRate, decimation: 1 };
  act(() => {
    eventBus.emit('sdrStatus', service.snapshotStatus());
    eventBus.emit('sdrSettings', service.snapshotSettings());
  });
}
