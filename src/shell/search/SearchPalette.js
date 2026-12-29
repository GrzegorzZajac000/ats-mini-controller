'use client';

import {
  ArrowLeft, Bookmark, BookOpen, ExternalLink, FileText, Keyboard, Moon, Radio, Search, ShoppingBag, Sparkles, Sun, SunMoon, Wrench, X,
} from 'lucide-react';
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { formatFrequencyForMode } from '@/const/bands';
import normalize from '@/functions/search/normalize';
import parseFrequencyQuery from '@/functions/search/parseFrequencyQuery';
import { prepare, rank } from '@/functions/search/rank';
import { useRouter } from '@/i18n/navigation';
import eibiService from '@/services/EibiService';
import IconButton from '@/ui/IconButton/IconButton';
import Kbd from '@/ui/Kbd/Kbd';
import VisuallyHidden from '@/ui/VisuallyHidden/VisuallyHidden';
import useDialog from '@/ui/Dialog/useDialog';
import cx from '@/ui/cx';
import useAppearance from '../appearance/useAppearance';
import { DEVICE_FAMILY_RTL_SDR, readDeviceFamily, useDeviceFamily } from '../deviceFamilyStore';
import { getSearchTuneHandler, useSearchSources, useSearchTuner } from './searchSources';
import S from './SearchPalette.module.scss';

const LIMITS = { tune: 1, actions: 6, pages: 6, memory: 5, bookmarks: 6, stations: 8, guides: 6, gear: 3, resources: 4 };
const ORDER = ['tune', 'actions', 'pages', 'memory', 'bookmarks', 'stations', 'guides', 'gear', 'resources'];
const GROUP_OF = { page: 'pages', guide: 'guides', gear: 'gear', resource: 'resources' };
// What the page's registered groups hold (an item may bring its own icon).
const KIND_OF_GROUP = { actions: 'action', memory: 'memory', bookmarks: 'bookmark' };
const ICONS = {
  page: FileText, guide: BookOpen, gear: ShoppingBag, resource: ExternalLink, station: Radio, tune: Radio, memory: Radio, bookmark: Bookmark, action: Wrench,
};

