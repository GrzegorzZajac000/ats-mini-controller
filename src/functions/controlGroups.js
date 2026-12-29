// Which control groups the active firmware can drive. A command name the
// profile does not have is a control that firmware has not been verified to
// accept — hidden, not disabled, the same way calibration/sleep/theme
// already are. Rendering it would put "Unknown command" in the terminal on
// every click. Shared by the current UI's ControlButtons and the redesign's
// controls card.

// Every command name the eight base groups can write. Used only to decide
// whether the "unverified controls are hidden" notice is warranted — each
// group gates itself on its own commands.
export const BASE_GROUP_COMMANDS = Object.freeze([
  'left', 'ok', 'right',
  'volumeUp', 'volumeDown',
  'previousBand', 'nextBand',
  'previousMode', 'nextMode',
  'previousStep', 'nextStep',
  'previousBandwidth', 'nextBandwidth',
  'agcDown', 'agcUp',
  'backlightDown', 'backlightUp',
]);

export function controlGroups(profile, capabilities) {
  const has = name => profile.supportsCommand(name);
  const directSet = !!(capabilities.directSet && profile.buildDirectSet);
  const hasBandSelect = (has('previousBand') && has('nextBand')) || directSet;
  const hasModeSelect = (has('previousMode') && has('nextMode')) || directSet;
  const hasStepSelect = has('previousStep') && has('nextStep');
  return {
    has,
    directSet,
    hasNavigation: has('left') || has('ok') || has('right'),
    hasVolumeRamp: has('volumeUp') && has('volumeDown'),
    hasVolume: has('volumeUp') || has('volumeDown'),
    hasBandSelect,
    hasBand: hasBandSelect || has('previousBand') || has('nextBand'),
    hasModeSelect,
    hasMode: hasModeSelect || has('previousMode') || has('nextMode'),
    hasStepSelect,
    hasStep: hasStepSelect || has('previousStep') || has('nextStep'),
    hasBandwidth: has('previousBandwidth') || has('nextBandwidth'),
    hasAgc: has('agcDown') || has('agcUp'),
    hasBacklight: has('backlightDown') || has('backlightUp'),
    someControlsHidden: BASE_GROUP_COMMANDS.some(name => !has(name)),
  };
}
