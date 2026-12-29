'use client';

import { ChevronDown, List } from 'lucide-react';
import { useEffect, useState } from 'react';
import useDisclosure from '@/ui/Disclosure/useDisclosure';
import cx from '@/ui/cx';
import S from './TableOfContents.module.scss';

// A heading counts as "being read" once it passes this far below the top
// (the sticky header is 64 px).
const OFFSET = 96;

function useActiveHeading(ids) {
  const [active, setActive] = useState(ids[0] ?? null);
  useEffect(() => {
    if (!ids.length) return undefined;
    let frame = 0;
    const measure = () => {
      frame = 0;
      let current = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= OFFSET) current = id;
      }
      // At the very bottom the last section is the one on screen, however short.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = ids.at(-1);
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [ids]);
  return active;
}

/**
 * "On this page" (a sticky card beside the article; on phones a
 * disclosure above the text, "On this page · 7 sections"). The link for the
 * section being read carries aria-current="location" and an accent edge, not
 * colour alone. `numbered` prefixes 1., 2. … (the legal documents).
 *
 * `variant`: 'sidebar' is the desktop card (with `children` under it, a tool
 * card say), shown from 1280 px; 'inline' is the disclosure, shown below. A
 * page renders one of each where it wants them; CSS shows one at a time.
 */
export default function TableOfContents({ items, title, mobileLabel, numbered = false, variant = 'sidebar', className, children }) {
  const ids = items.map(item => item.id);
  const active = useActiveHeading(ids);
  const { open, close, triggerProps, panelProps } = useDisclosure();
  if (!items.length) return null;

  const list = onNavigate => (
    <ol className={cx(S.list, numbered && S.numbered)}>
      {items.map(item => (
        <li key={item.id}>
          <a
            href={`#${item.id}`}
            className={cx(S.link, item.id === active && S.current)}
            aria-current={item.id === active ? 'location' : undefined}
            onClick={onNavigate}
          >
            {item.text}
          </a>
        </li>
      ))}
    </ol>
  );

  if (variant === 'inline') {
    return (
      <nav aria-label={title} className={cx(S.mobile, className)}>
        <button type="button" className={S.trigger} {...triggerProps}>
          <List className={S.triggerIcon} aria-hidden="true" />
          <span className={S.triggerLabel}>{mobileLabel}</span>
          <ChevronDown className={cx(S.chevron, open && S.open)} aria-hidden="true" />
        </button>
        <div {...panelProps} className={S.panel}>{list(() => close())}</div>
      </nav>
    );
  }
  return (
    <div className={cx(S.desktop, className)}>
      <nav aria-label={title} className={S.card}>
        <p className={S.heading} aria-hidden="true">{title}</p>
        {list()}
      </nav>
      {children}
    </div>
  );
}
