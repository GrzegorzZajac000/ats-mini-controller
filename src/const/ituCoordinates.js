/**
 * EiBi ITU country-code → approximate country centroid, used to sort the EiBi
 * station list by distance from the user's location.
 *
 * Keys are EiBi's own ITU-style country codes (the `itu` column produced by
 * parseEibiLine), NOT ISO 3166. Names follow eibispace.de/dx/README.TXT
 * ("II) Country codes"). A few EiBi codes are deliberately absent because they
 * denote no single geographic location and must sort to the bottom of a
 * distance sort:
 *   CLA = Clandestine stations · XUU = Unidentified · UN = United Nations
 *
 * Coordinates are representative country centroids (population/geographic),
 * accurate enough for "nearest transmitter country first" — the EiBi data does
 * not carry per-transmitter coordinates, so country granularity is the finest
 * available. Territories that sit far from their parent state (Alaska, Hawaii,
 * Canary Islands, Azores, Guam, Puerto Rico, Bermuda…) get their own location.
 *
 * The set of codes below is the exact set present in eibi.txt (A26), verified
 * by census; revisit if a future schedule introduces new codes.
 */
export const ITU_COORDINATES = {
  CHN: { name: 'China', lat: 35.0, lon: 105.0 },
  TWN: { name: 'Taiwan', lat: 23.7, lon: 121.0 },
  USA: { name: 'United States', lat: 39.8, lon: -98.6 },
  G: { name: 'United Kingdom', lat: 54.0, lon: -2.5 },
  RUS: { name: 'Russia', lat: 56.0, lon: 45.0 },
  CAN: { name: 'Canada', lat: 56.0, lon: -106.0 },
  VTN: { name: 'Vietnam', lat: 16.0, lon: 107.0 },
  KRE: { name: 'North Korea', lat: 40.0, lon: 127.0 },
  AUS: { name: 'Australia', lat: -25.0, lon: 133.0 },
  J: { name: 'Japan', lat: 36.0, lon: 138.0 },
  ROU: { name: 'Romania', lat: 45.9, lon: 25.0 },
  NOR: { name: 'Norway', lat: 61.0, lon: 9.0 },
  E: { name: 'Spain', lat: 40.0, lon: -3.7 },
  F: { name: 'France', lat: 46.6, lon: 2.2 },
  IRN: { name: 'Iran', lat: 32.0, lon: 53.0 },
  IND: { name: 'India', lat: 22.0, lon: 79.0 },
  TUR: { name: 'Turkey', lat: 39.0, lon: 35.0 },
  KOR: { name: 'South Korea', lat: 36.5, lon: 127.8 },
  IRL: { name: 'Ireland', lat: 53.2, lon: -8.0 },
  SWZ: { name: 'Eswatini (Swaziland)', lat: -26.5, lon: 31.5 },
  NZL: { name: 'New Zealand', lat: -41.0, lon: 174.0 },
  CVA: { name: 'Vatican City', lat: 41.9, lon: 12.45 },
  PHL: { name: 'Philippines', lat: 13.0, lon: 122.0 },
  ALG: { name: 'Algeria', lat: 28.0, lon: 3.0 },
  CUB: { name: 'Cuba', lat: 21.5, lon: -79.5 },
  ISL: { name: 'Iceland', lat: 64.9, lon: -19.0 },
  THA: { name: 'Thailand', lat: 15.0, lon: 101.0 },
  D: { name: 'Germany', lat: 51.0, lon: 10.0 },
  ALS: { name: 'Alaska', lat: 64.0, lon: -152.0 },
  B: { name: 'Brazil', lat: -10.0, lon: -52.0 },
  GRC: { name: 'Greece', lat: 39.0, lon: 22.0 },
  HNG: { name: 'Hungary', lat: 47.0, lon: 19.5 },
  POL: { name: 'Poland', lat: 52.0, lon: 19.0 },
  HOL: { name: 'Netherlands', lat: 52.3, lon: 5.6 },
  I: { name: 'Italy', lat: 42.8, lon: 12.8 },
  HWA: { name: 'Hawaii', lat: 20.8, lon: -156.3 },
  S: { name: 'Sweden', lat: 62.0, lon: 15.0 },
  DNK: { name: 'Denmark', lat: 56.0, lon: 9.5 },
  EQA: { name: 'Ecuador', lat: -1.5, lon: -78.5 },
  CHL: { name: 'Chile', lat: -33.5, lon: -70.7 },
  CZE: { name: 'Czech Republic', lat: 49.8, lon: 15.5 },
  CNR: { name: 'Canary Islands', lat: 28.3, lon: -16.5 },
  GUM: { name: 'Guam', lat: 13.45, lon: 144.78 },
  INS: { name: 'Indonesia', lat: -2.0, lon: 118.0 },
  SVK: { name: 'Slovakia', lat: 48.7, lon: 19.5 },
  MYA: { name: 'Myanmar', lat: 21.0, lon: 96.0 },
  MDG: { name: 'Madagascar', lat: -19.0, lon: 47.0 },
  HKG: { name: 'Hong Kong', lat: 22.3, lon: 114.2 },
  PRU: { name: 'Peru', lat: -10.0, lon: -76.0 },
  FIN: { name: 'Finland', lat: 64.0, lon: 26.0 },
  AZR: { name: 'Azores', lat: 38.0, lon: -28.0 },
  PTR: { name: 'Puerto Rico', lat: 18.2, lon: -66.4 },
  KGZ: { name: 'Kyrgyzstan', lat: 41.5, lon: 75.0 },
  BOL: { name: 'Bolivia', lat: -17.0, lon: -65.0 },
  MNG: { name: 'Mongolia', lat: 46.8, lon: 103.0 },
  AFS: { name: 'South Africa', lat: -29.0, lon: 24.0 },
  TUN: { name: 'Tunisia', lat: 34.0, lon: 9.5 },
  MLA: { name: 'Malaysia', lat: 3.5, lon: 102.0 },
  ETH: { name: 'Ethiopia', lat: 9.0, lon: 39.5 },
  EGY: { name: 'Egypt', lat: 27.0, lon: 30.0 },
  BEL: { name: 'Belgium', lat: 50.6, lon: 4.7 },
  ARG: { name: 'Argentina', lat: -35.0, lon: -64.0 },
  BHR: { name: 'Bahrain', lat: 26.0, lon: 50.5 },
  ISR: { name: 'Israel', lat: 31.5, lon: 34.9 },
  UKR: { name: 'Ukraine', lat: 49.0, lon: 32.0 },
  PNR: { name: 'Panama', lat: 8.5, lon: -80.0 },
  BER: { name: 'Bermuda', lat: 32.3, lon: -64.75 },
  TRD: { name: 'Trinidad and Tobago', lat: 10.5, lon: -61.3 },
  MLI: { name: 'Mali', lat: 17.0, lon: -4.0 },
  CLM: { name: 'Colombia', lat: 4.0, lon: -73.0 },
  BLR: { name: 'Belarus', lat: 53.7, lon: 27.9 },
  VUT: { name: 'Vanuatu', lat: -16.0, lon: 167.5 },
  UZB: { name: 'Uzbekistan', lat: 41.5, lon: 64.5 },
  SLM: { name: 'Solomon Islands', lat: -9.6, lon: 160.2 },
  TCD: { name: 'Chad', lat: 15.0, lon: 19.0 },
  SEN: { name: 'Senegal', lat: 14.5, lon: -14.5 },
  OCE: { name: 'French Polynesia', lat: -17.7, lon: -149.4 },
  MEX: { name: 'Mexico', lat: 23.5, lon: -102.5 },
  FJI: { name: 'Fiji', lat: -17.8, lon: 178.0 },
  CLN: { name: 'Sri Lanka', lat: 7.5, lon: 80.7 },
  BUL: { name: 'Bulgaria', lat: 42.7, lon: 25.3 },
  SNG: { name: 'Singapore', lat: 1.35, lon: 103.8 },
  MRT: { name: 'Martinique', lat: 14.65, lon: -61.0 },
  LBR: { name: 'Liberia', lat: 6.4, lon: -9.4 },
  COG: { name: 'Republic of Congo', lat: -1.0, lon: 15.5 },
  SUI: { name: 'Switzerland', lat: 46.8, lon: 8.2 },
  SOM: { name: 'Somalia', lat: 5.0, lon: 46.0 },
  PAK: { name: 'Pakistan', lat: 30.0, lon: 70.0 },
  NCG: { name: 'Nicaragua', lat: 12.9, lon: -85.0 },
  KWT: { name: 'Kuwait', lat: 29.3, lon: 47.9 },
  KEN: { name: 'Kenya', lat: 0.5, lon: 37.9 },
  CYM: { name: 'Cayman Islands', lat: 19.3, lon: -81.2 },
  CTI: { name: 'Ivory Coast', lat: 7.5, lon: -5.5 },
};

/**
 * Returns the { name, lat, lon } centroid for an EiBi ITU country code, or null
 * for blank/unknown/non-geographic codes (CLA, XUU, UN, or anything unmapped).
 */
export function ituToCoords(code) {
  if (!code) return null;
  return ITU_COORDINATES[code] || null;
}
