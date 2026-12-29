'use client';

import { Power, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import Button from '@/ui/Button/Button';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import StatusChip from '@/ui/StatusChip/StatusChip';
import cx from '@/ui/cx';
import S from './ConnectionMenu.module.scss';

/**
 * The status bar's connection chip. Disconnected: a plain status ("Not
 * connected"; the Connect card is on the page). Connected: a disclosure with
 * the firmware as detected (named only once detection has confirmed it), the
 * "Not this firmware?" reset — the only way back from a wrong detection — and
 * Disconnect.
 */
export default function ConnectionMenu({ label, shortLabel, className }) {
  const t = useTranslations('ConnectionPanel');
  const tc = useTranslations('Connect');
  const { device: profile, detection } = useDeviceStatusContext();
  const { serial } = useDeviceControlContext();
  const { close, rootRef, triggerProps, panelProps } = useDisclosure({ dismissOnOutside: true });

  const chip = (
    <StatusChip state={serial.connected ? 'connected' : 'disconnected'} className={S.chip}>
      <span className={S.long}>{label}</span>
      <span className={S.short}>{shortLabel}</span>
    </StatusChip>
  );
  if (!serial.connected) return <div className={className}>{chip}</div>;

  return (
    <div ref={rootRef} className={cx(S.root, className)}>
      <button type="button" className={S.trigger} aria-label={`${tc('menuLabel')}: ${label}`} {...triggerProps}>
        {chip}
      </button>
      <div {...panelProps} className={S.panel} data-motion="">
        <p className={S.heading}>{tc('connectedVia', { transport: label })}</p>
        <p className={S.firmware}>
          {detection.identityConfirmed
            ? t('firmwareLabel', { name: profile.label })
            : t('firmwareLabelUnconfirmed', { name: profile.label })}
        </p>
        <div className={S.actions}>
          {serial.transport !== 'demo' && <Button
            variant="ghost"
            size="sm"
            icon={RotateCcw}
            title={t('notThisFirmwareTitle')}
            onClick={() => { detection.resetFirmwareChoice(); close(); }}
          >
            {t('notThisFirmware')}
          </Button>}
          <Button variant="danger" size="sm" icon={Power} onClick={() => { close(); serial.disconnect(); }}>
            {t('disconnect')}
          </Button>
        </div>
      </div>
    </div>
  );
}
