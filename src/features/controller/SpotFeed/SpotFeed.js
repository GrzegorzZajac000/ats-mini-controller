'use client';

import { Radar, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import VirtualList from '@/ui/VirtualList/VirtualList';
import distanceKm from '@/functions/distanceKm';
import spotToRadioMode from '@/functions/spotToRadioMode';
import { potaTime, spotAge } from '@/hooks/stations/useSpotSources';
import { callsignFavoriteKey, makeCallsignFavorite } from '@/services/FavoritesService';
import Button from '@/ui/Button/Button';
import Disclosure from '@/ui/Disclosure/Disclosure';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import Switch from '@/ui/Switch/Switch';
import FavoriteAlerts from '../FavoriteAlerts/FavoriteAlerts';
import StationRow, { useStationRowHeight } from '../StationRow/StationRow';
import S from '../StationsPanel/StationsPanel.module.scss';

const ATTRIBUTION = {
  pota: { href: 'https://pota.app', label: 'Parks on the Air' },
  dxc: { href: 'https://www.hamqth.com', label: 'HamQTH.com' },
};

/**
 * POTA activations or DX cluster spots (useSpotSources' polled feed) as
 * StationRows: callsign and reference, where and how long ago, the mode as
 * the badge. Tune picks the radio mode for the spot's mode and band.
 */
export default function SpotFeed({ sources, canTune, onTune, canSave, onOpenScanner }) {
  const t = useTranslations('Controller.stations');
  const rowHeight = useStationRowHeight();
  const ts = useTranslations('MemorySidebar');
  const { source, feed, feedData, feedSpots, favOnly, setFavOnly, favoriteKeys, toggleFavorite, userPos } = sources;
  const join = parts => parts.filter(Boolean).join(' · ');

  const row = (freqKHz, freqHz, mode, callsign, name, meta) => {
    const radioMode = spotToRadioMode(mode, freqHz);
    return (
      <StationRow
        freq={String(freqKHz)}
        name={name}
        meta={meta}
        badge={mode ? { tone: 'neutral', label: mode } : null}
        tuneLabel={t('tuneStation', { name: callsign, freq: freqKHz, mode: radioMode })}
        canTune={canTune}
        onTune={() => onTune({ freqHz, mode: radioMode })}
        favorite={callsign ? {
          name: callsign,
          pressed: favoriteKeys.has(callsignFavoriteKey(callsign)),
          onToggle: () => toggleFavorite(makeCallsignFavorite(callsign, source)),
        } : undefined}
      />
    );
  };

  const renderItem = s => (source === 'pota'
    ? row(s.freqKHz, s.freqHz, s.mode, s.activator, `${s.activator} · ${s.reference}`, join([
      s.park,
      s.locationDesc,
      userPos && s.latitude != null && s.longitude != null ? `${Math.round(distanceKm(userPos, { lat: s.latitude, lon: s.longitude }))} km` : '',
      spotAge(ts, potaTime(s.spotTime)),
    ]))
    : row(s.freqKHz, s.freqHz, s.mode, s.dx, s.dx, join([s.country, s.band, ts('spots.deSpotter', { spotter: s.spotter }), spotAge(ts, Date.parse(s.time))])));

  const attribution = ATTRIBUTION[source];

  return (
    <div className={S.body}>
      <Disclosure label={favOnly ? t('filtersActive', { count: 1 }) : t('filters')} className={S.filters} panelClassName={S.filterPanel}>
        <Switch label={ts('favorites.only')} checked={favOnly} onChange={setFavOnly} />
        <FavoriteAlerts />
      </Disclosure>

      <div className={S.countRow}>
        <p className={S.count} role="status">{feedSpots ? ts('spots.count', { count: feedSpots.length }) : ''}</p>
        {onOpenScanner && canSave && (feedData?.length ?? 0) > 0 && (
          <Button size="sm" variant="ghost" icon={Radar} onClick={() => onOpenScanner(source)}>{ts('eibi.openScanner')}</Button>
        )}
        <Button size="sm" variant="ghost" icon={RefreshCw} loading={feed.loading} title={ts('spots.refreshTitle')} onClick={feed.refresh}>{ts('eibi.refresh')}</Button>
      </div>

      {feed.error && !feedData ? (
        <p className={S.error} role="alert">
          {ts('spots.loadFailed')} <Button size="sm" variant="ghost" onClick={feed.refresh}>{ts('eibi.retry')}</Button>
        </p>
      ) : !feedData ? (
        <p className={S.noMatch}>{ts('spots.loading')}</p>
      ) : feedSpots.length === 0 ? (
        <p className={S.noMatch}>{favOnly && feedData.length > 0 ? ts('favorites.noSpotMatch') : ts('spots.empty')}</p>
      ) : (
        <VirtualList
          className={S.list}
          role="list"
          aria-label={ts('spots.listAriaLabel')}
          items={feedSpots}
          itemKey={(s, i) => `${s.freqKHz}|${s.activator ?? s.dx}|${s.spotTime ?? s.time}|${i}`}
          itemHeight={rowHeight()}
          renderItem={renderItem}
        />
      )}

      <p className={S.attribution}>
        {ts('spots.dataLabel')} <ExternalLink href={attribution.href}>{attribution.label}</ExternalLink>
      </p>
    </div>
  );
}
