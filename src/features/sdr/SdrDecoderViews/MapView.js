'use client';

// App code (not a port).

import { Component, Suspense, lazy, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import { useSurfaceShown } from '../surfaceShown';
import { useSdrFormat } from '../useSdrFormat';
import DecoderTable from './DecoderTable';
import { distanceKm, locatorCentre, normalizeLocator } from './locator';
import { loadMapData } from './map/mapData';
import S from './MapView.module.scss';

const RINGS_KM = Object.freeze([50, 100, 200]);

// The renderer is its own lazy chunk: the ONE import() of
// it. A failed load (a chunk gone after a deploy) is not kept: "Try again"
// makes a new lazy component (React.lazy keeps a rejected load for good).
const makeLazyCanvas = () => lazy(() => import('./map/MapCanvas'));
let LazyMapCanvas = makeLazyCanvas();

// Also the card's boundary round its lazy now-playing panel.
export class CanvasBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
  }
}

/** The positions as a table: the map's twin (WCAG 1.1.1, 1.3.1). */
function twinOf(points, receiverPos) {
  // A locator is all such a point knows: its centre's degrees would be false precision.
  const byGrid = points.some(p => p.grid);
  const columns = [
    { key: 'label', labelKey: 'label', kind: 'text' },
    ...(byGrid
      ? [{ key: 'grid', labelKey: 'grid', kind: 'text' }]
      : [{ key: 'lat', labelKey: 'lat', kind: 'deg' }, { key: 'lon', labelKey: 'lon', kind: 'deg' }]),
    ...(receiverPos ? [{ key: 'distance', labelKey: 'distance', kind: 'km' }] : []),
    { key: 'time', labelKey: 'time', kind: 'time' },
  ];
  const rows = points.map(p => ({
    key: p.key,
    cells: {
      label: p.label,
      ...(byGrid ? { grid: p.grid } : { lat: Math.round(p.lat * 1e4) / 1e4, lon: Math.round(p.lon * 1e4) / 1e4 }),
      ...(receiverPos ? { distance: Math.round(distanceKm(receiverPos, p) * 10) / 10 } : {}),
      time: p.atMs,
    },
  }));
  return { columns, rows };
}

const Summary = memo(function Summary({ points, receiverPos }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrDecoderViews');
  const count = points.length;
  if (!receiverPos || count === 0) return <p className={S.summary}>{t('map.summary', { count })}</p>;
  const nearest = Math.min(...points.map(p => distanceKm(receiverPos, p)));
  return <p className={S.summary}>{t('map.summaryNearest', { count, km: fmt.number(nearest, 0, 1) })}</p>;
});

// Also the pass view's locator control: `prompt` replaces the map's line.
export function LocatorForm({ receiver, onSetReceiver, prompt }) {
  const t = useTranslations('SdrDecoderViews');
  const [editing, setEditing] = useState(!receiver);
  const [text, setText] = useState(receiver ?? '');
  const [invalid, setInvalid] = useState(false);
  const changeRef = useRef(null);
  const inputRef = useRef(null);
  const focusNext = useRef(null);
  // A locator that arrives (typed here or from "Use my location") ends editing.
  const [seen, setSeen] = useState(receiver);
  if (seen !== receiver) {
    setSeen(receiver);
    if (receiver) {
      setEditing(false);
      setText(receiver);
    } else setEditing(true);
  }
  const open = editing || !receiver;

  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    (target === 'input' ? inputRef.current : changeRef.current ?? inputRef.current)?.focus();
  });

  if (!onSetReceiver) return null;

  const submit = event => {
    event.preventDefault();
    const grid = normalizeLocator(text);
    if (!grid) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    focusNext.current = 'change';
    onSetReceiver(grid);
  };

  if (!open) {
    return (
      <div className={S.locatorLine}>
        <span>{t('map.locatorCurrent', { grid: receiver })}</span>
        <Button
          ref={changeRef}
          size="sm"
          variant="ghost"
          onClick={() => {
            focusNext.current = 'input';
            setEditing(true);
          }}
        >
          {t('map.locatorChange')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            // The form takes this line's place: focus goes to its field.
            focusNext.current = 'input';
            onSetReceiver(null);
          }}
        >
          {t('map.locatorClear')}
        </Button>
      </div>
    );
  }

  return (
    <form className={S.locator} onSubmit={submit} noValidate>
      {!receiver ? <p className={S.setLocator}>{prompt ?? t('map.setLocator')}</p> : null}
      <div className={S.locatorRow}>
        <Field label={t('map.locatorLabel')} hint={t('map.locatorHint')} error={invalid ? t('map.locatorInvalid') : null} className={S.locatorField}>
          {p => (
            <Input
              {...p}
              ref={inputRef}
              value={text}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={6}
              onChange={event => {
                setText(event.target.value);
                if (invalid) setInvalid(false);
              }}
            />
          )}
        </Field>
        <Button type="submit" size="sm" variant="secondary" className={S.locatorSave}>{t('map.locatorSave')}</Button>
      </div>
    </form>
  );
}

