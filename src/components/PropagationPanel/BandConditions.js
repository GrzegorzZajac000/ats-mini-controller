import { useTranslations } from 'next-intl';
import S from './PropagationPanel.module.scss';

const CONDITION_CLASS = {
  Good: 'condGood',
  Fair: 'condFair',
  Poor: 'condPoor',
};

export default function BandConditions({ bands }) {
  const t = useTranslations('PropagationPanel');
  if (!bands?.length) return null;

  const dayBands = bands.filter((b) => b.time === 'day');
  // Pair day/night by band name, not array position — the hamqsl XML does
  // not guarantee both sections list bands in the same order.
  const nightByName = new Map(
    bands.filter((b) => b.time === 'night').map((b) => [b.name, b])
  );

  return (
    <div className={S.widget}>
      <h4 className={S.widgetTitle}>{t('bandConditions.title')}</h4>
      <table className={S.bandTable}>
        <thead>
          <tr>
            <th>{t('bandConditions.band')}</th>
            <th>{t('bandConditions.day')}</th>
            <th>{t('bandConditions.night')}</th>
          </tr>
        </thead>
        <tbody>
          {dayBands.map((band) => {
            const night = nightByName.get(band.name);
            return (
              <tr key={band.name}>
                <td>{band.name}</td>
                <td className={S[CONDITION_CLASS[band.condition]]}>
                  {band.condition}
                </td>
                <td className={S[CONDITION_CLASS[night?.condition]]}>
                  {night?.condition ?? '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
