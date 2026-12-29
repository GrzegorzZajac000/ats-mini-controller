'use client';

// App code (not a port).

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { freqToX } from '@/sdr/spectrumView';
import { useAviationLabels } from '../stations/aviationLabels';
import { useSdrFormat } from '../useSdrFormat';
import S from './AirportLabels.module.scss';

// A label shows only with this much room to spare before the next shown one
// and the canvas's end, as the band plan's: a cut "EPWA T…" says
// nothing. The name stays in the tick's tip and in the band plan list.
export const AIRPORT_LABEL_PAD_PX = 8;

/**
 * Which labels fit, from their x on the canvas and their measured
 * text widths: left to right, each starts at its frequency and shows when it
 * clears the last shown one by `pad` and ends inside the track; the others
 * keep their tick only. Pure, for the tests.
 *
 * @param {{ x: number, w: number }[]} items in frequency order
 * @param {number} trackPx
 * @returns {boolean[]} shown per item
 */
export function fitAirportLabels(items, trackPx, pad = AIRPORT_LABEL_PAD_PX) {
  let end = -Infinity;
  return items.map(({ x, w }) => {
    const fits = x >= end && x + w + pad <= trackPx;
    if (fits) end = x + w + pad;
    return fits;
  });
}

/**
 * The airport frequencies the Stations tab's Aviation body lists, as a strip
 * under the band plan:
 * a tick at each carrier in view and its name ("EPWA TWR") where it fits.
 * Decoration (`aria-hidden`): the band plan list's "Airport frequencies in
 * view" is its text twin, and tunes.
 *
 * Its own component and `memo`: it reads the labels store
 * ('sdrAviationLabels', aviationLabels.js) itself, so a labels change
 * renders this strip and not the spectrum screen, and the screen's other
 * renders (settings, levels, a VFO) reach it only when the view or the
 * width changed. Nothing at all while the store is empty. Text widths are
 * measured once per text and kept, so a pan costs one rect read.
 */
function AirportLabels({ loHz, hiHz, widthPx }) {
  const labels = useAviationLabels();
  const fmt = useSdrFormat();
  const trackRef = useRef(null);
  const widths = useRef(new Map());
  // The widths were taken in whatever font was there; once the web fonts are
  // in they are taken again (a fallback font's widths would stay): the
  // render the state change brings re-runs the fit below.
  const [, setFontsEpoch] = useState(0);
  useEffect(() => {
    let live = true;
    document.fonts?.ready?.then(() => {
      if (!live) return;
      widths.current.clear();
      setFontsEpoch(n => n + 1);
    });
    return () => { live = false; };
  }, []);
  const inView = labels.filter(l => l.freqHz >= loHz && l.freqHz <= hiHz);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const nodes = [...track.querySelectorAll('[data-air-label]')];
    const trackPx = track.getBoundingClientRect().width || widthPx;
    const items = nodes.map(node => {
      const text = node.dataset.airText;
      let w = widths.current.get(text);
      if (w === undefined) {
        w = node.querySelector('[data-air-name]')?.getBoundingClientRect().width ?? 0;
        widths.current.set(text, w);
      }
      return { x: (Number(node.dataset.airX) / 100) * trackPx, w };
    });
    const shown = fitAirportLabels(items, trackPx);
    nodes.forEach((node, i) => node.toggleAttribute('data-tight', !shown[i]));
  });

  if (labels.length === 0) return null;
  return (
    <div className={S.strip} aria-hidden="true" data-testid="sdr-airport-labels">
      <span className={S.gutter} />
      <span ref={trackRef} className={S.track}>
        {inView.map(label => {
          const x = freqToX(label.freqHz, loHz, hiHz, 100);
          return (
            <span
              key={`${label.freqHz}-${label.text}`}
              className={S.label}
              style={{ left: `${x}%` }}
              title={`${label.text} · ${fmt.freqMhzExact(label.freqHz)} MHz`}
              data-air-label=""
              data-air-text={label.text}
              data-air-x={x}
            >
              <span className={S.name} data-air-name="">{label.text}</span>
            </span>
          );
        })}
      </span>
      <span className={S.rail} />
    </div>
  );
}

export default memo(AirportLabels);
