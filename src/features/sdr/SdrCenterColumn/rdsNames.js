// App code (not a port).
//
// Names for what the RDS decoder (src/sdr/rds/) reports as codes. The
// engine names nothing: a programme type is a number whose meaning depends
// on the region (the RDS table of IEC 62106 Annex F in Europe, the RBDS
// table of NRSC-4-B Table F.2 in the Americas; PTY 10 is "Pop Music" in one
// and "Country" in the other), and the country of an Extended Country Code
// is an ISO 3166 code for Intl to name in the page's language. Shared by the
// Output bar's RDS tab and the VFO bar's RDS line.

const PTY_MAX = 31;

/**
 * The programme type's name, or null when the station sent none yet.
 * @param {(key: string) => string} t the `SdrOutput` translator
 * @param {{ ptyCode?: number|null, region?: 'europe'|'americas' }|null} snapshot an RdsSnapshot
 */
export function ptyLabel(t, snapshot) {
  const code = snapshot?.ptyCode;
  if (!Number.isInteger(code) || code < 0 || code > PTY_MAX) return null;
  const table = snapshot.region === 'americas' ? 'rbds' : 'rds';
  return t(`rds.ptyNames.${table}.${code}`);
}

/**
 * The country an ECC and PI place the station in, in `locale`, or null
 * (no code, or one Intl cannot name).
 * @param {string} locale
 * @param {string|null|undefined} iso ISO 3166-1 alpha-2 ('PL')
 */
export function eccCountry(locale, iso) {
  if (typeof iso !== 'string' || iso === '') return null;
  try {
    return new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' }).of(iso) ?? null;
  } catch {
    // A malformed code (RangeError) or an engine without DisplayNames.
    return null;
  }
}
