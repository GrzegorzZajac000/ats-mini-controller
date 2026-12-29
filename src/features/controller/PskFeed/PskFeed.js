'use client';

import { MapPin, Radar } from 'lucide-react';
import { useTranslations } from 'next-intl';
import VirtualList from '@/ui/VirtualList/VirtualList';
import spotToRadioMode from '@/functions/spotToRadioMode';
import { spotAge } from '@/hooks/stations/useSpotSources';
import { callsignFavoriteKey, makeCallsignFavorite } from '@/services/FavoritesService';
import Badge from '@/ui/Badge/Badge';
import Button from '@/ui/Button/Button';
import Disclosure from '@/ui/Disclosure/Disclosure';
import ExternalLink from '@/ui/ExternalLink/ExternalLink';
import Switch from '@/ui/Switch/Switch';
import FavoriteAlerts from '../FavoriteAlerts/FavoriteAlerts';
import StationRow, { useStationRowHeight } from '../StationRow/StationRow';
import S from '../StationsPanel/StationsPanel.module.scss';

const STATUS_TONE = { live: 'accent', error: 'danger' };

/**
 * PSK Reporter live spots heard in the visitor's grid square (MQTT, through
 * useSpotSources). Needs a location first; then the connection state, the
 * busiest bands and the spots as StationRows (sender → receiver, SNR badge).
 */
export default function PskFeed({ sources, canTune, onTune, canSave, onOpenScanner }) {
  const t = useTranslations('Controller.stations');
  const rowHeight = useStationRowHeight();
  const ts = useTranslations('MemorySidebar');
  const { geo, grid4, psk, pskSpots, pskBands, retryPsk, favOnly, setFavOnly, favoriteKeys, toggleFavorite } = sources;

  if (!grid4) {
    return (
      <div className={S.body}>
        <div className={S.locate}>
          <p>{ts('spots.pskNeedsLocation')}</p>
          <Button icon={MapPin} loading={geo.loading} onClick={geo.detectLocation}>
            {geo.loading ? ts('spots.detecting') : ts('spots.detectLocation')}
          </Button>
          {geo.error && <p className={S.error} role="alert">{geo.error}</p>}
          <p className={S.hint}>{ts('spots.manualLocationHint')}</p>
        </div>
      </div>
    );
  }

  const renderItem = s => {
    const freqKHz = Math.round(s.f / 100) / 10;
    const mode = spotToRadioMode(s.md, s.f);
    return (
      <StationRow
        freq={String(freqKHz)}
        name={`${s.sc} → ${s.rc}`}
        meta={[s.md, s.sl?.slice(0, 6), s.b, spotAge(ts, s.t * 1000)].filter(Boolean).join(' · ')}
        badge={typeof s.rp === 'number' ? { tone: 'neutral', label: `${s.rp} dB` } : null}
        tuneLabel={t('tuneStation', { name: s.sc, freq: freqKHz, mode })}
        canTune={canTune}
        onTune={() => onTune({ freqHz: s.f, mode })}
        favorite={s.sc ? { name: s.sc, pressed: favoriteKeys.has(callsignFavoriteKey(s.sc)), onToggle: () => toggleFavorite(makeCallsignFavorite(s.sc, 'psk')) } : undefined}
      />
    );
  };

  return (
    <div className={S.body}>
      <Disclosure label={favOnly ? t('filtersActive', { count: 1 }) : t('filters')} className={S.filters} panelClassName={S.filterPanel}>
        <Switch label={ts('favorites.only')} checked={favOnly} onChange={setFavOnly} />
        <FavoriteAlerts />
      </Disclosure>

      <div className={S.countRow}>
        <p className={S.count} role="status">
          <Badge tone={STATUS_TONE[psk.status] ?? 'neutral'}>{ts(`spots.psk_${psk.status}`)}</Badge>
          {' '}{ts('spots.pskGrid', { grid: grid4 })}
        </p>
        {psk.status === 'error' && <Button size="sm" variant="ghost" onClick={retryPsk}>{ts('eibi.retry')}</Button>}
        {onOpenScanner && canSave && psk.spots.length > 0 && (
          <Button size="sm" variant="ghost" icon={Radar} onClick={() => onOpenScanner('psk')}>{ts('eibi.openScanner')}</Button>
        )}
      </div>

      {pskBands.length > 0 && (
        <ul className={S.bandChips} aria-label={ts('spots.pskBandsLabel')}>
          {pskBands.slice(0, 6).map(([band, count]) => (
            <li key={band}><Badge tone="neutral">{band} <b>{count}</b></Badge></li>
          ))}
        </ul>
      )}

      {pskSpots.length === 0 ? (
        <p className={S.noMatch}>
          {favOnly && psk.spots.length > 0 ? ts('favorites.noSpotMatch') : psk.status === 'live' ? ts('spots.pskListening') : ''}
        </p>
      ) : (
        <VirtualList
          className={S.list}
          role="list"
          aria-label={ts('spots.listAriaLabel')}
          items={pskSpots}
          itemKey={(s, i) => `${s.f}|${s.sc}|${s.rc}|${s.t}|${i}`}
          itemHeight={rowHeight()}
          renderItem={renderItem}
        />
      )}

      <p className={S.attribution}>
        {ts('spots.dataLabel')} <ExternalLink href="https://pskreporter.info">PSK Reporter</ExternalLink>
        {' · '}
        <ExternalLink href="https://www.mqtt.pskreporter.info">MQTT (M0LTE)</ExternalLink>
      </p>
    </div>
  );
}
