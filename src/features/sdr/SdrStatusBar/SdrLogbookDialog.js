'use client';

import { useMemo } from 'react';
import { Download, Ellipsis, FileDown, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { DeviceControlContext } from '@/context/DeviceControlContext';
import LogbookPanel from '@/components/LogbookPanel/LogbookPanel';
import { SDR_STATUS } from '@/sdr/SdrService';
import { clampTuneHz, mapLogbookModeToVfo } from '@/sdr/tuning';
import Button from '@/ui/Button/Button';
import Dialog from '@/ui/Dialog/Dialog';
import MenuButton from '@/ui/MenuButton/MenuButton';
import { useSdr } from '../SdrProvider/SdrProvider';
import { useTuneGuard } from '../tuneFailure';
import { useSdrCapabilities } from '../useSdrCapabilities';
import S from './SdrLogbookDialog.module.scss';

/**
 * The logbook panel's action row for SDR mode: export (CSV/ADIF) and Clear
 * log. No "Log reception" button — logging a VFO needs the SDR measurement
 * path (SNR methodology, calibrated RSSI), which arrives with the Signal
 * history slice; until then the dialog is the logbook reader, not writer.
 */
function SdrLogbookActions({ onCsv, onAdif, onClear, hasEntries }) {
  const t = useTranslations('LogbookPanel');
  const tl = useTranslations('Controller.logbook');
  return (
    <div className={S.row}>
      <MenuButton
        label={tl('export')}
        icon={Download}
        align="end"
        disabled={!hasEntries}
        items={[
          { id: 'csv', label: tl('exportCsv'), description: tl('exportCsvHint'), icon: Download, onSelect: onCsv },
          { id: 'adif', label: tl('exportAdif'), description: tl('exportAdifHint'), icon: FileDown, onSelect: onAdif },
        ]}
      />
      <MenuButton
        label={tl('more')}
        icon={Ellipsis}
        iconOnly
        align="end"
        items={[{ id: 'clear', label: `${t('clear.action')}…`, icon: Trash2, tone: 'danger', disabled: !hasEntries, onSelect: onClear }]}
      />
    </div>
  );
}

/**
 * The status bar's Logbook dialog. LogbookPanel is ATS-agnostic except for
 * two context reads — `serial.connected` (gates each row's tune button)
 * and `tuning.tuneToFreqHz` (row retune) — so the dialog shadows the
 * control context with the SDR equivalents instead of touching the panel:
 * a row retunes the active VFO (and maps the entry's mode onto it),
 * clamped into what the source tunes (0 … `capabilities.maxTuneHz`: an
 * entry an RTL stick cannot reach goes to 1766 MHz, as before).
 */
export default function SdrLogbookDialog({ open, onClose }) {
  const t = useTranslations('SdrStatus');
  const { status, service } = useSdr();
  // Read here, outside the panel's shadow context: the app's toast queue.
  const guard = useTuneGuard();
  const { maxTuneHz } = useSdrCapabilities();
  const controlValue = useMemo(() => ({
    serial: { connected: status === SDR_STATUS.RUNNING },
    tuning: {
      tuneToFreqHz: (freqHz, mode) => {
        const vfo = service.getActiveVfo();
        // Whole Hz, never negative or NaN, up to the source's own top rather
        // than the RTL stick's.
        const target = clampTuneHz(freqHz, maxTuneHz);
        // A refusal toasts (tuneFailure.js); the mode still follows the entry.
        guard(() => service.tune(vfo.id, target), vfo.id, target);
        const mapped = mapLogbookModeToVfo(mode);
        if (mapped) service.setVfoMode(vfo.id, mapped);
      },
    },
  }), [status, service, guard, maxTuneHz]);
  const host = useMemo(() => ({ active: true, Actions: SdrLogbookActions }), []);
  return (
    <Dialog open={open} onClose={onClose} title={t('logbook')} size="lg">
      <DeviceControlContext.Provider value={controlValue}>
        <LogbookPanel host={host} />
      </DeviceControlContext.Provider>
    </Dialog>
  );
}
