import { useTranslations } from 'next-intl';
import S from './PropagationPanel.module.scss';

const LOCATION_LABEL_KEYS = {
  northern_hemi: 'northernHemi',
  europe: 'europe',
  north_america: 'northAmerica',
  europe_6m: 'europe6m',
  europe_4m: 'europe4m',
};

const NAME_LABEL_KEYS = {
  'vhf-aurora': 'vhfAurora',
  'E-Skip': 'eSkip',
};

export default function VhfConditions({ conditions }) {
  const t = useTranslations('PropagationPanel');
  if (!conditions?.length) return null;

  const nameLabel = (name) =>
    NAME_LABEL_KEYS[name]
      ? t(`vhfConditions.nameLabels.${NAME_LABEL_KEYS[name]}`)
      : name;
  const locationLabel = (location) =>
    LOCATION_LABEL_KEYS[location]
      ? t(`vhfConditions.locationLabels.${LOCATION_LABEL_KEYS[location]}`)
      : location;
  const locationTitle = (location) =>
    LOCATION_LABEL_KEYS[location]
      ? t(`vhfConditions.locationTitles.${LOCATION_LABEL_KEYS[location]}`)
      : location;

  return (
    <div className={S.widget}>
      <h4 className={S.widgetTitle}>{t('vhfConditions.title')}</h4>
      <div className={S.vhfList}>
        {conditions.map((c, i) => (
          <div key={i} className={S.vhfItem}>
            <span className={S.label}>
              {nameLabel(c.name)}
              {c.location && (
                <span title={locationTitle(c.location)}>{` (${locationLabel(c.location)})`}</span>
              )}
            </span>
            <span
              className={
                c.condition === 'Band Closed' ? S.condPoor : S.condGood
              }
            >
              {c.condition}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
