'use client';

import { ArrowDownUp, Radar, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import VirtualList from '@/ui/VirtualList/VirtualList';
import { findBandForFrequency, toDeviceBandName } from '@/const/bands';
import { currentWindow, minutesUntilStart, windowEnd } from '@/functions/eibiSchedule';
import useEibiList, { SORT_KEYS, SW_BANDS } from '@/hooks/stations/useEibiList';
import { eibiFavoriteKey, makeEibiFavorite } from '@/services/FavoritesService';
import Button from '@/ui/Button/Button';
import Disclosure from '@/ui/Disclosure/Disclosure';
import EmptyState from '@/ui/EmptyState/EmptyState';
import IconButton from '@/ui/IconButton/IconButton';
import Input from '@/ui/Input/Input';
import Segmented from '@/ui/Segmented/Segmented';
import Select from '@/ui/Select/Select';
import Switch from '@/ui/Switch/Switch';
import FavoriteAlerts from '../FavoriteAlerts/FavoriteAlerts';
import StationRow, { StationSubRow, useStationRowHeight } from '../StationRow/StationRow';
import S from '../StationsPanel/StationsPanel.module.scss';

function agoKey(ts) {
  if (!ts) return ['agoNever'];
  const min = Math.floor((Date.now() - ts) / 60000);
  if (min < 1) return ['agoJustNow'];
  if (min < 60) return ['agoMinutes', { count: min }];
  const hr = Math.floor(min / 60);
  if (hr < 24) return ['agoHours', { count: hr }];
  return ['agoDays', { count: Math.floor(hr / 24) }];
}

/**
 * EiBi broadcast schedules in the redesign: search, the current list's
 * filters behind one "Filters" disclosure, a count, and one StationRow per
 * frequency (grouped) or per broadcast. Same state and filtering as the
 * current UI's EibiTab (useEibiList).
 */
export default function EibiStations({ eibi, canTune, onTune, canSave, onSave, onOpenScanner, currentBandName }) {
  const t = useTranslations('Controller.stations');
  const rowHeight = useStationRowHeight();
  const te = useTranslations('MemorySidebar.eibi');
  const tf = useTranslations('MemorySidebar.favorites');
  const ids = useId();
  const { stations, meta, refreshing, refreshPhase, refreshPct, error, refresh } = eibi;
  const list = useEibiList(stations);
  const {
    searchInput, setSearchInput, clearSearch, onAirOnly, setOnAirOnly, favoritesOnly, setFavoritesOnly,
    bandKey, pickBand, freqMin, setFreqMin, freqMax, setFreqMax, resetBand, bandCustomized,
    sortKey, sortDir, pickSort, locationSortPending, geoLoading, geoError,
    groupDuplicates, setGroupDuplicates, expanded, toggleExpand,
    utcMin, utcDay, filtered, groups, sorted, totalStations, favoriteKeys, toggleFavorite,
  } = list;

  const activeFilters = [!onAirOnly, favoritesOnly, bandCustomized, !groupDuplicates, sortKey !== 'freq' || sortDir !== 'asc'].filter(Boolean).length;
  const [agoMessage, agoValues] = agoKey(meta?.lastFetchedAt);
  const ago = te(agoMessage, agoValues);

  // Badge and schedule text for a set of broadcast windows.
  const schedule = windows => {
    const now = currentWindow(windows, utcMin, utcDay);
    if (now) {
      const end = windowEnd(now);
      return { badge: { tone: 'accent', label: t('onAir') }, when: end === 'allDay' ? t('allDay') : t('until', { time: end.until }) };
    }
    const wait = minutesUntilStart(windows, utcMin, utcDay);
    if (wait === null) return { badge: null, when: '' };
    return { badge: { tone: 'neutral', label: wait < 60 ? t('inMinutes', { count: wait }) : t('inHours', { count: Math.round(wait / 60) }) }, when: '' };
  };
  const join = parts => parts.filter(Boolean).join(' · ');

  const renderItem = item => {
    const bandInfo = findBandForFrequency(item.freqHz, currentBandName, item.mode || 'AM');
    const band = bandInfo ? toDeviceBandName(bandInfo.name) : '';
    const mode = item.mode || 'AM';
    const rep = { freqHz: item.freqHz, freqKHz: item.freqKHz, mode, station: item.station };
    const name = item.station || '—';
    const common = {
      freq: String(item.freqKHz),
      name,
      tuneLabel: t('tuneStation', { name, freq: item.freqKHz, mode }),
      canTune,
      onTune: () => onTune(groupDuplicates ? rep : item),
      save: {
        label: t('saveStation', { name }),
        enabled: canSave,
        disabledReason: te('connectToSaveTitle'),
        onSave: () => onSave(groupDuplicates ? rep : item),
      },
      favorite: { name, pressed: favoriteKeys.has(eibiFavoriteKey(rep)), onToggle: () => toggleFavorite(makeEibiFavorite(rep)) },
    };
    if (!groupDuplicates) {
      const { badge, when } = schedule([item]);
      return <StationRow {...common} badge={badge} meta={join([item.language, item.target, when, band])} />;
    }
    const multi = item.stations.length > 1;
    const windows = item.stations.flatMap(s => s.windows);
    const { badge, when } = schedule(windows);
    const first = item.stations[0];
    const open = multi && expanded.has(item.key);
    return (
      <StationRow
        {...common}
        badge={badge}
        meta={multi ? join([when, band, mode]) : join([first.languages.join(', '), first.targets[0], when, band])}
        group={multi ? { count: item.stations.length, expanded: open, onToggle: () => toggleExpand(item.key) } : undefined}
      >
        {open && item.stations.map((s, i) => {
          const sched = schedule(s.windows);
          return (
            <StationSubRow
              key={`${s.station}|${s.itu}|${i}`}
              name={s.station || '—'}
              onAir={Boolean(currentWindow(s.windows, utcMin, utcDay))}
              meta={join([s.itu, s.languages.join(', '), sched.when || sched.badge?.label])}
            />
          );
        })}
      </StationRow>
    );
  };

  if (stations.length === 0) {
    return (
      <div className={S.body}>
        {error && (
          <p className={S.error} role="alert">
            {error} <Button size="sm" variant="ghost" onClick={refresh} disabled={refreshing}>{te('retry')}</Button>
          </p>
        )}
        {refreshing ? (
          <div className={S.progress}>
            <p id={`${ids}-progress`}>
              {refreshPhase === 'download' ? te('progressDownload') : refreshPhase === 'parse' ? te('progressParse') : refreshPhase === 'store' ? te('progressStore') : te('progressLoading')}
            </p>
            <progress aria-labelledby={`${ids}-progress`} max={100} value={Math.round((refreshPct || 0) * 100)} />
          </div>
        ) : !error && (
          <EmptyState
            title={te('emptyTitle')}
            description={t('eibiEmpty')}
            action={<Button variant="primary" icon={RefreshCw} onClick={refresh}>{te('downloadNow')}</Button>}
          />
        )}
      </div>
    );
  }

  return (
    <div className={S.body}>
      <div className={S.search}>
        <label htmlFor={`${ids}-q`} className={S.srOnly}>{te('searchAriaLabel')}</label>
        <Input
          id={`${ids}-q`}
          type="search"
          icon={Search}
          autoComplete="off"
          placeholder={t('searchPlaceholder')}
          value={searchInput}
          onChange={event => setSearchInput(event.target.value)}
          onKeyDown={event => event.stopPropagation()}
          end={searchInput ? <IconButton icon={X} size="sm" label={te('clearSearchTitle')} onClick={clearSearch} /> : null}
        />
      </div>

      <Disclosure label={activeFilters ? t('filtersActive', { count: activeFilters }) : t('filters')} className={S.filters} panelClassName={S.filterPanel}>
        <Switch label={te('onAirOnly')} checked={onAirOnly} onChange={setOnAirOnly} />
        <Switch label={tf('only')} checked={favoritesOnly} onChange={setFavoritesOnly} />
        <Switch label={te('groupDuplicates')} checked={groupDuplicates} onChange={setGroupDuplicates} />
        <fieldset className={S.range}>
          <legend className={S.legend}>{t('range')}</legend>
          <Select aria-label={te('bandSelectTitle')} value={bandKey} onChange={event => pickBand(event.target.value)} className={S.bandSelect}>
            {SW_BANDS.map(b => <option key={`${b.name}-${b.minHz}`} value={b.key}>{b.name}</option>)}
          </Select>
          <Input aria-label={te('minKhz')} inputMode="numeric" value={freqMin} onChange={event => setFreqMin(event.target.value)} onKeyDown={event => event.stopPropagation()} className={S.khz} />
          <span aria-hidden="true">–</span>
          <Input aria-label={te('maxKhz')} inputMode="numeric" value={freqMax} onChange={event => setFreqMax(event.target.value)} onKeyDown={event => event.stopPropagation()} className={S.khz} />
          {bandCustomized && <IconButton icon={RotateCcw} label={te('resetToAllTitle')} onClick={resetBand} />}
        </fieldset>
        <div className={S.sort}>
          <span id={`${ids}-sort`} className={S.legend}>{te('sortLabel')}</span>
          <Segmented
            size="sm"
            labelledBy={`${ids}-sort`}
            value={sortKey}
            onChange={pickSort}
            options={SORT_KEYS.map(key => ({ value: key, label: te(`sort${key[0].toUpperCase()}${key.slice(1)}Label`) }))}
          />
          <IconButton icon={ArrowDownUp} label={t('descending')} pressed={sortDir === 'desc'} onClick={() => pickSort(sortKey)} />
        </div>
        {locationSortPending && !geoLoading && <p className={S.hint}>{geoError || te('locationHint')}</p>}
        <FavoriteAlerts />
      </Disclosure>

      <div className={S.countRow}>
        <p className={S.count} role="status">
          {groupDuplicates
            ? te('countGrouped', { freq: groups.length, stations: totalStations })
            : te('countFlat', { filtered: filtered.length, total: stations.length })}
        </p>
        {onOpenScanner && canSave && filtered.length > 0 && filtered.length < 100 && (
          <Button size="sm" variant="ghost" icon={Radar} onClick={onOpenScanner}>{te('openScanner')}</Button>
        )}
      </div>

      {error && (
        <p className={S.error} role="alert">
          {error} <Button size="sm" variant="ghost" onClick={refresh} disabled={refreshing}>{te('retry')}</Button>
        </p>
      )}

      {filtered.length === 0 ? (
        <p className={S.noMatch}>{te('noMatch')}</p>
      ) : (
        <VirtualList
          className={S.list}
          role="list"
          aria-label={te('listAriaLabel')}
          items={sorted}
          itemKey={item => item.key ?? `${item.freqKHz}|${item.station}|${item.startMin}|${item.days}`}
          itemHeight={groupDuplicates ? item => rowHeight(expanded.has(item.key) ? item.stations.length : 0) : rowHeight()}
          renderItem={renderItem}
        />
      )}

      <div className={S.footer}>
        <p className={S.dataLine}>
          {meta?.publishDate
            ? te.rich('metaDataLine', { date: meta.publishDate, ago, b: chunks => <b>{chunks}</b> })
            : te('metaSyncedLine', { ago })}
        </p>
        <Button size="sm" variant="ghost" icon={RefreshCw} loading={refreshing} title={te('refreshTitle')} onClick={refresh}>{te('refresh')}</Button>
      </div>
    </div>
  );
}
