// Device tags for guides and gear: which receiver a guide or a product is
// for. Every guide carries `devices` and every gear product carries
// `devices`, a non-empty list of these ids; a gear page's tags are the union
// of its products' tags (gearItemDevices). The labels are product names, the
// same in every locale, so they live here rather than in the messages.
// Relative imports only: the plain-node scripts import this module.

export const DEVICE_IDS = Object.freeze(['ats-mini', 'rtl-sdr']);

export const DEVICE_LABELS = Object.freeze({
  'ats-mini': 'ATS Mini',
  'rtl-sdr': 'RTL-SDR',
});

/** True for a non-empty list of known device ids without repeats. */
export function isValidDeviceList(devices) {
  return Array.isArray(devices)
    && devices.length > 0
    && devices.every(id => DEVICE_IDS.includes(id))
    && new Set(devices).size === devices.length;
}

/** The ids in `lists`, once each, in DEVICE_IDS order. */
export function unionDevices(lists) {
  const all = new Set(lists.flat());
  return DEVICE_IDS.filter(id => all.has(id));
}

/** A gear page's tags: the union of its products' tags. */
export function gearItemDevices(entry) {
  return unionDevices((entry?.products ?? []).map(p => p.devices ?? []));
}
