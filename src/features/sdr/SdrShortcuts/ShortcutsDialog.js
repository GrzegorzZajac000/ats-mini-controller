'use client';

import { Keyboard } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Dialog from '@/ui/Dialog/Dialog';
import Kbd from '@/ui/Kbd/Kbd';
import { usePlayback } from '../SdrPlayback/usePlayback';
import { useDecodersAvailable } from '../useDecodersAvailable';
import S from './ShortcutsDialog.module.scss';

/**
 * The shortcut reference:
 * four groups of key/action rows plus the focus note. No
 * footer — the list is the content. The keys live in SdrShortcuts, the
 * frequency field, the focused spectrum (its arrows) and the VFO tabs
 * (Delete or Backspace, the Mac "delete", removes the focused one). A row
 * flagged `decoders` (D, Decoders) is listed only while the registry has a
 * decoder to offer. The
 * Search row renders both platform caps; CSS keeps the live one.
 * `note`: one line under the title, read as the dialog's description (the
 * SDR dock on a content page: "These keys work on the receiver page").
 */
export default function ShortcutsDialog({ open, onClose, note }) {
  const t = useTranslations('SdrShortcuts');
  // A file session: K, J and L drive the transport, so the
  // "Playing a file" group comes first, the mode rows give up K and L
  // (`fileKeys` / `fileLabel` / `fileHidden`) and a line says where CW and
  // LSB went. Outside a file session the list is exactly the stick's.
  const file = usePlayback() !== null;
  const { any: decoders } = useDecodersAvailable();
  const all = file ? fileGroups(t.raw('groups'), t.raw('fileGroup')) : t.raw('groups');
  const groups = decoders ? all : all.map(group => ({ ...group, rows: group.rows.filter(row => row.decoders !== true) }));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('title')}
      titleIcon={Keyboard}
      description={note}
      size="lg"
      bodyClassName={S.body}
    >
      {/* The one scroll box (WCAG 2.1.1): on a short window the list
          scrolls, and a box holding nothing focusable could not be scrolled
          from the keyboard. Named after the dialog; the dialog's own body
          no longer scrolls around it. */}
      <div role="region" aria-label={t('title')} tabIndex={0} className={S.scroll}>
        <div className={S.groups}>
          {groups.map(group => (
            <section key={group.id} aria-label={group.label} className={S.group}>
              <h3 className={S.groupLabel}>{group.label}</h3>
              <ul className={S.rows}>
                {group.rows.map(row => (
                  <li key={row.label} className={S.row}>
                    <span className={S.keys}>
                      {row.keys.map(cap => <Kbd key={cap} className={row.otherKeys ? S.capApple : undefined}>{cap}</Kbd>)}
                      {(row.otherKeys ?? []).map(cap => <Kbd key={cap} className={S.capOther}>{cap}</Kbd>)}
                    </span>
                    <span className={S.action}>{row.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        {file && <p className={S.note}>{t('fileNote')}</p>}
        <p className={S.note}>{t('note')}</p>
      </div>
    </Dialog>
  );
}

/** The list in a file session: the transport keys first, the mode rows without K and L. */
function fileGroups(groups, playback) {
  const rows = group => group.rows
    .filter(row => row.fileHidden !== true)
    .map(row => (row.fileKeys ? { keys: row.fileKeys, label: row.fileLabel ?? row.label } : row));
  return [playback, ...groups.map(group => ({ ...group, rows: rows(group) }))];
}
