// RDS decoder glue: the front end (rdsDemod.js) feeding the group layer
// (rdsGroups.js), the rate checks, the lock-scaled quality and the publish
// throttle. App code (not a port). IEC 62106 facts used here: the 57 kHz
// subcarrier and its ±2.4 kHz band, which a composite needs a sample rate
// above 2 × 59.4 kHz to hold (128 kHz is the floor, with room for the
// filters' transition bands).
//
// Built once and fed only while a WFM VFO is active, so the constructor
// allocates nothing: the front end comes with the first block, and again
// whenever the rate changes.

import { RdsDemod } from './rdsDemod.js';
import { createRdsGroups } from './rdsGroups.js';

/** The lowest composite rate that carries the subcarrier band. */
export const RDS_MIN_RATE = 128_000;
const QUALITY_PUBLISH_MS = 1000;
const REGIONS = new Set(['europe', 'americas']);

/**
 * @typedef {Object} RdsSnapshot
 * @property {string} pi           4 upper-case hex digits ('3201'); a snapshot exists only once two groups agreed on it
 * @property {string} ps           8 characters, spaces where none arrived yet
 * @property {number|null} ptyCode 0–31
 * @property {'europe'|'americas'} region  which PTY table names ptyCode (the UI names it, not the engine)
 * @property {boolean} tp
 * @property {boolean} ta
 * @property {boolean|null} music  the MS flag (true music, false speech)
 * @property {string} rt           RadioText, trimmed, '' until any
 * @property {string|null} clockUtc 'HH:MM' from the last good 4A group
 * @property {number[]} af         MHz, unique, ascending, at most 25
 * @property {boolean|null} stereo DI d0
 * @property {boolean|null} dynamicPty DI d3
 * @property {string|null} ecc     'E2'
 * @property {string|null} eccIso  'PL' when ECC + PI country nibble are in the table
 * @property {number} eonLinked    distinct PI(ON) seen
 * @property {number} qualityPct   0–100: good blocks of the last 20, scaled down while the carrier loop is unlocked
 * @property {number} groupsPerSec good groups over the last 5 s, one decimal
 * @property {boolean} pllLocked
 */

// Everything but the two values that tick: a change here publishes within
// publishMs, a change of quality alone waits a second.
const mainKey = snap => [
  snap.pi, snap.ps, snap.ptyCode, snap.region, snap.tp, snap.ta, snap.music, snap.rt, snap.clockUtc,
  snap.af.join(','), snap.stereo, snap.dynamicPty, snap.ecc, snap.eccIso, snap.eonLinked, snap.pllLocked,
].join('|');

export class RdsDecoder {
  /**
   * @param {{ onChange: (snapshot: RdsSnapshot|null) => void, now?: () => number, publishMs?: number }} options
   */
  constructor({ onChange, now = () => performance.now(), publishMs = 500 } = {}) {
    this.onChange = onChange;
    this.now = now;
    this.publishMs = publishMs;
    this.region = 'europe';
    this.rate = 0;
    /** @type {RdsDemod|null} */
    this.demod = null;
    /** @type {ReturnType<typeof createRdsGroups>|null} */
    this.groups = null;
    /** @type {RdsSnapshot|null} the last snapshot handed to onChange */
    this.published = null;
    this.publishedKey = '';
    this.publishedAt = -Infinity;
  }

  /** False while the composite rate is below 128 kHz (true before the first block). */
  get supported() {
    return this.rate === 0 || this.rate >= RDS_MIN_RATE;
  }

  /** @param {'europe'|'americas'} region */
  setRegion(region) {
    if (!REGIONS.has(region) || region === this.region) return;
    this.region = region;
    this.maybePublish();
  }

  /**
   * @param {Float32Array} composite the FM discriminator output (DC-blocked, before the 15 kHz audio filter)
   * @param {number} rate its sample rate, Hz
   */
  process(composite, rate) {
    if (Math.abs(rate - this.rate) >= 1) this.setRate(rate);
    if (!this.demod || !composite?.length) return;
    this.demod.process(composite);
    this.maybePublish();
  }

  /**
   * Forget everything; publishes null once if a snapshot was out. That null
   * is exempt from the publishMs throttle on purpose: a retune or a VFO
   * switch must clear the old station at once, not up to publishMs later.
   * It does restart the window, so the next station's first snapshot waits
   * publishMs after it.
   */
  reset() {
    this.demod?.reset();
    this.groups?.reset();
    if (this.published !== null) {
      this.published = null;
      this.publishedKey = '';
      this.publishedAt = this.now();
      this.onChange?.(null);
    }
  }

  /** @returns {RdsSnapshot|null} */
  snapshot() {
    const state = this.groups?.state();
    if (!state || state.pi === null) return null;
    const pllLocked = this.demod?.locked ?? false;
    return {
      pi: state.pi,
      ps: state.ps,
      ptyCode: state.ptyCode,
      region: this.region,
      tp: state.tp,
      ta: state.ta,
      music: state.music,
      rt: state.rt,
      clockUtc: state.clockUtc,
      af: state.af,
      stereo: state.stereo,
      dynamicPty: state.dynamicPty,
      ecc: state.ecc,
      eccIso: state.eccIso,
      eonLinked: state.eonLinked,
      qualityPct: Math.round(state.qualityPct * (pllLocked ? 1 : 0.5)),
      groupsPerSec: state.groupsPerSec,
      pllLocked,
    };
  }

  // A rate change rebuilds the front end (every stage is rate-relative) and
  // resets; a rate that cannot hold the subcarrier leaves no front end.
  setRate(rate) {
    this.reset();
    this.rate = rate;
    this.demod = null;
    if (!(rate >= RDS_MIN_RATE)) return;
    this.groups ??= createRdsGroups();
    const groups = this.groups;
    this.demod = new RdsDemod(rate, bit => groups.pushBit(bit));
  }

  maybePublish() {
    const snap = this.snapshot();
    if (!snap) return;
    const since = this.now() - this.publishedAt;
    const key = mainKey(snap);
    const due = key !== this.publishedKey
      ? since >= this.publishMs
      : since >= QUALITY_PUBLISH_MS
        && (snap.qualityPct !== this.published?.qualityPct || snap.groupsPerSec !== this.published?.groupsPerSec);
    if (!due) return;
    this.published = snap;
    this.publishedKey = key;
    this.publishedAt = this.now();
    this.onChange?.(snap);
  }
}
