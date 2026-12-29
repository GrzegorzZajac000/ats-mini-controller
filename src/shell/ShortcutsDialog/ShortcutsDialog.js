'use client';

import { Keyboard } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import keyCommandMap from '@/const/keyCommandMap';
import { getShortcutsEnabled, setShortcutsEnabled, subscribeShortcutsEnabled } from '@/functions/shortcutsEnabled';
import useFirmware from '@/hooks/useFirmware';
import Dialog from '@/ui/Dialog/Dialog';
import Kbd from '@/ui/Kbd/Kbd';
import Switch from '@/ui/Switch/Switch';
import usePlatformModifier from '../usePlatformModifier';
import S from './ShortcutsDialog.module.scss';

// One row per pair of opposite
// commands, in this order. Keys come from keyCommandMap, so the dialog can
// never advertise a key the handler does not listen for.
export const SHORTCUT_ROWS = [
  ['tune', ['left', 'right']],
  ['volume', ['volumeUp', 'volumeDown']],
  ['ok', ['ok']],
  ['band', ['nextBand', 'previousBand']],
  ['mode', ['nextMode', 'previousMode']],
  ['step', ['nextStep', 'previousStep']],
  ['bandwidth', ['nextBandwidth', 'previousBandwidth']],
  ['agc', ['agcUp', 'agcDown']],
  ['backlight', ['backlightUp', 'backlightDown']],
  ['calibration', ['calibrationUp', 'calibrationDown']],
  ['sleep', ['sleepOn', 'sleepOff']],
  ['toggleLog', ['toggleLog']],
  ['screenshot', ['screenshot']],
  ['logEntry', ['logEntry']],
];

const KEY_BY_COMMAND = Object.fromEntries(keyCommandMap.map(({ command, key }) => [command, key]));

/**
 * Keyboard shortcuts, with the switch that turns the single-key ones off
 * (WCAG 2.1.4). A row is listed only when the connected firmware accepts at
 * least one of its commands, the same filter the key handler applies; Log
 * reception is app-side and always listed. D (cockpit) and ⌘K / Ctrl+K
 * (search) are handled elsewhere and listed explicitly; phones, which open
 * search from the top bar icon, do not show the ⌘K row.
 */
export default function ShortcutsDialog({ open, onClose }) {
  const t = useTranslations('AppShell');
  const { profile } = useFirmware();
  const modifier = usePlatformModifier();
  const enabled = useSyncExternalStore(subscribeShortcutsEnabled, getShortcutsEnabled, () => true);

  const rows = SHORTCUT_ROWS
    .map(([id, commands]) => [id, commands.filter(c => c === 'logEntry' || profile.supportsCommand(c))])
    .filter(([, commands]) => commands.length > 0)
    .map(([id, commands]) => ({ id, keys: commands.map(c => KEY_BY_COMMAND[c]) }));
  rows.push({ id: 'cockpit', keys: ['D'] }, { id: 'search', keys: [modifier, 'K'], chord: true });

  return (
    <Dialog open={open} onClose={onClose} title={t('help.shortcuts')} titleIcon={Keyboard} size="sm">
      <Switch
        checked={enabled}
        onChange={setShortcutsEnabled}
        label={t('shortcuts.enable')}
        description={t('shortcuts.enableHint')}
        className={S.enable}
      />
      {/* No aria-label: a <dl> has no role to name (the dialog title says
          what it lists). */}
      <dl className={S.list}>
        {rows.map(({ id, keys, chord }) => (
          <div key={id} className={id === 'search' ? `${S.row} ${S.notPhone}` : S.row}>
            <dt className={S.keys}>
              {chord
                ? <Kbd className={S.key}>{keys.join(modifier === 'Ctrl' ? '+' : '')}</Kbd>
                : keys.map(key => <Kbd key={key} className={S.key}>{key}</Kbd>)}
            </dt>
            <dd className={S.label}>{t(`shortcuts.rows.${id}`)}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
