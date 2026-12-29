// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/fic/fig_processor.cpp, src/dab/fic/fig_processor.h, src/dab/fic/fig_handler_interface.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS; only FIGs 0/0, 0/1, 0/2, 0/3, 0/5, 0/9, 0/10, 1/0 and 1/1 are parsed (the table's needs); FIG 0/2 also reports the service's CAId and each component's CA flag, FIG 0/3 its CAOrg flag (conditional access, EN 300 401 §6.3.1, §6.3.2); FIG 0/17 is NOT ported: its field bytes are handed to the handler, whose parser (ensemble.js) is the app's own code from EN 300 401 v2.1.1 §8.1.5; FIGs with the OE flag set (other ensembles) are skipped; the handler is a plain object of optional functions taking field objects; every length is checked, so damaged data ends a FIG, never throws.
// ETSI EN 300 401 §5.2.1, §5.2.2 (the FIB and the FIG types), §6 (MCI:
// 0/0, 0/1, 0/2, 0/3), §8 (SI: 0/5, 0/9, 0/10, labels 1/0 and 1/1).

import { decodeCharset } from './tables.js';

const u16 = (b, i) => (b[i] << 8) | b[i + 1];
const u32 = (b, i) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);

/** §5.2.2.2: the short label keeps the characters whose flag bit (MSB first) is set. */
function abbreviate(label, flags) {
  const out = [];
  for (let i = 0; i < 16 && i < label.length; i++) if (flags & (1 << (15 - i))) out.push(label[i]);
  return Uint8Array.from(out);
}

/** The FIGs of one FIB's 30 data bytes, to `handler`. */
export function parseFib(buf, handler) {
  const n = buf.length;
  let at = 0;
  while (at < n) {
    const head = buf[at];
    if (head === 0xff) return;
    const type = head >> 5;
    const len = head & 0x1f;
    if (len + 1 > n - at) return;
    const fig = buf.subarray(at + 1, at + 1 + len);
    at += len + 1;
    switch (type) {
      case 0: type0(fig, handler); break;
      case 1: type1(fig, handler); break;
      case 7: return;
      default: break;
    }
  }
}

function type0(buf, h) {
  if (buf.length === 0) return;
  const d = buf[0];
  const header = { cn: d >> 7, oe: (d >> 6) & 1, pd: (d >> 5) & 1 };
  const ext = d & 0x1f;
  const field = buf.subarray(1);
  if (ext === 17) {
    if (!header.oe) h.fig0_17?.(field, header);
    return;
  }
  if (header.oe) return;
  switch (ext) {
    case 0: ext0(field, header, h); break;
    case 1: ext1(field, h); break;
    case 2: ext2(field, header, h); break;
    case 3: ext3(field, h); break;
    case 5: ext5(field, h); break;
    case 9: ext9(field, h); break;
    case 10: ext10(field, h); break;
    default: break;
  }
}

// FIG 0/0: ensemble information.
function ext0(b, header, h) {
  if (b.length < 4) return;
  h.ensemble?.({
    eid: u16(b, 0),
    changeFlags: b[2] >> 6,
    alarm: (b[2] >> 5) & 1,
    cifHigh: b[2] & 0x1f,
    cifLow: b[3],
    cn: header.cn,
  });
}

// FIG 0/1: sub-channel organisation (short form UEP, long form EEP).
function ext1(b, h) {
  let at = 0;
  while (at < b.length) {
    if (b.length - at < 3) return;
    const id = b[at] >> 2;
    const start = ((b[at] & 0x03) << 8) | b[at + 1];
    const long = b[at + 2] >> 7;
    const size = long ? 4 : 3;
    if (size > b.length - at) return;
    if (!long) {
      h.subchannel?.({ id, start, long: false, tableSwitch: (b[at + 2] >> 6) & 1, uepIndex: b[at + 2] & 0x3f });
    } else {
      h.subchannel?.({
        id,
        start,
        long: true,
        option: (b[at + 2] >> 4) & 0x07,
        level: (b[at + 2] >> 2) & 0x03,
        size: ((b[at + 2] & 0x03) << 8) | b[at + 3],
      });
    }
    at += size;
  }
}

