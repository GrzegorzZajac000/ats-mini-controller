'use client';

import { Locate, RadioTower } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { RETENTION_MS } from '@/const/heardRetention';
import { gridFromLatLon } from '@/functions/gridSquare';
import useGeolocation from '@/hooks/useGeolocation';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import Field from '@/ui/Field/Field';
import Input from '@/ui/Input/Input';
import { frequencyText } from '../format';
import S from './HeardShareDialog.module.scss';

const RETENTION_DAYS = Math.round(RETENTION_MS / (24 * 60 * 60 * 1000));

/**
 * Shown before the first share: what becomes public, that it cannot be taken
 * back, and the location the feed needs. `onConfirm(location)`; closing it any
 * other way stores and sends nothing.
 */
export default function HeardShareDialog(props) {
  return (
    <HelpMessages>
      <DialogBody {...props} />
    </HelpMessages>
  );
}

function DialogBody({ open, reception, onClose, onConfirm }) {
  const t = useTranslations('HelpHeard');
  const { location, loading, error, detectLocation, setManualLocation, clearLocation } = useGeolocation();
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [missing, setMissing] = useState(false);
  const grid = location ? gridFromLatLon(location.latitude, location.longitude) : '';

  const confirm = event => {
    event.preventDefault();
    if (location) {
      onConfirm(location);
      return;
    }
    if (!lat.trim() || !lon.trim()) {
      setMissing(true);
      return;
    }
    setMissing(false);
    if (setManualLocation(lat, lon)) onConfirm({ latitude: parseFloat(lat), longitude: parseFloat(lon) });
  };
  const problem = location ? '' : (missing ? t('needsLocation') : error);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={RadioTower}
      size="md"
      footer={(
        <div className={S.actions}>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" onClick={confirm}>{t('share')}</Button>
        </div>
      )}
    >
      <div className={S.body}>
        <p className={S.reception}>{frequencyText(reception.frequencyHz, reception.mode)} · {reception.mode}</p>
        <p>{t('public')}</p>
        <p>{t('permanent', { days: RETENTION_DAYS })}</p>

        <section className={S.location} aria-label={t('location')}>
          <h3 className={S.heading}>{t('location')}</h3>
          {location ? (
            <>
              <p>{t('locator', { grid6: grid, grid4: grid.slice(0, 4) })}</p>
              <Button size="sm" onClick={clearLocation}>{t('change')}</Button>
            </>
          ) : (
            <form className={S.form} onSubmit={confirm} noValidate>
              <p>{t('why')}</p>
              <Button icon={Locate} loading={loading} onClick={() => { setMissing(false); detectLocation(); }}>{t('detect')}</Button>
              <div className={S.fields}>
                <Field label={t('latitude')}>
                  {p => <Input {...p} inputMode="text" autoComplete="off" value={lat} onChange={e => setLat(e.target.value)} />}
                </Field>
                <Field label={t('longitude')}>
                  {p => <Input {...p} inputMode="text" autoComplete="off" value={lon} onChange={e => setLon(e.target.value)} />}
                </Field>
              </div>
              {/* Enter in a field shares; the visible button is in the footer. */}
              <button type="submit" hidden />
            </form>
          )}
          <p role="status" className={S.problem}>{problem}</p>
        </section>
      </div>
    </Dialog>
  );
}
