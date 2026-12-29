import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { MapPin, Locate, X } from 'lucide-react';
import S from './PropagationPanel.module.scss';

export default function LocationInput({
  location,
  loading,
  error,
  onDetect,
  onManual,
  onClear,
}) {
  const t = useTranslations('PropagationPanel');
  const [manualLat, setManualLat] = useState('');
  const [manualLon, setManualLon] = useState('');
  const [showManual, setShowManual] = useState(false);

  const handleManualSubmit = (e) => {
    e.preventDefault();
    if (onManual(manualLat, manualLon)) {
      setShowManual(false);
      setManualLat('');
      setManualLon('');
    }
  };

  return (
    <div className={S.widget}>
      <h4 className={S.widgetTitle}>
        <MapPin size={14} />
        {t('location.title')}
      </h4>
      {location ? (
        <div className={S.locationInfo}>
          <span className={S.value}>
            {location.latitude.toFixed(2)}°, {location.longitude.toFixed(2)}°
            <small className={S.label}> ({location.source})</small>
          </span>
          <button className={S.linkBtn} onClick={onClear}>
            <X size={12} /> {t('location.clear')}
          </button>
        </div>
      ) : (
        <div className={S.locationActions}>
          <button
            className={S.actionBtn}
            onClick={onDetect}
            disabled={loading}
          >
            <Locate size={14} />
            {loading ? t('location.detecting') : t('location.autoDetect')}
          </button>
          <button
            className={S.linkBtn}
            onClick={() => setShowManual(!showManual)}
          >
            {t('location.enterManually')}
          </button>
        </div>
      )}
      {showManual && !location && (
        <form className={S.manualForm} onSubmit={handleManualSubmit}>
          <input
            type="number"
            step="any"
            aria-label={t('location.latitudeTitle')}
            title={t('location.latitudeTitle')}
            placeholder={t('location.latitudePlaceholder')}
            value={manualLat}
            onChange={(e) => setManualLat(e.target.value)}
            className={S.coordInput}
          />
          <input
            type="number"
            step="any"
            aria-label={t('location.longitudeTitle')}
            title={t('location.longitudeTitle')}
            placeholder={t('location.longitudePlaceholder')}
            value={manualLon}
            onChange={(e) => setManualLon(e.target.value)}
            className={S.coordInput}
          />
          <button type="submit" className={S.actionBtn}>
            {t('location.set')}
          </button>
        </form>
      )}
      {error && <div className={S.error}>{error}</div>}
    </div>
  );
}
