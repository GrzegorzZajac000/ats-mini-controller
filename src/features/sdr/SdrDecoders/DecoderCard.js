'use client';

// App code (not a port).

import { Square } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Suspense, lazy, memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { exportOutput } from '@/sdr/decoders/exports';
import Button from '@/ui/Button/Button';
import DecoderTable from '../SdrDecoderViews/DecoderTable';
import { tableViewOf } from '../SdrDecoderViews/decoderTables';
import ExportMenu from '../SdrDecoderViews/ExportMenu';
import ImageView from '../SdrDecoderViews/ImageView';
import LogSpotButton from '../SdrDecoderViews/LogSpotButton';
import MapView, { CanvasBoundary, LocatorForm } from '../SdrDecoderViews/MapView';
import MessageList from '../SdrDecoderViews/MessageList';
import PulseView from '../SdrDecoderViews/PulseView';
import { showOnce } from '../failureToast';
import { useSdrFormat } from '../useSdrFormat';
import { isRootLabel, labelOf } from '../SdrDecoderViews/viewFormat';
import { useDecoderOutput } from './useDecoders';
import S from './DecodersTab.module.scss';

function download(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * The run's status in words. A run held for its rate says what it
 * needs ("Needs 2 MS/s or more", not "Not in this VFO's mode"), and a capture
 * run outside says where to centre ("Centre the capture on 1090.000 MHz", the page's MHz form).
 */
export function statusText(t, fmt, run, info) {
  const needs = info?.needs ?? {};
  // A captureIq entry takes one exact rate (DAB+: 2.048 MS/s) and runs only in a Worker.
  if (run.status === 'unsupported' && run.reason === 'rate' && info?.tap === 'captureIq' && needs.rateHz > 0) {
    return t('reasons.rateExact', { rate: fmt.rateExact(needs.rateHz) });
  }
  if (run.status === 'unsupported' && run.reason === 'worker') return t('reasons.worker');
  if (run.status === 'unsupported' && run.reason === 'rate') {
    const hz = Math.max(needs.minCaptureRateHz ?? 0, info?.tap === 'iq' ? Math.max(needs.rateHz ?? 0, needs.bwHz ?? 0) : 0);
    if (hz > 0) return t('reasons.rate', { rate: fmt.rate(hz) });
  }
  if (run.status === 'outside' && info?.tap === 'capture' && Number.isFinite(needs.fixedHz)) {
    return t('reasons.centreOn', { freq: fmt.freqMhzExact(needs.fixedHz) });
  }
  // Fed, but some channels are outside the capture.
  if (run.reason === 'partlyOutside' && (run.status === 'listening' || run.status === 'decoding')) {
    return t('status.partlyOutside', { status: t(`status.${run.status}`) });
  }
  return t(`status.${run.status}`);
}

// The lazy views, one table of import()s (each view its own
// chunk, loaded only by a card showing it) and one wrapper. A failed load
// (a chunk gone after a deploy) is not kept: "Try again" makes a new lazy
// component (React.lazy keeps a rejected load for good).
const LAZY_VIEWS = {
  audio: () => import('../SdrDecoderViews/AudioView'),
  lrpt: () => import('../SdrDecoderViews/LrptView'),
  passes: () => import('../SdrDecoderViews/PassView'),
  // Parts of the card, same table and failure path. They get the
  // card's stylesheet module (`S`) as a prop, never import it.
  channels: () => import('./ChannelList'),
  settings: () => import('./DecoderSettings'),
};
const LAZY = {};
for (const key of Object.keys(LAZY_VIEWS)) LAZY[key] = lazy(LAZY_VIEWS[key]);

function LoadedView({ view, ...props }) {
  const t = useTranslations('SdrDecoderViews');
  const [attempt, setAttempt] = useState(0);
  // "Try again" removes the pressed button; focus goes to this host
  // (tabIndex -1, kept mounted) instead of <body>.
  const host = useRef(null);
  const retried = useRef(false);
  useEffect(() => {
    if (!retried.current) return;
    retried.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) host.current?.focus();
  }, [attempt]);
  const Lazy = LAZY[view];
  const failed = reset => (
    <div className={S.waiting}>
      <p>{t('audio.loadFailed')}</p>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          LAZY[view] = lazy(LAZY_VIEWS[view]);
          retried.current = true;
          setAttempt(n => n + 1);
          reset();
        }}
      >
        {t('audio.retry')}
      </Button>
    </div>
  );
  return (
    <div ref={host} tabIndex={-1} className={S.lazyHost}>
      <CanvasBoundary fallback={failed}>
        <Suspense fallback={<p className={S.waiting}>{t('audio.loading')}</p>}>
          <Lazy key={attempt} {...props} />
        </Suspense>
      </CanvasBoundary>
    </div>
  );
}

