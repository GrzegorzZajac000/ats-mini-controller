'use client';

import { ArrowRight, History } from 'lucide-react';
import { memo, useId, useRef } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { BAND_ORDER } from '@/const/bands';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import Button from '@/ui/Button/Button';
import Input from '@/ui/Input/Input';
import MenuButton from '@/ui/MenuButton/MenuButton';
import Segmented from '@/ui/Segmented/Segmented';
import cx from '@/ui/cx';
import useCommandSender from '@/hooks/controls/useCommandSender';
import usePacingGate from '@/hooks/controls/usePacingGate';
import useSettingRoutes from '@/hooks/controls/useSettingRoutes';
import { frequencyText } from '../format';
import { rememberTune, useRecentTunes } from '../recentTunes';
import { useInMobileSheet } from '../MobileSheet/MobileSheet';
import S from './TuneCard.module.scss';

// Quick bands: broadcast MW, the busiest shortwave broadcast bands,
// and FM. A chip switches the radio to that band (the radio lands on the
// band's own last frequency); it does not guess a frequency inside it.
const QUICK_BANDS = [
  { label: 'MW', name: 'MW2' },
  { label: '49 m', name: '49M' },
  { label: '41 m', name: '41M' },
  { label: '31 m', name: '31M' },
  { label: '25 m', name: '25M' },
  { label: '19 m', name: '19M' },
  { label: 'FM', name: 'VHF' },
];

const toHz = (value, unit) => {
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * (unit === 'MHz' ? 1e6 : 1e3)) : null;
};

/**
 * Tune strip (one line under the radio
 * display): a frequency field with its unit inside it, Tune (or Cancel while
 * tuning), the last few frequencies behind a history button, and the quick
 * band switches at the far end; where the strip is too narrow for one line,
 * the band switches take a second one. Same engine as the current UI's
 * TunePanel (useTuning through the control context), same permanent live
 * region for the tuning outcome. A firmware that cannot tune gets the strip
 * with the reason instead of no strip.
 *
 * `variant="dock"`: the same controls in the radio dock (RadioDock), without
 * the card around them, the title as an overline; `headingLevel` places the
 * title in the host's outline (the dock's own heading is an h2).
 */
