'use client';

import { useTranslations } from 'next-intl';
import { meterFraction, METER_FLOOR_DB } from '@/bridge/host/audioInput';
import cx from '@/ui/cx';
import S from './parts.module.scss';

/**
 * Input level: role="meter" from −60 to 0 dBFS with the
 * reading in words. The bar is never the only signal: the text beside it
 * says the number or "silence", and the readiness row warns in words.
 * Not a live region: the value changes ten times a second.
 */
export default function LevelMeter({ db, warn = false }) {
  const t = useTranslations('Bridge.dialog');
  const finite = Number.isFinite(db) && db > METER_FLOOR_DB;
  const text = finite ? t('levelValue', { db: Math.round(db).toString().replace('-', '−') }) : t('levelSilence');
  return (
    <div className={S.level}>
      <span className={S.levelLabel} aria-hidden="true">{t('level')}</span>
      <div
        role="meter"
        aria-label={t('level')}
        aria-valuemin={METER_FLOOR_DB}
        aria-valuemax={0}
        aria-valuenow={finite ? Math.round(db) : METER_FLOOR_DB}
        aria-valuetext={text}
        className={S.levelTrack}
      >
        <span className={cx(S.levelFill, warn && S.levelWarn)} style={{ '--level': `${meterFraction(db) * 100}%` }} />
      </div>
      <span className={S.levelText} aria-hidden="true">{text}</span>
    </div>
  );
}
