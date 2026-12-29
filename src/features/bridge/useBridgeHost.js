'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import eventBus from '@/class/EventBus';
import { track } from '@/analytics/track';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import { usePathname } from '@/i18n/navigation';
import { getBridgeState } from '@/shell/bridgeStore';
import serialService from '@/services/SerialService';
import { registerSecretSource } from '@/reporting/secretSources';
import { opensInstaller } from './firmwareGuard';
import { createHostController } from './hostController';

let controller = null;

/** The one host controller of this page (module level: survives remounts). */
export function getHostController() {
  if (!controller) {
    const created = createHostController({ serial: serialService, bus: eventBus });
    // The share's password and room id are secret in any report (src/reporting).
    registerSecretSource(() => {
      const { password, link } = created.getSnapshot();
      return [password, typeof link === 'string' ? link.split('#')[1] : null];
    });
    controller = created;
  }
  return controller;
}

/** Unit tests only. */
export function setHostControllerForTests(next) {
  controller = next;
}

// Toast tone (and polite announcement) per notice.
const TONES = {
  joined: ['success'], left: ['info'], kicked: ['info'], deploy: ['info'], signalingBack: ['success'],
  volumeRestored: ['info'], volumeLocked: ['info'], stopped: ['info'],
  signalingLost: ['warning', 'polite'], expired: ['warning', 'polite'], turnUnavailable: ['warning', 'polite'], lockedOut: ['warning', 'polite'],
  volumeRestoreFailed: ['warning', 'polite'],
  radioLost: ['warning', 'polite'], radioBack: ['info'],
  audioLost: ['error'], audioBack: ['success'],
};

/**
 * Binds the host controller to this render's context (tuning, memory slots,
 * the capture stream, toasts) and the app's events (status frames, the
 * connection, refused volume presses, the bridge's own open/toggle events),
 * and guards leaving while sharing: beforeunload, and the firmware
 * installer's links.
 */
export default function useBridgeHost() {
  const c = getHostController();
  const view = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot);
  const t = useTranslations('Bridge.toast');
  const tp = useTranslations('Bridge.panel');
  const locale = useLocale();
  const pathname = usePathname();
  const { device, versionLabel } = useDeviceStatusContext();
  const { tuning, memory, audio, toast } = useDeviceControlContext();

  useEffect(() => {
    c.bind({
      tuneToFreqHz: tuning.tuneToFreqHz,
      recallSlot: memory.recallSlot,
      memorySlots: memory.memorySlots,
      // A memory read would replace these: an upload running, an edit dialog open.
      memoryBusy: memory.isUploading,
      memoryEditing: memory.editingSlot != null,
      device,
      versionLabel,
      audioStreamRef: audio.audioStreamRef,
      locale,
      notify: (kind, values, tone) => {
        const [type, live] = TONES[kind] ?? [tone ?? 'info'];
        // Locked out: only a new share gets a new password, so Stop is offered.
        const action = kind === 'lockedOut' ? { label: tp('stop'), onClick: () => { if (c.getSnapshot().stage === 'active') c.askStop(); } } : null;
        toast.showToast(t(kind, values), type, 6000, action, live ? { live } : null);
      },
    });
  });

  useEffect(() => {
    const onFrame = status => c.statusFrame(status);
    const onConnection = connected => c.connectionChanged(connected);
    const onRefused = () => c.volumeRefused();
    const onCaptureEnd = () => c.captureEnded();
    // A second "Share radio" while the dialog is open or a share is starting
    // or stopping must not start a second one.
    const onOpen = () => {
      if (getBridgeState().busy || c.getSnapshot().dialogOpen) return;
      track('feature_use', { feature: 'share_radio' });
      c.openDialog();
    };
    const onToggle = force => c.togglePanel(force);
    eventBus.on('serialLog', onFrame);
    eventBus.on('connectionChange', onConnection);
    eventBus.on('volumeLocked', onRefused);
    eventBus.on('screenshotEnd', onCaptureEnd);
    eventBus.on('bridge:open', onOpen);
    eventBus.on('bridge:togglePanel', onToggle);
    return () => {
      eventBus.off('serialLog', onFrame);
      eventBus.off('connectionChange', onConnection);
      eventBus.off('volumeLocked', onRefused);
      eventBus.off('screenshotEnd', onCaptureEnd);
      eventBus.off('bridge:open', onOpen);
      eventBus.off('bridge:togglePanel', onToggle);
    };
  }, [c]);

  // A new capture stream after the sound card went away.
  useEffect(() => {
    if (audio.audioActive) c.audioChanged();
  }, [c, audio.audioActive, audio.inputId]);

  const active = view.stage === 'active';
  useEffect(() => {
    if (!active) return undefined;
    const onBeforeUnload = event => {
      event.preventDefault();
      event.returnValue = '';
    };
    // Confirmed anyway (or a tab closed without asking): guests learn at once
    // that the host stopped, `persisted` or not. Nothing async runs after
    // pagehide, so the share itself ends when the page comes back from the
    // back/forward cache (with no guests the host may hold only the signaling
    // socket, and Chrome can then cache the page): guests were already told.
    const onPageHide = () => c.pageHide();
    const onPageShow = event => {
      if (event.persisted) c.stop().catch(err => globalThis.reportError?.(err));
    };
    // Capture phase, before Next's own Link handler (same as the installer's
    // write lock in FirmwareWizard).
    const onClickCapture = event => {
      const target = event.target;
      const anchor = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
      const leaving = opensInstaller({
        defaultPrevented: event.defaultPrevented, button: event.button,
        metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey,
        anchor: anchor && { href: anchor.getAttribute('href'), target: anchor.getAttribute('target'), hasDownload: anchor.hasAttribute('download') },
        currentUrl: window.location.href,
      });
      if (!leaving) return;
      event.preventDefault();
      event.stopPropagation();
      c.askFirmware('/firmware');
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('click', onClickCapture, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('click', onClickCapture, true);
    };
  }, [c, active]);

  // Arrived at the installer some other way (a programmatic navigation,
  // Back or Forward): ask the same question there.
  // "Stay here" goes to the last page that was not the installer (replace, not
  // back(): after a Back arrival, back() would leave the page before it).
  const onInstaller = pathname === '/firmware' || pathname.startsWith('/firmware/');
  const lastPath = useRef('/');
  useEffect(() => {
    if (!onInstaller) lastPath.current = pathname;
  }, [onInstaller, pathname]);
  useEffect(() => {
    if (active && onInstaller) c.askFirmware(null, lastPath.current);
  }, [c, active, onInstaller]);

  return { view, actions: c };
}
