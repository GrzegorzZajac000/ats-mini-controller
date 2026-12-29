// Copyright 2013 Google Inc., 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): split out of
// r820t.js (the Blog V4 identity check follows jtarrio/webrtlsdr's
// r828d.ts) so the service and the UI can name a Blog V4 and its HF offset
// without loading the tuner driver, which arrives with the radio on the
// first connect. No imports, on purpose: anything added here lands in
// every SDR chunk before a stick is connected. Later added: the Blog V4L
// identity (isBlogV4LiteStrings, BLOG_V4L_TUNER_NAME), from the
// manufacturer's published product text only.

// The Blog V4's HF upconverter mixes RF below 28.8 MHz up by the RTL2832's
// 28.8 MHz reference, into the range the tuner can take.
export const BLOG_V4_UPCONVERTER_HZ = 28_800_000;

// The RTL-SDR Blog V4 is told apart from other R828D sticks by its USB
// descriptor strings only (exact, case-sensitive; surrounding whitespace
// ignored).
export function isBlogV4Strings({ manufacturerName, productName } = {}) {
  return String(manufacturerName ?? '').trim() === 'RTLSDRBlog'
    && String(productName ?? '').trim() === 'Blog V4';
}

// The RTL-SDR Blog V4L (V4 Lite, the V4's successor): its own product
// string, exact like the V4's, so "Blog V4L" never reads as a V4 (and "Blog
// V4" never as a V4L). Its R828S tuner answers on I2C like an R820T (0x34),
// so the tuner probe finds an R820T; the identity shows it under its own
// name. Basic support only: the tuner path from 24 MHz,
// with the R820T's tuning constants. Its HF input mux, GPIO5 use, VCO
// reference and tracking filter are not published: they wait for a user's
// hardware report, never for copyleft driver code.
export const BLOG_V4L_TUNER_NAME = 'R828S';

export function isBlogV4LiteStrings({ manufacturerName, productName } = {}) {
  return String(manufacturerName ?? '').trim() === 'RTLSDRBlog'
    && String(productName ?? '').trim() === 'Blog V4L';
}
