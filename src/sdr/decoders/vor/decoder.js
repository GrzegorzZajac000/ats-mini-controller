// App code (not a port).
// ICAO Annex 10 Vol I §3.3 / §3.1.3: the `vor`
// decoder, in a Worker. The IQ goes
// through the demodulator (demod.js); its audio goes to the Morse ident reader
// (morse/ident.js); an ident plus the stored locator go to the navaid lookup
// (lookup.js). NOT FOR NAVIGATION: the radial is a measured, magnetic,
// station-aligned bearing that the app does not compare with anything.
import { createMorseIdent } from '../morse/ident.js';
import { createVorDemod } from './demod.js';
import { createNavaidLookup } from './lookup.js';

const col = (key, kind, extra) => Object.freeze({ key, labelKey: `SdrDecoderVor.columns.${key}`, kind, ...extra });
/** The table's frozen row shape: `kind` is a valuesKey (vor | localizer). */
export const COLUMNS = Object.freeze([
  col('ident', 'text'),
  col('kind', 'text', { valuesKey: 'SdrDecoderVor.kinds' }),
  col('radialDeg', 'deg'),
  col('quality', 'int'),
  col('name', 'text'),
  col('bearingTrueDeg', 'deg'),
  col('km', 'km'),
]);

/** An ident and what was learned about the station stay on the row this long after the signal went (stream time). */
const HOLD_MS = 5_000;
const EMPTY = Object.freeze({
  table: Object.freeze({ columns: COLUMNS, rows: Object.freeze([]) }),
  map: Object.freeze({ points: Object.freeze([]), tracks: Object.freeze([]) }),
  receiver: null,
});

export function createDecoder({ rateHz, settings = {}, fetchJson } = {}) {
  let freqHz = Number.isFinite(settings.freqHz) ? settings.freqHz : null;
  let grid = settings.receiverGrid ?? null;
  const lookup = createNavaidLookup({ fetchJson, grid });
  let clockMs = 0;
  let ident = null; // { text, atMs }
  let station = null; // lookup result for (freqHz, ident.text)
  let stationFor = '';
  let idents = 0;
  let lastKind = 'none';
  let lastSeenMs = -Infinity;
  let last = null; // { radial, kind, quality, key } the view was built from
  let view = EMPTY;
  let viewKey = '';
  let version = 0;

  const reader = createMorseIdent({
    rateHz: Math.round(rateHz / Math.max(1, Math.round(rateHz / 8000))),
    pitchHz: 1020,
    onIdent: (text, info) => {
      idents++;
      ident = { text, atMs: info.atMs };
      version++;
      askStation();
    },
  });
  const demod = createVorDemod({ rateHz, onAudio: (audio, atMs) => reader.push(audio, atMs) });

  function askStation() {
    const key = `${freqHz}|${ident?.text ?? ''}|${grid ?? ''}`;
    if (!ident || !grid || freqHz === null || key === stationFor) return;
    stationFor = key;
    lookup.match(freqHz, ident.text).then(found => {
      if (stationFor !== key) return;
      station = found;
      version++;
    });
  }

  function forgetStation() {
    ident = null;
    station = null;
    stationFor = '';
    reader.reset();
  }

  return {
    process(block, blockRate, atMs) {
      if (Number.isFinite(atMs)) clockMs = atMs;
      demod.process(block.I, block.Q, clockMs);
      clockMs += (block.I.length * 1000) / (blockRate || rateHz);
      const s = demod.state();
      if (s.kind !== 'none') {
        if (lastKind === 'none' && clockMs - lastSeenMs > HOLD_MS) forgetStation();
        lastSeenMs = clockMs;
      }
      lastKind = s.kind;
    },
    snapshot() {
      const s = demod.state();
      const live = s.kind !== 'none' || clockMs - lastSeenMs <= HOLD_MS;
      const kind = s.kind !== 'none' ? s.kind : (last?.kind ?? 'none');
      if (!live || kind === 'none') {
        if (viewKey !== 'empty') {
          viewKey = 'empty';
          view = grid ? Object.freeze({ ...EMPTY, receiver: Object.freeze({ grid }) }) : EMPTY;
        }
        return view;
      }
      const radial = s.kind === 'vor' ? Math.round(s.radialDeg) % 360 : null;
      const quality = s.kind !== 'none' ? s.qualityPct : (last?.quality ?? 0);
      const key = `${kind}|${radial}|${quality}|${ident?.text ?? ''}|${station?.ident ?? ''}|${grid ?? ''}|${version}`;
      if (key !== viewKey) {
        viewKey = key;
        last = { kind, quality };
        const cells = Object.freeze({
          ident: ident?.text ?? null,
          kind,
          radialDeg: radial,
          quality,
          name: station?.name ?? null,
          bearingTrueDeg: station ? Math.round(station.bearingFromStationDeg) : null,
          km: station ? Math.round(station.km * 10) / 10 : null,
        });
        view = Object.freeze({
          table: Object.freeze({ columns: COLUMNS, rows: Object.freeze([Object.freeze({ key: 'station', cells })]) }),
          map: Object.freeze({
            points: Object.freeze(station ? [Object.freeze({ key: 'station', lat: station.lat, lon: station.lon, label: station.ident, atMs: clockMs })] : []),
            tracks: Object.freeze([]),
          }),
          receiver: grid ? Object.freeze({ grid }) : null,
        });
      }
      return view;
    },
    stats() {
      return { messages: idents, idents };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined && next.freqHz !== freqHz) {
        freqHz = Number.isFinite(next.freqHz) ? next.freqHz : null;
        forgetStation();
        version++;
      }
      if ('receiverGrid' in next && (next.receiverGrid ?? null) !== grid) {
        grid = next.receiverGrid ?? null;
        lookup.setGrid(grid);
        station = null;
        stationFor = '';
        version++;
        askStation();
      }
    },
    reset() {
      demod.reset();
      forgetStation();
      lastKind = 'none';
      lastSeenMs = -Infinity;
      last = null;
      viewKey = '';
      view = EMPTY;
      version++;
    },
    dispose() {
      forgetStation();
    },
  };
}
