// Which mode-specific stage a VFO mode uses. App code (not a port).
//
// ONE table for both sides: the channel (vfo-channel.js) runs a stage only
// where this says so, and the Radio section shows a control only where this
// says so, so a hidden control is never a live setting. A stale CTCSS tone
// from NFM used to mute AM behind a hidden row; the stored setting itself
// is kept, so NFM gets its tone gate back.
//
// The keys are the Radio section's mode-dependent rows, in its order (the
// rail counts the false ones for its "N options … are hidden" line). The
// predicates also answer for the engine-only modes the UI does not list
// (ams, dig, ncw, ncwr, fsk, rtty…): CW pitch covers the narrow CW pair,
// and everything that is neither FM nor RAW counts as a filter mode.
//
// Plain module, no imports: reachable from plain Node and from the lazy
// rail chunk alike.

const FM_MODES = ['nfm', 'wfm'];
const RAW_MODES = ['raw', 'iq'];
const CW_MODES = ['cw', 'cwr', 'ncw', 'ncwr'];

const isRaw = mode => RAW_MODES.includes(mode);
// FM's channel is symmetric (the discriminator) and RAW has no filter:
// a passband shift moves only a filter mode's filter.
const isFilterMode = mode => !FM_MODES.includes(mode) && !isRaw(mode);
// RAW has no AGC loop and no audio chain to clean (raw-demodulator.js):
// raw stays raw, for measurement.
const notRaw = mode => !isRaw(mode);

export const MODE_STAGES = Object.freeze({
  shape: notRaw,
  passband: isFilterMode,
  // The tone gate and the high-pass that hides the tone: NFM voice
  // channels. Elsewhere the high-pass would only thin AM/SSB/CW audio
  // with no control to turn it off.
  ctcss: mode => mode === 'nfm',
  highpass: mode => mode === 'nfm',
  deemp: mode => FM_MODES.includes(mode),
  dev: mode => mode === 'nfm',
  stereo: mode => mode === 'wfm',
  rds: mode => mode === 'wfm',
  agc: notRaw,
  nr: notRaw,
  nb: notRaw,
  notch: notRaw,
  manual: notRaw,
  cw: mode => CW_MODES.includes(mode),
  raw: isRaw,
});

/** Whether `mode` uses `stage` (a MODE_STAGES key; an unknown one: no). */
export function modeUses(stage, mode) {
  return Object.hasOwn(MODE_STAGES, stage) && MODE_STAGES[stage](mode);
}