const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/**
 * One run: its title, what it reads ("VFO B · 145.250 MHz"
 * or "1090.000 MHz"), its status in words, the rate, messages a second,
 * dropped blocks (a worker's ring), its CPU share and where it runs, the
 * view switcher (only the views the entry declares; pressed buttons), the view, the export
 * menu, and Stop. The figures
 * tick at most once a second and are never a live region; a status change is
 * announced once by the tab. The output arrives on the run's own channel
 * (useDecoderOutput, read only while the surface is shown), so a publish
 * re-renders this card and its view, nothing else.
 *
 * `run`: the run summary; `info`: its listDecoders() entry (views, exports);
 * `target`: the target in words; `receiverGrid` and `onSetReceiver` for the
 * map; `onStop(id)`; `onSettings(id, patch)` for the settings form (the
 * entry's `settings` rows from `info`, the run's values from
 * `run.settings`, else the defaults and this card's own last changes);
 * `showToast` (the toast queue's, stable) for the "nothing to export" toast.
 */
function DecoderCard({ run, info, name, target, receiverGrid, onSetReceiver, tleText, tleFetchedAt, onSetTle, onFetchTle, onStop, onSettings, onListen, onRemoveChannel, showToast }) {
  const t = useTranslations('SdrDecoders');
  const tRoot = useTranslations();
  // An entry's own card line (NAVTEX's HF-path note), `SdrDecoder<Id>.hfNote` when its namespace has one.
  const noteKey = `SdrDecoder${run.id.charAt(0).toUpperCase()}${run.id.slice(1)}.hfNote`;
  const note = tRoot.has(noteKey) ? tRoot(noteKey) : null;
  // Generic: the entry's namespace may carry `needLocator` (shown
  // while the receiver locator is empty). Plain paragraphs.
  const nsKey = `SdrDecoder${run.id.charAt(0).toUpperCase()}${run.id.slice(1)}`;
  const locatorNote = !receiverGrid && tRoot.has(`${nsKey}.needLocator`) ? tRoot(`${nsKey}.needLocator`) : null;
  const fmt = useSdrFormat();
  const uid = useId();
  const titleId = `${uid}-title`;
  const views = info?.views ?? ['list'];
  const [chosen, setView] = useState(views[0]);
  const view = views.includes(chosen) ? chosen : views[0];
  const output = useDecoderOutput(run.id);
  const data = output?.view ?? null;
  // PNG is the image view's own "Save PNG"; the menu offers the files.
  const formats = (info?.exports ?? []).filter(f => f !== 'png');
  const rows = info?.settings;
  // A hidden setting (DAB's service) is no form row; a card with none loads nothing.
  const hasSettings = Boolean(rows?.some(r => !r.hidden));
  const [mine, setMine] = useState(null);
  const runValues = run.settings;
  const values = useMemo(() => {
    if (!rows || rows.length === 0) return null;
    const out = {};
    for (const row of rows) out[row.key] = row.default;
    return Object.freeze({ ...out, ...(runValues ?? mine) });
  }, [rows, runValues, mine]);
  const runId = run.id;
  const changeSetting = useCallback((key, value) => {
    setMine(was => ({ ...was, [key]: value }));
    onSettings?.(runId, { [key]: value });
  }, [onSettings, runId]);

  const onExport = format => {
    const result = output ? exportOutput(output, format) : { ok: false, reason: 'empty' };
    if (result.ok) download(result.blob, result.fileName);
    // Nothing decoded yet: say so once, politely, instead of nothing (4.1.3).
    else if (result.reason === 'empty' && showToast) showOnce(showToast, `sdrDecoders:${run.id}:exportEmpty`, t('exportEmpty'), 'info');
  };
  // An LRPT composite names its file (ats-sdr-meteor-rgb-<stamp>.png).
  const onSaveImage = (blob, part) => download(blob, `ats-sdr-${run.id}${part ? `-${part}` : ''}-${stamp(Date.now())}.png`);

  // An amateur entry's table rows that made a spot (FT8's CQ
  // calls) get "Add to log"; the table itself stays generic.
  const spots = data?.spots;
  const amateur = info?.family === 'amateur';
  const rowAction = useCallback(row => {
    // A row without spotIndex (WSPR's) is matched to its spot by time,
    // frequency and call. An index is only good for the view that made it:
    // a table held by focus keeps its rows while the spot list drops its
    // oldest, so the spot under the index must still be this row's.
    const c = row.cells;
    const ownSpot = s => s.atMs === c?.time && String(c?.message ?? '').includes(s.call);
    const atIndex = Number.isInteger(row.spotIndex) ? spots?.[row.spotIndex] : null;
    const spot = Number.isInteger(row.spotIndex)
      ? (atIndex && ownSpot(atIndex) ? atIndex : spots?.find(ownSpot))
      : c && spots?.find(s => s.call === c.call && s.freqHz === c.freq && s.atMs === c.time);
    if (!spot) return null;
    const score = row.cells?.score;
    return <LogSpotButton spot={spot} score={Number.isFinite(score) ? score : null} receiverGrid={receiverGrid ?? ''} showToast={showToast} />;
  }, [spots, receiverGrid, showToast]);

  // A row's own action sets its hidden setting (DAB+: the
  // service) and turns Listen on; the row whose value is set and heard is pressed.
  const listening = run.listen === true;
  const listen = useCallback(on => { onListen?.(runId, on); }, [onListen, runId]);
  const plays = views.includes('audio');
  const actionPressed = useCallback(row => listening && values?.[row.action?.key] === row.action?.value, [listening, values]);
  const onRowAction = useCallback(row => {
    const a = row.action;
    if (!a) return;
    // The pressed button (aria-pressed) is a toggle: pressed again, Listen goes off.
    if (plays && actionPressed(row)) {
      listen(false);
      return;
    }
    changeSetting(a.key, a.value);
    if (plays) listen(true);
  }, [changeSetting, listen, plays, actionPressed]);
  const chosenService = values?.service;
  const tableRows = data?.table?.rows;
  const chosenRow = useMemo(() => {
    const id = data?.nowPlaying?.serviceId ?? chosenService;
    return tableRows?.find(r => r.serviceId === id) ?? null;
  }, [tableRows, data?.nowPlaying?.serviceId, chosenService]);

  let body = null;
  if (view === 'list' && data?.list) {
    body = <MessageList rows={data.list.rows} dropped={data.list.dropped} labelledBy={titleId} />;
  } else if (view === 'table' && data?.table) {
    // The TETRA snapshot keeps its pinned shape; tableViewOf
    // maps it to the view's columns and cell rows, others pass through.
    const tableView = tableViewOf(runId, data.table);
    body = (
      <DecoderTable
        columns={tableView.columns}
        rows={tableView.rows}
        labelledBy={titleId}
        rowAction={amateur && spots ? rowAction : undefined}
        onAction={onSettings ? onRowAction : undefined}
        actionPressed={actionPressed}
      />
    );
  } else if (view === 'audio' && data && 'nowPlaying' in data) {
    // The now-playing panel; Listen only for a service the table offers it on.
    body = (
      <LoadedView
        view="audio"
        nowPlaying={data.nowPlaying}
        row={chosenRow}
        ensemble={data.ensemble ?? null}
        listen={listening}
        canListen={Boolean(chosenRow?.action) && data.nowPlaying?.status !== 'encrypted' && data.nowPlaying?.status !== 'codec'}
        onListen={listen}
      />
    );
  } else if (view === 'image' && output?.planes) {
    // An image made of planes (Meteor-M LRPT) is the lazy LrptView.
    body = <LoadedView view="lrpt" Picture={ImageView} planes={output.planes} truncated={output.truncated} lrpt={data?.lrpt} name={name} onSave={onSaveImage} />;
  } else if (view === 'passes' && data?.table) {
    body = (
      <LoadedView
        view="passes"
        Table={DecoderTable}
        Locator={LocatorForm}
        table={data.table}
        receiver={data.receiver ?? null}
        tle={data.tle ?? null}
        receiverGrid={receiverGrid}
        onSetReceiver={onSetReceiver}
        tleText={tleText}
        tleFetchedAt={tleFetchedAt}
        onSetTle={onSetTle}
        onFetchTle={onFetchTle}
        showToast={showToast}
        nowMs={output.atMs}
        labelledBy={titleId}
      />
    );
  } else if (view === 'image' && data?.image) {
    body = <ImageView image={data.image} altText={name} onSave={onSaveImage} />;
  } else if (view === 'map' && data?.map) {
    // The twin is built from the map's own points: never the
    // entry's other table.
    body = <MapView map={data.map} receiver={receiverGrid} onSetReceiver={onSetReceiver} labelledBy={titleId} />;
  } else if (view === 'pulses' && data?.pulses) {
    // The last pulse train and its text twin.
    body = <PulseView pulses={data.pulses} labelledBy={titleId} />;
  }

  return (
    <article
      className={S.card}
      aria-labelledby={titleId}
      data-decoder-id={run.id}
      data-runs-in={run.runsIn}
      data-status={run.status}
    >
      <header className={S.cardHead}>
        <div className={S.cardTitle}>
          <h3 id={titleId} className={S.name}>{name}</h3>
          <p className={S.target}>{target}</p>
        </div>
        <span className={S.status} data-status={run.status}>{statusText(t, fmt, run, info)}</span>
        <Button
          variant="secondary"
          size="sm"
          icon={Square}
          aria-label={t('card.stopName', { name })}
          onClick={() => onStop(run.id)}
        >
          {t('card.stop')}
        </Button>
      </header>
      <dl className={S.stats}>
        <div><dt>{t('card.rate')}</dt><dd>{fmt.rate(run.rateHz)}</dd></div>
        <div><dt>{t('card.messages')}</dt><dd>{fmt.number(run.msgsPerSec, 0, 1)}</dd></div>
        <div><dt>{t('card.drops')}</dt><dd>{fmt.count(run.drops)}</dd></div>
        <div><dt>{t('card.cpu')}</dt><dd>{fmt.pct(run.cpuShare * 100)}</dd></div>
        <div><dt>{t('card.runsIn')}</dt><dd>{t(`card.where.${run.runsIn === 'worker' ? 'worker' : 'main'}`)}</dd></div>
      </dl>
      {info?.tap === 'capture' && run.rateHz > 0 && run.rateHz < (info.needs?.rateHz ?? 0) && (
        // Below its rate (2.4 MS/s for ADS-B) a capture entry may run
        // but misses frames; say which rate to choose. Changes only with the rate.
        <p className={S.target}>{t('card.bestRate', { rate: fmt.rate(info.needs.rateHz) })}</p>
      )}
      {note && <p className={S.target}>{note}</p>}
      {locatorNote && <p className={S.target}>{locatorNote}</p>}
      {listening && <p className={S.target}>{t('card.listenOn')}</p>}
      {run.passbandHz > 0 && <p className={S.target}>{t('card.passbandWidened', { width: fmt.compactHz(run.passbandHz) })}</p>}
      {info?.needs?.channels && run.channels?.length > 0 && (
        <LoadedView view="channels" S={S} name={name} channels={run.channels} info={info} onRemove={freqHz => onRemoveChannel?.(run.id, freqHz)} />
      )}
      {hasSettings && (
        <LoadedView view="settings" S={S} labelOf={labelOf} isRootLabel={isRootLabel} rows={rows} values={values} onChange={changeSetting} name={name} />
      )}
      {(views.length > 1 || formats.length > 0) && (
        <div className={S.cardTools}>
          {views.length > 1 && (
            // The views as toggle buttons, one pressed (not the Segmented
            // primitive: its shared CSS module re-merges the initial CSS
            // chunks).
            <div role="group" aria-label={t('card.view')} className={S.views}>
              {views.map(v => (
                <Button
                  key={v}
                  variant={v === view ? 'primary' : 'ghost'}
                  size="sm"
                  pressed={v === view}
                  onClick={() => setView(v)}
                >
                  {t(`card.views.${v}`)}
                </Button>
              ))}
            </div>
          )}
          <ExportMenu formats={formats} onExport={onExport} />
        </div>
      )}
      <div className={S.view}>
        {body ?? <p className={S.waiting}>{t('card.waiting')}</p>}
      </div>
    </article>
  );
}

export default memo(DecoderCard);
