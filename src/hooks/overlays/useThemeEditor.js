'use client';

import { useEffect, useState } from 'react';
import eventBus from '@/class/EventBus';
import hexToRgb from '@/functions/hexToRgb';
import parseThemeString from '@/functions/parseThemeString';
import rgbToRgb565 from '@/functions/rgbToRgb565';
import sendThemeCommand from '@/functions/sendThemeCommand';
import useFirmware from '@/hooks/useFirmware';
import { t as translate } from '@/i18n/t';
import serialService from '@/services/SerialService';

/**
 * The radio's colour theme: get it (the full line arrives as EventBus
 * 'themeData'), edit the 44 RGB565 slots, load or export a theme string and
 * preview it on the radio. While `open` and connected, the firmware's theme
 * editor mode is on (toggled on open and again on close). Shared by the
 * current UI's ThemeEditorModal and the redesign's ThemeEditorDialog; moved
 * here unchanged from ThemeEditorModal.js.
 */
export default function useThemeEditor({ open, connected }) {
  const [themeColors, setThemeColors] = useState([]);
  const [rawThemeString, setRawThemeString] = useState('');
  const { firmwareType, capabilities, profile } = useFirmware();

  const getSerialProxy = () => ({ writer: serialService.writer });

  const getTheme = () => {
    if (connected) {
      sendThemeCommand('get', getSerialProxy(), null, profile);
      eventBus.emit('addLog', { message: translate('ThemeEditorModal.requestingTheme') });
    }
  };

  const previewTheme = () => {
    if (connected && themeColors.length > 0) {
      const themeString = themeColors.map(color => `x${color}`).join('');
      sendThemeCommand('set', getSerialProxy(), themeString, profile, capabilities, firmwareType);
    }
  };

  const setColor = (index, hexColor) => {
    const { r, g, b } = hexToRgb(hexColor);
    const rgb565 = rgbToRgb565(r, g, b);
    const newColors = [...themeColors];
    newColors[index] = rgb565;
    setThemeColors(newColors);
  };

  // Returns whether the string held any colours, for an owner that wants to
  // say so on screen (the terminal gets the log line either way).
  const loadThemeString = () => {
    if (!rawThemeString) return false;
    const colors = parseThemeString(rawThemeString);
    if (colors.length > 0) {
      setThemeColors(colors);
      eventBus.emit('addLog', { message: translate('ThemeEditorModal.loadedColors', { count: colors.length }) });
      return true;
    }
    eventBus.emit('addLog', { message: translate('ThemeEditorModal.invalidThemeString') });
    return false;
  };

  const exportTheme = () => {
    const themeString = themeColors.map(color => `x${color}`).join('');
    const blob = new Blob([themeString], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ats-theme-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  useEffect(() => {
    // `themeData` carries the FULL, reassembled theme line from the wire
    // decoder (all 44 colours), so it is reliable over BLE where the dump
    // arrives in many small fragments. See WireDecoder._ingestText.
    const handleThemeData = line => {
      const colors = parseThemeString(line);
      if (colors.length > 0) {
        setThemeColors(colors);
        setRawThemeString(line);
      }
    };
    eventBus.on('themeData', handleThemeData);
    return () => eventBus.off('themeData', handleThemeData);
  }, []);

  useEffect(() => {
    // Nothing to toggle on a firmware with no theme protocol (Berndt): the
    // editor is never shown there.
    if (!capabilities.theme) return undefined;
    if (connected && open) {
      sendThemeCommand('toggle', { writer: serialService.writer }, null, profile);
    }
    return () => {
      // Check the live connection state, not the captured `connected` prop:
      // when the device vanishes while the editor is open, the closure still
      // says true and the toggle would be written to a null writer.
      //
      // Also check the live active profile against this closure's own
      // `profile`. Adding `profile` to this effect's deps means confirming a
      // DIFFERENT firmware (e.g. Berndt) while the editor is open re-runs
      // this exact cleanup FIRST, with its closure still holding the OLD
      // profile — sending official's 'T' (themeEditor toggle) onto what the
      // wire now genuinely is a different firmware would be exactly the
      // cross-profile miswrite this whole feature exists to prevent. Skip
      // the write outright once the live active profile no longer matches
      // the one this effect opened under — there is no "off" character safe
      // to guess for a firmware this effect never actually opened the editor
      // against.
      if (serialService.connected && open && serialService.profile.id === profile.id) {
        sendThemeCommand('toggle', { writer: serialService.writer }, null, profile);
      }
    };
    // `profile` is a stable reference for a given profile id (see
    // src/devices/registry.js's BY_ID map), so adding it here does not
    // cause an extra toggle on every render.
  }, [open, connected, profile, capabilities.theme]);

  return {
    themeColors, rawThemeString, setRawThemeString,
    firmwareType, capabilities,
    getTheme, previewTheme, setColor, loadThemeString, exportTheme,
  };
}
