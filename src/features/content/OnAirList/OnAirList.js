'use client';

import { ArrowRight, RefreshCw, Search } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { track } from '@/analytics/track';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { filterOptions, filterRows, onAirRows } from '@/functions/onAirList';
import eibiService from '@/services/EibiService';
import { DEVICE_FAMILY_RTL_SDR, useDeviceFamily } from '@/shell/deviceFamilyStore';
import { useSearchTuner } from '@/shell/search/searchSources';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import EmptyState from '@/ui/EmptyState/EmptyState';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import Skeleton from '@/ui/Skeleton/Skeleton';
import Switch from '@/ui/Switch/Switch';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import S from './OnAirList.module.scss';

const PAGE = 60;
const TICK_MS = 15000;
// The ATS Mini starts at 150 kHz: no list of what it cannot receive.
const LOWEST_KHZ = 150;
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]);

// The schedule: from this browser's copy when it is fresh, else downloaded
// (EibiService decides, as on the controller). Showing it is what the page is
// for, so unlike the RTL-SDR workspace it loads without a press.
function useSchedule() {
  const [state, setState] = useState(() => ({ records: eibiService.getAll(), at: null, failed: false }));
  useEffect(() => {
    const read = failed => () => setState({ records: eibiService.getAll(), at: eibiService.getMeta()?.lastFetchedAt ?? null, failed });
    const ok = read(false);
    const failed = read(true);
    eventBus.on('eibi:loaded', ok);
    eventBus.on('eibi:refreshDone', ok);
    eventBus.on('eibi:refreshError', failed);
    eibiService.init().then(ok, failed);
    return () => {
      eventBus.off('eibi:loaded', ok);
      eventBus.off('eibi:refreshDone', ok);
      eventBus.off('eibi:refreshError', failed);
    };
  }, []);
  return state;
}

// What the codes mean, in the page's language. Without it the list still
// works and shows the codes.
function useCodes(locale) {
  const [codes, setCodes] = useState(null);
  useEffect(() => {
    let live = true;
    fetch(`/data/eibi/v1/${locale}.json`).then(res => (res.ok ? res.json() : null)).then(json => { if (live) setCodes(json); }, () => {});
    return () => { live = false; };
  }, [locale]);
  return codes;
}

// How this page tunes: the connected radio, the RTL-SDR's own tuner (its dock
// registers one while the stick plays), or null: a link to the controller.
function useTune() {
  const sdr = useDeviceFamily() === DEVICE_FAMILY_RTL_SDR;
  const tuner = useSearchTuner();
  const { serial, tuning } = useDeviceControlContext();
  if (sdr) return tuner ? row => tuner.handler(row.freqHz, row.mode) : null;
  return serial.connected ? row => tuning.tuneToFreqHz(row.freqHz, row.mode) : null;
}

/**
 * The broadcasts on the air this minute (/on-air), in one band or in all.
 * The clock moves the list by itself; while focus is inside it the list holds
 * still, so the row under a keyboard or a finger never slips away (WCAG
 * 2.2.2, 3.2.5). The count is announced after a change of filter, never on a
 * tick. Text comes as props: only this page carries it.
 */
