'use client';

import { useEffect } from 'react';
import { DeviceControlProvider } from '@/context/DeviceControlContext';
import { DeviceStatusProvider } from '@/context/DeviceStatusContext';
import { usePathname } from '@/i18n/navigation';
import { isBareRoute } from '@/shell/bareRoute';
import { DEVICE_FAMILY_RTL_SDR, readDeviceFamily } from '@/shell/deviceFamilyStore';
import { isDemo } from '@/demo/demoState';
import connectionService from '@/services/ConnectionService';
import { DEVICE_IDS } from '@/devices/registry';
import BridgeHostMount from '@/features/bridge/BridgeHostMount';
import { SdrProvider } from '@/features/sdr/SdrProvider/SdrProvider';
import RadioDock from '../RadioDock/RadioDock';
import S from './DeviceSession.module.scss';

/**
 * Restores a persisted RTL-SDR family selection on a fresh load. An effect,
 * not module state: the server renders the ATS page and the client must
 * hydrate the same tree, so a returning SDR user sees one frame of the ATS
 * page before this flips the profile (see deviceFamilyStore.js).
 *
 * A hook of DeviceSession itself, the providers' parent, never a child
 * component: React runs a parent's effects after its children's, so the
 * providers (useFirmware) already listen for the `profileChanged` this
 * emits. From a child the event fired before they subscribed and a fresh
 * load stayed on the ATS dashboard (pinned in sdrLazyService.test.js).
 */
function useDeviceFamilyRestore(pathname) {
  const bare = isBareRoute(pathname);
  useEffect(() => {
    if (!bare && readDeviceFamily() === DEVICE_FAMILY_RTL_SDR) {
      connectionService.setProfile(DEVICE_IDS.RTL_SDR, { silent: true });
    }
  }, [bare]);
}

// The installer works on a real port: arriving there ends the demo.
function useDemoEndsAtInstaller(pathname) {
  useEffect(() => {
    if (isDemo() && /^\/firmware(\/|$)/.test(pathname)) connectionService.disconnect();
  }, [pathname]);
}

/**
 * The radio session, mounted by the locale layout round every page, so it
 * outlives the controller page. The connection itself was always a module
 * singleton (ConnectionService) and stayed open on a client-side trip to a
 * guide; what did not survive was everything React knew about it — back on
 * the controller the page said "not connected" over an open port, Connect
 * was a no-op and there was no Disconnect, until a reload. With the
 * providers here, the connection state, the memory slots, the screenshot
 * gallery, the firmware detection and the tuning state stay as they were.
 *
 * What does NOT move here: anything that acts on the radio by itself or
 * needs the controller's UI — keyboard shortcuts, the connect bootstrap,
 * overlays and panels stay in ControllerView, and ControllerView stops the
 * microphone and closes the mini window when it unmounts (their UI is
 * part of that page).
 *
 * The session also hosts the radio dock (RadioDock) at the page's start
 * edge. The frame round the two is always there, dock or not, so a dock
 * appearing never remounts the page beside it; base.css's print rule knows
 * about it ([data-shell]).
 *
 * A bare route (src/shell/bareRoute.js: the remote bridge's guest page)
 * gets neither: no providers, so none of the radio hooks run there, and no
 * dock. No in-app link leads to a bare route, so this never unmounts a
 * live session on a client-side navigation.
 */
export default function DeviceSession({ children }) {
  const pathname = usePathname();
  useDeviceFamilyRestore(pathname);
  useDemoEndsAtInstaller(pathname);
  if (isBareRoute(pathname)) return children;
  return (
    <DeviceStatusProvider>
      <DeviceControlProvider>
        <SdrProvider>
          <div className={S.frame} data-shell="">
            <RadioDock />
            <div className={S.page} data-shell-page="">{children}</div>
          </div>
          {/* The remote bridge's host (dialog, sharing panel): loaded on the
              first "Share radio" and kept for the page's lifetime, so a share
              survives client-side navigation like the radio session does. */}
          <BridgeHostMount />
        </SdrProvider>
      </DeviceControlProvider>
    </DeviceStatusProvider>
  );
}
