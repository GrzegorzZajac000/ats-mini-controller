'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import ProtocolProbe from '@/components/ProtocolProbe/ProtocolProbe';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import useOverlayState from '@/hooks/overlays/useOverlayState';
import useConnectionBootstrap from '@/hooks/useConnectionBootstrap';
import useEibi from '@/hooks/useEibi';
import useFavoriteAlerts from '@/hooks/useFavoriteAlerts';
import useKeyboardShortcuts from '@/hooks/useKeyboardShortcuts';
import useWebMcp from '@/hooks/useWebMcp';
import Cockpit from './Cockpit/Cockpit';
import GalleryDialog from './GalleryDialog/GalleryDialog';
import HeardShareHost from '@/features/controller/HeardShare/HeardShareHost';
import ShareHost from './ShareDialog/ShareHost';
import PipPanel from './PipPanel/PipPanel';
import SeekDialog from './SeekDialog/SeekDialog';
import SoundDialog from './SoundDialog/SoundDialog';
import ThemeEditorDialog from './ThemeEditorDialog/ThemeEditorDialog';
import ToastStack from './ToastStack/ToastStack';
import useControllerSearch from './useControllerSearch';

// The heavy ones load on first open: the decoder (its engine; the DSP cores
// load later still) and the scanner (station feeds, the spectrum drawing).
const DecoderDialog = dynamic(() => import('./DecoderDialog/DecoderDialog'), { ssr: false });
const ScannerDialog = dynamic(() => import('./ScannerDialog/ScannerDialog'), { ssr: false });

// Mounted from the first opening on, then kept: a dialog that stays mounted
// can animate out and keeps its state between openings.
function useOpenedOnce(open) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open;
}

/**
 * The redesign's controller overlays and cross-cutting hooks, the
 * counterpart of the current UI's Overlays: gallery, sound, theme editor,
 * seek, scanner, decoder, cockpit, the mini window, the toast stack, and the
 * keyboard / favourite-alert / connection-bootstrap / WebMCP hooks. Welcome
 * and the shortcuts list live in the site shell (ShellDialogs), so they
 * work on every page; there are no floating buttons here. Openers reach
 * these through EventBus (useOverlayState), as in the current UI.
 */
export default function NextOverlays() {
  const { device, capabilities, detection } = useDeviceStatusContext();
  const { serial, tuning, memory, screenshot, audio, toast } = useDeviceControlContext();
  const { showToast } = toast;
  const connected = serial.connected;
  // A device with a dashboard of its own (the RTL-SDR stick, rendered in
  // ControllerView's SDR branch with these overlays round it) brings its own
  // search, stations and spots; the ATS hooks that would register, poll or
  // tune for the ATS port stay off for it.
  const ats = !device.dashboardComponent;

  useKeyboardShortcuts();
  useFavoriteAlerts({ showToast, tuneToFreqHz: tuning.tuneToFreqHz, connected, enabled: ats });
  // A primitive, never the decision object: whether a firmware question is
  // on screen (see shouldSendLogToggleOnConnect.js).
  useConnectionBootstrap(connected, capabilities, Boolean(detection.decision));
  const eibi = useEibi();
  useWebMcp({
    tuneToFreqHz: tuning.tuneToFreqHz,
    memorySlots: memory.memorySlots,
    eibiStations: eibi.stations,
    capabilities,
    profile: device,
  });

  useControllerSearch({ capabilities, serial, memory, tuning, showToast, eibiStations: eibi.stations, enabled: ats });

  const { gallery, themeEditor, seek, decoder, scanner, cockpit } = useOverlayState({ connected, showToast, withWelcome: false });
  // The cockpit needs a radio: a restored cockpit view waits for one, and
  // losing it drops back to the page instead of a screen of dashes.
  const cockpitOpen = cockpit.open && connected;
  const decoderMounted = useOpenedOnce(decoder.open);
  const scannerMounted = useOpenedOnce(scanner.open);
  const cockpitMounted = useOpenedOnce(cockpitOpen);

  return (
    <>
      <GalleryDialog
        open={gallery.open}
        onClose={gallery.close}
        screenshots={screenshot.screenshotGallery}
        onRemove={screenshot.removeFromGallery}
        onClear={screenshot.clearGallery}
      />
      <SoundDialog open={audio.showSoundPopup} micError={audio.micError} onContinue={audio.handleSoundContinue} onClose={audio.closeSoundPopup} />
      <ThemeEditorDialog open={themeEditor.open} onClose={themeEditor.close} connected={connected} />
      <SeekDialog open={seek.open} onClose={seek.close} connected={connected} showToast={showToast} profile={device} />
      {scannerMounted && (
        <ScannerDialog
          open={scanner.open}
          onClose={scanner.close}
          initialTab={scanner.tab}
          initialSource={scanner.source}
          connected={connected}
          memorySlots={memory.memorySlots}
          tuneToFreqHz={tuning.tuneToFreqHz}
          showToast={showToast}
        />
      )}
      {decoderMounted && (
        <DecoderDialog open={decoder.open} onClose={decoder.close} audioStreamRef={audio.audioStreamRef} onOpenSound={audio.openSoundPopup} />
      )}
      {cockpitMounted && <Cockpit open={cockpitOpen} onClose={cockpit.close} />}
      <ShareHost showToast={showToast} />
      <HeardShareHost stations={eibi.stations} showToast={showToast} />
      <ToastStack />
      {/* Self-gating on ?probe=1: renders nothing on a normal page load. */}
      <ProtocolProbe />
      <PipPortal connected={connected} />
    </>
  );
}

// Only this reads pip.container, so opening the mini window re-renders
// nothing else.
function PipPortal({ connected }) {
  const { pip } = useDeviceControlContext();
  if (!pip.container) return null;
  return createPortal(<PipPanel connected={connected} />, pip.container);
}
