'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import eventBus from '@/class/EventBus';
import { WELCOME_DISMISSED_KEY } from '@/hooks/overlays/overlayKeys';
import { startDemo } from '@/demo/startDemo';
import { usePathname, useRouter } from '@/i18n/navigation';
import { setWelcomeOpen } from '../welcomeGate';
import { DEVICE_FAMILY_RTL_SDR, readDeviceFamily, useDeviceFamily } from '../deviceFamilyStore';
import useDeviceIdentity from '../useDeviceIdentity';
import SearchLauncher from '../search/SearchLauncher';
import ShortcutsDialog from '../ShortcutsDialog/ShortcutsDialog';
import WelcomeDialog from '../WelcomeDialog/WelcomeDialog';

/**
 * The two dialogs the header's Help menu opens (EventBus 'welcome:open',
 * 'shortcuts:open') and the ⌘K search palette, mounted with the site chrome
 * so they work on every page. Welcome also opens by itself on the controller
 * page, on the first visit only: closing it in any way is remembered.
 */
export default function ShellDialogs() {
  const pathname = usePathname();
  const [welcome, setWelcomeState] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  // The cookie banner waits for Welcome (welcomeGate.js), so the gate is
  // written in the same call that changes the state, never a render later.
  const setWelcome = useCallback(value => {
    setWelcomeOpen(value);
    setWelcomeState(value);
  }, []);
  const pathRef = useRef(pathname);
  useEffect(() => {
    pathRef.current = pathname;
  });

  // Read after mount: localStorage does not exist during prerender.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    // A link to the demo (/#demo) shows its button on the Connect card, not
    // this dialog over it; Welcome then waits for the next visit.
    if (pathname !== '/' || window.location.hash === '#demo') return;
    try {
      if (window.localStorage.getItem(WELCOME_DISMISSED_KEY) !== 'true') setWelcome(true);
    } catch {
      // Storage blocked: no first-visit dialog; the Help menu still opens it.
    }
  }, [pathname, setWelcome]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    const openWelcome = () => setWelcome(true);
    // The site's list is the ATS keys. With RTL-SDR selected a stray
    // `shortcuts:open` (the Help menu and the More sheet already choose)
    // goes to the workspace's own list on the controller page, and opens
    // nothing on a content page.
    const openShortcuts = () => {
      if (readDeviceFamily() !== DEVICE_FAMILY_RTL_SDR) setShortcuts(true);
      else if (pathRef.current === '/') eventBus.emit('sdrOpenShortcuts');
    };
    eventBus.on('welcome:open', openWelcome);
    eventBus.on('shortcuts:open', openShortcuts);
    return () => {
      eventBus.off('welcome:open', openWelcome);
      eventBus.off('shortcuts:open', openShortcuts);
      setWelcomeOpen(false);
    };
  }, [setWelcome]);

  const closeWelcome = useCallback(() => {
    try {
      window.localStorage.setItem(WELCOME_DISMISSED_KEY, 'true');
    } catch {
      // Storage blocked: it closes now and comes back next visit.
    }
    setWelcome(false);
  }, [setWelcome]);
  // The simulated radio is an ATS Mini, and it never replaces a real one.
  const router = useRouter();
  const { connected } = useDeviceIdentity();
  const offerDemo = useDeviceFamily() !== DEVICE_FAMILY_RTL_SDR && !connected;
  const tryDemo = useCallback(() => {
    closeWelcome();
    if (pathRef.current !== '/') router.push('/');
    startDemo();
  }, [closeWelcome, router]);
  // Read only while the dialog is open, so never during prerender.
  const demoFirst = welcome && !navigator.serial && !navigator.bluetooth;
  const closeShortcuts = useCallback(() => setShortcuts(false), []);

  return (
    <>
      <WelcomeDialog open={welcome} onClose={closeWelcome} onDemo={offerDemo ? tryDemo : undefined} demoFirst={demoFirst} />
      <ShortcutsDialog open={shortcuts} onClose={closeShortcuts} />
      <SearchLauncher />
    </>
  );
}
