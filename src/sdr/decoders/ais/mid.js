// App code (not a port).
// Follows: the ITU Maritime Identification Digits table (ITU-R M.585,
// Appendix 43 of the Radio Regulations; facts), ISO 3166-1 alpha-2 codes.
// MID → country for the `ais` decoder.
// Territories with an ISO code of their own get it; Azores and Madeira
// are PT, the French southern islands TF, the former Netherlands Antilles
// CW. The page shows the code through Intl.DisplayNames.

// One entry a MID, ascending from 201: a letter for the step from the
// previous MID (a = 1, b = 2 …), then the alpha-2 code when it differs
// from the previous entry's (Panama 351–357 is "aPAaaaaaa").
const TABLE =
  'aALaADaATaPTaBEaBYaBGaVAaCYaaDEaCYaGEaMDaMTaAMbDEaDKadESaaFRaaaMTaFIaFOaGBaaaaGIaGRaHRaGRaaaMAaHUaNL' +
  'aaaITaMTaaIEaISaLIaLUaMCaPTaMTaNOaabPLaMEaPTaROaSEaaSKaSMaCHaCZaTRaUAaRUaMKaLVaEEaLTaSIaRSvAIbUSaAGa' +
  'aCWaAWaBSaaBMaBSaBZbBBbCAcKYbCRbCUbDMbDObGPaGDaGLaGTbHNbHTbUSaJMbKNbLCbMXbMQaMSbNIaPAaaaaaaaPRaSVbPM' +
  'aTTbTCbUSaaaaPAaaaaaVCaaaVGaVIvAFbSAbBDcBHbBTbCNaabTWaLKbINcIRaAZbIQcILcJPabTMbKZaUZaJObKRabPSbKPbKW' +
  'cLBaKGbMObMVbMNbNPbOMbPKcQAbSYbAEaaTJaYEbbHKaBAwTFbAUcMMbBNbFMaPWaNZbKHaaCXbCKbFJcCCbIDdKIbLAbMYcMPb' +
  'MHbNCbNUbNRbPFbPHbTLcPGbPNbSBbASbWSbSGaaaaTHcTObTVbVNbVUaaWFwZAbAObDZbTFaSHaBIaBJaBWaCFaCMbCGaKMaCVa' +
  'TFaCIaKMaDJaEGbETaERaGAaGHbGMaGWaGQaGNaBFaKEaTFaLRaaSSdLYbLSaMUbMGbMLaMZdMRaMWaNEaNGbNAaREaRWaSDaSNa' +
  'SCaSHaSOaSLaSTaSZaTDaTGaTNbTZaUGaCDaTZaZMaZWvARiBRjBOeCLeCOeECeFKeGFeGYePYePEeSReUYeVE';

let byMid = null;

/** The MID → alpha-2 map (built on first use). */
export function midTable() {
  if (!byMid) {
    byMid = new Map();
    let mid = 200;
    let code = '';
    for (let i = 0; i < TABLE.length;) {
      mid += TABLE.charCodeAt(i++) - 96;
      if (TABLE[i] >= 'A' && TABLE[i] <= 'Z') {
        code = TABLE.slice(i, i + 2);
        i += 2;
      }
      byMid.set(mid, code);
    }
  }
  return byMid;
}

/** The ISO alpha-2 country of an MMSI's MID (M.585 forms), or '' when it has none. */
export function countryOfMmsi(mmsi) {
  const m = String(mmsi).padStart(9, '0');
  let mid;
  if (/^97[024]/.test(m)) return ''; // SART, MOB, EPIRB: no MID
  if (m.startsWith('111')) mid = m.slice(3, 6);
  else if (m.startsWith('00') || m.startsWith('99') || m.startsWith('98')) mid = m.slice(2, 5);
  else if (m.startsWith('0')) mid = m.slice(1, 4);
  else if (m.startsWith('8')) mid = m.slice(1, 4);
  else mid = m.slice(0, 3);
  return midTable().get(Number(mid)) ?? '';
}
