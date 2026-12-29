import eventBus from '@/class/EventBus';
import { FIRMWARE_VERSION_V234 } from '@/const/firmware';
import { t } from '@/i18n/t';

// Maps a profile's RESOLVED `theme` capability value (see
// device.resolveCapabilities() in src/devices/atsMini/*.js) to the
// wire character that writes a theme string. Both firmwares that support a
// theme write happen to land on one of these two: official's depends on
// the reported version ('legacy' below 2.34, 'v234' at 2.34+); Monster is
// pinned to 'legacy' unconditionally because it permanently repurposes '^'
// for something else (dumping dropdown dependency rules — see monster.js).
// A firmware that declares no theme support at all (`theme: false`, e.g.
// Berndt) has no entry here, so getThemeSetChar returns null for it.
const THEME_SET_CHARS = { legacy: '!', v234: '^' };

function getThemeSetChar(capabilities) {
  return THEME_SET_CHARS[capabilities?.theme] || null;
}

/**
 * Whether this profile's set-theme character depends on the reported
 * firmware version. Asked of the profile itself — resolve at an unknown
 * version and at the 2.34 threshold and compare the two characters —
 * rather than restating which firmware is version-gated, so a future
 * profile is covered without editing this file.
 *
 * It matters because an UNKNOWN version and a confirmed pre-2.34 one
 * resolve to the same `theme: 'legacy'` on official: the capability alone
 * cannot tell them apart, and the difference decides whether '!' is the
 * right character or a byte 2.34+ silently discards.
 * @param {Object|null} profile
 * @returns {boolean}
 */
function themeCharDependsOnVersion(profile) {
  if (typeof profile?.resolveCapabilities !== 'function') return false;
  return getThemeSetChar(profile.resolveCapabilities(null))
    !== getThemeSetChar(profile.resolveCapabilities(FIRMWARE_VERSION_V234));
}

/**
 * Sends theme-related commands to ATS Mini. Every character sent comes
 * from the active PROFILE — `profile.commands.themeEditor`/`getTheme` for
 * 'toggle'/'get', and the resolved `capabilities.theme` value (via
 * getThemeSetChar above) for 'set' — instead of a firmware-version
 * threshold re-derived here. A profile with no theme protocol at all
 * (Berndt: no `themeEditor`/`getTheme` in its command map, `theme: false`)
 * sends NOTHING for any action; there is no wire character to fall back
 * to and guessing one would be worse than staying silent.
 *
 * @param {string} action - 'toggle' | 'get' | 'set'
 * @param {Object} serial - Object exposing a serial writer ({ writer })
 * @param {string|null} themeData - Theme payload, required for 'set'
 * @param {Object|null} profile - The active firmware profile (its
 *   `commands` map supplies the toggle/get characters and, via
 *   `supportsCommand('setTheme')`, whether 'set' applies at all)
 * @param {Object|null} capabilities - That profile's RESOLVED capabilities
 *   for the currently detected version (see useFirmware()) — 'set' needs
 *   `capabilities.theme` ('legacy' vs 'v234') to pick the right character.
 * @param {string|null} firmwareType - The detected firmware tag from
 *   useFirmware(), or null while no status frame has arrived yet. Required
 *   for 'set' on a profile whose character is version-dependent: see the
 *   refusal in that branch.
 */
const sendThemeCommand = async (action, serial, themeData = null, profile = null, capabilities = null, firmwareType = null) => {
  const encoder = new TextEncoder();
  let data;

  try {
    switch (action) {
      case 'toggle': {
        const char = profile?.commands?.themeEditor;
        // No theme protocol on this firmware (e.g. Berndt) — nothing to
        // toggle, and nothing to send. Silent, matching the fact that the
        // control which would trigger this is itself hidden, not disabled.
        if (!char) break;
        data = encoder.encode(char);
        await serial.writer.write(data);
        eventBus.emit('addLog', { message: t('theme.toggled') });
        break;
      }

      case 'get': {
        const char = profile?.commands?.getTheme;
        if (!char) break;
        data = encoder.encode(char);
        await serial.writer.write(data);
        eventBus.emit('addLog', { message: t('theme.requestingData') });
        break;
      }

      case 'set': {
        if (!themeData) break;
        if (!profile?.supportsCommand?.('setTheme')) break;
        if (!firmwareType && themeCharDependsOnVersion(profile)) {
          // Version not reported yet, and on this profile the character
          // hangs off it. `capabilities.theme` reads 'legacy' here, but
          // that is the conservative default for an unknown version, not a
          // measurement — and 2.34+ has no case for '!', so the write
          // would be discarded with the terminal reporting success.
          // Refuse and say why; the caller re-offers it once a status
          // frame arrives.
          eventBus.emit('addLog', {
            message: t('theme.notWrittenFirmwareUnknown'),
          });
          break;
        }
        const setChar = getThemeSetChar(capabilities);
        if (!setChar) {
          // Reachable only if a profile claims setTheme support but
          // resolves `capabilities.theme` to something this table doesn't
          // cover — should not happen for any registered profile today,
          // but staying silent-with-a-log beats guessing a character.
          eventBus.emit('addLog', {
            message: t('theme.notWrittenFirmwareUnknown'),
          });
          break;
        }
        data = encoder.encode(`${setChar}${themeData}`);
        await serial.writer.write(data);
        eventBus.emit('addLog', {
          message: t('theme.settingTheme', { cmd: setChar, firmware: capabilities?.theme }),
        });
        break;
      }

      default:
        eventBus.emit('addLog', { message: t('theme.unknownAction', { action }) });
    }
  } catch (error) {
    eventBus.emit('addLog', { message: t('theme.sendError', { error: String(error) }) });
  }
};

export default sendThemeCommand;
