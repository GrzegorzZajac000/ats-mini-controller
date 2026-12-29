'use client';

import { useTranslations } from 'next-intl';
import Segmented from '@/ui/Segmented/Segmented';
import useAppearance from '../appearance/useAppearance';

/** System / Light / Dark, in the footer, drawer and More sheet. */
export default function AppearanceSegmented({ className }) {
  const t = useTranslations('Appearance');
  const { preference, setPreference } = useAppearance();
  return (
    <Segmented
      label={t('label')}
      value={preference}
      onChange={setPreference}
      className={className}
      options={[
        { value: 'system', label: t('system') },
        { value: 'light', label: t('light') },
        { value: 'dark', label: t('dark') },
      ]}
    />
  );
}
