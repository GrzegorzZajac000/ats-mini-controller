'use client';

import { useId } from 'react';
import { Circle, CircleCheck, CircleX, LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { SHARE_VOLUME } from '@/bridge/protocol';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import cx from '@/ui/cx';
import S from './ShareDialog.module.scss';

const ICONS = { todo: Circle, busy: LoaderCircle, done: CircleCheck, failed: CircleX };

/**
 * The Share dialog while starting: the steps as a polite live list
 * (each says its state in words), the volume ramp as a progressbar.
 */
export default function StartingView({ steps, volume }) {
  const t = useTranslations('Bridge.dialog');
  const progressId = useId();
  const row = (key, label, extra) => {
    const Icon = ICONS[steps[key]];
    return (
      <li className={cx(S.step, S[steps[key]])}>
        <Icon className={S.stepIcon} aria-hidden="true" />
        <span className={S.stepLabel}>{label}<VisuallyHidden>{`: ${t(`stepState.${steps[key]}`)}`}</VisuallyHidden></span>
        {extra}
      </li>
    );
  };
  const shown = Number.isInteger(volume) ? volume : 0;
  return (
    <>
      <p className={S.muted}>{t('startingIntro')}</p>
      <div className={S.steps}>
        <ol className={S.stepList} aria-live="polite">
          {row('volume', t('stepVolume'), <span className={S.stepMeta} aria-hidden="true">{`${shown} / ${SHARE_VOLUME}`}</span>)}
        </ol>
        <div className={S.progress}>
          <span className={S.progressLabel} id={progressId}>{t('volumeProgress')}</span>
          <span className={S.progressValue} aria-hidden="true">{t('volumeProgressValue', { volume: shown, target: SHARE_VOLUME })}</span>
          <div
            role="progressbar"
            aria-labelledby={progressId}
            aria-valuemin={0}
            aria-valuemax={63}
            aria-valuenow={shown}
            aria-valuetext={t('volumeProgressValue', { volume: shown, target: SHARE_VOLUME })}
            className={S.progressTrack}
          >
            <span className={S.progressFill} style={{ '--progress': `${Math.min(100, (shown / SHARE_VOLUME) * 100)}%` }} />
          </div>
        </div>
        <ol className={S.stepList} aria-live="polite" start={2}>
          {row('session', t('stepSession'))}
          {row('link', t('stepLink'))}
        </ol>
      </div>
      <p className={S.muted}>{t('lockNote')}</p>
    </>
  );
}