// FIG 0/2: services and their components.
function ext2(b, header, h) {
  const sidBytes = header.pd ? 4 : 2;
  let at = 0;
  while (at < b.length) {
    if (sidBytes + 1 > b.length - at) return;
    const sid = header.pd ? u32(b, at) : u16(b, at);
    const desc = b[at + sidBytes];
    const caId = (desc >> 4) & 0x07;
    const count = desc & 0x0f;
    const total = sidBytes + 1 + 2 * count;
    if (total > b.length - at) return;
    for (let i = 0; i < count; i++) {
      const b0 = b[at + sidBytes + 1 + 2 * i];
      const b1 = b[at + sidBytes + 2 + 2 * i];
      const tmid = b0 >> 6;
      const primary = (b1 >> 1) & 1;
      const ca = b1 & 1;
      if (tmid === 0 || tmid === 1) {
        h.component?.({ sid, pd: header.pd, caId, tmid, type: b0 & 0x3f, subch: b1 >> 2, primary: !!primary, ca: !!ca });
      } else if (tmid === 3) {
        h.component?.({ sid, pd: header.pd, caId, tmid, scid: ((b0 & 0x3f) << 6) | (b1 >> 2), primary: !!primary, ca: !!ca });
      }
    }
    at += total;
  }
}

// FIG 0/3: service components in packet mode.
function ext3(b, h) {
  let at = 0;
  while (at < b.length) {
    if (5 > b.length - at) return;
    const scid = (b[at] << 4) | (b[at + 1] >> 4);
    const caOrgFlag = b[at + 1] & 1;
    const len = caOrgFlag ? 7 : 5;
    if (len > b.length - at) return;
    h.packet?.({
      scid,
      caOrg: !!caOrgFlag,
      dscty: b[at + 2] & 0x3f,
      subch: b[at + 3] >> 2,
      address: ((b[at + 3] & 0x03) << 8) | b[at + 4],
    });
    at += len;
  }
}

// FIG 0/5: service component language.
function ext5(b, h) {
  let at = 0;
  while (at < b.length) {
    const ls = b[at] >> 7;
    const len = ls ? 3 : 2;
    if (len > b.length - at) return;
    if (!ls) h.language?.({ subch: b[at] & 0x3f, language: b[at + 1] });
    else h.language?.({ scid: ((b[at] & 0x0f) << 8) | b[at + 1], language: b[at + 2] });
    at += len;
  }
}

// FIG 0/9: country, LTO and international table.
function ext9(b, h) {
  if (b.length < 3) return;
  const ext = b[0] >> 7;
  const ltoField = b[0] & 0x3f;
  // b5 the sign, b4..b0 half hours.
  const ltoMin = (ltoField & 0x20 ? -1 : 1) * (ltoField & 0x1f) * 30;
  h.country?.({ ltoMin, ecc: b[1], interTable: b[2] });
  if (!ext) return;
  let at = 3;
  while (at < b.length) {
    if (2 > b.length - at) return;
    const count = b[at] >> 6;
    const ecc = b[at + 1];
    if (2 + 2 * count > b.length - at) return;
    for (let i = 0; i < count; i++) h.serviceCountry?.({ sid: u16(b, at + 2 + 2 * i), ecc });
    at += 2 + 2 * count;
  }
}

// FIG 0/10: date and time (UTC).
function ext10(b, h) {
  if (b.length < 4) return;
  const mjd = ((b[0] & 0x7f) << 10) | (b[1] << 2) | (b[2] >> 6);
  const long = (b[2] >> 3) & 1;
  if (long && b.length < 6) return;
  const hours = ((b[2] & 0x07) << 2) | (b[3] >> 6);
  const minutes = b[3] & 0x3f;
  const seconds = long ? b[4] >> 2 : 0;
  const ms = long ? ((b[4] & 0x03) << 8) | b[5] : 0;
  h.dateTime?.({ mjd, hours, minutes, seconds, ms, lsi: (b[2] >> 5) & 1, long: !!long });
}

function type1(buf, h) {
  if (buf.length === 0) return;
  const charset = buf[0] >> 4;
  const oe = (buf[0] >> 3) & 1;
  const ext = buf[0] & 0x07;
  const field = buf.subarray(1);
  if (oe) return;
  // 1/0: EId + 16 characters + flags; 1/1: SId (16 bits) + the same.
  if ((ext !== 0 && ext !== 1) || field.length !== 20) return;
  const id = u16(field, 0);
  const chars = field.subarray(2, 18);
  const flags = u16(field, 18);
  const label = decodeCharset(chars, charset).trimEnd();
  const shortLabel = decodeCharset(abbreviate(chars, flags), charset).trim();
  h.label?.({ kind: ext === 0 ? 'ensemble' : 'service', id, label, shortLabel, charset });
}
