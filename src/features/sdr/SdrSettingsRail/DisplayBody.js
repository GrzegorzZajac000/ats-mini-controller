'use client';

import { useState } from 'react';
import { Activity, MapPin } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { cssGradientFor } from '@/sdr/display/colourMaps';
import {
  AVERAGING_MAX,
  AVERAGING_MIN,
  AVERAGING_STEP,
  COLOUR_MAPS,
  DB_RANGE_MODES,
  FFT_SIZE_OPTIONS,
  FFT_WINDOWS,
  FRAME_RATE_OPTIONS,
  IARU_REGIONS,
  SPECTRUM_HEIGHT_OPTIONS_PCT,
  WATERFALL_MAX_ROWS,
  WATERFALL_MIN_ROWS,
} from '@/sdr/tuning';
import Button from '@/ui/Button/Button';
import Input from '@/ui/Input/Input';
import Select from '@/ui/Select/Select';
import cx from '@/ui/cx';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useStoreWhileShown } from '../surfaceShown';
import { RailChoice, RailGroup, RailHelp, RailRow, RailSlider, RailSwitch } from './RailRow';
import R from './RailRow.module.scss';
import { useSdrFormat } from '../useSdrFormat';
import S from './DisplayBody.module.scss';

// The auto range's 2 Hz measurement, the channel SdrSpectrum/useDbRange.js
// listens to; read here only while the rail shows (surfaceShown.js), so a
// collapsed rail or a closed overlay is not re-rendered twice a second.
function subscribeDbRange(listener) {
  eventBus.on('sdrDbRange', listener);
  return () => eventBus.off('sdrDbRange', listener);
}

/** Text input that commits a number on blur/Enter and reverts on Escape. */
function CommittedNumber({ value, format, parse, clamp, onCommit, ...rest }) {
  const [text, setText] = useState(null);
  const commit = () => {
    if (text === null) return;
    const parsed = parse(text);
    if (parsed !== null) onCommit(clamp(parsed));
    setText(null);
  };
  return (
    <Input
      value={text ?? format(value)}
      onChange={event => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') commit();
        else if (event.key === 'Escape' && text !== null) {
          // The revert is this Escape's whole job: not the overlay's too.
          event.preventDefault();
          setText(null);
        }
      }}
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      {...rest}
    />
  );
}

const parseDecimal = text => {
  const parsed = Number.parseFloat(String(text).replace('−', '-').replace(',', '.').replace('+', ''));
  return Number.isFinite(parsed) ? parsed : null;
};

const parseInt = text => {
  const parsed = parseDecimal(text);
  return parsed === null ? null : Math.round(parsed);
};

/**
 * The Display section body on the rail's
 * grid (RailRow.js), in four groups: the spectrum (FFT size + window +
 * averaging, frame rate, Low-CPU mode, peak/min hold), the level (the dB
 * range: auto / once / manual + its fields, the dBm offset), the waterfall
 * (colour maps, speed, timestamps, spectrum height) and the overlays (band
 * plan + region, bookmarks, grid, and the markers buttons: they arm a
 * placement; the next spectrum click drops the marker or power probe).
 * Explanations sit in the rows' (i) tips; the visible lines say only
 * the state (the bin width now, the default map).
 */