function TuneCard({ variant = 'strip', headingLevel = 2 }) {
  const t = useTranslations('Controller.tune');
  const tp = useTranslations('TunePanel');
  const ids = useId();
  const { deviceStatus, capabilities, device: profile } = useDeviceStatusContext();
  const { serial, tuning, toast } = useDeviceControlContext();
  const recent = useRecentTunes();
  const inputRef = useRef(null);
  const canTune = profile.supportsCommand('setFrequency') || capabilities.burstCommands !== false;
  const connected = serial.connected;
  const {
    tuneInput, setTuneInput, tuneUnit, tuningInProgress, tuningStatus,
    handleTuneToFrequency, tuneToFreqHz, cancelTuning, switchUnit,
  } = tuning;

  // Quick bands reuse the controls' band route (cascade or direct-set).
  const gate = usePacingGate(`${ids}-pace`);
  const { busy, emitAndWait, emitDirectSetAndWait } = useCommandSender({ capabilities, profile, gate, showToast: toast.showToast });
  const { currentBandIdx, handleBandChange } = useSettingRoutes({ deviceStatus, capabilities, profile, emitAndWait, emitDirectSetAndWait });
  const canSwitchBand = profile.supportsCommand('nextBand') || Boolean(capabilities.directSet && profile.buildDirectSet);
  const Title = `h${headingLevel}`;
  const Subtitle = `h${headingLevel + 1}`;
  // In the phone Tune sheet the sheet is the surface and shows the title.
  const inSheet = useInMobileSheet();
  const sectionClass = cx(S.strip, variant === 'dock' && S.dock, inSheet && S.inSheet);
  const titleClass = inSheet ? S.srOnly : S.title;
  // In the radio dock the dock is the part of the page (rage_click `area`).
  const trackArea = variant === 'dock' ? 'dock' : 'tune';

  if (!canTune) {
    return (
      <section className={sectionClass} aria-labelledby={`${ids}-title`} data-track-area={trackArea}>
        <Title id={`${ids}-title`} className={titleClass}>{t('title')}</Title>
        <p className={S.note}>{tp('unavailable')}</p>
      </section>
    );
  }

  const tune = () => {
    rememberTune(toHz(tuneInput, tuneUnit));
    handleTuneToFrequency();
  };

  const step = direction => {
    const current = Number(String(tuneInput || '0').replace(',', '.'));
    const delta = tuneUnit === 'MHz' ? 0.01 : 1;
    const next = Math.max(0, current + direction * delta);
    setTuneInput(tuneUnit === 'MHz' ? next.toFixed(2) : String(Math.round(next)));
  };

  return (
    <section className={sectionClass} aria-labelledby={`${ids}-title`} data-track-area={trackArea}>
      <div className={S.row}>
        <Title id={`${ids}-title`} className={titleClass}>{t('title')}</Title>
        <div className={S.fieldRow}>
          <label htmlFor={`${ids}-freq`} className={S.srOnly}>{t('frequency')}</label>
          <Input
            ref={inputRef}
            id={`${ids}-freq`}
            className={S.field}
            inputClassName={S.fieldInput}
            inputMode="decimal"
            autoComplete="off"
            value={tuneInput}
            title={t('hint')}
            placeholder={tuneUnit === 'MHz' ? tp('placeholderMHz') : tp('placeholderKHz')}
            disabled={!connected || tuningInProgress}
            aria-describedby={`${ids}-hint`}
            onChange={e => setTuneInput(e.target.value.replace(/[^\d.,]/g, ''))}
            onKeyDown={e => {
              // Keep the controller's global single-key shortcuts out of typing.
              e.stopPropagation();
              if (e.key === 'Enter') { e.preventDefault(); if (tuneInput) tune(); }
              if (e.key === 'ArrowUp') { e.preventDefault(); step(1); }
              if (e.key === 'ArrowDown') { e.preventDefault(); step(-1); }
            }}
            end={(
              <Segmented
                embedded
                label={t('unit')}
                value={tuneUnit}
                onChange={switchUnit}
                options={[
                  { value: 'kHz', label: 'kHz', disabled: tuningInProgress },
                  { value: 'MHz', label: 'MHz', disabled: tuningInProgress },
                ]}
              />
            )}
          />
          {tuningInProgress
            ? <Button variant="secondary" className={S.tuneButton} onClick={cancelTuning}>{t('cancel')}</Button>
            // Not disabled for an empty field: a flat grey block beside it read
            // as broken. Pressed with nothing typed, it sends you to the field.
            : <Button variant="primary" className={S.tuneButton} iconEnd={ArrowRight} disabled={!connected} onClick={() => (tuneInput ? tune() : inputRef.current?.focus())}>{t('tune')}</Button>}
          {recent.length > 0 && (
            <MenuButton
              label={t('recent')}
              icon={History}
              iconOnly
              disabled={!connected || tuningInProgress}
              items={recent.map(hz => {
                const text = frequencyText(hz, hz >= 30e6 ? 'FM' : 'AM');
                return { id: String(hz), label: text, onSelect: () => { rememberTune(hz); tuneToFreqHz(hz); } };
              })}
            />
          )}
        </div>

        {canSwitchBand && (
          <div className={S.bands}>
            <Subtitle className={S.srOnly} id={`${ids}-bands`}>{t('quickBands')}</Subtitle>
            <ul className={S.chips} aria-labelledby={`${ids}-bands`}>
              {QUICK_BANDS.map(band => {
                const idx = BAND_ORDER.findIndex(b => b.name === band.name);
                const current = idx === currentBandIdx;
                return (
                  <li key={band.name}>
                    <button
                      type="button"
                      className={cx(S.band, current && S.bandCurrent)}
                      aria-pressed={current}
                      aria-label={t('quickBand', { band: band.label })}
                      disabled={!connected || tuningInProgress || busy || !deviceStatus?.bandName}
                      onClick={() => {
                        handleBandChange(idx);
                        // A band change is a tune: the phone sheet closes (MobileSheet).
                        eventBus.emit('radio:tuneStarted', {});
                      }}
                    >
                      {band.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {/* Permanent live region: in the DOM before its text is written, or
          the tuning outcome would not be announced (SC 4.1.3). */}
      <p className={S.status} role="status">{tuningStatus}</p>
      <p className={S.srOnly} id={`${ids}-hint`}>{t('hint')}</p>
    </section>
  );
}

export default memo(TuneCard);
