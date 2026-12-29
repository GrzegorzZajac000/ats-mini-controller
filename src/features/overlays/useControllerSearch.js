'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { formatFrequencyForMode } from '@/const/bands';
import { indexEibiByKHz, slotTitle } from '@/functions/eibiSlotName';
import useUtcMinute from '@/hooks/useUtcMinute';
import { setSearchTuneHandler, useRegisterSearchSource } from '@/shell/search/searchSources';
import { frequencyText } from '@/features/controller/format';

/**
 * What the controller adds to the ⌘K palette while it is on screen: its
 * tools as actions, the memory slots (named after their EiBi station where
 * there is one), and how a frequency or station result is tuned: straight
 * away with a radio connected, otherwise a toast saying to connect first.
 *
 * Not `enabled` (a device with a dashboard of its own, the RTL-SDR stick):
 * nothing at all. That dashboard registers its own tools and tuner,
 * and these drive the ATS port, which is never open for it: "Cockpit view"
 * and "Connect a radio first" have no place on the SDR page.
 */
export default function useControllerSearch({ capabilities, serial, memory, tuning, showToast, eibiStations, enabled = true }) {
  const t = useTranslations('Controller');
  const ts = useTranslations('AppShell.search');
  const connected = serial.connected;
  const { tuneToFreqHz } = tuning;
  const { memorySlots, recallSlot } = memory;

  useEffect(() => (enabled ? setSearchTuneHandler((hz, mode) => {
    if (connected) tuneToFreqHz(hz, mode);
    else showToast(ts('connectFirst', { freq: formatFrequencyForMode(hz, mode ?? 'AM') }), 'info');
  }) : undefined), [enabled, connected, tuneToFreqHz, showToast, ts]);

  const actions = useMemo(() => {
    const item = (id, title, event, keywords, payload) => ({ id: `tool:${id}`, title, keywords, onSelect: () => eventBus.emit(event, payload) });
    return {
      group: 'actions',
      order: 1,
      items: [
        ...(capabilities.spectrumScan ? [item('spectrum', t('scan.spectrum'), 'scanner:open', ['scanner', 'sweep', 'rssi'], { tab: 'spectrum' })] : []),
        item('cockpit', t('display.cockpit'), 'cockpit:open', ['knob', 'full screen']),
        item('seek', t('scan.seek'), 'seek:open', ['scan', 'next station']),
        item('decoder', t('scan.decoder'), 'decoder:open', ['cw', 'rtty', 'ft8', 'sstv']),
        item('gallery', t('overlays.gallery.title'), 'gallery:open', ['screenshot', 'capture']),
        ...(capabilities.theme ? [item('theme', t('controls.themeEditor'), 'themeEditor:open', ['colours', 'colors'])] : []),
      ],
    };
  }, [capabilities.spectrumScan, capabilities.theme, t]);
  useRegisterSearchSource('controller:actions', enabled ? actions : null);

  const eibiIndex = useMemo(() => indexEibiByKHz(eibiStations), [eibiStations]);
  const minute = useUtcMinute(eibiIndex.size > 0);
  const slots = useMemo(() => ({
    group: 'memory',
    order: 2,
    items: memorySlots
      .filter(slot => slot?.slotNumber != null && slot.frequency > 0 && slot.band && slot.mode)
      .sort((a, b) => a.slotNumber - b.slotNumber)
      .map(slot => {
        const number = String(slot.slotNumber).padStart(2, '0');
        const freq = frequencyText(slot.frequency, slot.mode);
        const { name } = slotTitle(eibiIndex, slot, minute * 60000);
        const kHz = slot.frequency / 1000;
        return {
          id: `slot:${slot.slotNumber}`,
          title: name || freq,
          subtitle: [`#${number}`, name ? freq : null, slot.band, slot.mode].filter(Boolean).join(' · '),
          keywords: [String(kHz), String(kHz / 1000), `#${number}`, String(slot.slotNumber)],
          onSelect: async () => {
            if (!connected) {
              showToast(ts('connectFirst', { freq }), 'info');
              return;
            }
            const recalled = await recallSlot(slot);
            if (!recalled) tuneToFreqHz(slot.frequency, slot.mode);
          },
        };
      }),
  }), [memorySlots, eibiIndex, minute, connected, recallSlot, tuneToFreqHz, showToast, ts]);
  useRegisterSearchSource('controller:memory', enabled && capabilities.memory ? slots : null);
}
