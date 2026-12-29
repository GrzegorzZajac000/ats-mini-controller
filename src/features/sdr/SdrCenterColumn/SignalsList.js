'use client';

// App code (not a port).

import { useEffect, useId, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Button from '@/ui/Button/Button';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import BandPlanList from './BandPlanList';
import SignalsTable from './SignalsTable';
import { useScanView } from '../SdrSpectrum/useScanView';
import { setSignalsPaused, useSignalsInView } from './useSignalsInView';
import S from './SignalsList.module.scss';

/**
 * The "Signals in view" tab: peaks the finder pulled from the latest
 * spectrum frame (2 Hz refresh) as a grid (SignalsTable), one of the two
 * named alternatives to the aria-hidden canvas (the other is the VFO
 * field), so it carries the canvas's contract: every visible signal here.
 *
 * It refreshes by itself, starts by itself and sits beside other content,
 * so it can be paused (WCAG 2.2.2): while focus is inside the grid, and
 * with the "Pause updates" toggle for pointer users.
 */
export default function SignalsList() {
  const t = useTranslations('SdrSpectrum');
  const [held, setHeld] = useState(false);
  const [inside, setInside] = useState(false);
  const signals = useSignalsInView({ paused: held || inside });
  useEffect(() => {
    setSignalsPaused(held || inside);
    return () => setSignalsPaused(false);
  }, [held, inside]);
  const scan = useScanView();
  const uid = useId();
  const captionId = `${uid}-caption`;
  const introId = `${uid}-intro`;

  return (
    <div className={S.signals} data-testid="sdr-signals">
      <div className={S.head}>
        <p id={introId} className={S.intro}>{t('signals.intro')}</p>
        <Button
          variant={held ? 'secondary' : 'ghost'}
          size="sm"
          icon={held ? Play : Pause}
          aria-pressed={held}
          onClick={() => setHeld(value => !value)}
        >
          {t('signals.pause')}
        </Button>
      </div>
      {/* Present for the grid's name; the tab already says it visually. */}
      <VisuallyHidden id={captionId}>{t('signals.caption')}</VisuallyHidden>
      <SignalsTable signals={signals} onFocusWithin={setInside} captionId={captionId} introId={introId} />
      {/* Below the grid, with its line always reserved: a note that appeared
          above it moved the rows under the pointer between mousedown and
          mouseup, and the first click on a row missed. */}
      <p className={S.note}>
        {held ? t('signals.paused') : inside ? t('signals.pausedFocus') : ''}
      </p>
      {scan.hops && scan.state === 'sweeping' && <p className={S.note}>{t('signals.sweeping')}</p>}
      <BandPlanList />
    </div>
  );
}
