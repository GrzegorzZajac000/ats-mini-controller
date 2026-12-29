// App code (not a port).
// Written from public meteorological-service descriptions of HF radio
// facsimile. The WMO Manual on the GTS (WMO-No. 386)
// facsimile attachment itself was not obtained, so each value names the
// public document it was read from, or says it is an engineering constant.
//   [BoM]  Australian Bureau of Meteorology, "Technical characteristics of
//          Voice and Fax HF transmissions" (bom.gov.au/marine/radio-sat/
//          tech-voice-fax.shtml), the HF fax table (WMO format).
//   [ISO]  ISO 9876:2015, "Ships and marine technology — Marine facsimile
//          receivers for meteorological charts", public preview (IOC
//          definition M = L·F/π; IOC selection and stop signals).
//   [NWS]  NOAA National Weather Service, "Worldwide Marine Radiofacsimile
//          Broadcast Schedules" (rfax.pdf): "for carrier frequency subtract
//          1.9 kHz" (USB), RPM/IOC 120/576 in the station tables.

/** Index of cooperation [BoM, ISO, NWS station tables]. */
export const WEFAX_IOC = 576;
/** Lines a minute (drum speed) [NWS station tables "120/576"; BoM: 500 ms a line]. */
export const WEFAX_LPM = 120;
/** Pixels a line: π × IOC (the ISO IOC definition with equal line and pixel density), 1 809. */
export const WEFAX_LINE_PIXELS = Math.floor(Math.PI * WEFAX_IOC);
/** Black and white subcarrier frequencies, Hz: 1 900 ± 400 [NWS 1.9 kHz offset; BoM]. */
export const WEFAX_BLACK_HZ = 1500;
export const WEFAX_WHITE_HZ = 2300;
/** Start (IOC 576 selection) and stop signals: black/white alternating at these rates, Hz [BoM, ISO]. */
export const WEFAX_START_HZ = 300;
export const WEFAX_STOP_HZ = 450;
/** The phasing line's white pulse: 25 ms of each 500 ms line, at its start [BoM]. */
export const WEFAX_PULSE_FRACTION = 0.05;

// Engineering constants (chosen here; checked by tests/unit/sdrDecoderWefax.test.js):
/** The discriminator's rate (48 kHz / 4). */
export const WEFAX_RATE_HZ = 12_000;
/** Tone windows, s, and how many in a row make a start or stop (the signals last 5 s [BoM, ISO]). */
export const TONE_WINDOW_S = 0.2;
export const TONE_WINDOWS = 4;
/** Share of a window's variance the start or stop rate must carry. */
export const TONE_SHARE = 0.4;
/** Phasing lines fitted before the picture may start, and the most waited for (BoM sends 60). */
export const PHASING_MIN_LINES = 6;
export const PHASING_MAX_LINES = 70;
/** The longest picture kept, lines (15 minutes at 120 lpm). */
export const WEFAX_MAX_LINES = 1800;
