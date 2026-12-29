'use client';

import { Activity, AudioWaveform, Gauge, Images, Palette, PictureInPicture2, Search, Share2 } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import useDemo from '@/demo/useDemo';
import useShareEntry from '@/features/bridge/useShareEntry';
import { useBridgeState } from '@/shell/bridgeStore';
import { useRegisterMorePanels } from '@/shell/morePanelsStore';
import { useAvailablePanels, useOpenPanel, usePanelActions } from '../panels/PanelsContext';
import { PANELS } from '../panels/panelConfig';

// The mobile More sheet's "Panels" tiles: the side panels this
// device has, then the dialogs and modes. Without a radio the tools that need
// one are greyed out (disabled), as desktop's Radio tools menu does; the side
// panels (propagation, audio, logbook, terminal) work without one.
// "Share radio" comes first, as in Radio tools: below 640 px (a desktop
// window at 400% zoom) that menu and the sharing chip are hidden, so this tile
// is the way to share and, while sharing ("Sharing · N guests"), to the
// guests and Stop (WCAG 1.4.10). Unavailable, it stays focusable and says why.
export default function useMoreSheetTiles() {
  const t = useTranslations('AppShell.more');
  const tp = useTranslations('Controller.panels');
  const ts = useTranslations('Controller.scan');
  const { capabilities } = useDeviceStatusContext();
  const hasSpectrum = Boolean(capabilities.spectrumScan);
  const hasSeek = capabilities.seek === 'emulated';
  const available = useAvailablePanels();
  const openPanel = useOpenPanel();
  const { open } = usePanelActions();
  const { pip, serial } = useDeviceControlContext();
  const offline = !serial.connected;
  const tc = useTranslations('Bridge.chip');
  const tst = useTranslations('Controller.status');
  // The decoder and the theme editor need a real radio (as in RadioToolsMenu).
  const needsRadio = useDemo() ? tst('demoUnavailable') : undefined;
  const { guests } = useBridgeState();
  // Primitives (the entry is a new object each render; its handlers are stable).
  const share = useShareEntry();
  const shareActive = Boolean(share?.active);
  const shareLabel = share?.label;
  const shareReason = share?.disabledReason;
  const shareSelect = share?.onSelect;
  const tiles = useMemo(() => {
    const panel = id => {
      const config = PANELS.find(p => p.id === id);
      return { id, label: tp(config.label), icon: config.icon, pressed: openPanel === id, onSelect: () => open(id) };
    };
    const event = (id, label, icon, name) => ({ id, label, icon, disabled: offline, onSelect: () => eventBus.emit(name) });
    return [
      ...(shareSelect ? [{ id: 'share', label: shareActive ? tc('label', { count: guests }) : shareLabel, icon: Share2, disabledReason: shareReason, onSelect: shareSelect }] : []),
      ...['propagation', 'audio', 'logbook'].filter(id => available.includes(id)).map(panel),
      ...(hasSpectrum ? [{ id: 'scanner', label: ts('spectrum'), icon: Activity, disabled: offline, onSelect: () => eventBus.emit('scanner:open', { tab: 'spectrum' }) }] : []),
      ...(hasSeek ? [event('seek', ts('seek'), Search, 'seek:open')] : []),
      { ...event('decoder', t('decoder'), AudioWaveform, 'decoder:open'), disabledReason: needsRadio },
      ...(available.includes('terminal') ? [panel('terminal')] : []),
      event('gallery', t('gallery'), Images, 'gallery:open'),
      event('cockpit', t('cockpit'), Gauge, 'cockpit:open'),
      ...(pip.supported ? [{ id: 'pip', label: t('miniWindow'), icon: PictureInPicture2, pressed: pip.isOpen, disabled: offline, onSelect: pip.toggle }] : []),
      { ...event('theme', t('themeEditor'), Palette, 'themeEditor:open'), disabledReason: needsRadio },
    ];
  }, [available, openPanel, open, pip.supported, pip.isOpen, pip.toggle, offline, t, tp, ts, tc, hasSpectrum, hasSeek, shareActive, shareLabel, shareReason, shareSelect, guests, needsRadio]);
  useRegisterMorePanels(tiles);
}
