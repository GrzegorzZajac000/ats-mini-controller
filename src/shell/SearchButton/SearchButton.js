'use client';

import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import IconButton from '@/ui/IconButton/IconButton';
import Kbd from '@/ui/Kbd/Kbd';
import cx from '@/ui/cx';
import usePlatformModifier from '../usePlatformModifier';
import S from './SearchButton.module.scss';

/**
 * Opens the ⌘K search palette. A button (it opens a dialog), drawn like a
 * search field on desktop and as an icon on tablets and phones (no key cap
 * there). The desktop field takes its name from the visible placeholder
 * (label in name, SC 2.5.3); the key cap is a hint, hidden from assistive
 * technology, which aria-keyshortcuts informs instead. The key cap is ⌘K on Apple systems and Ctrl K elsewhere:
 * both are rendered and CSS keeps the one
 * the pre-paint script's <html data-platform> names, so a Windows visitor
 * never sees ⌘K flash. aria-keyshortcuts names the real chord once hydrated.
 */
export default function SearchButton({ compact = false, className }) {
  const t = useTranslations('AppShell');
  const modifier = usePlatformModifier();
  const shortcut = modifier === '⌘' ? 'Meta+K' : 'Control+K';
  const open = () => eventBus.emit('search:open');
  if (compact) {
    return <IconButton icon={Search} label={t('search.label')} className={className} aria-haspopup="dialog" aria-keyshortcuts={shortcut} data-bridge-return="search" onClick={open} />;
  }
  return (
    <button
      type="button"
      className={cx(S.field, className)}
      aria-haspopup="dialog"
      aria-keyshortcuts={shortcut}
      data-bridge-return="search"
      onClick={open}
    >
      <Search className={S.icon} aria-hidden="true" />
      <span className={S.placeholder}>{t('search.placeholder')}</span>
      <Kbd aria-hidden="true">
        <span className={S.capApple}>⌘K</span>
        <span className={S.capOther}>Ctrl K</span>
      </Kbd>
    </button>
  );
}
