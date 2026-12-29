'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { DEVICE_FAMILY_RTL_SDR, useDeviceFamily } from '@/shell/deviceFamilyStore';
import {
  RADIO_DOCK_ATTRIBUTE, RADIO_DOCK_ID, setRadioDockCollapsed, setRadioDockPresent, useRadioDockCollapsed,
} from '@/shell/radioDockStore';
import { useSdrDockState } from '@/shell/sdrChrome';

// The loader is INLINE and nothing else imports ActiveDock: a second
// import() site (a prefetch, shared or not) makes Turbopack emit an SSR loader
// that ships the dock's client code inside the Worker (~20 KiB gzip). Cost: the
// first content page after connecting fetches the dock chunk on demand.
const ActiveDock = dynamic(() => import('./ActiveDock'), { ssr: false });
// The RTL-SDR dock: the same rule, its own inline loader, and the
// only other import() in this file. Its code lives in src/features/sdr and
// reaches nothing of the shell: what it needs of the shell comes in DOCK_HOST.
// Importing the locale Link or radioDockStore from lazy SDR code
// would re-partition the pages' shared chunks.
const SdrDock = dynamic(() => import('@/features/sdr/SdrDock/SdrDockEntry'), { ssr: false });
/**
 * The shell pieces the SDR dock may use, one frozen object for the
 * page's life. `useRouter` and `useCollapsed` are hooks: the dock calls them
 * unconditionally at the top of a component, like any hook.
 */
const DOCK_HOST = Object.freeze({
  Link,
  useRouter,
  id: RADIO_DOCK_ID,
  attribute: RADIO_DOCK_ATTRIBUTE,
  setPresent: setRadioDockPresent,
  useCollapsed: useRadioDockCollapsed,
  setCollapsed: setRadioDockCollapsed,
});

// Pages without a dock: the controller is the full version of it, and the
// firmware installer takes the serial port over.
const withoutDock = pathname => pathname === '/' || pathname === '/firmware' || pathname.startsWith('/firmware/');

/**
 * The radio dock: while a radio is
 * connected, every content page gets a compact radio panel at its start
 * edge. Mounted by DeviceSession round every page, so it outlives the page
 * like the session does.
 *
 *   ≥ 1280   docked beside the page, 400 px, open by default; folded to a
 *            56 px rail on request (remembered: radioDockStore)
 *   640–1279 the rail; the panel opens over the page, non-modal, and closes
 *            on Escape, an outside click or focus leaving it (WCAG 2.4.11:
 *            it covers the page)
 *   < 640    a mini bar above the BottomBar; the panel opens as a sheet
 *
 * When the radio is lost the dock stays (no layout jump) and says so; its
 * way back is the controller page, where connecting also runs the firmware
 * detection and starts the status stream (useConnectionBootstrap).
 *
 * With the RTL-SDR family selected the SDR dock takes the same place:
 * while the stick streams, or was just lost (it reconnects in
 * place). The ATS part is a component of its own, so a family switch swaps
 * the element type and the ATS listeners clean up.
 */
export default function RadioDock() {
  const pathname = usePathname();
  const sdr = useDeviceFamily() === DEVICE_FAMILY_RTL_SDR;
  // Before any early return, on every render: the selector keeps the loss
  // memory (sdrChrome.js), so skipping it on / would miss a loss seen there.
  const sdrState = useSdrDockState();
  const eligible = !withoutDock(pathname);
  if (!sdr) return <AtsDock eligible={eligible} />;
  // The SDR dock, too, tells the header it is there once it renders.
  if (!eligible || !sdrState) return null;
  return <SdrDock host={DOCK_HOST} state={sdrState} />;
}

function AtsDock({ eligible }) {
  const { serial } = useDeviceControlContext();
  const [lost, dismissLost] = useLostRadio(eligible);
  const active = eligible && (serial.connected || Boolean(lost));

  // ActiveDock itself tells the header a dock is present, once it renders:
  // "Skip to radio controls" must not appear while its chunk still loads.
  if (!active) return null;
  return <ActiveDock lost={lost} onDismissLost={dismissLost} />;
}

// The radio went away while a dock was showing: remember the last frame it
// sent, so the dock can say what it was tuned to. Cleared by the next
// connection, by "Close panel" and by leaving for a page without a dock.
function useLostRadio(eligible) {
  const [lost, setLost] = useState(null);
  const eligibleRef = useRef(eligible);
  const lastFrame = useRef(null);
  useEffect(() => {
    eligibleRef.current = eligible;
  });
  useEffect(() => {
    const onFrame = frame => { lastFrame.current = frame; };
    const onLost = () => { if (eligibleRef.current) setLost({ status: lastFrame.current }); };
    // Only a new connection clears the last frame: the transport may report
    // the disconnect before or after 'deviceLost'.
    const onConnection = connected => {
      if (!connected) return;
      setLost(null);
      lastFrame.current = null;
    };
    eventBus.on('serialLog', onFrame);
    eventBus.on('deviceLost', onLost);
    eventBus.on('connectionChange', onConnection);
    return () => {
      eventBus.off('serialLog', onFrame);
      eventBus.off('deviceLost', onLost);
      eventBus.off('connectionChange', onConnection);
    };
  }, []);
  if (!eligible && lost) setLost(null);
  return [lost, () => setLost(null)];
}
