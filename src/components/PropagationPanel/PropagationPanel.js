'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { RefreshCw } from 'lucide-react';
import usePropagation from '@/hooks/usePropagation';
import useWeather from '@/hooks/useWeather';
import useGeolocation from '@/hooks/useGeolocation';
import useNoaaScales from '@/hooks/useNoaaScales';
import SolarWidget from './SolarWidget';
import BandConditions from './BandConditions';
import VhfConditions from './VhfConditions';
import NoaaScalesWidget from './NoaaScalesWidget';
import WeatherWidget from './WeatherWidget';
import LocationInput from './LocationInput';
import S from './PropagationPanel.module.scss';

// The Propagation side panel's body (the controller's SidePanel draws the
// title and close; `host.active` says whether it is open).
export default function PropagationPanel({ host }) {
  const t = useTranslations('PropagationPanel');
  const isOpen = host.active;
  const geo = useGeolocation();
  // Lazy: no fetching/polling until the panel is opened for the first time.
  const propagation = usePropagation(isOpen);
  const weather = useWeather(geo.location, isOpen);
  const noaa = useNoaaScales(isOpen);

  // Ask for the location on the way OPEN, run by the frame's open() inside
  // the click that opened the panel (PanelsContext's onOpen): the weather
  // widget and every distance here need a locator, and the click's transient
  // activation is still live there. autoDetect keeps it to one prompt per
  // session and leaves a stored location alone (see useGeolocation).
  const registerOnOpen = host.registerOnOpen;
  useEffect(() => registerOnOpen?.(geo.autoDetect), [registerOnOpen, geo.autoDetect]);

  const handleRefresh = () => {
    propagation.refresh();
    weather.refresh();
    noaa.refresh();
  };

  const body = (
    <>
      <div className={S.panelContent}>
        {propagation.loading && !propagation.data ? (
          <div className={S.loadingState}>{t('loadingPropagation')}</div>
        ) : propagation.error && !propagation.data ? (
          <div className={S.errorState}>
            <p>{t('loadFailed')}</p>
            <button className={S.actionBtn} onClick={propagation.refresh}>
              {t('retry')}
            </button>
          </div>
        ) : (
          <>
            <LocationInput
              location={geo.location}
              loading={geo.loading}
              error={geo.error}
              onDetect={geo.detectLocation}
              onManual={geo.setManualLocation}
              onClear={geo.clearLocation}
            />
            <SolarWidget data={propagation.data} />
            <BandConditions bands={propagation.data?.bandConditions} />
            <VhfConditions conditions={propagation.data?.vhfConditions} />
            <NoaaScalesWidget data={noaa.data} />
            <WeatherWidget data={weather.data} loading={weather.loading} />
          </>
        )}
      </div>

      {propagation.data && (
        <div className={S.panelFooter}>
          <div className={S.footerRow}>
            <span className={S.updated}>
              {t('updated', { updated: propagation.data.updated })}
            </span>
            <button
              className={S.refreshBtn}
              onClick={handleRefresh}
              title={t('refreshTitle')}
            >
              <RefreshCw size={14} />
            </button>
          </div>
          <span className={S.sources}>
            {t('sources.solarLabel')} <a href="https://www.hamqsl.com/solar.html" target="_blank" rel="noopener noreferrer">N0NBH / hamqsl.com</a>
            {noaa.data && <> · {t('sources.scalesLabel')} <a href="https://www.swpc.noaa.gov/noaa-scales-explanation" target="_blank" rel="noopener noreferrer">NOAA SWPC</a></>}
            {/* CC BY 4.0: credit, licence link, and a note that feels-like is ours. */}
            {weather.data && <> · {t('sources.weatherLabel')} <a href="https://www.met.no/en" target="_blank" rel="noopener noreferrer">MET Norway</a> (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>{t('sources.weatherChanges')})</>}
          </span>
        </div>
      )}
    </>
  );

  return <div className={S.hosted}>{body}</div>;
}
