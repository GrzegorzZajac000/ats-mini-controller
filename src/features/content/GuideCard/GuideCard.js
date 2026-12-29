import { ArrowRight, Clock } from 'lucide-react';
import { Link } from '@/i18n/navigation';
import Badge from '@/ui/Badge/Badge';
import { DEVICE_LABELS } from '@/content/devices';
import cx from '@/ui/cx';
import { DefaultSectionIcon, SECTION_ICONS } from './sectionIcons';
import S from './GuideCard.module.scss';

/**
 * One guide on the hub: the whole card is one link — the
 * title, stretched over the card with ::after — so it is a single Tab stop
 * whose name is the title; "Read guide" is decoration. The focus ring is the
 * card's (focus-within). The device tags (ATS Mini, RTL-SDR) are a labelled
 * list under the summary: plain text, never colour alone.
 */
export default function GuideCard({ article, topicLabel, minutesLabel, readLabel, devicesLabel, lang, headingLevel = 3, className }) {
  const Heading = `h${headingLevel}`;
  const Icon = SECTION_ICONS[article.section] ?? DefaultSectionIcon;
  return (
    <div className={cx(S.card, className)} lang={lang}>
      <div className={S.top}>
        <span className={S.iconTile} aria-hidden="true"><Icon className={S.icon} /></span>
        {topicLabel && <Badge className={S.topic}>{topicLabel}</Badge>}
      </div>
      <Heading className={S.title}>
        <Link href={`/guides/${article.slug}`} className={S.link} prefetch={false}>{article.title}</Link>
      </Heading>
      <p className={S.summary}>{article.summary}</p>
      {article.devices?.length > 0 && (
        <ul className={S.devices} aria-label={devicesLabel}>
          {article.devices.map(id => <li key={id}><Badge tone="accent">{DEVICE_LABELS[id]}</Badge></li>)}
        </ul>
      )}
      <div className={S.footer} aria-hidden="true">
        <span className={S.meta}><Clock className={S.metaIcon} />{minutesLabel}</span>
        <span className={S.read}>{readLabel}<ArrowRight className={S.metaIcon} /></span>
      </div>
    </div>
  );
}
