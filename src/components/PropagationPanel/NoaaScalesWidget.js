import { useLocale, useTranslations } from 'next-intl';
import S from './PropagationPanel.module.scss';

// NOAA severity → the panel's condition colors: 0 = quiet (good),
// 1–2 = minor/moderate (fair), 3+ = strong or worse (poor).
function scaleClass(n) {
  if (n == null) return '';
  if (n === 0) return S.condGood;
  if (n <= 2) return S.condFair;
  return S.condPoor;
}

export default function NoaaScalesWidget({ data }) {
  const t = useTranslations('PropagationPanel');
  const locale = useLocale();
  if (!data) return null;
  const { current, forecast } = data;

  const fmtDate = (iso) => {
    if (!iso) return '—';
    try {
      return new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale, {
        day: '2-digit',
        month: '2-digit',
        timeZone: 'UTC',
      });
    } catch {
      return iso;
    }
  };

  const scaleValue = (prefix, n) => (n != null ? `${prefix}${n}` : '—');

  return (
    <div className={S.widget}>
      <h4 className={S.widgetTitle}>{t('noaaScales.title')}</h4>

      {current && (
        <div className={S.scalesNow}>
          <div className={S.scalesNowItem} title={t('noaaScales.rTitle')}>
            <span className={S.label}>{t('noaaScales.rLabel')}</span>
            <span className={`${S.value} ${scaleClass(current.r.scale)}`}>
              {scaleValue('R', current.r.scale)}
            </span>
          </div>
          <div className={S.scalesNowItem} title={t('noaaScales.sTitle')}>
            <span className={S.label}>{t('noaaScales.sLabel')}</span>
            <span className={`${S.value} ${scaleClass(current.s.scale)}`}>
              {scaleValue('S', current.s.scale)}
            </span>
          </div>
          <div className={S.scalesNowItem} title={t('noaaScales.gTitle')}>
            <span className={S.label}>{t('noaaScales.gLabel')}</span>
            <span className={`${S.value} ${scaleClass(current.g.scale)}`}>
              {scaleValue('G', current.g.scale)}
            </span>
          </div>
        </div>
      )}

      {forecast.length > 0 && (
        <table className={S.bandTable}>
          <thead>
            <tr>
              <th>{t('noaaScales.day')}</th>
              <th title={t('noaaScales.rForecastTitle')}>{t('noaaScales.rLabel')}</th>
              <th title={t('noaaScales.sForecastTitle')}>{t('noaaScales.sLabel')}</th>
              <th title={t('noaaScales.gForecastTitle')}>{t('noaaScales.gLabel')}</th>
            </tr>
          </thead>
          <tbody>
            {forecast.map((d, i) => (
              <tr key={`${d.date}-${i}`}>
                <td>{fmtDate(d.date)}</td>
                {/* Forecast days carry probabilities for R/S and a scale for G. */}
                <td
                  className={scaleClass(d.r.scale)}
                  title={
                    d.r.minorProb != null
                      ? t('noaaScales.rProbTitle', { minor: d.r.minorProb, major: d.r.majorProb ?? 0 })
                      : undefined
                  }
                >
                  {d.r.scale != null
                    ? `R${d.r.scale}`
                    : d.r.minorProb != null
                      ? `${d.r.minorProb}%`
                      : '—'}
                </td>
                <td className={scaleClass(d.s.scale)}>
                  {d.s.scale != null
                    ? `S${d.s.scale}`
                    : d.s.prob != null
                      ? `${d.s.prob}%`
                      : '—'}
                </td>
                <td className={scaleClass(d.g.scale)}>{scaleValue('G', d.g.scale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
