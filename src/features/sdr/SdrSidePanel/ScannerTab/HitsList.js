'use client';

// App code (not a port).

import { BookmarkPlus, FileDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatFreqGrouped } from '@/functions/sdrFormat';
import IconButton from '@/ui/IconButton/IconButton';
import { nextIndex } from '@/ui/rovingFocus';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import { useSdr } from '../../SdrProvider/SdrProvider';
import { useScanHits } from '../../useScan';
import { useSdrFormat } from '../../useSdrFormat';
import S from './ScannerTab.module.scss';

/**
 * The session's hits: newest first, each with
 * its UTC time, frequency and level and "Save … as a bookmark"; the CSV
 * export beside the heading. Not a live region (a hit is announced by the
 * hold itself); the service keeps at most 500.
 *
 * A Save outside the tab's own focus rescue: when its hit goes (the cap
 * drops the oldest, another stick's profile clears the list) focus goes to
 * the Save now in its place, else the one before, else the heading
 * (tabIndex -1), never <body>. Focus the user moved away is left alone.
 *
 * The list is ONE tab stop (up to 500 Saves would otherwise be 500): the
 * Save last focused is in the tab order, ↑/↓ and Home/End move between the
 * Saves, Tab leaves the list. The stop is kept by hit, so a new hit on top
 * does not move it; when its hit goes, the first Save takes over.
 */
export default function HitsList({ onSave }) {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrScanner');
  const { service } = useSdr();
  const hits = useScanHits();
  const ids = useId();
  const headingId = `${ids}-hits`;
  const emptyId = `${ids}-hits-empty`;
  const keysId = `${ids}-hits-keys`;
  const newestFirst = [...hits].reverse();
  const sectionRef = useRef(null);
  const headingRef = useRef(null);
  // The focused Save: its hit and its place in the list (newest first).
  const focused = useRef(null);
  // The hit whose Save is the list's tab stop.
  const [stopId, setStopId] = useState(null);
  const stop = newestFirst.some(hit => hit.id === stopId) ? stopId : newestFirst[0]?.id;

  useLayoutEffect(() => {
    const was = focused.current;
    const section = sectionRef.current;
    if (!was || !section) return;
    const saves = [...section.querySelectorAll('[data-hit-save]')];
    const still = saves.findIndex(el => el.dataset.hitSave === was.id);
    if (still !== -1) {
      was.index = still;
      return;
    }
    focused.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (saves[Math.min(was.index, saves.length - 1)] ?? headingRef.current)?.focus();
  }, [hits]);

  const onFocus = event => {
    const id = event.target.dataset?.hitSave;
    if (!id) return;
    setStopId(id);
    const saves = [...sectionRef.current.querySelectorAll('[data-hit-save]')];
    focused.current = { id, index: saves.indexOf(event.target) };
  };
  const onKeyDown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const saves = [...sectionRef.current.querySelectorAll('[data-hit-save]')];
    const current = saves.indexOf(event.target);
    if (current === -1) return;
    const to = nextIndex(event.key, current, saves.map(() => true), 'vertical');
    if (to === null) return;
    event.preventDefault();
    saves[to].focus();
  };
  const onBlur = event => {
    // Switching apps: keep it, the hit may still go while the page is away.
    if (!document.hasFocus()) return;
    // Focus moved on (or left for <body> by itself): nothing to rescue.
    if (event.target.isConnected) focused.current = null;
  };

  return (
    <section ref={sectionRef} className={S.section} aria-labelledby={headingId}>
      <div className={S.sectionHead}>
        <h3 id={headingId} ref={headingRef} tabIndex={-1} className={S.sectionTitle}>
          {t('hits.title')} <span className={S.count}>{hits.length}</span>
        </h3>
        <IconButton
          icon={FileDown}
          label={t('hits.export')}
          aria-disabled={hits.length === 0 ? 'true' : undefined}
          aria-describedby={hits.length === 0 ? emptyId : undefined}
          className={hits.length === 0 ? S.blocked : undefined}
          onClick={() => { if (hits.length > 0) service?.exportScanHits(); }}
        />
      </div>
      {hits.length === 0 ? (
        <p id={emptyId} className={S.hint}>{t('hits.empty')}</p>
      ) : (
        <>
        <VisuallyHidden id={keysId}>{t('hits.keys')}</VisuallyHidden>
        <ul className={S.hits} aria-label={t('hits.list')} aria-describedby={keysId} onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown}>
          {newestFirst.map(hit => {
            const freq = formatFreqGrouped(hit.freqHz);
            return (
              <li key={hit.id} className={S.hit}>
                <span className={S.mono}>{String(hit.at).slice(11, 19)}</span>
                <span className={S.mono}>{freq}</span>
                <span className={S.mono}>{fmt.signed(hit.dbfs)}</span>
                {hit.label && <span className={S.hitLabel}>{hit.label}</span>}
                <IconButton
                  icon={BookmarkPlus}
                  size="sm"
                  label={t('hits.save', { freq: `${fmt.freqMhzExact(hit.freqHz)} MHz` })}
                  className={S.hitSave}
                  data-hit-save={hit.id}
                  tabIndex={hit.id === stop ? 0 : -1}
                  onClick={() => onSave(hit)}
                />
              </li>
            );
          })}
        </ul>
        </>
      )}
    </section>
  );
}
