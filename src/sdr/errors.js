// Copyright 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype, which added
// the DeviceNotFound, InvalidParameter, DeviceBusy and DeviceClosed types and
// the static factories.
//
// Relative imports with an explicit `.js` extension throughout src/sdr/:
// the pure modules stay reachable from the plain-Node test suite, which has
// no resolver for the `@/` alias (see src/devices/Device.js).

export const RadioErrorType = Object.freeze({
  NoUsbSupport: 'NoUsbSupport',
  NoDeviceSelected: 'NoDeviceSelected',
  DeviceNotFound: 'DeviceNotFound',
  UnsupportedDevice: 'UnsupportedDevice',
  UsbTransferError: 'UsbTransferError',
  TunerError: 'TunerError',
  InvalidParameter: 'InvalidParameter',
  DeviceBusy: 'DeviceBusy',
  DeviceClosed: 'DeviceClosed',
});

export class RadioError extends Error {
  /**
   * @param {string} message
   * @param {string} type one of RadioErrorType
   * @param {{cause?: Error}} [options]
   */
  constructor(message, type, options) {
    super(message);
    this.type = type;
    this.name = `RadioError.${type}`;
    this.cause = options?.cause;
  }

  static noUsbSupport() {
    return new RadioError(
      'WebUSB is not supported in this browser. Use Chrome, Edge, or Opera.',
      RadioErrorType.NoUsbSupport,
    );
  }

  static noDeviceSelected() {
    return new RadioError(
      'No device was selected. User may have cancelled the device picker.',
      RadioErrorType.NoDeviceSelected,
    );
  }

  static deviceNotFound() {
    return new RadioError(
      'No compatible RTL-SDR device found.',
      RadioErrorType.DeviceNotFound,
    );
  }

  static unsupportedDevice(reason) {
    return new RadioError(
      `Unsupported device: ${reason}`,
      RadioErrorType.UnsupportedDevice,
    );
  }

  static usbTransferError(operation, cause) {
    return new RadioError(
      `USB transfer failed during ${operation}`,
      RadioErrorType.UsbTransferError,
      { cause },
    );
  }

  static tunerError(message, cause) {
    return new RadioError(
      `Tuner error: ${message}`,
      RadioErrorType.TunerError,
      { cause },
    );
  }

  static invalidParameter(param, reason) {
    return new RadioError(
      `Invalid parameter '${param}': ${reason}`,
      RadioErrorType.InvalidParameter,
    );
  }

  static deviceBusy() {
    return new RadioError(
      'Device is busy. Stop current operation first.',
      RadioErrorType.DeviceBusy,
    );
  }

  static deviceClosed() {
    return new RadioError(
      'Device has been closed.',
      RadioErrorType.DeviceClosed,
    );
  }
}