function MapArea({ points, tracks, receiverPos, ringsKm, fitPoints, onSetReceiver, label }) {
  const t = useTranslations('SdrDecoderViews');
  const [data, setData] = useState(null);
  const [dataFailed, setDataFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const areaRef = useRef(null);

  useEffect(() => {
    let live = true;
    loadMapData().then(
      loaded => {
        if (live) setData(loaded);
      },
      () => {
        if (live) setDataFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  const retry = reset => () => {
    LazyMapCanvas = makeLazyCanvas();
    setDataFailed(false);
    setAttempt(n => n + 1);
    reset?.();
    // The button goes away under focus: the map area keeps it.
    areaRef.current?.focus();
  };

  const failed = reset => (
    <div className={S.failed}>
      <p>{t('map.loadFailed')}</p>
      <Button size="sm" variant="secondary" onClick={retry(reset)}>{t('map.retry')}</Button>
    </div>
  );

  return (
    <div ref={areaRef} className={S.area} tabIndex={-1}>
      <CanvasBoundary fallback={failed}>
        <Suspense fallback={<p className={S.loading}>{t('map.loading')}</p>}>
          <LazyMapCanvas
            key={attempt}
            data={data}
            points={points}
            tracks={tracks}
            receiver={receiverPos}
            rangeRingsKm={ringsKm}
            fitPoints={fitPoints}
            label={label}
            onSetReceiver={onSetReceiver}
          />
        </Suspense>
      </CanvasBoundary>
      {dataFailed ? failed(null) : null}
    </div>
  );
}

/**
 * Decoded positions: a summary line, the receiver's
 * locator (a "set your locator" form without one), the lazy map, and ALWAYS
 * the table twin (the map is never the only way to read it). The map's
 * renderer and data load the first time the view is shown, never before.
 *
 * Props: `map` (DecoderView.map: { points, tracks, ringsKm?, fit? }; `fit:
 * 'points'` frames the stations, not the rings, and keeps them in view),
 * `table?` (a table
 * that already lists the positions; else the twin is built from the
 * points), `receiver` (the stored locator, string | null),
 * `onSetReceiver?(grid)` (a normalised 4- or 6-character locator, or null
 * to remove it),
 * `labelledBy` (the id of the visible name).
 */
export default function MapView({ map, table, receiver, onSetReceiver, labelledBy }) {
  const t = useTranslations('SdrDecoderViews');
  const shown = useSurfaceShown();
  const uid = useId();
  const twinId = `${uid}-twin`;
  // Loaded only once the view has been shown; kept mounted after that.
  const [wanted, setWanted] = useState(shown);
  if (shown && !wanted) setWanted(true);
  const [kept, setKept] = useState(map);
  if (shown && kept !== map) setKept(map);
  const showing = (shown ? map : kept) ?? {};
  const points = useMemo(() => showing.points ?? [], [showing.points]);
  const tracks = useMemo(() => showing.tracks ?? [], [showing.tracks]);
  const receiverPos = useMemo(() => locatorCentre(receiver), [receiver]);
  const ringsJoined = (showing.ringsKm ?? RINGS_KM).join();
  const ringsKm = useMemo(() => ringsJoined.split(',').map(Number), [ringsJoined]);
  const twin = useMemo(() => (table?.columns?.length ? table : twinOf(points, receiverPos)), [table, points, receiverPos]);
  const label = t('map.label');

  return (
    <section className={S.root} aria-labelledby={labelledBy}>
      <Summary points={points} receiverPos={receiverPos} />
      <LocatorForm receiver={receiver ?? null} onSetReceiver={onSetReceiver} />
      {wanted
        ? <MapArea points={points} tracks={tracks} receiverPos={receiverPos} ringsKm={ringsKm} fitPoints={showing.fit === 'points'} onSetReceiver={onSetReceiver} label={label} />
        : <p className={S.loading}>{t('map.loading')}</p>}
      <h4 id={twinId} className={S.twinTitle}>{t('map.tableCaption')}</h4>
      <DecoderTable columns={twin.columns} rows={twin.rows} labelledBy={twinId} />
    </section>
  );
}
