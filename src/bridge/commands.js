// What a guest may ask the radio to do. Derived from
// SAFE_COMMANDS in src/hooks/useWebMcp.js minus volume, backlight and sleep:
// an encoder click opens the on-device menu (rotation from there reaches
// memory erase and calibration), and toggleLog would silence the status
// stream the bridge relies on. Volume is locked while sharing.
export const GUEST_COMMANDS = Object.freeze([
  'left', 'right',
  'nextBand', 'previousBand',
  'nextMode', 'previousMode',
  'nextStep', 'previousStep',
  'nextBandwidth', 'previousBandwidth',
  'agcUp', 'agcDown',
]);

export const GUEST_MODES = Object.freeze(['AM', 'LSB', 'USB', 'FM']);

/** The allowlist intersected with what the connected firmware accepts. */
export function guestCommandsFor(profile) {
  return GUEST_COMMANDS.filter(name => profile?.supportsCommand?.(name) === true);
}
