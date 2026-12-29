import { useTranslations } from 'next-intl';
import S from './PropagationPanel.module.scss';

export default function WeatherWidget({ data, loading }) {
  const t = useTranslations('PropagationPanel');
  if (loading)
    return (
      <div className={S.widget}>
        <span className={S.loading}>{t('weather.loading')}</span>
      </div>
    );
  if (!data) return null;

  const items = [
    {
      label: t('weather.temperature'),
      value:
        data.temperature != null
          ? data.feelsLike != null
            ? t('weather.temperatureFeelsLikeValue', {
                temp: data.temperature,
                feels: data.feelsLike,
              })
            : t('weather.temperatureValue', { temp: data.temperature })
          : null,
    },
    {
      label: t('weather.humidity'),
      value:
        data.humidity != null
          ? t('weather.humidityValue', { value: data.humidity })
          : null,
    },
    {
      label: t('weather.pressure'),
      value:
        data.pressure != null
          ? t('weather.pressureValue', { value: data.pressure })
          : null,
    },
    {
      label: t('weather.cloudCover'),
      value:
        data.cloudCover != null
          ? t('weather.cloudCoverValue', { value: data.cloudCover })
          : null,
    },
    {
      label: t('weather.wind'),
      value:
        data.windSpeed != null
          ? t('weather.windValue', { value: data.windSpeed })
          : null,
    },
  ];

  return (
    <div className={S.widget}>
      <h4 className={S.widgetTitle}>{t('weather.title')}</h4>
      <div className={S.weatherGrid}>
        {items.map(({ label, value }) => (
          <div key={label} className={S.weatherItem}>
            <span className={S.label}>{label}</span>
            <span className={S.value}>{value ?? '—'}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