export default function OnAirList({ ui, locale, listFrom = LOWEST_KHZ, listTo }) {
  const { records, at, failed } = useSchedule();
  const codes = useCodes(locale);
  const tune = useTune();
  const sdr = useDeviceFamily() === DEVICE_FAMILY_RTL_SDR;
  const listRef = useRef(null);
  const [clock, setClock] = useState(null);
  const [listDate, setListDate] = useState(null);
  const [query, setQuery] = useState('');
  const [language, setLanguage] = useState('');
  const [area, setArea] = useState('');
  const [soon, setSoon] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [announce, setAnnounce] = useState(false);

  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setClock(now);
      if (!listRef.current?.contains(document.activeElement)) setListDate(now);
    };
    tick();
    const id = setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const rows = useMemo(
    () => (listDate && records.length ? onAirRows(records, { date: listDate, codes, locale, listFrom, listTo, soon }) : []),
    [records, listDate, codes, locale, listFrom, listTo, soon],
  );
  const options = useMemo(() => filterOptions(rows, codes, locale), [rows, codes, locale]);
  const deferredQuery = useDeferredValue(query);
  const matches = useMemo(() => filterRows(rows, { query: deferredQuery, language, area }), [rows, deferredQuery, language, area]);
  const change = setter => value => {
    setter(value);
    setShown(PAGE);
    setAnnounce(true);
  };
  const reset = () => {
    for (const setter of [setQuery, setLanguage, setArea]) setter('');
    setShown(PAGE);
  };

  const time = date => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date);
  const count = fill(ui.count, { n: matches.length });
  const loading = !records.length && !failed;
  // A choice that has left the air stays selectable, or the select would lie.
  const withCurrent = (list, value) => (!value || list.some(o => o.value === value) ? list : [...list, { value, label: value }]);

  // Kinds of transmission a listener should expect; these names are the same everywhere.
  const badge = row => (row.modeLabel === 'Time' ? ui.timeSignal : ['CW', 'RTTY', 'HFDL', 'USB', 'LSB'].includes(row.modeLabel) ? row.modeLabel : null);

  const action = row => {
    const label = fill(ui.tuneLabel, { station: row.station, freq: row.freqKHz });
    if (tune) {
      return (
        <Button size="sm" aria-label={label} onClick={() => { track('feature_use', { feature: 'on_air_tune' }); tune(row); }}>{ui.tune}</Button>
      );
    }
    // A plain link: the controller reads ?f= when it loads.
    const href = sdr ? `/${locale}` : `/${locale}?f=${row.freqKHz}&mode=${row.mode}`;
    return (
      <Button as="a" size="sm" iconEnd={ArrowRight} href={href} aria-label={`${label} (${ui.opensController})`} onClick={() => track('feature_use', { feature: 'on_air_tune' })}>
        {ui.tune}
      </Button>
    );
  };

  return (
    <div className={S.browser}>
      <div className={S.controls}>
        <Field label={ui.search} labelHidden className={S.search}>
          {props => <Input {...props} type="search" icon={Search} placeholder={ui.search} value={query} onChange={e => change(setQuery)(e.target.value)} />}
        </Field>
        <Field label={ui.language} className={S.select}>
          {props => (
            <Select {...props} value={language} onChange={e => change(setLanguage)(e.target.value)}>
              <option value="">{ui.any}</option>
              {withCurrent(options.languages, language).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          )}
        </Field>
        <Field label={ui.area} className={S.select}>
          {props => (
            <Select {...props} value={area} onChange={e => change(setArea)(e.target.value)}>
              <option value="">{ui.any}</option>
              {withCurrent(options.areas, area).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          )}
        </Field>
      </div>
      <Switch label={ui.soon} checked={soon} onChange={change(setSoon)} className={S.soon} />

      <div className={S.summary}>
        <p className={S.count}>{loading ? ui.loading : count}</p>
        <p className={S.clock}>
          {clock ? <><span className={S.utc}>{clock.toISOString().slice(11, 16)} UTC</span> ({fill(ui.local, { time: time(clock) })})</> : '\u00a0'}
        </p>
      </div>
      <VisuallyHidden role="status">{announce ? count : ''}</VisuallyHidden>
      {!tune && !sdr && <p className={S.note}>{ui.noRadio}</p>}
      {failed && records.length > 0 && <p className={S.note}>{ui.stale}</p>}

      <div ref={listRef} className={S.frame} aria-busy={loading || undefined}>
        {loading && Array.from({ length: 8 }, (_, i) => <Skeleton key={i} height={56} radius="md" />)}
        {failed && !records.length && (
          <div role="alert">
            <EmptyState title={ui.failed} titleAs="p" action={<Button icon={RefreshCw} onClick={() => { eibiService.refresh({ force: true }).catch(() => {}); }}>{ui.retry}</Button>} />
          </div>
        )}
        {records.length > 0 && listDate && matches.length === 0 && (
          <EmptyState title={ui.none} titleAs="p" action={query || language || area ? <Button onClick={reset}>{ui.reset}</Button> : undefined} />
        )}
        {matches.length > 0 && (
          <ul className={S.list} aria-label={ui.listLabel}>
            {matches.slice(0, shown).map(row => (
              <li key={row.key} className={S.row}>
                <span className={S.freq}>{row.freqKHz} <span className={S.unit}>kHz</span></span>
                <span className={S.main}>
                  <span className={S.station}>
                    {row.station}
                    {badge(row) && <> <Badge>{badge(row)}</Badge></>}
                  </span>
                  <span className={S.meta}>{[row.language, row.area].filter(Boolean).join(' · ')}</span>
                </span>
                <span className={S.end}>
                  {row.startsIn !== null && <><Badge tone="accent">{fill(ui.starts, { n: row.startsIn })}</Badge> </>}
                  {row.until ? <>{fill(ui.until, { time: row.until })} <span className={S.local}>{fill(ui.untilLocal, { time: row.untilLocal })}</span></> : ui.allDay}
                </span>
                {action(row)}
              </li>
            ))}
          </ul>
        )}
      </div>
      {matches.length > shown && (
        <Button className={S.more} onClick={() => setShown(n => n + PAGE)}>{fill(ui.more, { n: Math.min(PAGE, matches.length - shown) })}</Button>
      )}
      {at && <p className={S.note}>{fill(ui.updated, { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at) })}</p>}
    </div>
  );
}
