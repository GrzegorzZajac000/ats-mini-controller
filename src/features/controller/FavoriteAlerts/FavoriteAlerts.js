'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { getAlertSettings, LEAD_OPTIONS, setAlertSettings } from '@/functions/alertSettings';
import Select from '@/ui/Select/Select';
import Switch from '@/ui/Switch/Switch';
import S from './FavoriteAlerts.module.scss';

/**
 * Alerts for favourites, on or off, and how far ahead. The same stored
 * settings as the current UI's FavoriteAlertsSettings; the scheduler
 * (useFavoriteAlerts) re-reads them on every check.
 */
export default function FavoriteAlerts() {
  const t = useTranslations('MemorySidebar.favorites');
  const [settings, setSettings] = useState(() => getAlertSettings());
  const update = partial => setSettings(setAlertSettings(partial));
  return (
    <div className={S.row}>
      <Switch label={t('alertsEnable')} checked={settings.enabled} onChange={enabled => update({ enabled })} />
      <Select
        aria-label={t('alertsLeadLabel')}
        value={settings.leadMin}
        disabled={!settings.enabled}
        onChange={event => update({ leadMin: Number(event.target.value) })}
        className={S.lead}
      >
        {LEAD_OPTIONS.map(min => <option key={min} value={min}>{t('alertsLeadOption', { count: min })}</option>)}
      </Select>
    </div>
  );
}
