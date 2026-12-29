// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/pad/pad_processor.cpp, src/dab/pad/pad_processor.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS; only the dynamic label is decoded (application types 2 and 3, dab/dls.js): the MOT types (12–15) and the data group length indicator (1) are skipped, the slideshow being out of scope; the contents indicator list read with bounds checks (a CI byte past the X-PAD ends it); observers replaced by two callbacks; logging dropped.
// ETSI EN 300 401 §7.4: the F-PAD (two bytes: type, X-PAD indicator, the
// CI flag), the X-PAD (byte order reversed in transmission), its contents
// indicators (short X-PAD: one byte, 3 then 4 data bytes; variable X-PAD:
// up to four, each a length index and an application type, Table 11),
// the data subfields in CI order.

import { createDynamicLabel } from './dls.js';

const MAX_XPAD = 196;
const MAX_CI = 4;
const CI_LENGTHS = [4, 6, 8, 12, 16, 24, 32, 48];

/**
 * The PAD processor of one service. process(fpad, xpad) takes the two
 * F-PAD bytes and the X-PAD as carried (reversed). `onLabel(text)` and
 * `onCommand('clear')` come from the dynamic label.
 */
export function createPadProcessor({ onLabel, onCommand } = {}) {
  const xpad = new Uint8Array(MAX_XPAD);
  // The CI list persists between X-PADs: an encoder may leave it out of later ones.
  let ci = [];
  const dl = createDynamicLabel({ onLabel, onCommand });

  function dataField(data) {
    let at = 0;
    for (const content of ci) {
      if (content.length > data.length - at) return;
      const sub = data.subarray(at, at + content.length);
      if (content.app === 2) {
        // A start makes the following subfields of this CI continuations.
        content.app = 3;
        dl.process(true, sub);
      } else if (content.app === 3) {
        dl.process(false, sub);
      }
      at += content.length;
    }
  }

  function shortXpad(data, hasCi) {
    let at = 0;
    if (hasCi) {
      if (data.length < 1) return;
      ci = [{ length: 3, app: data[at++] & 0x1f }];
    }
    if (ci.length !== 1) {
      ci = [];
      return;
    }
    dataField(data.subarray(at));
    ci[0].length = 4;
  }

  function variableXpad(data, hasCi) {
    let at = 0;
    if (hasCi) {
      ci = [];
      for (let i = 0; i < MAX_CI && at < data.length; i++) {
        const b = data[at++];
        const app = b & 0x1f;
        if (app === 0) break;
        ci.push({ length: CI_LENGTHS[b >> 5], app });
      }
    }
    dataField(data.subarray(at));
  }

  return {
    process(fpad, reversed) {
      if (!reversed || reversed.length === 0) return;
      if (reversed.length > MAX_XPAD || !fpad || fpad.length !== 2) return;
      if ((fpad[0] >> 6) !== 0) return;
      const indicator = (fpad[0] >> 4) & 3;
      const hasCi = ((fpad[1] >> 1) & 1) === 1;
      if (indicator === 0 || indicator === 3) return;
      const n = reversed.length;
      for (let i = 0; i < n; i++) xpad[i] = reversed[n - 1 - i];
      const data = xpad.subarray(0, n);
      if (indicator === 1) shortXpad(data, hasCi);
      else variableXpad(data, hasCi);
    },
    reset() {
      ci = [];
      dl.reset();
    },
  };
}
