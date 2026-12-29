// App code (not a port). The receiver families the device switcher offers:
// what the header's radiogroup lists, what ats-mini-device-family may hold, which
// session a switch stops and which ConnectionService profile it applies.
// The shell reads this table instead of naming 'ats' and 'rtlsdr' itself,
// so a third family is a row here (and its title in AppShell.device), not
// an edit in the store, the switch and the options.
//
// - `id`: the stored value (ats-mini-device-family, listed in the privacy
//   policy): never renamed. Every IQ driver lives in the one 'rtlsdr'
//   family (one workspace, one session, one storage).
// - `kind`: the session the family runs, 'serial' (ConnectionService, the
//   ATS port) or 'iq' (the SDR session); a switch stops the one it leaves.
// - `profileDeviceId`: the ConnectionService profile the family applies
//   (src/devices/registry.js DEVICE_IDS); null = the default, re-detected
//   on the next serial connect.
// - `titleKey` / `descriptionKey`: keys under AppShell.device (the
//   description is the fallback when the caller has nothing more specific).
// - `badgeKey`: a key under AppShell.device for a small tag after the
//   title (part of the option's name: "RTL-SDR Experimental"), or null.
// - `icon`: a name, resolved to a lucide component in DeviceOptions, so this
//   file stays data.
//
// On every page (the header), and plain Node: it imports nothing, and
// never anything of src/sdr (tests/unit/sdrFamilies.test.js).

export const DEVICE_FAMILIES = Object.freeze([
  Object.freeze({ id: 'ats', kind: 'serial', profileDeviceId: null, titleKey: 'atsMini', descriptionKey: null, badgeKey: null, icon: 'radio' }),
  Object.freeze({ id: 'rtlsdr', kind: 'iq', profileDeviceId: 'rtlsdr', titleKey: 'rtlSdr', descriptionKey: 'rtlSdrDescription', badgeKey: 'experimental', icon: 'satellite' }),
]);

/** The family with this id, or null. */
export function familyById(id) {
  return DEVICE_FAMILIES.find(family => family.id === id) ?? null;
}

/**
 * The family a ConnectionService profile belongs to: the one that applies
 * it, else the family of the default profile (every ATS firmware profile
 * is detected, not chosen).
 */
export function familyOfProfile(deviceId) {
  return DEVICE_FAMILIES.find(family => family.profileDeviceId !== null && family.profileDeviceId === deviceId)
    ?? DEVICE_FAMILIES.find(family => family.profileDeviceId === null);
}
