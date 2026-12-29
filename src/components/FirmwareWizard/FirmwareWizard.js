'use client';

// The five-step firmware installer. This component is the ONLY thing in the
// app that reaches FlasherService, and it is itself only ever reached through
// FirmwareWizardLoader's next/dynamic import — that chain is what keeps
// esptool-js out of every other route's bundle (see FlasherService.js's own
// header comment).
//
// Division of labour with FlasherService's EventBus contract:
//   - `flash:progress` and `flash:log` are consumed as EVENTS, because they
//     are streams: backup() emits one progress event per 4 KB packet (~2000
//     of them for an 8 MB read), so both are batched through a single
//     requestAnimationFrame flush — the same shape SpectrumScanner uses for
//     its per-sample chart updates.
//   - terminal outcomes (success, failure) are taken from the awaited
//     promise, not from `flash:done` / `flash:error`. Every FlasherService
//     failure path emits `flash:error` AND throws the same FlasherError, so
//     listening to both would render every failure twice.
//
// Write-phase progress is deliberately NOT collapsed into one percentage: a
// three-file plan drives reportProgress once per file, each restarting at 0
// against that file's own COMPRESSED length, so the UI says "file 2 of 3"
// and shows that file's own bar rather than inventing a global total.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import flasherService, { FLASH_ERROR_CODES } from '@/services/FlasherService';
import { parseFirmwareArchive } from '@/functions/firmwareArchive';
import { detectVariantFromEfuse, compareVariant } from '@/functions/firmwareVariant';
import { buildFlashPlan, classifyRawImage } from '@/functions/flashPlan';
import { isLinuxBrowser } from '@/functions/linuxBrowser';
import { lacksUsbId } from '@/functions/serialPortId';
import { shouldBlockNavigation, setDeviceBusyPhase } from '@/functions/firmwareWriteLock';
import { track } from '@/analytics/track';
import { trackFlowLeave, trackFlowStep } from '@/analytics/frictionTracker';
import HelpMessages from '@/shell/HelpMessages/HelpMessages';
import { resetsBandSettings } from '@/const/firmware';
import { parseReleaseVersion } from '@/functions/githubReleases';
import { downloadFirmware, fetchableAsset, recommendedDownload } from '@/functions/firmwareDownload';
import TrackedLink from '@/analytics/TrackedLink';
import S from './FirmwareWizard.module.scss';

// The two articles this page links out to. They answer different questions and
// are not interchangeable: RECOVERY_GUIDE is what to do when the radio has
// already stopped starting (the risk checkbox), INSTALL_GUIDE is the variants,
// the flash addresses and the desktop flashing routes (the "no Web Serial" and
// "could not read the variant" notices). Sending either reader to the other
// page answers a question they did not ask.
const RECOVERY_GUIDE = '/guides/firmware-backup-recovery';
const INSTALL_GUIDE = '/guides/installing-firmware';
// The recovery guide's "Forcing recovery mode by hand" section: the one remedy
// for a chip that never answers the handshake (CONNECT_FAILED) once the cable,
// port and power are ruled out. The anchor is authored in both content locales
// (pinned by src/content/guideAnchors.test.js).
const RECOVERY_MODE_GUIDE = '/guides/firmware-backup-recovery#forcing-recovery-mode-by-hand';

// Every machine code this page has a written message for. The flasher half is
// read off the exported constant rather than retyped, so a renamed code stops
// resolving here instead of silently losing its message; the archive half
// mirrors the codes zipReader.js and firmwareArchive.js throw (asserted
// against those files in scripts/test-firmware.mjs). Anything not in this set
// falls back to errors.UNKNOWN rather than rendering a bare message key.
const KNOWN_ERROR_CODES = new Set([
  ...Object.values(FLASH_ERROR_CODES),
  'NOT_A_ZIP',
  'TRUNCATED',
  'UNSUPPORTED_COMPRESSION',
  'NO_ROOT_DIR',
  'UNRECOGNISED_ROOT',
  'MULTIPLE_ROOTS',
  'MISSING_FILE',
  'DUPLICATE_FILE',
  // The installer's own: the browser could not read the picked file.
  'FILE_UNREADABLE',
  // The one-click download (src/functions/firmwareDownload.js).
  'DOWNLOAD_FAILED',
  'CHECKSUM_MISMATCH',
]);

// An archive's `version` is whatever the person who built the archive named
// the root directory — unbounded text this app has no control over (a root of
// `ats-mini-v<4000 characters>-ospi/` parses fine). React escapes it, so this
// is not an injection risk, but it IS a layout risk, so it is capped before it
// reaches the DOM. It is deliberately never used to build a filename.
const MAX_VERSION_CHARS = 48;

// Same treatment for the raw `message` off a thrown error: several of them
// interpolate an archive-supplied directory or file name.
const MAX_DETAIL_CHARS = 300;

// And for the archive's CHANGELOG.md, which firmwareArchive.js decodes whole
// with no size limit of its own. `<details>` hides it visually but still
// renders every character into the DOM, so an otherwise-valid archive with a
// multi-megabyte changelog would land all of it there.
const MAX_CHANGELOG_CHARS = 20000;

// The flasher's own narration, capped so a long session cannot grow the DOM
// without bound. Oldest lines drop first.
const LOG_MAX_LINES = 400;

const noopSubscribe = () => () => {};
const getUsbSnapshot = () => typeof navigator !== 'undefined' && typeof navigator.serial !== 'undefined';
const getFalseServerSnapshot = () => false;

