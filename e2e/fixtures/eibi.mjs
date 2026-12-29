// A small EiBi schedule in the real fixed-width layout (see
// src/functions/parseEibiLine.js for the columns). The /api/eibi proxy
// decodes the upstream ISO-8859-1 file and answers UTF-8, so the mock answers
// UTF-8 too; the non-ASCII names check that nothing downstream mangles them.

const row = (khz, time, days, itu, station, lang, target, remarks = '') =>
  khz.padEnd(14) + time.padEnd(9) + days.padEnd(7) + itu.padEnd(4) + station.padEnd(25) + lang.padEnd(4) + target.padEnd(12) + remarks;

export const EIBI_STATIONS = [
  row('6070', '0000-2400', '', 'CAN', 'CFRX Toronto', 'E', 'ENA'),
  row('9420', '0000-2400', '', 'GRC', 'ERT Foní tis Elládas', 'Gr', 'Eu'),
  row('9580', '0800-1600', '', 'AUS', 'Radio Australia', 'E', 'Pac'),
  row('11650', '1200-1300', 'Mo-Fr', 'AUT', 'Radio Österreich Int.', 'G', 'Eu'),
  row('4625', '0000-2400', '', 'RUS', 'UVB-76 "The Buzzer"', '-EC', 'Eu'),
  row('5000', '0000-2400', '', 'USA', 'WWV Fort Collins', '-TS', 'NAm'),
];

export const EIBI_TEXT = [
  'EiBi shortwave schedule, valid 29 Mar 2026 - 25 Oct 2026, last update 20 Sep 2026',
  ';kHz:75       Time(UTC):93  Days:59  ITU:49  Station:201  Lng:49  Target:62  Remarks:135',
  ...EIBI_STATIONS,
  '',
].join('\n');
