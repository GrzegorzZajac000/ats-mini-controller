// Copyright 2013 Google Inc., 2018 Sandeep Mistry, 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype, which gathered
// the USB ids, register blocks and sample-rate limits into one module and
// added the buffer and queue sizing helpers.

export const USB_VENDOR_ID = 0x0bda;

export const USB_PRODUCT_IDS = [0x2832, 0x2838];

export const USB_DEVICE_FILTERS = USB_PRODUCT_IDS.map(productId => ({
  vendorId: USB_VENDOR_ID,
  productId,
}));

export const BULK_ENDPOINT = 1;

export const INTERFACE_NUMBER = 0;

export const Block = Object.freeze({
  DEMOD: 0x000,
  USB: 0x100,
  SYS: 0x200,
  TUN: 0x300,
  ROM: 0x400,
  IR: 0x500,
  I2C: 0x600,
});

export const WRITE_FLAG = 0x10;

export const CTRL_TIMEOUT = 300;

export const XTAL_FREQ = 28800000;

export const BYTES_PER_SAMPLE = 2;

export const DEFAULT_SAMPLE_RATE = 2048000;

export const MIN_SAMPLE_RATE_LOW = 225001;
export const MAX_SAMPLE_RATE_LOW = 300000;
export const MIN_SAMPLE_RATE_HIGH = 900001;
export const MAX_SAMPLE_RATE_HIGH = 3200000;

export const DEFAULT_BUFFER_SIZE = 16384;
export const DEFAULT_BUFFER_COUNT = 15;

export const USB_PACKET_SIZE = 512;

export const BUFFER_SIZES = Object.freeze({
  LOW_LATENCY: 8192,
  BALANCED: 16384,
  HIGH_THROUGHPUT: 32768,
  MAXIMUM: 65536,
});

export function getOptimalBufferSize(sampleRate) {
  const samplesFor10ms = Math.ceil(sampleRate * 0.01);
  const bytesNeeded = samplesFor10ms * BYTES_PER_SAMPLE;

  const packets = Math.ceil(bytesNeeded / USB_PACKET_SIZE);
  const roundedPackets = Math.pow(2, Math.ceil(Math.log2(packets)));

  return Math.min(BUFFER_SIZES.MAXIMUM, Math.max(4096, roundedPackets * USB_PACKET_SIZE));
}

export function getOptimalQueueDepth(sampleRate, bufferSize, targetLatencyMs = 50) {
  const bytesPerMs = (sampleRate * BYTES_PER_SAMPLE) / 1000;
  const targetBytes = bytesPerMs * targetLatencyMs;
  const optimalDepth = Math.ceil(targetBytes / bufferSize);

  return Math.min(16, Math.max(4, optimalDepth));
}

export const DirectSampling = Object.freeze({
  Off: 0,
  I: 1,
  Q: 2,
});