function capText(value, max) {
  if (typeof value !== 'string') return '';
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} kB`;
}

const formatAddress = address => `0x${address.toString(16).toUpperCase()}`;

function percentOf(written, total) {
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((written / total) * 100)));
}

function backupFileName() {
  // No archive-derived text here on purpose — see MAX_VERSION_CHARS above.
  return `ats-mini-flash-backup-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.bin`;
}

/**
 * Pulls the `code` off whatever a service threw, falling back to UNKNOWN.
 * `messageKey` is what the failure region renders; it is separate from `code`
 * so a failure with no machine code of its own (the port picker) can still
 * carry copy written for it instead of falling through to errors.UNKNOWN.
 * Every messageKey except errors.UNKNOWN is a key of the lazy HelpFirmware
 * namespace: advice shown only after a failure stays out of every page's HTML
 * (rendered through HelpMessages in the failure region). errors.UNKNOWN stays in FirmwarePage,
 * because it is also the fallback when the help chunk cannot load.
 */
function errorFrom(err) {
  const code = typeof err?.code === 'string' && KNOWN_ERROR_CODES.has(err.code) ? err.code : 'UNKNOWN';
  const holder = err?.holder === 'controller' || err?.holder === 'installer' ? err.holder : null;
  return { code, message: err?.message || String(err), messageKey: `errors.${code}`, holder };
}

/**
 * A port picker that refused for a reason other than a dismissal: a DOM
 * exception from requestPort()/releasePort() (a permissions-policy block, a
 * lost user activation). It has no machine code from any module; its own
 * code keeps it apart from real unknowns in GA4, and the step's own copy
 * (connectError) is a better answer than errors.UNKNOWN.
 */
function pickerFailure(err) {
  return { code: 'PICKER_FAILED', message: err?.message || String(err), messageKey: 'connectError' };
}

/** The browser could not read the picked file (NotReadableError: the file
 *  was moved, replaced or is a cloud placeholder that never downloaded). */
class FileUnreadableError extends Error {
  constructor(cause) {
    super(cause?.message || String(cause), { cause });
    this.code = 'FILE_UNREADABLE';
  }
}

const RAW_KIND_KEY = { merged: 'rawKindMerged', app: 'rawKindApp', unknown: 'rawKindUnknown' };

// The flow's name in analytics (flow_step, flow_abandon) and in data-flow.
const FLOW = 'firmware_wizard';
const BUILD = process.env.NEXT_PUBLIC_BUILD_ID || 'dev';

// Advice shown only after a failure comes from the lazy HelpFirmware namespace
// (src/shell/HelpMessages), never FirmwarePage, whose strings ship in the HTML
// of every page. A busy port names who holds it when another tab of this app
// does (FlasherService reads the beacons in portLock.js).

// Ports Chromium reported unplugged. A replug never revives the object the
// wizard holds: Chromium hands out a NEW SerialPort for the replugged radio,
// and opening the old one fails before a byte is sent, which reads as
// PORT_BUSY. The PORT_BUSY help itself says to unplug the radio and press
// Read the chip again, so that press must find the new port. `connected` is
// read too where the browser has it; the set covers browsers without it.
const lostPorts = new WeakSet();
const isLostPort = p => p?.connected === false || lostPorts.has(p);

function portIds(p) {
  try {
    const info = p?.getInfo?.() || {};
    return `${info.usbVendorId}:${info.usbProductId}`;
  } catch {
    return 'undefined:undefined';
  }
}

/** The replugged radio among the ports already granted to this page: the one
 *  live port with the lost one's USB ids, or null when there is none or more
 *  than one (the person picks then). Never rejects. */
async function grantedReplug(lost) {
  try {
    const ids = portIds(lost);
    const ports = await navigator.serial.getPorts();
    const same = ports.filter(p => p !== lost && !isLostPort(p) && portIds(p) === ids);
    return same.length === 1 ? same[0] : null;
  } catch {
    return null;
  }
}

function HelpFailureText({ failure }) {
  const t = useTranslations('HelpFirmware');
  if (failure.code === FLASH_ERROR_CODES.PORT_BUSY && (failure.holder === 'controller' || failure.holder === 'installer')) {
    return t(`portBusy.${failure.holder}`);
  }
  return t(failure.messageKey);
}

// Shown under CONNECT_FAILED's advice: esptool-js already tried its resets seven
// times, so a chip that still says nothing has to be put into its ROM download
// mode by hand (BOOT/RESET), which the recovery guide describes.
function ForceBootLine({ className, guideChunk }) {
  const t = useTranslations('HelpFirmware');
  return <p className={className}>{t.rich('connectFailedForce', { guideLink: chunks => guideChunk(RECOVERY_MODE_GUIDE, chunks) })}</p>;
}

// The two failures a wrong port explains better than a busy port or a silent
// radio: the port is not a USB device at all (src/functions/serialPortId.js).
const WRONG_PORT_CODES = new Set([FLASH_ERROR_CODES.PORT_BUSY, FLASH_ERROR_CODES.CONNECT_FAILED]);
function chipFailure(err, port) {
  const failure = errorFrom(err);
  if (!failure.holder && WRONG_PORT_CODES.has(failure.code) && lacksUsbId(port)) {
    return { ...failure, messageKey: 'noUsbId', wrongPort: true };
  }
  return failure;
}

function HelpLine({ id, className }) {
  const t = useTranslations('HelpFirmware');
  return <p className={className}>{t(id)}</p>;
}

/**
 * The failure's code in GA4 (app_error, kind 'flasher'), after consent only
 * (track() checks). Only the code word: never the message, which can carry an
 * archive's directory or file name. Route = origin + path, as every app_error.
 */
function reportFailure(code) {
  try {
    track('app_error', { kind: 'flasher', code, route: `${window.location.origin}${window.location.pathname}`, build: BUILD });
  } catch { /* analytics only */ }
}

export default function FirmwareWizard() {
  const t = useTranslations('FirmwarePage');
  const tConnection = useTranslations('ConnectionPanel');
  const locale = useLocale();

  const usbSupported = useSyncExternalStore(noopSubscribe, getUsbSnapshot, getFalseServerSnapshot);

  // --- step 1: the port -------------------------------------------------
  const [port, setPort] = useState(null);
  const [connectNote, setConnectNote] = useState(null); // 'handedOver' | 'picked' | 'cancelled'
  const [bleActive, setBleActive] = useState(false);

  // --- step 2: the chip -------------------------------------------------
  const [chipInfo, setChipInfo] = useState(null);

  // --- step 3: the releases ---------------------------------------------
  const [releases, setReleases] = useState(null);
  const [releasesError, setReleasesError] = useState(null);
  const [downloadStarted, setDownloadStarted] = useState(false);
  // The archive being fetched by "Download and load", or null.
  const [fetching, setFetching] = useState(null);

  // --- step 4: the image ------------------------------------------------
  const [rawMode, setRawMode] = useState(false);
  const [image, setImage] = useState(null); // { kind: 'archive'|'raw', … }
  const [override, setOverride] = useState(false);
  const [dragging, setDragging] = useState(false);

  // --- step 5: backup + write -------------------------------------------
  const [backupEnabled, setBackupEnabled] = useState(true);
  const [backup, setBackup] = useState(null); // { url, size, name }
  const [mode, setMode] = useState('three-file');
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [written, setWritten] = useState(false);

  // --- cross-cutting ----------------------------------------------------
  const [busy, setBusy] = useState(null); // 'port'|'detect'|'fetch'|'load'|'backup'|'write'
  const [progress, setProgress] = useState(null);
  const [log, setLog] = useState([]);
  const [failure, setFailure] = useState(null); // { code, message, messageKey }
  const [navBlocked, setNavBlocked] = useState(false);

  // The one state the whole navigation lock below keys on.
  // Both phases talk to the radio over the serial port, and losing the port
  // partway through either one is destructive — a write can leave the
  // receiver unable to start, and a backup is the one step the recovery guide
  // calls unrepeatable, because it can only be taken while the radio still
  // works. `detect`, `port` and `load` are excluded on purpose: the first two
  // are momentary and the third never touches the device, so locking the
  // whole site during them would be an obstacle with nothing behind it.
  const devicePhase = busy === 'write' || busy === 'backup' ? busy : null;
  const writing = devicePhase !== null;

  const fileInputRef = useRef(null);
  const loadReasonRef = useRef(null);
  const loadedRef = useRef(null);
  const focusLoadedRef = useRef(false);
  const backupUrlRef = useRef(null);
  const afterFlashRef = useRef(null);
  const failureRef = useRef(null);
  const progressRef = useRef(null);
  const logBufferRef = useRef([]);
  const logIdRef = useRef(0);
  const rafRef = useRef(0);

  // One rAF flush for BOTH streams. backup() emits a progress event per 4 KB
  // packet; esptool-js narrates its own writes through the same terminal, so
  // neither may drive a setState per event.
  const scheduleFlush = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      if (progressRef.current) {
        setProgress(progressRef.current);
        progressRef.current = null;
      }
      if (logBufferRef.current.length) {
        const incoming = logBufferRef.current;
        logBufferRef.current = [];
        setLog(prev => {
          const next = prev.concat(incoming);
          return next.length > LOG_MAX_LINES ? next.slice(next.length - LOG_MAX_LINES) : next;
        });
      }
    });
  }, []);

  useEffect(() => {
    const onProgress = payload => { progressRef.current = payload; scheduleFlush(); };
    const onLog = payload => {
      const text = typeof payload?.line === 'string' ? payload.line : '';
      if (!text.trim()) return;
      logIdRef.current += 1;
      logBufferRef.current.push({ id: logIdRef.current, text });
      scheduleFlush();
    };
    eventBus.on('flash:progress', onProgress);
    eventBus.on('flash:log', onLog);
    return () => {
      eventBus.off('flash:progress', onProgress);
      eventBus.off('flash:log', onLog);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    };
  }, [scheduleFlush]);

  // Release the esptool-js transport (and with it the SerialPort) if the user
  // navigates away mid-session, and drop the backup's object URL.
  //
  // This teardown is correct for every state EXCEPT a write in flight, where
  // closing the port truncates the image being written — which is what the
  // navigation lock below exists to make unreachable. It is deliberately not
  // conditional on `busy`: a cleanup that declined to release the port would
  // leak it instead, and by the time this runs the damage is already done.
  useEffect(() => () => {
    flasherService.disconnect().catch(() => {});
    if (backupUrlRef.current) URL.revokeObjectURL(backupUrlRef.current);
  }, []);

  // Remembers every port Chromium reports unplugged (the event bubbles from
  // the port to navigator.serial), for detectChip's replug check.
  useEffect(() => {
    const serial = typeof navigator !== 'undefined' ? navigator.serial : null;
    if (typeof serial?.addEventListener !== 'function') return undefined;
    const onDisconnect = event => {
      if (event.target && event.target !== serial) lostPorts.add(event.target);
    };
    serial.addEventListener('disconnect', onDisconnect);
    return () => serial.removeEventListener('disconnect', onDisconnect);
  }, []);

  // --- the navigation lock ----------------------------------------------
  //
  // `busy` gates every button on this page and no link anywhere on it. During
  // a write the page still offers the recovery-guide link about 15 px above
  // the risk checkbox, the page's own "Back to controller", and every
  // SiteFooter entry — and one click on any of them unmounts this component,
  // runs the teardown above, and cuts writeFlash() off partway. Silently: the
  // component is gone, so none of the WRITE_FAILED copy ever renders.
  //
  // Two guards, because they cover disjoint sets of navigations and neither
  // covers the other's:
  //   - `beforeunload` catches everything that leaves the DOCUMENT — closing
  //     the tab, reloading, typing a URL, following an external link. Same
  //     pattern as useAudioRecording.js's unfinalised-recording guard.
  //   - a capture-phase `click` listener on the document catches what does
  //     NOT leave the document: every in-app <Link>, including the ones this
  //     component does not own. Capture phase so it runs before Next's own
  //     handler on the anchor. `beforeunload` is blind to these — no unload
  //     happens at all, just an unmount.
  // Which clicks are exempt (the backup's own download link above all) is
  // decided by shouldBlockNavigation, in its own module so each exemption is
  // driven for real from the plain-Node suite.
  useEffect(() => {
    if (!devicePhase) return undefined;

    // Publish the phase for the one navigation route this component cannot
    // intercept itself: SiteHeader's language <select>, which calls
    // router.replace() with no anchor to find and no unload to catch.
    setDeviceBusyPhase(devicePhase);

    const onBeforeUnload = event => {
      event.preventDefault();
      event.returnValue = '';
    };

    const onClickCapture = event => {
      const target = event.target;
      const anchor = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
      const blocked = shouldBlockNavigation({
        defaultPrevented: event.defaultPrevented,
        button: event.button,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        // getAttribute, not `.href`: the property resolves to an absolute URL
        // and would hide an empty or fragment-only attribute.
        anchor: anchor && {
          href: anchor.getAttribute('href'),
          target: anchor.getAttribute('target'),
          hasDownload: anchor.hasAttribute('download'),
        },
        currentUrl: window.location.href,
      });
      if (!blocked) return;
      event.preventDefault();
      // stopPropagation as well as preventDefault: Next's <Link> routes from
      // its own click handler, and a bubble-phase handler that never sees
      // defaultPrevented would navigate anyway.
      event.stopPropagation();
      setNavBlocked(true);
    };

    // Back/Forward. `popstate` fires AFTER the navigation is committed and
    // cannot be cancelled, so the only lever is to put the entry back. One
    // sentinel entry is pushed when the lock arms; the first Back press lands
    // on it and this handler re-pushes, leaving the user on the page with an
    // explanation instead of a silently aborted flash. Cost, accepted
    // deliberately: the sentinel outlives the lock, so after the operation
    // finishes one extra Back press is needed to leave. Consuming it on
    // cleanup would race with a real navigation already in flight.
    const onPopState = () => {
      window.history.pushState(null, '');
      setNavBlocked(true);
    };
    window.history.pushState(null, '');

    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClickCapture, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      setDeviceBusyPhase(null);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('popstate', onPopState);
    };
  }, [devicePhase, writing]);

  // A file dropped outside the drop zone would make the browser open it in
  // this tab: the installer unloads, and a backup or a write with it. The
  // load step is always shown, so for as long as the wizard is mounted the
  // window cancels dragover and drop in the capture phase; the zone's own
  // onDrop still runs (preventDefault does not stop propagation) and is the
  // only thing that reads a dropped file.
  useEffect(() => {
    const cancelStrayDrop = event => event.preventDefault();
    window.addEventListener('dragover', cancelStrayDrop, true);
    window.addEventListener('drop', cancelStrayDrop, true);
    return () => {
      window.removeEventListener('dragover', cancelStrayDrop, true);
      window.removeEventListener('drop', cancelStrayDrop, true);
    };
  }, []);

  // Bluetooth cannot reach the ROM bootloader at all. Read once on mount and
  // again whenever the app's own connection changes, so the notice reflects
  // what is actually live rather than what was live when the page opened.
  useEffect(() => {
    const sync = () => setBleActive(serialService.transportType === 'ble');
    sync();
    eventBus.on('connectionChange', sync);
    return () => eventBus.off('connectionChange', sync);
  }, []);

  // The release list is public and edge-cached; fetching it on mount means the
  // step is already populated by the time detection unlocks it.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/firmware-releases')
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => { if (!cancelled) setReleases(Array.isArray(data) ? data : []); })
      .catch(err => { if (!cancelled) setReleasesError(err?.message || String(err)); });
    return () => { cancelled = true; };
  }, []);

  const detection = useMemo(() => (
    chipInfo
      ? detectVariantFromEfuse({ psramCap: chipInfo.psramCap, psramVendor: chipInfo.psramVendor })
      : null
  ), [chipInfo]);
  const detectedVariant = detection?.variant ?? null;

  const variantLabel = useCallback(
    variant => (variant ? t(`variants.${variant}`) : t('steps.detect.variantUnknown')),
    [t],
  );

  // --- actions ----------------------------------------------------------

  /**
   * Drops every answer that describes the radio that WAS on the other end of
   * the cable. Called when the port changes to a different one.
   *
   * Everything downstream of step 1 is about one specific unit, and none of
   * it is labelled with which unit that was. Three separate hazards close
   * here; each was reproduced, and each ends with the wrong radio written:
   *   - `chipInfo` (and with it `archiveVerdict`, derived from it) keeps
   *     describing radio A while the write goes to radio B. Worse,
   *     FlasherService's `_loader` is still bound to A's transport, so the
   *     write does not reach B at all — it goes back to A, which the user
   *     believes they have finished with.
   *   - `override` is consent given about A's verdict. Reusing it as consent
   *     about B's is the same defect the derived verdict already fixed once,
   *     one level up: the verdict was unfrozen, the consent to it was not.
   *   - `backup` satisfies the write gate, and the Backup button reports
   *     "already read in this session" — while the only saved file came off
   *     A. A backup is the one step of this whole flow that cannot be redone
   *     after the fact ("you can only take a backup while the radio still
   *     works"), so B would be written with no way back.
   *
   * `written` is deliberately NOT reset: a finished session stays finished,
   * and its copy already says to reload the page to flash again.
   */
  const forgetRadio = useCallback(() => {
    setChipInfo(null);
    setImage(null);
    setOverride(false);
    setBackup(null);
    setProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (backupUrlRef.current) {
      // The link that offered it is unmounted by setBackup(null) above, so
      // keeping the URL alive would only hold the whole 8 MB read in memory
      // with nothing able to reach it.
      URL.revokeObjectURL(backupUrlRef.current);
      backupUrlRef.current = null;
    }
  }, []);

  const takePort = useCallback(async () => {
    setFailure(null);
    setConnectNote(null);
    setBusy('port');
    try {
      // Read the transport SYNCHRONOUSLY before any await: when nothing is
      // connected over USB there is nothing to hand over, and requestPort()
      // must be reached with the click's transient activation intact.
      const handoverPossible = serialService.transportType === 'usb';
      // releasePortForHandoff() returns null for BLE or not-connected, and
      // clears the connection state completely. null means "no port", never
      // "try anyway".
      const handedOver = handoverPossible ? await serialService.releasePortForHandoff() : null;
      // Short-circuit, so requestPort() is still only reached when no handover
      // happened — and, in that branch, with no await ahead of it.
      const picked = handedOver || await navigator.serial.requestPort();

      // Chromium hands back the SAME SerialPort object for a port already
      // granted to this page, so identity is what distinguishes "the user
      // re-picked the radio they were already on" from "a different unit".
      if (port && picked !== port) {
        forgetRadio();
        // esptool-js still holds the PREVIOUS radio's port open and
        // `_loader` still points at its transport. connect() would replace
        // both on the next detect, but until then the old port stays open
        // and locked, and any write would go to the old radio.
        await flasherService.disconnect().catch(() => {});
      }

      if (!port) track('feature_use', { feature: 'firmware_wizard' });
      setPort(picked);
      setConnectNote(handedOver ? 'handedOver' : 'picked');
    } catch (err) {
      // A dismissed port picker is not an error worth shouting about.
      if (err?.name === 'NotFoundError' || err?.name === 'AbortError') {
        setConnectNote('cancelled');
      } else {
        // Not a machine code from any module — everything that reaches here is
        // a DOM exception from requestPort()/releasePort() (a permissions-policy
        // block, say). errors.UNKNOWN's "no specific advice for this" is a worse
        // answer than the copy this step already has.
        setFailure(pickerFailure(err));
      }
    } finally {
      setBusy(null);
    }
  }, [port, forgetRadio]);

  const detectChip = useCallback(async () => {
    if (!port) return;
    setFailure(null);
    setBusy('detect');
    setChipInfo(null);
    // The override is consent to a SPECIFIC verdict, and a re-detect can
    // change that verdict — including in the more dangerous direction. A
    // board reading `psramCap: 0` gives NOT_DETECTED; tick the override, then
    // re-detect successfully and the verdict becomes MISMATCH while the
    // write button goes from disabled to ENABLED with no new user action.
    // The verdict is already derived live rather than stored; this is the
    // same staleness one level up, in the consent to it.
    //
    // `backup` is NOT cleared here, deliberately: a re-detect on the same
    // port is the same radio, so the backup already read is still its own.
    // A DIFFERENT radio arrives through takePort, which clears it there.
    setOverride(false);
    let target = port;
    try {
      if (isLostPort(port)) {
        // Unplugged since it was picked: find the replugged radio, else ask
        // (the click's activation still holds: only getPorts() came first).
        // It may be another unit, so everything read off the old one goes.
        target = await grantedReplug(port);
        if (!target) {
          try {
            target = await navigator.serial.requestPort();
          } catch (err) {
            if (err?.name === 'NotFoundError' || err?.name === 'AbortError') {
              setConnectNote('cancelled');
              return;
            }
            setFailure(pickerFailure(err));
            return;
          }
        }
        forgetRadio();
        await flasherService.disconnect().catch(() => {});
        setPort(target);
      }
      setChipInfo(await flasherService.connect(target));
    } catch (err) {
      setFailure(chipFailure(err, target));
    } finally {
      setBusy(null);
    }
  }, [port, forgetRadio]);

  /** @returns {Promise<boolean>} whether the file produced a readable image. */
  const loadFile = useCallback(async file => {
    if (!file) return false;
    setFailure(null);
    setOverride(false);
    setImage(null);
    setBusy('load');
    let buffer = null;
    try {
      try {
        buffer = await file.arrayBuffer();
      } catch (err) {
        throw new FileUnreadableError(err);
      }
      if (rawMode) {
        setImage({
          kind: 'raw',
          name: file.name,
          bytes: new Uint8Array(buffer),
          classification: classifyRawImage(buffer),
        });
        return true;
      }
      const archive = await parseFirmwareArchive(buffer);
      // NO `verdict` here, deliberately — see archiveVerdict below. A verdict
      // stored at load time is a snapshot of a detection that can change
      // underneath it.
      setImage({ kind: 'archive', name: file.name, archive });
      return true;
    } catch (err) {
      const failure = errorFrom(err);
      // A loose ats-mini.ino.merged.bin or ats-mini.ino.bin from the release
      // page, dropped (or picked via "All files") in archive mode: the file is
      // fine for the raw option, so say that rather than only "get the .zip".
      // The code stays NOT_A_ZIP; only the advice differs.
      if (failure.code === 'NOT_A_ZIP' && buffer && classifyRawImage(buffer).kind !== 'unknown') {
        failure.messageKey = 'errors.NOT_A_ZIP_RAW';
      }
      setFailure(failure);
      return false;
    } finally {
      setBusy(null);
    }
    // `detectedVariant` is deliberately NOT a dependency: nothing in here reads
    // it any more, and reintroducing it would mean a re-detect rebuilt this
    // callback for no reason.
  }, [rawMode]);

  // "Download and load": the archive for this radio, fetched, checked against
  // GitHub's SHA-256 and handed to the same reader a file from disk goes
  // through, so the variant check and every refusal stay where they were.
  const fetchRelease = useCallback(async download => {
    setFailure(null);
    setOverride(false);
    setImage(null);
    setRawMode(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setFetching(download.asset.name);
    setBusy('fetch');
    track('feature_use', { feature: 'firmware_download' });
    try {
      const file = await downloadFirmware(download);
      const archive = await parseFirmwareArchive(await file.arrayBuffer());
      setImage({ kind: 'archive', name: file.name, archive, fetched: true });
      focusLoadedRef.current = true;
    } catch (err) {
      setFailure(errorFrom(err));
    } finally {
      setFetching(null);
      setBusy(null);
    }
  }, []);

  // The pressed button is far above what the download produced: focus goes to
  // the result, which scrolls there and reads it out.
  useEffect(() => {
    if (!image || !focusLoadedRef.current) return;
    focusLoadedRef.current = false;
    loadedRef.current?.focus();
  }, [image]);

  const clearImage = useCallback(() => {
    setImage(null);
    setOverride(false);
    setFailure(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const toggleRawMode = useCallback(event => {
    setRawMode(event.target.checked);
    setImage(null);
    setOverride(false);
    setFailure(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const onFileInput = useCallback(async event => {
    const input = event.target;
    const ok = await loadFile(input.files?.[0]);
    // Left populated on success so the native control keeps naming the file
    // the panel below is describing. Cleared on failure, because otherwise
    // re-picking the SAME file (after re-downloading a corrupt archive, say)
    // fires no change event at all and looks like the page ignored it.
    if (!ok) input.value = '';
  }, [loadFile]);

  const onDrop = useCallback(async event => {
    event.preventDefault();
    setDragging(false);
    // The dropped file never reaches the input element, so whatever it was
    // last set to would keep naming a file that is no longer the loaded one.
    if (fileInputRef.current) fileInputRef.current.value = '';
    await loadFile(event.dataTransfer?.files?.[0]);
  }, [loadFile]);

  const runBackup = useCallback(async () => {
    setFailure(null);
    setBusy('backup');
    setProgress({ phase: 'backup', written: 0, total: 1 });
    try {
      const bytes = await flasherService.backup();
      if (backupUrlRef.current) URL.revokeObjectURL(backupUrlRef.current);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      backupUrlRef.current = url;
      const name = backupFileName();
      setBackup({ url, size: bytes.length, name });
      // Start the download at once rather than waiting for a second click on
      // the link below: a backup that only lives in this tab's memory is lost
      // with the tab, and the write step is where tabs get closed. The anchor
      // is never attached, so the navigation lock's capture listener does not
      // see it (it would let a download through anyway). The link stays as
      // the fallback for a browser that blocked the automatic download.
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      anchor.click();
    } catch (err) {
      const failed = errorFrom(err);
      setFailure(failed);
      // backup() reset the chip and closed the esptool-js session (a stub
      // left mid-stream takes no further commands), so the chip read is gone
      // with it: step 2 has to run again before another backup or a write.
      // The port is kept.
      if (failed.code === FLASH_ERROR_CODES.BACKUP_FAILED) setChipInfo(null);
    } finally {
      setBusy(null);
      setProgress(null);
    }
  }, []);

  const runWrite = useCallback(async () => {
    if (!image) return;
    setFailure(null);
    setNavBlocked(false);
    setBusy('write');
    setProgress(null);
    try {
      const plan = image.kind === 'archive'
        ? buildFlashPlan(image.archive, mode)
        : [{ data: image.bytes, address: image.classification.address }];
      await flasherService.write(plan);
      setWritten(true);
      // The chip has already been hard-reset by write(); dropping the
      // esptool-js transport closes the port so the controller can reopen it.
      // `port` and `chipInfo` are deliberately KEPT: the SerialPort object is
      // still this page's to reuse, so clearing them would only send the user
      // back through the browser's port picker, and blanking the detected
      // chip right after a successful flash reads as if something went wrong.
      await flasherService.disconnect();
    } catch (err) {
      const failed = errorFrom(err);
      setFailure(failed);
      // RESET_FAILED can only be raised AFTER writeFlash() resolved: the
      // firmware IS on the flash and only the automatic restart failed.
      // Treating it as a write failure would invite a second flash of a
      // perfectly healthy radio, so the write is recorded as done and its
      // controls stay locked — the message tells the user to power-cycle.
      if (failed.code === FLASH_ERROR_CODES.RESET_FAILED) {
        setWritten(true);
        await flasherService.disconnect();
      }
    } finally {
      setBusy(null);
    }
  }, [image, mode]);

  // The after-flash steps appear in a part of the page nobody is looking at
  // (the Write button scrolled out of view under the log), and nothing else
  // tells a screen reader they exist. Focus moves to their heading once, when
  // the write ends, which scrolls them into view and reads them out.
  useEffect(() => {
    if (written) afterFlashRef.current?.focus();
  }, [written]);

  // The failure panel sits above step 1, and every step that can fail (a
  // backup above all: minutes of reading, then a timeout) is far below it, so
  // a failure landed off screen and the page looked as if it had simply
  // stopped. Its heading takes focus, which scrolls it into view; the alert
  // role still announces it.
  useEffect(() => {
    if (failure) failureRef.current?.focus();
  }, [failure]);

  // Every failure the page shows, once per occurrence (each setFailure is a
  // new object): its code to GA4 as app_error kind 'flasher'.
  useEffect(() => {
    if (failure) reportFailure(failure.wrongPort ? `${failure.code}-no-usb-id` : failure.code);
  }, [failure]);

  // --- derived gating ---------------------------------------------------

  // DERIVED on every render, never stored alongside the archive. `compareVariant`
  // is pure, so this costs nothing — and storing it is a correctness bug, not
  // an optimisation. Re-running step 2 against a SECOND radio (the retry button
  // is live for as long as a port exists, and flashing two units in one sitting
  // is the ordinary case for someone who owns two) changes `detectedVariant`
  // without touching `image`. A stored verdict then keeps reporting the first
  // radio's answer about the second radio's hardware: the page printed "the chip
  // reports QSPI … this image is the OSPI build. They match.", offered no
  // override, and let the write proceed on the risk checkbox alone. Deriving it
  // also disarms the same trap for any future path that changes `chipInfo`.
  const archiveVerdict = image?.kind === 'archive'
    ? compareVariant(detectedVariant, image.archive.variant)
    : null;
  const rawKind = image?.kind === 'raw' ? image.classification.kind : null;
  const imageUsable = image?.kind === 'archive' || (image?.kind === 'raw' && rawKind !== 'unknown');
  // A raw image carries no variant marker at all, so it can never be
  // confirmed — the same override the mismatch path uses applies to it.
  const needsOverride = image?.kind === 'archive'
    ? archiveVerdict?.requiresOverride === true
    : image?.kind === 'raw';

  // A disabled control normally says why, but not while something else is
  // running: the running step's own button already reads "Reading…" /
  // "Writing…" with a progress bar beside it, and a "Something is already
  // running" line under every other control only repeated that. `busy` still
  // disables everything; it just has no sentence of its own.
  const connectReason = !usbSupported ? 'unsupported' : null;
  const detectReason = !usbSupported ? 'unsupported' : !port ? 'noPort' : null;
  const loadReason = !chipInfo ? 'noChip' : null;
  const recommended = chipInfo ? recommendedDownload(releases, detectedVariant) : null;
  const manualOnly = !recommended && Boolean(releases || releasesError);
  // `written` comes FIRST in both chains. A finished session is a terminal
  // state, and any reason after it would be answering a question the user is
  // no longer asking.
  const backupReason = written
    ? 'alreadyWritten'
    : !chipInfo ? 'noChip' : backup ? 'backupAlreadyRead' : null;
  const writeReason = written
    ? 'alreadyWritten'
    : !chipInfo
      ? 'noChip'
      : !image
        ? 'noImage'
        : !imageUsable
          ? 'imageRefused'
          : needsOverride && !override
            ? 'overrideRequired'
            : backupEnabled && !backup
              ? 'backupRequired'
              : !riskAccepted
                ? 'riskRequired'
                : null;
  const step5Locked = Boolean(busy) || written;
  // Accepting the risk may be done while the backup reads (minutes): the write
  // itself still waits for it.
  const riskLocked = busy === 'write' || written;

  // The file picker before step 2: no dialog, focus to the line that says why.
  const refuseEarlyFile = event => {
    if (!loadReason) return;
    event.preventDefault();
    loadReasonRef.current?.focus();
  };

  // Some reasons read better as the step's own "do X first" sentence than as
  // the generic one; the rest fall through to reasons.*.
  const reasonText = (reason, localised) => (
    localised[reason] ? t(localised[reason]) : t(`reasons.${reason}`)
  );

  const currentStep = !port
    ? 1
    : !chipInfo
      ? 2
      : (!downloadStarted && !image)
        ? 3
        : !imageUsable
          ? 4
          : 5;

  // --- the funnel (analytics) ------------------------------------------
  //
  // flow_step: each step reached once per mount, from step 2 (a port picked)
  // on, and 'done' once the write landed (RESET_FAILED too: the firmware is on
  // the flash). Step 1 is the page view itself. A re-detect that goes back a
  // step sends nothing new.
  const flowStep = written ? 'done' : port ? String(currentStep) : null;
  const stepsSentRef = useRef(new Set());
  useEffect(() => {
    if (!flowStep || stepsSentRef.current.has(flowStep)) return;
    stepsSentRef.current.add(flowStep);
    trackFlowStep(FLOW, flowStep);
  }, [flowStep]);

  // flow_abandon exit 'leave': the wizard unmounted with the flow unfinished
  // (a port picked, nothing written) — an in-app link, a language switch, or
  // an error screen replacing the page (a crash reads as 'leave' too). A
  // closed tab is the pagehide scan of data-flow-step (exit 'close'), which
  // never unmounts React, so nothing is counted twice.
  const openStepRef = useRef(null);
  useEffect(() => {
    openStepRef.current = port && !written ? String(currentStep) : null;
  }, [port, written, currentStep]);
  useEffect(() => () => {
    if (openStepRef.current) trackFlowLeave(FLOW, openStepRef.current);
  }, []);

  const stepProps = n => ({
    className: `${S.step} ${currentStep === n ? S.stepCurrent : ''}`,
    'aria-current': currentStep === n ? 'step' : undefined,
  });

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
    [locale],
  );

  // The wizard's own guide links, rendered as plain text for as long as a
  // write is running. The capture-phase listener above would block them
  // anyway, but a link that looks live and does nothing is worse than a
  // sentence that plainly is not a link — and these two sit inside the copy
  // the user is most likely to be reading at exactly that moment (the risk
  // paragraph is about 15 px above the checkbox they just ticked). The
  // banner is what says why.
  const guideChunk = useCallback(
    (href, chunks) => (writing ? chunks : <Link href={href}>{chunks}</Link>),
    [writing],
  );

  const progressPercent = progress ? percentOf(progress.written, progress.total) : 0;

  return (
    <div className={S.wizard} data-flow={FLOW} data-track-area="firmware" data-flow-step={port && !written ? currentStep : undefined}>
      {!usbSupported && (
        <p className={S.unsupported} role="alert">{tConnection('unsupportedBanner')}</p>
      )}

      {/* Fixed to the viewport rather than placed in the flow: most of the
          links this lock stops are OUTSIDE the wizard — SiteFooter below it,
          "Back to controller" above it — so a banner that scrolled with the
          page would be off screen exactly when one of them is clicked. It
          never takes pointer events: clicks pass through to whatever is
          underneath, where the capture listener cancels them and this banner
          explains it, rather than the banner itself becoming a thing that
          swallows clicks for no stated reason.

          Always mounted and empty when idle, like .failureRegion above and
          for the same reason: a live region inserted together with its first
          message is not reliably announced. `status` (polite) for the standing
          line — it appears because the user pressed Write, so interrupting
          the flasher log with it would be noise; `alert` (assertive) for the
          blocked-click line, which is the response to an action that did
          nothing visible. */}
      <div className={`${S.writeLock} ${writing ? S.writeLockActive : ''}`}>
        <p className={S.writeLockText} role="status">
          {devicePhase ? t(`writeLock.banner.${devicePhase}`) : ''}
        </p>
        <p className={S.writeLockBlocked} role="alert">
          {devicePhase && navBlocked ? t(`writeLock.blocked.${devicePhase}`) : ''}
        </p>
      </div>

      {/* Always mounted so a screen reader announces a failure that appears
          later, rather than missing the insertion of the live region itself. */}
      <div className={S.failureRegion} role="alert" aria-live="assertive">
        {failure && (
          <div className={S.failure}>
            <h2 className={S.failureHeading} tabIndex={-1} ref={failureRef}>
              {t('steps.write.failureHeading')}
            </h2>
            {failure.messageKey === 'errors.UNKNOWN' ? (
              <p className={S.failureBody}>
                {t('errors.UNKNOWN', { message: capText(failure.message, MAX_DETAIL_CHARS) })}
              </p>
            ) : (
              // The fallback stands alone if the help chunk cannot load (a
              // deploy removed it): the raw reason, worded like UNKNOWN. Step 2
              // mounts HelpMessages too, so the chunk is normally loaded long
              // before a failure and the fallback is not seen.
              <HelpMessages fallback={<p className={S.failureBody}>{t('errors.UNKNOWN', { message: capText(failure.message, MAX_DETAIL_CHARS) })}</p>}>
                <p className={S.failureBody}><HelpFailureText failure={failure} /></p>
              </HelpMessages>
            )}
            {failure.code === FLASH_ERROR_CODES.PORT_BUSY && !failure.holder && !failure.wrongPort && isLinuxBrowser() && (
              <HelpMessages><HelpLine id="linuxPort" className={S.failureBody} /></HelpMessages>
            )}
            {failure.code === FLASH_ERROR_CODES.CONNECT_FAILED && !failure.wrongPort && (
              <HelpMessages><ForceBootLine className={S.failureBody} guideChunk={guideChunk} /></HelpMessages>
            )}
            {/* errors.UNKNOWN already interpolates the technical text; every
                other message is advice, so the raw text goes underneath it. */}
            {failure.messageKey !== 'errors.UNKNOWN' && (
              <p className={S.failureDetail}>{capText(failure.message, MAX_DETAIL_CHARS)}</p>
            )}
          </div>
        )}
      </div>

      <ol className={S.steps} aria-label={t('wizard.stepsLabel')}>
        {/* ---------------------------------------------------------- 1 */}
        <li {...stepProps(1)}>
          <h2 className={S.stepTitle}>{t('steps.connect.title')}</h2>
          <p className={S.stepIntro}>{t('steps.connect.intro')}</p>

          {bleActive && <p className={S.warn}>{t('steps.connect.bleNotice')}</p>}

          {!usbSupported && (
            <p className={S.note}>
              {t.rich('steps.connect.manualRoutes', { guideLink: chunks => guideChunk(INSTALL_GUIDE, chunks) })}
            </p>
          )}

          <button
            type="button"
            className={S.primary}
            onClick={takePort}
            disabled={Boolean(connectReason || busy)}
            aria-describedby={connectReason ? 'fw-reason-connect' : undefined}
          >
            {busy === 'port'
              ? t('steps.connect.busy')
              : port ? t('steps.connect.retry') : t('steps.connect.action')}
          </button>
          {connectReason && (
            <p className={S.reason} id="fw-reason-connect">{t(`reasons.${connectReason}`)}</p>
          )}
          {/* "A USB port has been selected." in green beside the warning below
              contradicted it, and people went on to "Read the chip" on COM1 /
              a Bluetooth port (CONNECT_FAILED-no-usb-id in GA4). */}
          {connectNote && !(connectNote === 'picked' && port && lacksUsbId(port)) && (
            <p className={connectNote === 'cancelled' ? S.warnText : S.ok}>
              {t(`steps.connect.${connectNote}`)}
            </p>
          )}
          {port && !chipInfo && lacksUsbId(port) && (
            <HelpMessages><HelpLine id="noUsbId" className={S.warnText} /></HelpMessages>
          )}
        </li>

        {/* ---------------------------------------------------------- 2 */}
        <li {...stepProps(2)}>
          <h2 className={S.stepTitle}>{t('steps.detect.title')}</h2>
          <p className={S.stepIntro}>{t('steps.detect.intro')}</p>
          {/* What the button does to the radio, and how to get it back. */}
          <HelpMessages><HelpLine id="detectNote" className={S.note} /></HelpMessages>

          <button
            type="button"
            className={S.primary}
            onClick={detectChip}
            disabled={Boolean(detectReason || busy)}
            aria-describedby={detectReason ? 'fw-reason-detect' : undefined}
          >
            {busy === 'detect' ? t('steps.detect.busy') : t('steps.detect.action')}
          </button>
          {detectReason && (
            <p className={S.reason} id="fw-reason-detect">
              {reasonText(detectReason, { noPort: 'steps.detect.locked' })}
            </p>
          )}

          {chipInfo && (
            <>
              <dl className={S.facts}>
                <div className={S.fact}>
                  <dt>{t('steps.detect.chipLabel')}</dt>
                  <dd className={S.mono}>{chipInfo.chip}</dd>
                </div>
                <div className={S.fact}>
                  <dt>{t('steps.detect.psramLabel')}</dt>
                  <dd>
                    <span className={S.mono}>{detection?.psramLabel || t('steps.detect.psramUnknown')}</span>
                    <span className={S.factNote}>
                      {t('steps.detect.psramRaw', {
                        cap: String(chipInfo.psramCap),
                        vendor: chipInfo.psramVendor || t('steps.detect.vendorUnknown'),
                      })}
                    </span>
                  </dd>
                </div>
                <div className={S.fact}>
                  <dt>{t('steps.detect.variantLabel')}</dt>
                  <dd className={detectedVariant ? S.ok : S.warnText}>{variantLabel(detectedVariant)}</dd>
                </div>
                {Array.isArray(chipInfo.features) && chipInfo.features.length > 0 && (
                  <div className={S.fact}>
                    <dt>{t('steps.detect.featuresLabel')}</dt>
                    <dd className={S.mono}>{chipInfo.features.join(', ')}</dd>
                  </div>
                )}
              </dl>
              {!detectedVariant && (
                <p className={S.warn}>
                  {t.rich('steps.detect.notRecognised', { guideLink: chunks => guideChunk(INSTALL_GUIDE, chunks) })}
                </p>
              )}
            </>
          )}
        </li>

        {/* ---------------------------------------------------------- 3 */}
        <li {...stepProps(3)}>
          <h2 className={S.stepTitle}>{t('steps.download.title')}</h2>
          <p className={S.stepIntro}>{t('steps.download.intro')}</p>
          {/* After "Read the chip" the radio waits in programming mode; one
              line, in whichever of steps 3 and 4 is current, says how to get
              it back without installing. */}
          {chipInfo && !written && currentStep === 3 && (
            <HelpMessages><HelpLine id="notInstalling" className={S.note} /></HelpMessages>
          )}

          {!chipInfo ? (
            <p className={S.reason}>{t('steps.download.locked')}</p>
          ) : (
            <>
              {!detectedVariant && <p className={S.warn}>{t('steps.download.unknownVariantWarning')}</p>}
              {recommended && (
                <>
                  <button
                    type="button"
                    className={S.primary}
                    onClick={() => fetchRelease(recommended)}
                    disabled={Boolean(busy) || written}
                    aria-describedby="fw-fetch-note"
                  >
                    {fetching === recommended.asset.name
                      ? t('steps.download.fetching')
                      : t('steps.download.fetch', { version: recommended.release.version })}
                  </button>
                  <p className={S.note} id="fw-fetch-note">{t('steps.download.fetchNote', { variant: variantLabel(detectedVariant) })}</p>
                </>
              )}

              {releasesError && <p className={S.warn}>{t('steps.download.error', { message: releasesError })}</p>}
              {!releases && !releasesError && <p className={S.note}>{t('steps.download.loading')}</p>}
              {releases && releases.length === 0 && <p className={S.warn}>{t('steps.download.empty')}</p>}

              {/* Everything else about the releases: other versions, other
                  builds, downloading by hand. Open when there is no one-press
                  way (unknown hardware, no checksum). */}
              <details key={manualOnly ? 'open' : 'closed'} className={S.customFirmware} open={manualOnly || undefined}>
              <summary>{t('steps.download.manualSummary')}</summary>
              <p className={S.note}>{t('steps.download.otaNote')}</p>
              <p className={S.note}>{t('steps.download.deadLinkNote')}</p>
              {releases && releases.length > 0 && (
                <ul className={S.releases}>
                  {releases.map(release => {
                    const archives = release.assets.filter(asset => asset.kind === 'archive');
                    return (
                      <li key={release.tag} className={S.release}>
                        <p className={S.releaseHead}>
                          <a href={release.url} target="_blank" rel="noopener noreferrer" className={S.releaseTag}>
                            {release.tag}
                          </a>
                          {release.publishedAt && (
                            <span className={S.releaseDate}>
                              {t('steps.download.publishedAt', {
                                date: dateFormatter.format(new Date(release.publishedAt)),
                              })}
                            </span>
                          )}
                        </p>
                        {archives.length > 0 && (
                          <ul className={S.assets}>
                            {archives.map(asset => {
                              const matches = Boolean(detectedVariant) && asset.variant === detectedVariant;
                              return (
                                <li
                                  key={asset.name}
                                  className={`${S.asset} ${matches ? S.assetMatch : S.assetOther}`}
                                >
                                  {/* target/rel, matching the release-tag link
                                      above: a listed build can be deleted
                                      upstream minutes after this list was
                                      fetched (deadLinkNote says so), and a
                                      same-tab 404 would unmount the wizard,
                                      run disconnect(), and throw away both the
                                      handed-over port and the detection. */}
                                  <a
                                    href={asset.url}
                                    className={S.assetLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => setDownloadStarted(true)}
                                  >
                                    {asset.name}
                                  </a>
                                  <span className={matches ? S.badgeOk : S.badgeWarn}>
                                    {matches
                                      ? t('steps.download.recommended')
                                      : asset.variant
                                        ? t('steps.download.mismatchWarning', { variant: variantLabel(asset.variant) })
                                        : t('steps.download.unknownAssetVariant')}
                                  </span>
                                  {matches && fetchableAsset(release, detectedVariant) === asset && (
                                    <button
                                      type="button"
                                      className={S.secondary}
                                      onClick={() => fetchRelease({ release, asset })}
                                      disabled={Boolean(busy) || written}
                                    >
                                      {fetching === asset.name ? t('steps.download.fetching') : t('steps.download.fetchOther', { version: release.version })}
                                    </button>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              <p className={S.note}>
                <a
                  href="https://github.com/esp32-si4732/ats-mini/releases"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('steps.download.releasesLink')}
                </a>
              </p>
              </details>

              {/* The list above is the OFFICIAL project's releases and nothing
                  else — the route reads that repository alone. Two other
                  firmwares exist and people do run them, so saying where they
                  live is more useful than letting someone conclude this page
                  is the whole world. Neither can be offered as a download
                  here: the Monster fork publishes no releases at all (its
                  images are committed into the repository tree) and Berndt's
                  is a single merged image on the author's own site. Both must
                  come in through the raw-image path, which cannot check a
                  variant — hence the warning rather than a convenience. */}
              <details className={S.customFirmware}>
                <summary>{t('steps.download.customSummary')}</summary>
                <p>{t('steps.download.customIntro')}</p>
                <ul>
                  <li>
                    <a
                      href="https://github.com/Ho52198/ats-mini-monster"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('steps.download.customMonsterName')}
                    </a>{' '}
                    {t('steps.download.customMonsterNote')}{' '}
                    <Link href="/guides/installing-monster-firmware">
                      {t('steps.download.customGuideLink')}
                    </Link>
                  </li>
                  <li>
                    <a
                      href="http://www.hjberndt.de/dvb/pocketSI4735DualCoreDecoder.html"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t('steps.download.customBerndtName')}
                    </a>{' '}
                    {t('steps.download.customBerndtNote')}{' '}
                    <Link href="/guides/installing-berndt-firmware">
                      {t('steps.download.customGuideLink')}
                    </Link>
                  </li>
                </ul>
                <p className={S.warn}>{t('steps.download.customWarning')}</p>
              </details>
            </>
          )}
        </li>

        {/* ---------------------------------------------------------- 4 */}
        <li {...stepProps(4)}>
          <h2 className={S.stepTitle}>{t('steps.load.title')}</h2>
          <p className={S.stepIntro}>{image?.fetched ? t('steps.load.fetched') : t('steps.load.intro')}</p>
          {chipInfo && !written && currentStep === 4 && (
            <HelpMessages><HelpLine id="notInstalling" className={S.note} /></HelpMessages>
          )}

          {/* Loaded by "Download and load": nothing to pick. "Remove this
              file" brings the picker back. */}
          {!image?.fetched && (
          <>
          <p className={S.checkbox}>
            <input
              type="checkbox"
              id="fw-raw-mode"
              checked={rawMode}
              onChange={toggleRawMode}
              disabled={Boolean(busy)}
              aria-describedby="fw-raw-explain"
            />
            <label htmlFor="fw-raw-mode">{t('steps.load.rawToggle')}</label>
          </p>
          <p className={S.note} id="fw-raw-explain">{t('steps.load.rawExplain')}</p>

          {/* The <input type="file"> IS the control; the surrounding box only
              adds drag-and-drop on top of it and is never the only route. */}
          <div
            className={`${S.dropZone} ${dragging ? S.dropZoneActive : ''}`}
            onDragOver={event => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <label className={S.fileLabel} htmlFor="fw-file">
              {rawMode ? t('steps.load.rawFileLabel') : t('steps.load.fileLabel')}
            </label>
            <input
              type="file"
              id="fw-file"
              ref={fileInputRef}
              className={S.fileInput}
              accept={rawMode ? '.bin' : '.zip,application/zip'}
              onChange={onFileInput}
              onClick={refuseEarlyFile}
              // Not native `disabled` while step 2 is due: 16 people clicked the
              // dead control again and again (GA4, December 2026). It stays
              // focusable and a press goes to the reason instead.
              disabled={Boolean(busy)}
              aria-disabled={loadReason ? 'true' : undefined}
              aria-describedby={loadReason ? 'fw-drop-hint fw-reason-load' : 'fw-drop-hint'}
            />
            <p className={S.note} id="fw-drop-hint">
              {dragging ? t('steps.load.dropActive') : t('steps.load.dropHint')}
            </p>
          </div>
          {loadReason && (
            <p className={S.reason} id="fw-reason-load" ref={loadReasonRef} tabIndex={-1}>
              {reasonText(loadReason, { noChip: 'steps.load.locked' })}
            </p>
          )}
          </>
          )}
          {busy === 'load' && <p className={S.note}>{t('steps.load.reading')}</p>}

          {image?.kind === 'archive' && (
            <div className={S.result}>
              <h3 className={S.resultHeading} tabIndex={-1} ref={loadedRef}>{t('steps.load.archiveHeading')}</h3>
              <dl className={S.facts}>
                <div className={S.fact}>
                  <dt>{t('steps.load.versionLabel')}</dt>
                  <dd className={S.mono}>{capText(image.archive.version, MAX_VERSION_CHARS)}</dd>
                </div>
                <div className={S.fact}>
                  <dt>{t('steps.load.variantLabel')}</dt>
                  <dd>{variantLabel(image.archive.variant)}</dd>
                </div>
              </dl>
              <p
                className={
                  archiveVerdict.status === 'match'
                    ? S.ok
                    : archiveVerdict.status === 'mismatch' ? S.errorText : S.warnText
                }
              >
                {t(`verdict.${archiveVerdict.reason}`, {
                  detected: variantLabel(detectedVariant),
                  archive: variantLabel(image.archive.variant),
                })}
              </p>
              {resetsBandSettings(parseReleaseVersion(image.archive.version)) && (
                <p className={S.note}>{t('steps.load.bandResetNote')}</p>
              )}
              {image.archive.changelog && (
                <details className={S.changelog}>
                  <summary>{t('steps.load.changelogHeading')}</summary>
                  <pre>{capText(image.archive.changelog, MAX_CHANGELOG_CHARS)}</pre>
                </details>
              )}
              <button type="button" className={S.secondary} onClick={clearImage}>
                {t('steps.load.clear')}
              </button>
            </div>
          )}

          {image?.kind === 'raw' && (
            <div className={S.result}>
              <h3 className={S.resultHeading}>{t('steps.load.rawHeading')}</h3>
              <p className={S.mono}>{capText(image.name, MAX_VERSION_CHARS)}</p>
              <p className={rawKind === 'unknown' ? S.errorText : S.warnText}>
                {t(`steps.load.${RAW_KIND_KEY[rawKind]}`)}
              </p>
              {image.classification.address !== null && (
                <p className={S.mono}>
                  {t('steps.load.rawAddress', { address: formatAddress(image.classification.address) })}
                </p>
              )}
              <p className={S.warnText}>{t('steps.load.rawNoVariant')}</p>
              <button type="button" className={S.secondary} onClick={clearImage}>
                {t('steps.load.clear')}
              </button>
            </div>
          )}

          {image && imageUsable && needsOverride && (
            <>
              <p className={S.checkbox}>
                <input
                  type="checkbox"
                  id="fw-override"
                  checked={override}
                  onChange={event => setOverride(event.target.checked)}
                  aria-describedby="fw-override-hint"
                />
                <label htmlFor="fw-override">{t('steps.load.override')}</label>
              </p>
              <p className={S.note} id="fw-override-hint">{t('steps.load.overrideHint')}</p>
            </>
          )}
        </li>

        {/* ---------------------------------------------------------- 5 */}
        <li {...stepProps(5)}>
          <h2 className={S.stepTitle}>{t('steps.write.title')}</h2>
          <p className={S.stepIntro}>{t('steps.write.intro')}</p>
          <p className={S.warn}>{t('warranty.gateReminder')}</p>

          <p className={S.checkbox}>
            <input
              type="checkbox"
              id="fw-backup-toggle"
              checked={backupEnabled}
              onChange={event => setBackupEnabled(event.target.checked)}
              disabled={step5Locked}
              aria-describedby={step5Locked && writeReason ? 'fw-backup-hint fw-reason-write' : 'fw-backup-hint'}
            />
            <label htmlFor="fw-backup-toggle">{t('steps.write.backupToggle')}</label>
          </p>
          <p className={S.note} id="fw-backup-hint">{t('steps.write.backupHint')}</p>

          {backupEnabled && (
            <>
              <button
                type="button"
                className={S.secondary}
                onClick={runBackup}
                disabled={Boolean(backupReason || busy)}
                aria-describedby={backupReason ? 'fw-reason-backup' : undefined}
              >
                {busy === 'backup' ? t('steps.write.backupBusy') : t('steps.write.backupAction')}
              </button>
              {backupReason && (
                <p className={S.reason} id="fw-reason-backup">{t(`reasons.${backupReason}`)}</p>
              )}
              {busy === 'backup' && progress?.phase === 'backup' && (
                <div className={S.progressWrap}>
                  <div
                    className={S.progressTrack}
                    role="progressbar"
                    aria-label={t('steps.write.backupProgressLabel')}
                    aria-valuenow={progressPercent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <span className={S.progressFill} style={{ width: `${progressPercent}%` }} />
                  </div>
                  <p className={S.progressText}>{t('steps.write.percent', { percent: progressPercent })}</p>
                </div>
              )}
              {backup && (
                <p className={S.ok}>
                  {t('steps.write.backupDone', { size: formatBytes(backup.size), name: backup.name })}{' '}
                  <a className={S.downloadLink} href={backup.url} download={backup.name}>
                    {t('steps.write.backupDownload')}
                  </a>
                </p>
              )}
            </>
          )}

          {image?.kind === 'raw' ? (
            <p className={S.note}>{t('steps.write.modeRawNote')}</p>
          ) : (
            <fieldset className={S.modes} disabled={step5Locked}>
              <legend>{t('steps.write.modeLabel')}</legend>
              {/* The gating reason is attached to each radio, NOT to the
                  fieldset: screen readers generally announce a group's
                  description once on entering it, if at all, so a reason
                  parked there is the part most likely to go unheard. */}
              <p className={S.radio}>
                <input
                  type="radio"
                  id="fw-mode-three"
                  name="fw-mode"
                  value="three-file"
                  checked={mode === 'three-file'}
                  onChange={() => setMode('three-file')}
                  aria-describedby={step5Locked && writeReason ? 'fw-mode-three-hint fw-reason-write' : 'fw-mode-three-hint'}
                />
                <label htmlFor="fw-mode-three">{t('steps.write.modeThreeFile')}</label>
              </p>
              <p className={S.note} id="fw-mode-three-hint">{t('steps.write.modeThreeFileHint')}</p>
              <p className={S.radio}>
                <input
                  type="radio"
                  id="fw-mode-merged"
                  name="fw-mode"
                  value="merged"
                  checked={mode === 'merged'}
                  onChange={() => setMode('merged')}
                  aria-describedby={step5Locked && writeReason ? 'fw-mode-merged-hint fw-reason-write' : 'fw-mode-merged-hint'}
                />
                <label htmlFor="fw-mode-merged">{t('steps.write.modeMerged')}</label>
              </p>
              <p className={S.note} id="fw-mode-merged-hint">{t('steps.write.modeMergedHint')}</p>
            </fieldset>
          )}

          <p className={S.note} id="fw-risk-guide">
            {t.rich('steps.write.riskGuide', { guideLink: chunks => guideChunk(RECOVERY_GUIDE, chunks) })}
          </p>
          <p className={S.checkbox}>
            <input
              type="checkbox"
              id="fw-risk"
              checked={riskAccepted}
              onChange={event => setRiskAccepted(event.target.checked)}
              disabled={riskLocked}
              aria-describedby={riskLocked && writeReason ? 'fw-risk-guide fw-reason-write' : 'fw-risk-guide'}
            />
            <label htmlFor="fw-risk">{t('steps.write.risk')}</label>
          </p>

          <button
            type="button"
            className={S.danger}
            onClick={runWrite}
            disabled={Boolean(writeReason || busy)}
            aria-describedby={writeReason ? 'fw-reason-write' : undefined}
          >
            {busy === 'write' ? t('steps.write.busy') : t('steps.write.action')}
          </button>
          {writeReason && (
            <p className={S.reason} id="fw-reason-write">
              {reasonText(writeReason, { noImage: 'steps.write.locked' })}
            </p>
          )}

          {busy === 'write' && progress?.phase === 'write' && (
            <div className={S.progressWrap}>
              <p className={S.progressText}>
                {t('steps.write.fileProgress', {
                  index: (progress.fileIndex ?? 0) + 1,
                  count: progress.fileCount ?? 1,
                })}
              </p>
              <div
                className={S.progressTrack}
                role="progressbar"
                aria-label={t('steps.write.progressLabel')}
                aria-valuenow={progressPercent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span className={S.progressFill} style={{ width: `${progressPercent}%` }} />
              </div>
              <p className={S.progressText}>{t('steps.write.percent', { percent: progressPercent })}</p>
            </div>
          )}

          {written && !failure && <p className={S.ok}>{t('steps.write.done')}</p>}
          {/* Two things the installer cannot do for the user, and both stop
              the app from talking to the radio if skipped. Shown after
              RESET_FAILED too: the firmware is on the flash then, and the
              power cycle is the very thing that message asks for.
              `after('hard_reset')` toggles DTR/RTS, which only resets the chip
              on boards that wire that line to EN; where it is not wired the
              call SUCCEEDS and the radio keeps running the flasher stub, so
              "restarted" is not something this page can claim. And from
              firmware 2.34 the USB and Bluetooth remote interfaces are off by
              default — a merged write always clears the settings, a
              three-file write can — so the app stays mute until the user
              turns one back on. Both observed on real hardware. */}
          {written && (
            <section className={S.afterFlash} aria-labelledby="fw-after-flash">
              <h3 className={S.afterFlashHeading} id="fw-after-flash" tabIndex={-1} ref={afterFlashRef}>
                {t('steps.write.afterHeading')}
              </h3>
              <ol className={S.afterFlashSteps}>
                <li>{t.rich('steps.write.afterPowerCycle', { b: chunks => <strong>{chunks}</strong> })}</li>
                <li>{t.rich('steps.write.afterAdHoc', { b: chunks => <strong>{chunks}</strong> })}</li>
              </ol>
              {/* What the update is for: 4 in 10 people who flashed never went
                  on to the app (GA4, December 2026). */}
              <TrackedLink internal event="feature_use" params={{ feature: 'firmware_to_app' }} href="/" className={S.afterFlashLink}>
                {t('steps.write.connectApp')}
              </TrackedLink>
            </section>
          )}

          {/* Collapsed by default: the bars above already say how far a backup
              or a write has got, and the raw esptool narration is for the
              moment something went wrong. A closed <details> keeps the log
              mounted, so nothing is lost while it is shut. */}
          <details className={S.logDetails}>
            <summary>{t('steps.write.logHeading')}</summary>
            <div
              className={S.log}
              role="log"
              aria-live="polite"
              aria-label={t('steps.write.logLabel')}
              tabIndex={0}
            >
              {log.map(entry => (
                <p key={entry.id} className={S.logLine}>{entry.text}</p>
              ))}
            </div>
          </details>
        </li>
      </ol>
    </div>
  );
}
