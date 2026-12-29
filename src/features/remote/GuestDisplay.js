'use client';

import { useTranslations } from 'next-intl';
import Readout, { ReadoutList } from '@/ui/Readout/Readout';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { NO_VALUE, frequencyLabel, valueText } from './guestFormat';
import S from './GuestDisplay.module.scss';

// The bar's full scale (S9+ fills it); aria-valuemax matches it so the
// bar and the meter's value agree, while aria-valuetext carries the real dBµV.
const METER_FULL_SCALE = 60;
const SNR_MAX = 127;

/**
 * The radio's state as the host relays it:
 * the drawn LCD with the frequency and the S-meter, then the
 * readouts. Never a live region: the values change twice a second. The
 * S-meter and SNR are role="meter" with a text value.
 */
export default function GuestDisplay({ state, dimmed = false }) {
  const t = useTranslations('RemoteGuest.display');
  const tc = useTranslations('RemoteGuest.control');
  const [digits, unit] = state ? frequencyLabel(state.frequencyHz, state.mode).split(' ') : [null, null];
  const rssi = Number.isFinite(state?.rssi) ? state.rssi : null;
  const snr = Number.isFinite(state?.snr) ? state.snr : null;

  return (
    <section className={S.display} aria-label={t('label')} data-dimmed={dimmed ? '' : undefined}>
      <div className={S.lcd}>
        {state ? (
          <>
            <div className={S.lcdRow} aria-hidden="true">
              <span>{state.mode}</span>
              <span>{state.bandName}</span>
              {state.bandwidthIdx !== null && <span>BW {state.bandwidthIdx}</span>}
              {state.agcIdx !== null && <span>AGC {state.agcIdx}</span>}
              <span className={S.spacer} />
              {state.stepIdx !== null && <span>STEP {state.stepIdx}</span>}
            </div>
            <p className={S.frequency}>
              <VisuallyHidden>{tc('frequency')}: </VisuallyHidden>
              <span className={S.digits} style={{ '--chars': Math.max(digits?.length ?? 1, 1) }}>{digits}</span>
              <span className={S.unit}>{unit}</span>
            </p>
            <div className={S.lcdRow}>
              <span aria-hidden="true">S</span>
              {rssi !== null ? (
                <span
                  role="meter"
                  className={S.meter}
                  aria-label={t('signal')}
                  aria-valuemin={0}
                  aria-valuemax={METER_FULL_SCALE}
                  aria-valuenow={Math.min(rssi, METER_FULL_SCALE)}
                  aria-valuetext={t('rssiValue', { value: rssi })}
                >
                  <span className={S.meterFill} style={{ width: `${Math.min(1, rssi / METER_FULL_SCALE) * 100}%` }} />
                </span>
              ) : <span className={S.meter} />}
              <span aria-hidden="true">{rssi !== null ? t('rssiValue', { value: rssi }) : NO_VALUE}</span>
            </div>
          </>
        ) : (
          <p className={S.message}>{t('waiting')}</p>
        )}
      </div>
      <ReadoutList className={S.readouts}>
        <Readout label={t('band')} value={valueText(state?.bandName)} />
        <Readout label={t('mode')} value={valueText(state?.mode)} />
        <Readout label={t('bandwidth')} value={valueText(state?.bandwidthIdx)} />
        <Readout label={t('step')} value={valueText(state?.stepIdx)} />
        <Readout label={<abbr title={t('agcTitle')}>{t('agc')}<VisuallyHidden> ({t('agcTitle')})</VisuallyHidden></abbr>} value={valueText(state?.agcIdx)} />
        <Readout
          label={<abbr title={t('snrTitle')}>{t('snr')}<VisuallyHidden> ({t('snrTitle')})</VisuallyHidden></abbr>}
          value={snr !== null ? (
            <span role="meter" aria-label={t('snrTitle')} aria-valuemin={0} aria-valuemax={SNR_MAX} aria-valuenow={snr} aria-valuetext={t('snrValue', { value: snr })}>
              {t('snrValue', { value: snr })}
            </span>
          ) : NO_VALUE}
        />
      </ReadoutList>
    </section>
  );
}
