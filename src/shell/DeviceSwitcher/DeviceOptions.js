'use client';

import { Check, Radio, Satellite } from 'lucide-react';
import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import cx from '@/ui/cx';
import { nextIndex } from '@/ui/rovingFocus';
import { DEVICE_FAMILIES } from '@/devices/families';
import { switchDeviceFamily } from '../deviceFamily';
import { useDeviceFamily } from '../deviceFamilyStore';
import S from './DeviceSwitcher.module.scss';

// The family table names its icon; the component is resolved here, so
// families.js stays data.
const ICONS = { radio: Radio, satellite: Satellite };

/**
 * The device choices,
 * shared by the header's device switcher and the mobile More
 * sheet. A radiogroup: the checked option is the active receiver family.
 * Choosing one switches the family (the other receiver disconnects first)
 * and persists the selection; `onChoose` then closes the surrounding menu.
 * One radio per row of the family table (src/devices/families.js, the
 * default of `families`); `subtitle` describes the ATS row (its firmware),
 * `sdrSubtitle` the RTL-SDR one (its stick), else a family's own
 * description.
 */
export default function DeviceOptions({ labelledBy, idBase, subtitle, sdrSubtitle, onChoose, families = DEVICE_FAMILIES }) {
  const t = useTranslations('AppShell.device');
  const family = useDeviceFamily();
  const refs = useRef([]);
  const subtitles = { ats: subtitle, rtlsdr: sdrSubtitle };
  const options = families.map(entry => ({
    key: entry.id,
    title: t(entry.titleKey),
    badge: entry.badgeKey ? t(entry.badgeKey) : null,
    subtitle: subtitles[entry.id] ?? (entry.descriptionKey ? t(entry.descriptionKey) : undefined),
    icon: ICONS[entry.icon] ?? Radio,
    selected: family === entry.id,
  }));
  const onKeyDown = event => {
    const from = refs.current.indexOf(document.activeElement);
    const to = nextIndex(event.key, Math.max(0, from), options.map(() => true), 'vertical');
    if (to === null) return;
    event.preventDefault();
    refs.current[to]?.focus();
  };
  const choose = option => {
    // Not awaited: the family store flips synchronously (the checked state
    // follows at once) while the disconnect/profile switch settles; the
    // menu closes over it.
    switchDeviceFamily(option.key);
    onChoose?.();
  };
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className={S.options} onKeyDown={onKeyDown}>
      {options.map((option, i) => {
        const Icon = option.icon;
        const id = `${idBase}-${option.key}`;
        return (
          <div
            key={option.key}
            ref={el => { refs.current[i] = el; }}
            role="radio"
            aria-checked={option.selected}
            aria-labelledby={`${id}-title`}
            aria-describedby={id}
            tabIndex={option.selected ? 0 : -1}
            className={cx(S.option, option.selected && S.selected)}
            onClick={() => choose(option)}
            onKeyDown={event => {
              if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                choose(option);
              }
            }}
          >
            <span className={S.iconTile} aria-hidden="true"><Icon className={S.icon} /></span>
            <span className={S.text}>
              <span className={S.title} id={`${id}-title`}>
                {option.title}
                {/* Inside the title, after a space: the tag is part of the name. */}
                {option.badge && <>{' '}<span className={S.tag}>{option.badge}</span></>}
              </span>
              <span className={S.subtitle} id={id}>{option.subtitle}</span>
            </span>
            {option.selected && <Check className={S.check} aria-hidden="true" />}
          </div>
        );
      })}
    </div>
  );
}
