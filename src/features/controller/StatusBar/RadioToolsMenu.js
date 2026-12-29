'use client';

import { Activity, AudioWaveform, Palette, Search, Send, SquareTerminal, Wrench } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import useDemo from '@/demo/useDemo';
import useShareEntry from '@/features/bridge/useShareEntry';
import MenuButton from '@/ui/MenuButton/MenuButton';
import { useAvailablePanels, usePanelActions } from '../panels/PanelsContext';

/**
 * "Radio tools" in the status bar, beside the side
 * panels: the tools that open their own dialogs — spectrum scanner, seek,
 * decoder, theme editor — and the terminal's side panel. A tool the firmware
 * cannot do is left out, not disabled (as the Scan & decode card did); the
 * dialogs wait for a radio, the terminal (a log) does not. "Share radio" (the remote bridge,
 * desktop only) comes first and says why when it cannot start.
 */
export default function RadioToolsMenu({ className, labelClassName }) {
  const t = useTranslations('Controller.scan');
  const tt = useTranslations('Controller.tools');
  const tp = useTranslations('Controller.panels');
  const tr = useTranslations('Report');
  const ts = useTranslations('Controller.status');
  // What the simulated radio cannot show: no sound to decode, no theme.
  const needsRadio = useDemo() ? ts('demoUnavailable') : undefined;
  const { capabilities } = useDeviceStatusContext();
  const { connected } = useDeviceControlContext().serial;
  const available = useAvailablePanels();
  const { open } = usePanelActions();
  // "Share radio" (desktop only; null elsewhere). It brings its own
  // availability and reason, so it is added after the `disabled` mapping.
  const share = useShareEntry();
  const items = [
    capabilities.spectrumScan && { id: 'spectrum', label: t('spectrum'), description: t('spectrumDescription'), icon: Activity, onSelect: () => eventBus.emit('scanner:open', { tab: 'spectrum' }) },
    capabilities.seek === 'emulated' && { id: 'seek', label: t('seek'), description: t('seekDescription'), icon: Search, onSelect: () => eventBus.emit('seek:open') },
    { id: 'decoder', label: t('decoder'), description: t('decoderDescription'), icon: AudioWaveform, disabledReason: needsRadio, onSelect: () => eventBus.emit('decoder:open') },
    capabilities.theme && { id: 'theme', label: tt('themeEditor'), description: tt('themeEditorDescription'), icon: Palette, disabledReason: needsRadio, onSelect: () => eventBus.emit('themeEditor:open') },
  ].filter(Boolean).map(item => ({ ...item, disabled: !connected }));
  if (share) items.unshift(share);
  if (available.includes('terminal')) {
    items.push({ id: 'terminal', label: tp('terminal'), description: tt('terminalDescription'), icon: SquareTerminal, onSelect: () => open('terminal') });
  }
  // Last, and always enabled: a lock-up or a blocked port throws nothing, so
  // this is the way to report one. Needs no radio and no consent.
  items.push({ id: 'report', label: tr('footerLink'), description: tr('toolsDescription'), icon: Send, onSelect: () => eventBus.emit('report:open', { source: 'radio_tools' }) });
  return <MenuButton label={tt('label')} icon={Wrench} variant="ghost" align="end" items={items} className={className} labelClassName={labelClassName} rootProps={{ 'data-bridge-return': 'menu' }} />;
}