// EiBi lists one line per broadcast; the palette wants one entry per station
// and frequency. Prepared once per list (the list is replaced, never mutated).
const stationCache = new WeakMap();
function prepareStations(list) {
  if (!Array.isArray(list) || !list.length) return [];
  if (stationCache.has(list)) return stationCache.get(list);
  const seen = new Set();
  const out = [];
  for (const s of list) {
    if (!s?.station || !s.freqKHz) continue;
    const key = `${s.freqKHz}|${s.station}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(prepare({
      id: `station:${key}`,
      kind: 'station',
      title: s.station,
      subtitle: [`${s.freqKHz} kHz`, s.language, s.target].filter(Boolean).join(' · '),
      keywords: [String(s.freqKHz), s.itu].filter(Boolean),
      freqHz: s.freqHz ?? s.freqKHz * 1000,
      mode: s.mode ?? 'AM',
    }));
  }
  stationCache.set(list, out);
  return out;
}

async function loadIndex(locale) {
  const mod = await import(`@/search/index.${locale}.json`);
  return (mod.default ?? mod).items.map(prepare);
}

/**
 * The ⌘K search palette: pages, guides, gear and resources from the build's
 * index, EiBi stations already on this device (never downloaded for this),
 * and whatever the page on screen registered (the controller: memory slots,
 * its tools, tuning; the RTL-SDR workspace: bookmarks and scenes, its tools,
 * tuning). A number is a frequency: "9580", "9.58 MHz" or "103.9" offers
 * "Tune to"; a registered tuner brings its own parser and title ("145.5 MHz
 * nfm" → "Tune VFO A to 145.500 MHz, NFM"). With RTL-SDR selected and no
 * tuner on the page (a content page), there is no "Tune to" and a station
 * opens the controller page. Combobox + grouped listbox (WAI-ARIA 1.2): focus
 * stays in the field, arrows move the active option (aria-activedescendant),
 * Enter opens it, Escape closes; the count is announced politely. Phones
 * get the whole screen, a back button
 * and a clear button instead of key hints: no Esc cap, no ↵, no footer.
 */
// The pages only the ATS Mini's menus offer (navConfig's `family: 'ats'`
// items; search.test.js pins the two lists equal). Not imported from
// navConfig: this lazy chunk importing an initial-load module re-split the
// pages' shared chunks and put ~5 KB of overlay CSS on every page.
const ATS_ONLY_HREFS = ['/firmware'];

export default function SearchPalette({ open, onClose }) {
  const t = useTranslations('AppShell');
  const locale = useLocale();
  const router = useRouter();
  const ids = useId();
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const { dialogRef, onBackdropPointerDown, onBackdropClick } = useDialog(open, onClose, { initialFocusRef: inputRef });
  const { preference, setPreference } = useAppearance();
  const sources = useSearchSources();
  const tuner = useSearchTuner();
  const family = useDeviceFamily();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [index, setIndex] = useState([]);
  const [stations, setStations] = useState([]);
  const [wasOpen, setWasOpen] = useState(false);
  const deferred = useDeferredValue(query);

  // Every opening starts empty.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      setActive(0);
    }
  }

  useEffect(() => {
    let live = true;
    loadIndex(locale).then(items => { if (live) setIndex(items); }).catch(() => {});
    return () => { live = false; };
  }, [locale]);

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    eibiService.peek().then(list => { if (live) setStations(prepareStations(list)); });
    return () => { live = false; };
  }, [open]);

  // Read at call time: the tuner may have been replaced since the row was
  // made. `entry` (the page parser's result) goes along only when there is
  // one: the ATS handler takes (hz, mode).
  const tune = (hz, mode, ...entry) => {
    const handler = getSearchTuneHandler();
    if (handler) handler(hz, mode, ...entry);
    else if (readDeviceFamily() === DEVICE_FAMILY_RTL_SDR) router.push('/');
    else router.push(`/?f=${hz / 1000}${mode ? `&mode=${mode}` : ''}`);
  };

  const shellActions = useMemo(() => [
    { id: 'shell:shortcuts', kind: 'action', icon: Keyboard, title: t('help.shortcuts'), onSelect: () => eventBus.emit('shortcuts:open') },
    { id: 'shell:welcome', kind: 'action', icon: Sparkles, title: t('help.gettingStarted'), onSelect: () => eventBus.emit('welcome:open') },
    ...[['light', Sun, 'themeLight'], ['dark', Moon, 'themeDark'], ['system', SunMoon, 'themeSystem']]
      .filter(([value]) => value !== preference)
      .map(([value, icon, key]) => ({ id: `shell:theme-${value}`, kind: 'action', icon, title: t(`search.actions.${key}`), onSelect: () => setPreference(value) })),
  ].map(prepare), [t, preference, setPreference]);

  const groups = useMemo(() => {
    const q = normalize(deferred);
    const bySource = { actions: [], memory: [], bookmarks: [] };
    for (const source of sources) bySource[source.group]?.push(...source.items.map(item => ({ kind: KIND_OF_GROUP[source.group], ...item })));
    const registered = group => bySource[group].map(prepare);
    const fromIndex = kind => index.filter(p => GROUP_OF[p.item.kind] && p.item.kind === kind);
    const pageActions = registered('actions');
    const hiddenHrefs = family === DEVICE_FAMILY_RTL_SDR ? ATS_ONLY_HREFS : [];
    const replaced = new Set(pageActions.map(p => p.item.replaces).filter(Boolean));
    const pools = {
      // With RTL-SDR selected the site's "Keyboard shortcuts" (the ATS keys)
      // is never offered: the workspace registers its own list.
      actions: [...pageActions, ...shellActions.filter(p => !replaced.has(p.item.id) && !(family === DEVICE_FAMILY_RTL_SDR && p.item.id === 'shell:shortcuts'))],
      // A page of another family's menus (the ATS firmware installer with
      // RTL-SDR selected) is not offered; its URL still works.
      pages: fromIndex('page').filter(p => !hiddenHrefs.some(href => p.item.href === href || p.item.href?.startsWith(`${href}#`))),
      memory: registered('memory'),
      bookmarks: registered('bookmarks'),
      stations,
      guides: fromIndex('guide'),
      gear: fromIndex('gear'),
      resources: fromIndex('resource'),
    };
    const out = [];
    const options = tuner?.options;
    if (options?.parse) {
      // The page's own syntax and wording: the palette only shows it.
      const entry = options.parse(deferred);
      if (entry) {
        out.push({
          key: 'tune',
          items: [{
            id: 'tune', kind: 'tune',
            title: options.describe ? options.describe(entry) : t('search.tuneTo', { freq: formatFrequencyForMode(entry.freqHz, 'FM') }),
            onSelect: () => tune(entry.freqHz, entry.mode ?? null, entry),
          }],
        });
      }
    } else if (tuner || family !== DEVICE_FAMILY_RTL_SDR) {
      const freq = parseFrequencyQuery(deferred);
      if (freq) {
        const text = formatFrequencyForMode(freq.hz, freq.mode ?? 'AM');
        out.push({
          key: 'tune',
          items: [{
            id: 'tune', kind: 'tune',
            title: freq.mode ? t('search.tuneToMode', { freq: text, mode: freq.mode }) : t('search.tuneTo', { freq: text }),
            subtitle: tuner ? undefined : t('search.tuneHint'),
            onSelect: () => tune(freq.hz, freq.mode),
          }],
        });
      }
    }
    for (const key of ORDER.slice(1)) {
      const items = q
        ? rank(pools[key], q, LIMITS[key])
        : (key === 'actions' || key === 'pages') ? pools[key].slice(0, LIMITS[key]).map(p => p.item) : [];
      if (items.length) out.push({ key, items });
    }
    return out;
    // `tune` reads the handler at call time; it needs no dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deferred, sources, tuner, family, index, stations, shellActions, t]);

  const options = groups.flatMap(group => group.items);
  const current = Math.min(active, Math.max(0, options.length - 1));
  const optionId = i => `${ids}-o${i}`;

  useEffect(() => {
    listRef.current?.querySelector(`[id="${optionId(current)}"]`)?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  const run = item => {
    if (item.onSelect) item.onSelect();
    else if (item.kind === 'station') tune(item.freqHz, item.mode);
    else if (item.external) window.open(item.href, '_blank', 'noopener,noreferrer');
    else router.push(item.href);
  };

  // Close first, so focus is back on the opener before the next surface (a
  // dialog, a new page) records where to return it; act on the next frame.
  const activate = item => {
    if (!item) return;
    onClose();
    requestAnimationFrame(() => run(item));
  };

  const onKeyDown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!options.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((current + step + options.length) % options.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      activate(options[current]);
    }
  };

  let position = -1;
  return (
    <dialog
      ref={dialogRef}
      className={S.palette}
      aria-label={t('search.title')}
      data-motion=""
      onPointerDown={onBackdropPointerDown}
      onClick={onBackdropClick}
    >
      <div className={S.field}>
        <IconButton icon={ArrowLeft} label={t('search.close')} className={S.back} onClick={onClose} />
        <Search className={S.fieldIcon} aria-hidden="true" />
        <input
          ref={inputRef}
          className={S.input}
          type="text"
          role="combobox"
          aria-label={t('search.label')}
          aria-expanded={options.length > 0}
          aria-controls={`${ids}-list`}
          aria-autocomplete="list"
          aria-activedescendant={options.length ? optionId(current) : undefined}
          placeholder={t('search.placeholder')}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={event => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        {query && (
          <IconButton
            icon={X}
            label={t('search.clear')}
            className={S.clear}
            onClick={() => {
              setQuery('');
              setActive(0);
              inputRef.current?.focus();
            }}
          />
        )}
        {/* The Esc cap is also a close button for the mouse; its name keeps
            the visible "Esc" (label in name, SC 2.5.3), outside parentheses,
            which label-in-name checks leave out. */}
        <button type="button" className={S.escButton} aria-label={t('search.closeEsc')} onClick={onClose}>
          <Kbd className={S.esc}>Esc</Kbd>
        </button>
      </div>

      <div ref={listRef} id={`${ids}-list`} role="listbox" aria-label={t('search.results')} className={S.list}>
        {groups.map(group => (
          <div key={group.key} role="group" aria-labelledby={`${ids}-g-${group.key}`} className={S.group}>
            <div role="presentation" id={`${ids}-g-${group.key}`} className={S.groupLabel}>{t(`search.groups.${group.key}`)}</div>
            {group.items.map(item => {
              position += 1;
              const i = position;
              const Icon = item.icon ?? ICONS[item.kind] ?? FileText;
              return (
                <div
                  key={item.id}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === current}
                  className={cx(S.option, i === current && S.active)}
                  onMouseMove={() => { if (i !== current) setActive(i); }}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => activate(item)}
                >
                  <Icon className={S.icon} aria-hidden="true" />
                  <span className={S.text}>
                    <span className={S.title} lang={item.lang}>{item.title}</span>
                    {item.subtitle && <span className={S.subtitle} lang={item.lang}>{item.subtitle}</span>}
                  </span>
                  {item.external && (
                    <>
                      <ExternalLink className={S.external} aria-hidden="true" />
                      <VisuallyHidden>({t('search.opensInNewTab')})</VisuallyHidden>
                    </>
                  )}
                  {i === current && <Kbd className={S.enter} aria-hidden="true">↵</Kbd>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {deferred && options.length === 0 && <p className={S.empty}>{t('search.empty', { query: deferred })}</p>}
      <p role="status" className={S.srOnly}>{deferred ? t('search.count', { count: options.length }) : ''}</p>

      <footer className={S.footer} aria-hidden="true">
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd> {t('search.hintMove')}</span>
        <span><Kbd>↵</Kbd> {t('search.hintOpen')}</span>
        <span><Kbd>Esc</Kbd> {t('search.hintClose')}</span>
      </footer>
    </dialog>
  );
}
