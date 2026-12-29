'use client';

import { memo, useId, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import useCurrentBandName from '@/hooks/useCurrentBandName';
import useEibi from '@/hooks/useEibi';
import useFirmware from '@/hooks/useFirmware';
import useMediaQuery, { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { t as translate } from '@/i18n/t';
import Tabs, { panelId, tabId } from '@/ui/Tabs/Tabs';
import DeleteSlotDialog from '../DeleteSlotDialog/DeleteSlotDialog';
import EditSlotDialog from '../EditSlotDialog/EditSlotDialog';
import MemoryPanel from '../MemoryPanel/MemoryPanel';
import StationsPanel from '../StationsPanel/StationsPanel';
import UploadResultDialog from '../UploadResultDialog/UploadResultDialog';
import { useLastSheet } from '../useView';
import { closeView, SIDEBAR_SHEETS } from '../viewStore';
import S from './MemoryStationsSidebar.module.scss';

/**
 * The controller sidebar: Memory and Stations
 * tabs on tablet and desktop; on a phone the BottomBar's Memory / Stations
 * views pick the panel and there is no tab row.
 *
 * Like the current UI's MemorySidebar it must NOT read DeviceStatusContext:
 * that value is new on every status frame (~2 Hz) and plain context has no
 * per-field selector, so one read would re-render the whole slot list twice a
 * second. Firmware facts come from useFirmware, the band name from
 * useCurrentBandName (a string, so a new frame with the same band does not
 * re-render), the rest from the control context's memoized domains.
 * controller.test.js pins this with a Profiler.
 */
function MemoryStationsSidebar() {
  const t = useTranslations('Controller.memory');
  const tv = useTranslations('Controller.views');
  const format = useFormatter();
  const ids = useId();
  const { firmwareType, capabilities } = useFirmware();
  const eibi = useEibi();
  const currentBandName = useCurrentBandName();
  const { serial, memory, tuning, toast } = useDeviceControlContext();
  // On a phone the last Memory or Stations sheet opened, kept while closed.
  const sheet = useLastSheet(SIDEBAR_SHEETS, 'memory');
  const phone = useMediaQuery(MOBILE_QUERY);
  const [tab, setTab] = useState('memory');

  const connected = serial.connected;
  const canTune = connected && !tuning.tuningInProgress;
  // The memory list waits for a radio (it would be 99 empty slots): until
  // then the card is Stations alone, like a firmware without memory.
  const hasMemory = Boolean(capabilities.memory) && connected;
  const capacity = capabilities.memory?.slots ?? 0;
  // A firmware without memory slots (Berndt) has no Memory panel at all, not
  // an empty one; its Memory view shows the stations.
  const active = !hasMemory ? 'stations' : phone ? sheet : tab;
  const tabbed = hasMemory && !phone;

  const { memorySlots, setEditingSlot, handleEditSlot, addNewSlot, deleteSlotIndex, setDeleteSlotIndex, handleDeleteSlot, uploadResult, setUploadResult, recallSlot } = memory;
  const { tuneToFreqHz } = tuning;
  const { showToast } = toast;

  // Recall through the firmware's one-command form (Monster's *N) when it
  // has one, otherwise tune to the stored frequency and mode.
  // Memory is always on screen on a wide window: count it on the first real
  // action (recall, edit, save a station), once per page view.
  const memoryUsed = useRef(false);
  const reportMemoryUse = () => {
    if (memoryUsed.current) return;
    memoryUsed.current = true;
    track('feature_use', { feature: 'memory' });
  };
  const playSlot = async slot => {
    reportMemoryUse();
    const recalled = await recallSlot(slot);
    if (!recalled) tuneToFreqHz(slot.frequency, slot.mode);
  };
  const editSlot = row => {
    reportMemoryUse();
    return row.arrayIndex >= 0 ? handleEditSlot(row.arrayIndex) : addNewSlot(row.number);
  };
  const deleteSlot = () => {
    handleDeleteSlot();
    setEditingSlot(null);
  };

  const tuneStation = station => tuneToFreqHz(station.freqHz, station.mode || 'AM');
  const saveStation = station => {
    reportMemoryUse();
    const result = memory.saveStationToSlot(station);
    const name = station.station || translate('home.freqKHz', { freq: station.freqKHz });
    if (result.ok) showToast(translate('home.savedToSlot', { name, slotNumber: result.slotNumber }), 'success', 5000);
    else showToast(result.error, 'error', 6000);
  };
  // The scanner is a dialog of its own: close the sheet first, then open it
  // on the next frame (as the More sheet does), so focus and inert hand over.
  const openScanner = (source = 'eibi') => {
    closeView();
    requestAnimationFrame(() => eventBus.emit('scanner:open', { tab: 'stations', source }));
  };

  const used = memorySlots.filter(slot => slot?.frequency > 0 && slot.band && slot.mode).length;
  const stationCount = eibi?.stations?.length || 0;

  // One panel: a tabpanel under the tab row, or a named region on a phone.
  // The SAME element either way (TabPanel's attributes, written out here),
  // so turning a phone to a tablet width does not remount the panel and lose
  // a typed memory search or the chosen station source.
  const panel = (value, label, className, children) => (
    <div
      key={value}
      id={tabbed ? panelId(ids, value) : undefined}
      role={tabbed ? 'tabpanel' : 'region'}
      aria-labelledby={tabbed ? tabId(ids, value) : undefined}
      aria-label={tabbed ? undefined : label}
      tabIndex={tabbed ? 0 : undefined}
      hidden={active !== value}
      className={className}
      data-track-area={value}
    >
      {children}
    </div>
  );

  return (
    <>
      <div className={S.card}>
        {/* On a phone the sheet's own title is the heading (MobileSheet). */}
        {tabbed ? <h2 className={S.srOnly}>{t('heading')}</h2> : !phone && (
          <h2 className={S.title}>{active === 'stations' ? tv('stations') : tv('memory')}</h2>
        )}
        {tabbed && (
          <Tabs
            label={t('heading')}
            idBase={ids}
            value={active}
            onChange={value => { if (value === 'memory') reportMemoryUse(); setTab(value); }}
            className={S.tabs}
            tabs={[
              { value: 'memory', label: tv('memory'), count: `${used} / ${capacity}` },
              { value: 'stations', label: tv('stations'), count: stationCount > 0 ? format.number(stationCount) : undefined },
            ]}
          />
        )}

        {hasMemory && panel('memory', tv('memory'), S.panel, (
          <MemoryPanel
            memory={memory}
            capacity={capacity}
            connected={connected}
            canTune={canTune}
            onPlaySlot={playSlot}
            onEditSlot={editSlot}
            eibiStations={eibi?.stations}
          />
        ))}
        {panel('stations', tv('stations'), S.panel, (
          // Mounted only while shown: unmounting stops the spot polling and
          // closes the PSK connection, so a hidden panel costs no traffic.
          active === 'stations' && (
            <StationsPanel
              eibi={eibi}
              canTune={canTune}
              onTune={tuneStation}
              canSave={connected}
              onSave={saveStation}
              onOpenScanner={openScanner}
              currentBandName={currentBandName}
            />
          )
        ))}
      </div>

      {/* Before the edit dialog: a confirmed delete closes both at once, and
          this one must hand focus back (to the edit dialog's Delete) before
          the edit dialog hands it back to the slot row. */}
      <DeleteSlotDialog
        number={deleteSlotIndex !== null ? (memorySlots[deleteSlotIndex]?.slotNumber ?? deleteSlotIndex + 1) : null}
        onConfirm={deleteSlot}
        onCancel={() => setDeleteSlotIndex(null)}
      />
      <EditSlotDialog
        memory={memory}
        firmwareType={firmwareType}
        connected={connected}
        names={Boolean(capabilities.memory?.names)}
        onDelete={() => setDeleteSlotIndex(memory.editingSlot)}
      />
      <UploadResultDialog result={uploadResult} onClose={() => setUploadResult(null)} />
    </>
  );
}

export default memo(MemoryStationsSidebar);
