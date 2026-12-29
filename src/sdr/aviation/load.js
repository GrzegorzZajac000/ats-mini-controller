// App code (not a port).
//
// The browser side of the aviation data: same-origin fetches of
// /data/aviation/v1/*.json, memoised for the session (a failed fetch is
// forgotten, so the next call tries again). The files are never imported
// into a JS chunk. Requests name a 20° × 30° tile and
// nothing finer; the position itself never leaves the page.

import { useCallback, useEffect, useRef, useState } from 'react';
import { airportByCode, findByCode, loadIndex, loadTile, tilesNear } from './query.js';

/** @typedef {'network' | 'format'} AviationError */

class AviationFetchError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export async function fetchAviationJson(url) {
  let response;
  try {
    response = await fetch(url, { credentials: 'same-origin' });
  } catch (error) {
    throw new AviationFetchError('network', error?.message ?? 'fetch failed');
  }
  if (!response.ok) throw new AviationFetchError('network', `HTTP ${response.status}`);
  try {
    return await response.json();
  } catch (error) {
    throw new AviationFetchError('format', error?.message ?? 'not JSON');
  }
}

let indexPromise = null;
const tilePromises = new Map();

const remember = (promise, forget) => promise.catch(error => {
  forget();
  throw error;
});

/** The index, fetched once per session. */
export function getAviationIndex() {
  if (!indexPromise) {
    indexPromise = remember(loadIndex(fetchAviationJson), () => { indexPromise = null; });
  }
  return indexPromise;
}

/** One decoded tile, fetched once per session. */
export function getAviationTile(id) {
  if (!tilePromises.has(id)) {
    tilePromises.set(id, remember(loadTile(fetchAviationJson, id), () => tilePromises.delete(id)));
  }
  return tilePromises.get(id);
}

/** Tests only: forget every cached fetch. */
export function resetAviationCache() {
  indexPromise = null;
  tilePromises.clear();
}

const errorCode = error => (error?.code === 'network' ? 'network' : 'format');

/**
 * `{ index, tiles, status, error, loadNear(point, radiusKm), loadCode(code) }`.
 * status: 'idle' | 'loading' | 'ready' | 'error'; error: 'network' | 'format' | null.
 * `tiles` are the decoded tiles of the last successful load. The index is
 * fetched when the hook mounts; tiles only through loadNear / loadCode.
 * loadNear resolves the tiles (or null on error); loadCode the airport
 * (or null when the code is unknown or a fetch failed). The latest call wins.
 */
export function useAviationTiles() {
  const [state, setState] = useState({ index: null, tiles: [], status: 'loading', error: null });
  const seq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const mine = ++seq.current;
    getAviationIndex().then(
      index => {
        if (mounted.current && seq.current === mine) setState(s => ({ ...s, index, status: 'ready', error: null }));
      },
      error => {
        if (mounted.current && seq.current === mine) setState(s => ({ ...s, status: 'error', error: errorCode(error) }));
      },
    );
    return () => { mounted.current = false; };
  }, []);

  const run = useCallback(async work => {
    const mine = ++seq.current;
    setState(s => ({ ...s, status: 'loading', error: null }));
    try {
      const index = await getAviationIndex();
      const { tiles, result } = await work(index);
      if (mounted.current && seq.current === mine) setState({ index, tiles, status: 'ready', error: null });
      return result;
    } catch (error) {
      if (mounted.current && seq.current === mine) setState(s => ({ ...s, status: 'error', error: errorCode(error) }));
      return null;
    }
  }, []);

  const loadNear = useCallback((point, radiusKm = 250) => run(async index => {
    const tiles = await Promise.all(tilesNear(index, point, radiusKm).map(getAviationTile));
    return { tiles, result: tiles };
  }), [run]);

  const loadCode = useCallback(code => run(async index => {
    const id = findByCode(index, code);
    if (!id) return { tiles: [], result: null };
    const tile = await getAviationTile(id);
    return { tiles: [tile], result: airportByCode([tile], code) };
  }), [run]);

  return { ...state, loadNear, loadCode };
}
