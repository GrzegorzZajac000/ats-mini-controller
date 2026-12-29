const commands = {
  left: 'r',
  right: 'R',
  ok: 'e',
  volumeUp: 'V',
  volumeDown: 'v',
  nextBand: 'B',
  previousBand: 'b',
  nextMode: 'M',
  previousMode: 'm',
  nextStep: 'S',
  previousStep: 's',
  nextBandwidth: 'W',
  previousBandwidth: 'w',
  agcUp: 'A',
  agcDown: 'a',
  backlightUp: 'L',
  backlightDown: 'l',
  calibrationUp: 'I',
  calibrationDown: 'i',
  sleepOn: 'O',
  sleepOff: 'o',
  toggleLog: 't',
  screenshot: 'C',
  // Firmware 2.41+ only — the same screenshot as a raw BMP, half the bytes
  // of the hex dump. Older firmware ignores it (no reply at all), so
  // useScreenshot sends it only when capabilities.screenshotCommand names it.
  screenshotBinary: 'c',
  showMemorySlots: '$',
  themeEditor: 'T',
  getTheme: '@',
  // Firmware-dependent: legacy '!' here is only the default; firmware 2.34+
  // uses '^'. Theme writes go through sendThemeCommand() which picks the
  // right char from the detected firmware type (see const/firmware.js).
  setTheme: '!',
  // Firmware 2.34+ only — encoder short press (distinct from `ok`, which is
  // encoder full click). Sending to older firmware is harmless (ignored).
  encoderShortPress: 'E',
  // Firmware 2.34+ only — set-frequency prefix. Wire format is `F<hz>\r`,
  // so this is sent as part of a multi-byte payload, not as a queued
  // single-char command. See functions/tuneToFrequency.js (fast path).
  setFrequency: 'F',
};

export default commands;