export default function DisplayBody() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrDisplay');
  const { service, settings } = useSdr();
  const manualRange = settings.dbMode === 'manual';
  useStoreWhileShown(subscribeDbRange, () => service?.measuredDbRange ?? null, () => null);
  const shownRange = service.effectiveDbRange();
  // Selected values never feed back into the window/FFT selects (their
  // option lists are static); only the two range fields mirror the mode.
  const topShown = manualRange ? settings.dbTop : Math.round(shownRange.top);
  const bottomShown = manualRange ? settings.dbBottom : Math.round(shownRange.bottom);

  return (
    <div className={S.body}>
      <RailGroup caption={t('group.spectrum')}>
        <RailRow
          id="sdr-display-fft"
          label={t('fft.label')}
          tip={t('fft.tip')}
          state={t('fft.hint', { hz: Math.round(settings.sampleRate / settings.fftSize), rate: fmt.rate(settings.sampleRate) })}
        >
          {({ id, describedBy }) => (
            <Select
              id={id}
              value={settings.fftSize}
              aria-describedby={describedBy}
              onChange={event => service.setFftSize(Number(event.target.value))}
            >
              {FFT_SIZE_OPTIONS.map(size => (
                <option key={size} value={size}>{size}</option>
              ))}
            </Select>
          )}
        </RailRow>

        <RailRow id="sdr-display-window" label={t('window.label')} tip={t('window.tip')}>
          {({ id, describedBy }) => (
            <Select id={id} value={settings.fftWindow} aria-describedby={describedBy} onChange={event => service.setFftWindow(event.target.value)}>
              {FFT_WINDOWS.map(window => (
                <option key={window} value={window}>{t(`window.${window}`)}</option>
              ))}
            </Select>
          )}
        </RailRow>

        <RailSlider
          id="sdr-display-avg"
          label={t('avg.label')}
          tip={t('avg.tip')}
          min={AVERAGING_MIN}
          max={AVERAGING_MAX}
          step={AVERAGING_STEP}
          value={settings.averaging}
          onChange={value => service.setAveraging(value)}
          valueText={t('avg.value', { v: fmt.number(settings.averaging, 2) })}
        />

        <RailRow id="sdr-display-fps" label={t('fps.label')} tip={t('fps.tip')}>
          {({ id, describedBy }) => (
            <Select id={id} value={settings.frameRate} aria-describedby={describedBy} onChange={event => service.setFrameRate(Number(event.target.value))}>
              {FRAME_RATE_OPTIONS.map(fps => (
                <option key={fps} value={fps}>{t('fps.value', { n: fps })}</option>
              ))}
            </Select>
          )}
        </RailRow>

        <RailSwitch
          id="sdr-display-lowcpu"
          label={t('lowCpu.label')}
          tip={t('lowCpu.note')}
          checked={settings.lowCpu}
          onChange={value => service.setLowCpu(value)}
        />
        <RailSwitch id="sdr-display-peak" label={t('peak.label')} tip={t('peak.tip')} checked={settings.peakHold} onChange={value => service.setPeakHold(value)} />
        <RailSwitch id="sdr-display-min" label={t('min.label')} tip={t('min.tip')} checked={settings.minHold} onChange={value => service.setMinHold(value)} />
      </RailGroup>

      <RailGroup caption={t('group.level')}>
        <div className={S.range}>
          <RailChoice
            id="sdr-display-dbmode"
            label={t('db.label')}
            tip={t('db.tip')}
            options={DB_RANGE_MODES.map(mode => ({ value: mode, label: t(`db.${mode}`) }))}
            value={settings.dbMode}
            onChange={mode => service.setDbMode(mode)}
          />
          {/* Each field is named by the visible "dB range" and its own
              visible end word ("top", "bottom"). Read-only while the range
              is measured (the tip says so). */}
          <div className={S.rangeFields}>
            <CommittedNumber
              id="sdr-display-dbtop"
              aria-labelledby="sdr-display-dbmode-label sdr-display-dbtop-unit"
              value={topShown}
              format={v => fmt.signed(v, 0)}
              parse={parseInt}
              clamp={v => v}
              onCommit={value => service.setDbTop(value)}
              readOnly={!manualRange}
              end={<span id="sdr-display-dbtop-unit" className={S.unit}>{t('db.top')}</span>}
              className={S.rangeField}
            />
            <CommittedNumber
              id="sdr-display-dbbottom"
              aria-labelledby="sdr-display-dbmode-label sdr-display-dbbottom-unit"
              value={bottomShown}
              format={v => fmt.signed(v, 0)}
              parse={parseInt}
              clamp={v => v}
              onCommit={value => service.setDbBottom(value)}
              readOnly={!manualRange}
              end={<span id="sdr-display-dbbottom-unit" className={S.unit}>{t('db.bottom')}</span>}
              className={S.rangeField}
            />
          </div>
        </div>

        <RailRow id="sdr-display-dbm" label={t('dbm.label')} layout="beside" tip={t('dbm.hint')}>
          {({ id, describedBy }) => (
            <CommittedNumber
              id={id}
              value={settings.dbmOffset}
              format={v => fmt.signed(v, 0)}
              parse={parseInt}
              clamp={v => v}
              onCommit={value => service.setDbmOffset(value)}
              aria-describedby={describedBy}
              end={<span className={S.unit}>{t('dbm.unit')}</span>}
              className={R.compact}
            />
          )}
        </RailRow>
      </RailGroup>

      <RailGroup caption={t('group.waterfall')}>
        <fieldset className={S.maps} aria-describedby="sdr-display-map-default">
          <legend className={S.legend}>{t('map.label')}</legend>
          <div className={S.mapGrid}>
            {COLOUR_MAPS.map(map => (
              <label key={map} className={cx(S.mapTile, settings.colourMap === map && S.mapChecked)}>
                <input
                  type="radio"
                  name="sdr-colour-map"
                  value={map}
                  checked={settings.colourMap === map}
                  onChange={() => service.setColourMap(map)}
                  className={S.mapRadio}
                />
                <span className={S.swatch} style={{ background: cssGradientFor(map) }} aria-hidden="true" />
                <span className={S.mapName}>{t(`map.${map}`)}</span>
              </label>
            ))}
          </div>
          <RailHelp id="sdr-display-map-default">{t('map.defaultHint')}</RailHelp>
        </fieldset>

        <RailSlider
          id="sdr-display-waterfall"
          label={t('waterfall.label')}
          tip={t('waterfall.tip')}
          min={WATERFALL_MIN_ROWS}
          max={WATERFALL_MAX_ROWS}
          step={1}
          value={settings.waterfallRows}
          onChange={value => service.setWaterfallRows(value)}
          valueText={t('waterfall.value', { n: settings.waterfallRows })}
        />
        <RailSwitch id="sdr-display-time" label={t('time.label')} tip={t('time.tip')} checked={settings.timestamps} onChange={value => service.setTimestamps(value)} />

        <RailRow id="sdr-display-height" label={t('height.label')} tip={t('height.tip')}>
          {({ id, describedBy }) => (
            <Select id={id} value={settings.spectrumHeightPct} aria-describedby={describedBy} onChange={event => service.setSpectrumHeightPct(Number(event.target.value))}>
              {SPECTRUM_HEIGHT_OPTIONS_PCT.map(pct => (
                <option key={pct} value={pct}>{t('height.value', { n: pct })}</option>
              ))}
            </Select>
          )}
        </RailRow>
      </RailGroup>

      <RailGroup caption={t('group.overlays')}>
        <RailSwitch id="sdr-display-band" label={t('band.label')} tip={t('band.tip')} checked={settings.bandPlan} onChange={value => service.setBandPlan(value)} />
        <RailRow id="sdr-display-region" label={t('region.label')} tip={t('region.tip')}>
          {({ id, describedBy }) => (
            <Select id={id} value={settings.region} aria-describedby={describedBy} onChange={event => service.setRegion(event.target.value)}>
              {IARU_REGIONS.map(region => (
                <option key={region} value={region}>{t(`region.${region}`)}</option>
              ))}
            </Select>
          )}
        </RailRow>
        <RailSwitch
          id="sdr-display-bookmarks"
          label={t('bookmarks.label')}
          tip={t('bookmarks.tip')}
          checked={settings.bookmarksOnSpectrum}
          onChange={value => service.setBookmarksOnSpectrum(value)}
        />
        <RailSwitch id="sdr-display-grid" label={t('grid.label')} checked={settings.grid} onChange={value => service.setGrid(value)} />

        <div className={S.markers}>
          <Button
            icon={MapPin}
            pressed={settings.armed === 'marker'}
            onClick={() => service.setArmed(settings.armed === 'marker' ? null : 'marker')}
          >
            {t('markers.add')}
          </Button>
          <Button
            icon={Activity}
            pressed={settings.armed === 'power'}
            onClick={() => service.setArmed(settings.armed === 'power' ? null : 'power')}
          >
            {t('markers.power')}
          </Button>
        </div>
      </RailGroup>
    </div>
  );
}
