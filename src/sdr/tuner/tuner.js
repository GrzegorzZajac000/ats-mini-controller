// Copyright 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype, which turned
// the Tuner interface into a registry that detectTuner walks; the Tuner /
// TunerInfo / TunerConstructor interfaces became JSDoc; detectTuner asks again
// before it gives up.

/**
 * @typedef {Object} TunerInfo
 * @property {string} name
 * @property {number} i2cAddress
 * @property {number} minFrequency
 * @property {number} maxFrequency
 * @property {number} ifFrequency
 */

export const TUNER_REGISTRY = [];

export function registerTuner(tuner) {
  TUNER_REGISTRY.push(tuner);
}

// One failed I2C read makes a check answer "not here", and a stick another
// driver has just let go may miss its first one: ask everyone again, after a
// short wait, before calling the tuner unknown. A known tuner costs nothing.
const DETECT_ROUNDS = 3;
const DETECT_WAIT_MS = 50;

export async function detectTuner(com) {
  for (let round = 0; round < DETECT_ROUNDS; round += 1) {
    if (round > 0) await new Promise(resolve => { setTimeout(resolve, DETECT_WAIT_MS); });
    for (const TunerClass of TUNER_REGISTRY) {
      const found = await TunerClass.check(com);

      if (found) {
        return new TunerClass(com);
      }
    }
  }

  return null;
}
