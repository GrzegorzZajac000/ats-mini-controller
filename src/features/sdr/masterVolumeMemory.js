// App code (not a port). The ONE memory of the master volume's last audible
// level: the strip's volume (StripVolume) and the dock's rail and
// bar mute both read and write it, so a mute in one and an unmute in the
// other give back the same level. Module memory: it survives the strip's and
// the dock's remounts (the language switch); the setting itself holds 0
// while muted. No imports, so nothing new enters any chunk.

// The level an unmute gives back when nothing was ever audible here.
export const UNMUTE_DEFAULT = 50;
let lastAudible = null;

/** Remember a level the user set or left (0 is not audible: ignored). */
export function rememberAudible(level) {
  if (level > 0) lastAudible = level;
}

/** The level an unmute gives back. */
export function audibleLevel() {
  return lastAudible ?? UNMUTE_DEFAULT;
}

/** Mute (volume 0, remembering the level) or give the remembered level back. */
export function toggleMasterMute(service, volume) {
  if (!service) return;
  if (volume === 0) {
    service.setVolume(audibleLevel());
    return;
  }
  rememberAudible(volume);
  service.setVolume(0);
}

/** Unit tests only. */
export function resetMasterVolumeMemory() {
  lastAudible = null;
}
