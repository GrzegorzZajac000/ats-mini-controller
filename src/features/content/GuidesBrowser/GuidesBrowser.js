'use client';

import { ArrowRight, ChevronRight, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslations } from 'next-intl';
import { DEVICE_IDS, DEVICE_LABELS } from '@/content/devices';
import normalize from '@/functions/search/normalize';
import SponsorCard from '@/shell/SponsorCard/SponsorCard';
import Button from '@/ui/Button/Button';
import FilterChips from '@/ui/FilterChips/FilterChips';
import Input from '@/ui/Input/Input';
import GuideCard from '../GuideCard/GuideCard';
import { sectionIcon } from '../GuideCard/sectionIcons';
import S from './GuidesBrowser.module.scss';

const FEATURED_SECTIONS = 3;
const CARDS_PER_SECTION = 3;

/**
 * The guides hub's browsing part: a topic
 * filter (radiogroup chips), a search over titles and summaries, the first
 * sections as card grids and the rest as "More topics" rows. Choosing a topic
 * (a chip, a row, "All N guides") shows all of its guides. A second chip
 * row narrows everything to one device (ATS Mini or RTL-SDR); topics without
 * a guide for it drop out of the topic row. Everything is prerendered;
 * filtering only hides what does not match.
 */
export default function GuidesBrowser({ sections, articles, lang }) {
  const t = useTranslations('Content');
  const [topic, setTopic] = useState('all');
  const [device, setDevice] = useState('all');
  const [query, setQuery] = useState('');
  const q = normalize(useDeferredValue(query));

  const forDevice = id => (id === 'all' ? articles : articles.filter(a => a.devices?.includes(id)));
  const visible = forDevice(device);
  const bySection = id => visible.filter(a => a.section === id);
  const matches = q ? visible.filter(a => normalize(`${a.title} ${a.summary} ${(a.devices ?? []).map(d => DEVICE_LABELS[d]).join(' ')}`).includes(q)) : null;
  const choose = id => {
    setTopic(id);
    setQuery('');
  };
  const chooseDevice = id => {
    setDevice(id);
    // A topic with no guide for this device would show an empty page.
    if (!forDevice(id).some(a => a.section === topic)) setTopic('all');
  };

  const card = a => (
    <li key={a.slug}>
      <GuideCard
        article={a}
        topicLabel={a.topicLabel}
        minutesLabel={t('readTime', { minutes: a.minutes })}
        readLabel={t('readGuide')}
        devicesLabel={t('devices.label')}
        lang={a.lang}
      />
    </li>
  );

  const sectionBlock = (section, list, { limit, withSponsor = false } = {}) => (
    <section key={section.id} className={S.section} aria-labelledby={`topic-${section.id}`}>
      <div className={S.sectionHeader}>
        <h2 id={`topic-${section.id}`} className={S.sectionTitle} lang={lang}>{section.title}</h2>
        <span className={S.count} aria-hidden="true">{list.length}</span>
        {limit && list.length > limit && (
          <Button variant="ghost" size="sm" icon={ArrowRight} className={S.allLink} onClick={() => choose(section.id)}>
            {t('guides.allInSection', { count: list.length })}
          </Button>
        )}
      </div>
      <ul className={S.grid}>
        {(limit ? list.slice(0, limit) : list).map(card)}
        {withSponsor && <li className={S.sponsor}><SponsorCard titleAs="h3" /></li>}
      </ul>
    </section>
  );

  const withGuides = sections.filter(s => bySection(s.id).length > 0);
  const featured = withGuides.slice(0, FEATURED_SECTIONS);
  const more = withGuides.slice(FEATURED_SECTIONS);

  let body;
  if (matches) {
    const groups = withGuides.map(s => [s, matches.filter(a => a.section === s.id)]).filter(([, list]) => list.length);
    body = groups.length
      ? groups.map(([s, list]) => sectionBlock(s, list))
      : <p className={S.empty}>{t('guides.noMatch', { query })}</p>;
  } else if (topic !== 'all') {
    const section = sections.find(s => s.id === topic);
    body = section ? sectionBlock(section, bySection(section.id)) : null;
  } else {
    body = (
      <>
        {featured.map((s, i) => sectionBlock(s, bySection(s.id), { limit: CARDS_PER_SECTION, withSponsor: i === 0 && bySection(s.id).length < CARDS_PER_SECTION }))}
        {more.length > 0 && (
          <section className={S.section} aria-labelledby="topic-more">
            <h2 id="topic-more" className={S.sectionTitle}>{t('guides.moreTopics')}</h2>
            <ul className={S.moreList}>
              {more.map(s => {
                const Icon = sectionIcon(s.id);
                const count = bySection(s.id).length;
                return (
                  <li key={s.id}>
                    <button type="button" className={S.moreRow} onClick={() => choose(s.id)}>
                      <Icon className={S.moreIcon} aria-hidden="true" />
                      <span className={S.moreLabel}><span lang={lang}>{s.title}</span> · {t('guides.guideCount', { count })}</span>
                      <ChevronRight className={S.moreIcon} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </>
    );
  }

  const shown = matches ? matches.length : topic === 'all' ? visible.length : bySection(topic).length;
  const filtered = Boolean(q) || topic !== 'all' || device !== 'all';

  return (
    <div className={S.browser}>
      <div className={S.controls}>
        <FilterChips
          label={t('guides.device')}
          value={device}
          onChange={chooseDevice}
          options={[
            { value: 'all', label: t('guides.allDevices'), count: articles.length },
            ...DEVICE_IDS.map(id => ({ value: id, label: DEVICE_LABELS[id], count: forDevice(id).length })),
          ]}
          className={S.deviceChips}
        />
        <FilterChips
          label={t('guides.topic')}
          value={matches ? 'all' : topic}
          onChange={choose}
          options={[
            { value: 'all', label: t('guides.all'), count: visible.length },
            ...withGuides.map(s => ({ value: s.id, label: s.title })),
          ]}
          className={S.chips}
        />
        <Input
          icon={Search}
          type="search"
          aria-label={t('guides.searchLabel')}
          placeholder={t('guides.searchPlaceholder', { count: articles.length })}
          value={query}
          onChange={e => setQuery(e.target.value)}
          className={S.search}
        />
      </div>
      <p className={S.srOnly} role="status">{filtered ? t('guides.shown', { count: shown }) : ''}</p>
      {body}
    </div>
  );
}
