'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { track } from '@/analytics/track';
import useSpotSources, { SPOT_SOURCES } from '@/hooks/stations/useSpotSources';
import Badge from '@/ui/Badge/Badge';
import Segmented from '@/ui/Segmented/Segmented';
import EibiStations from '../EibiStations/EibiStations';
import PskFeed from '../PskFeed/PskFeed';
import SpotFeed from '../SpotFeed/SpotFeed';
import UtcTime from '../StatusBar/UtcTime';
import S from './StationsPanel.module.scss';

/**
 * The Stations panel: "On air now" with the
 * UTC time, the source (EiBi schedules, POTA, DX cluster, PSK Reporter) and
 * that source's list. Mounted only while shown: only the selected live
 * source polls or streams (useSpotSources).
 */
export default function StationsPanel({ eibi, canTune, onTune, canSave, onSave, onOpenScanner, currentBandName }) {
  const t = useTranslations('Controller.stations');
  const ids = useId();
  const sources = useSpotSources();
  const { source, setSource } = sources;
  const listProps = { canTune, onTune, canSave, onOpenScanner };

  return (
    <div className={S.panel}>
      <div className={S.header}>
        <h3 id={`${ids}-title`} className={S.title}>{t('heading')}</h3>
        <Badge tone="accent"><UtcTime seconds={false} /></Badge>
      </div>
      <Segmented
        label={t('sourceLabel')}
        value={source}
        onChange={value => { if (value !== 'eibi') track('feature_use', { feature: 'spots' }); setSource(value); }}
        className={S.sources}
        options={SPOT_SOURCES.map(value => ({ value, label: t(`source.${value}`) }))}
      />
      {source === 'eibi' && eibi && (
        <EibiStations
          eibi={eibi}
          {...listProps}
          onSave={onSave}
          onOpenScanner={onOpenScanner ? () => onOpenScanner('eibi') : undefined}
          currentBandName={currentBandName}
        />
      )}
      {(source === 'pota' || source === 'dxc') && <SpotFeed sources={sources} {...listProps} />}
      {source === 'psk' && <PskFeed sources={sources} {...listProps} />}
    </div>
  );
}
