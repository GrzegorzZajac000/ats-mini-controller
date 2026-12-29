'use client';

import { ArrowRight, FlaskConical, Power } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import TrackedLink from '@/analytics/TrackedLink';
import { track } from '@/analytics/track';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { takeDemoFocus } from '@/demo/demoState';
import { endDemo } from '@/demo/startDemo';
import useDemo from '@/demo/useDemo';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import Button from '@/ui/Button/Button';
// The firmware update notice's styles, not a module of its own: a new CSS
// module on the controller grows every page's initial CSS.
import S from '../FirmwareUpdateBanner/FirmwareUpdateBanner.module.scss';

/**
 * Over the controller for as long as the simulated radio is connected: says
 * that nothing here is real reception, and holds the two ways on, a radio of
 * one's own and where to get one. It cannot be hidden.
 *
 * It takes focus when the demo starts: the button that started it is gone
 * with the Connect card or the Welcome dialog (WCAG 2.4.3). The words are in
 * the lazy HelpDemo namespace; until they arrive it still says "Demo".
 */
export default function DemoBanner() {
  const demo = useDemo();
  return demo ? <Banner /> : null;
}

function Banner() {
  const t = useTranslations('Controller.status');
  const ref = useRef(null);
  useEffect(() => {
    if (takeDemoFocus('banner')) ref.current?.focus();
  }, []);
  return (
    <section ref={ref} className={S.banner} aria-label={t('demo')} tabIndex={-1} data-demo-banner="" data-track-area="demo">
      <FlaskConical className={S.icon} aria-hidden="true" />
      <div className={S.body}>
        <HelpMessages fallback={<p className={S.title}>{t('demo')}</p>}>
          <BannerBody />
        </HelpMessages>
      </div>
    </section>
  );
}

function BannerBody() {
  const t = useTranslations('HelpDemo');
  const { usbAvailable, bleAvailable } = useDeviceControlContext().serial;
  const connect = () => {
    track('feature_use', { feature: 'demo_connect' });
    endDemo();
  };
  return (
    <>
      <p className={S.title}>{t('title')}</p>
      <p className={S.description}>{t('description')}</p>
      <div className={S.actions}>
        <Button variant="primary" size="sm" icon={Power} onClick={connect}>
          {usbAvailable || bleAvailable ? t('connect') : t('end')}
        </Button>
        <Button as={TrackedLink} internal event="gear_nav_click" params={{ placement: 'demo' }} href="/gear/ats-mini-radio" size="sm" iconEnd={ArrowRight}>
          {t('buy')}
        </Button>
      </div>
    </>
  );
}
