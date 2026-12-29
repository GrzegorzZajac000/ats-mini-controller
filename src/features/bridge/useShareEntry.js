'use client';

import { Share2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { useBridgeState } from '@/shell/bridgeStore';
import { useShareAvailability } from './shareAvailability';

// Module-level, so a list built from the entry can memoise on them.
const openDialog = () => eventBus.emit('bridge:open');
const openPanel = () => eventBus.emit('bridge:togglePanel', true);

/**
 * The "Share radio" item for the status bar's Radio tools menu and the More
 * sheet (a desktop window below 640 px, or zoomed to 400%), or null on a
 * phone or tablet (and without UA-CH). While sharing it opens the sharing
 * panel instead (`active: true`). The bridge code itself loads on the first
 * "Share radio" (BridgeHostMount, which may fetch it ahead once sharing is
 * possible), never with the controller.
 */
export default function useShareEntry() {
  const t = useTranslations('Bridge.entry');
  const ts = useTranslations('Controller.status');
  const { active } = useBridgeState();
  const availability = useShareAvailability();
  if (!availability.visible) return null;
  if (active) {
    return { id: 'share', active: true, label: t('manage'), description: t('manageDescription'), icon: Share2, onSelect: openPanel };
  }
  return {
    id: 'share',
    active: false,
    label: t('label'),
    description: t('description'),
    icon: Share2,
    disabledReason: availability.reason === 'demo' ? ts('demoUnavailable') : availability.reason ? t(`reason.${availability.reason}`) : undefined,
    onSelect: openDialog,
  };
}
