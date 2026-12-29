import { useTranslations } from 'next-intl';
import S from './PropagationPanel.module.scss';

export default function SolarWidget({ data }) {
  const t = useTranslations('PropagationPanel');
  if (!data) return null;

  const items = [
    { label: t('solar.sfi'), value: data.solarFlux },
    { label: t('solar.sn'), value: data.sunspots },
    { label: t('solar.aIndex'), value: data.aIndex },
    { label: t('solar.kIndex'), value: data.kIndex },
    { label: t('solar.xray'), value: data.xray },
    { label: t('solar.geomag'), value: data.geomagField },
    {
      label: t('solar.solarWind'),
      value: data.solarWind
        ? t('solar.solarWindValue', { speed: data.solarWind })
        : null,
    },
    { label: t('solar.sigNoise'), value: data.signalNoise },
  ];

  return (
    <div className={S.widget}>
      <h4 className={S.widgetTitle}>{t('solar.title')}</h4>
      <div className={S.solarGrid}>
        {items.map(({ label, value }) => (
          <div key={label} className={S.solarItem}>
            <span className={S.label}>{label}</span>
            <span className={S.value}>{value ?? '—'}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
