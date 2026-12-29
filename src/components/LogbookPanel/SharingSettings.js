'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Locate, Share2, X } from 'lucide-react';
import useGeolocation from '@/hooks/useGeolocation';
import useSharingPreference from '@/hooks/useSharingPreference';
import { HEARD_PAYLOAD_FIELDS } from '@/functions/heardPublish';
import { RETENTION_MS } from '@/const/heardRetention';
import { gridFromLatLon } from '@/functions/gridSquare';
import S from './LogbookPanel.module.scss';

const DAY_MS = 24 * 60 * 60 * 1000;

// Opt-in control for publishing new logbook entries to /api/heard, plus the
// disclosure that has to sit next to it.
//
// Everything this component says about what leaves the browser is checked
// against src/app/api/heard/route.js's header, which is the contract:
//   - grid6 (the six-character locator) IS sent and IS stored. It is the one
//     field finer than what anyone can read back: no GET selects it and no
//     response is derived from it, so what others see is grid4.
//   - The station name survives only if the server can match it against its
//     own EiBi copy on that frequency. The copy below therefore promises
//     nothing about the name appearing — production's eibi_channel table is
//     empty until the first 03:17 UTC cron run after a deploy, so until then
//     EVERY name is stripped, and a UI that promised otherwise would be wrong
//     for every entry in the feed's first day.
//   - There is no account, so there is nothing to authenticate a withdrawal
//     with. A published entry is gone from the user's control the moment the
//     201 comes back; retention is what eventually removes it.
export default function SharingSettings() {
  const t = useTranslations('LogbookPanel');
  const { sharingEnabled, setSharingEnabled } = useSharingPreference();
  const { location, loading, error, detectLocation, setManualLocation, clearLocation } =
    useGeolocation();
  const [manualLat, setManualLat] = useState('');
  const [manualLon, setManualLon] = useState('');
  const [showManual, setShowManual] = useState(false);

  // grid4 is sliced from grid6 rather than computed a second time, so the two
  // values shown side by side cannot disagree about the same coordinates —
  // that pair is the whole privacy claim this block makes.
  const grid6 = location ? gridFromLatLon(location.latitude, location.longitude) : '';
  const grid4 = grid6.slice(0, 4);
  const retentionDays = Math.round(RETENTION_MS / DAY_MS);

  // Disabled only when ticking it would turn sharing ON with no locator to
  // publish — never when it is already on. Disabling a checked box would trap
  // the user in the state they most need to be able to leave, and "clear your
  // location to stop sharing" is not a route anyone should have to find.
  const cannotEnable = !location && !sharingEnabled;

  const handleManualSubmit = e => {
    e.preventDefault();
    if (setManualLocation(manualLat, manualLon)) {
      setShowManual(false);
      setManualLat('');
      setManualLon('');
    }
  };

  return (
    <section className={S.sharing} aria-labelledby='logbook-sharing-heading'>
      <h4 id='logbook-sharing-heading' className={S.sharingHeading}>
        <Share2 size={14} aria-hidden='true' />
        {t('sharing.title')}
      </h4>

      {/* Native `disabled` rather than aria-disabled: assistive technology
          announces it ("dimmed"/"unavailable") without extra wiring, and the
          reason is carried by aria-describedby below rather than by the
          greyed-out styling alone (WCAG 1.4.1, 3.3.2). */}
      <label className={S.sharingToggle}>
        <input
          type='checkbox'
          checked={sharingEnabled}
          disabled={cannotEnable}
          aria-describedby='logbook-sharing-state'
          onChange={e => setSharingEnabled(e.target.checked)}
        />
        <span>{t('sharing.toggle')}</span>
      </label>

      {/* The single place the current state is explained in words. Kept as one
          element with a stable id so the checkbox's aria-describedby always
          resolves, whichever of the three states is showing. */}
      <p id='logbook-sharing-state' className={S.sharingHint}>
        {cannotEnable && t('sharing.needsLocation')}
        {!location && sharingEnabled && t('sharing.onWithoutLocation')}
        {location && t('sharing.locator', { grid6, grid4 })}
      </p>

      {location ? (
        <div className={S.sharingLocation}>
          <span className={S.sharingCoords}>
            {t('sharing.coords', {
              lat: location.latitude.toFixed(2),
              lon: location.longitude.toFixed(2),
            })}
          </span>
          <button type='button' className={S.sharingLinkBtn} onClick={clearLocation}>
            <X size={12} aria-hidden='true' /> {t('sharing.clearLocation')}
          </button>
        </div>
      ) : (
        <div className={S.sharingLocation}>
          <button
            type='button'
            className={S.sharingLinkBtn}
            onClick={detectLocation}
            disabled={loading}
          >
            <Locate size={12} aria-hidden='true' />{' '}
            {loading ? t('sharing.detecting') : t('sharing.detect')}
          </button>
          <button
            type='button'
            className={S.sharingLinkBtn}
            aria-expanded={showManual}
            onClick={() => setShowManual(v => !v)}
          >
            {t('sharing.enterManually')}
          </button>
        </div>
      )}

      {showManual && !location && (
        <form className={S.sharingManual} onSubmit={handleManualSubmit}>
          <input
            type='number'
            step='any'
            className={S.sharingCoordInput}
            aria-label={t('sharing.latitude')}
            // Same aria-label + title + placeholder trio as
            // PropagationPanel/LocationInput.js: the placeholder disappears as
            // soon as the field has content, so it cannot be the only label
            // (WCAG 3.3.2).
            title={t('sharing.latitude')}
            placeholder={t('sharing.latitude')}
            value={manualLat}
            onChange={e => setManualLat(e.target.value)}
          />
          <input
            type='number'
            step='any'
            className={S.sharingCoordInput}
            aria-label={t('sharing.longitude')}
            title={t('sharing.longitude')}
            placeholder={t('sharing.longitude')}
            value={manualLon}
            onChange={e => setManualLon(e.target.value)}
          />
          <button type='submit' className={S.sharingLinkBtn}>
            {t('sharing.setLocation')}
          </button>
        </form>
      )}

      {/* Live region rendered UNCONDITIONALLY, with only its text conditional.
          A role='status' element inserted into the DOM with its message
          already inside it is not reliably announced — several screen readers
          only speak changes to a region they were already observing — so a
          geolocation refusal or an out-of-range coordinate would be seen and
          not heard. Empty it has no height and no margin of its own; the one
          real cost is the parent's 6px flex `gap`, which is the price of the
          announcement working at all. */}
      <p className={S.sharingError} role='status'>
        {error}
      </p>

      {/* Native disclosure: keyboard-operable and announced as expandable with
          no ARIA of our own, and it keeps the list below at full height until
          somebody actually wants to read this. */}
      <details className={S.sharingDetails}>
        <summary>{t('sharing.detailsSummary')}</summary>
        <p>{t('sharing.fieldsIntro')}</p>
        {/* Driven by the payload builder's own field list rather than a second
            copy of it: a field added to HEARD_PAYLOAD_FIELDS without a
            translation renders as the raw key path here, which is visible,
            instead of quietly leaving the disclosure incomplete. */}
        <ul>
          {HEARD_PAYLOAD_FIELDS.map(field => (
            <li key={field}>{t(`sharing.fields.${field}`)}</li>
          ))}
        </ul>
        <p>{t('sharing.stationNote')}</p>
        <p>{t('sharing.permanent', { days: retentionDays })}</p>
      </details>
    </section>
  );
}
