'use client';

// App code (not a port).
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSdr } from '../SdrProvider/SdrProvider';
import IqFileDialog, { IqFileRefusal, usableCentre } from './IqFileDialog';
import IqFileInput from './IqFileInput';

// How long (animation frames) a successful open waits for the receiver's
// frequency field to appear: the connect card gives way to the workspace a
// few commits after the session runs.
const FOCUS_FRAMES = 60;

// What every instance of the flow shares (a module store): how many opens
// run, and the last open that failed with the session error it left. The
// file can be opened from the Recording section, which goes away with the
// grid when the open fails; the connect card that replaces it then says
// what happened, once, instead of the stick's "Could not open" banner.
let shared = { opening: 0, failure: null };
const sharedListeners = new Set();
function patchShared(next) {
  shared = { ...shared, ...next };
  for (const listener of [...sharedListeners]) listener();
}
function subscribeShared(listener) {
  sharedListeners.add(listener);
  return () => sharedListeners.delete(listener);
}
const getShared = () => shared;
const SERVER_SHARED = Object.freeze({ opening: 0, failure: null });
const getServerShared = () => SERVER_SHARED;

/** For tests: a clean store. */
export function resetIqFileStore() {
  shared = { opening: 0, failure: null };
}

// Each refusal its own alert node (IqFileRefusal keys its role="alert" on
// it): a second refusal in a row, even with the same words, is said again,
// while "Choose again" beside it stays the same element and keeps focus.
let refusalSeq = 0;
const refusalOf = fields => ({ ...fields, seq: ++refusalSeq });

function usable(element) {
  return element instanceof HTMLElement && element.isConnected && !element.closest('[inert], [hidden]');
}

/**
 * After a file opened: focus to the active VFO's frequency field,
 * once it exists, unless the user already put focus somewhere real
 * meanwhile. Module level: the component that asked (the connect card) is
 * gone by the time the field mounts.
 */
function focusFrequencySoon(opener) {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
  let left = FOCUS_FRAMES;
  const step = () => {
    const active = document.activeElement;
    const free = !active || active === document.body || active === opener || !active.isConnected || active.closest('dialog');
    if (!free) return;
    const field = document.querySelector('[data-sdr-freq]');
    if (usable(field)) {
      field.focus();
      return;
    }
    left -= 1;
    if (left > 0) window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

/**
 * The one way to open an IQ file, shared by the connect
 * card, the Recording section's "Open an IQ file…", the lost banner's "Open
 * another file", the strip's chip menu and the Recordings rows.
 *
 *   openPicker(fromEl)            the browser's file picker (a user gesture)
 *   openFiles(files, fromEl)      files from the picker or a drop
 *   openRecording(id, fromEl)     one of our own finished IQ rows, no dialog
 *   input, dialog                 render both wherever the hook is used
 *   alert                         the refusal, in place (only with
 *                                 `inlineAlert`: the connect card); without
 *                                 it a refusal shows in the dialog
 *   opening                       a probe or an open is running
 *   isOwnError(error)             the session error this flow already
 *                                 explained (a failed open), so the card
 *                                 does not say it twice
 *
 * The UI never reads a file itself: the service probes it through the
 * driver catalog (`service.probeIqFile`), so no driver file is in any chunk
 * but the driver's own. A file whose rate and centre come from its metadata
 * opens at once; any other asks in the dialog. Every refusal is one alert
 * with "Choose again"; a cancelled open (a Disconnect or the family switch
 * meanwhile) says nothing. Focus: back to the opener when the
 * dialog closes without a file, to the frequency field after a success.
 */
export function useOpenIqFile({ inlineAlert = false, service: given = null } = {}) {
  const { service: provided, error: sessionError } = useSdr();
  const service = given ?? provided;
  const outerInput = useRef(null);
  const dialogInput = useRef(null);
  const opener = useRef(null);
  const token = useRef(0);
  // An open the service is running (Play pressed): a Cancel cannot stop it,
  // so its outcome is still handled.
  const inFlight = useRef(false);
  const store = useSyncExternalStore(subscribeShared, getShared, getServerShared);
  const [probe, setProbe] = useState(null);
  const [probeKey, setProbeKey] = useState(0);
  const [refusal, setRefusal] = useState(null);
  const [opening, setOpening] = useState(false);
  // Shown in the dialog: a file to ask about, or a refusal with no card to hold it.
  const dialogOpen = probe !== null || (refusal !== null && !inlineAlert);
  const dialogOpenRef = useRef(dialogOpen);
  useLayoutEffect(() => {
    dialogOpenRef.current = dialogOpen;
  });

  const remember = useCallback(fromEl => {
    const element = fromEl ?? (typeof document !== 'undefined' ? document.activeElement : null);
    if (element instanceof HTMLElement && element !== document.body && !element.closest('dialog')) opener.current = element;
  }, []);

  const backToOpener = useCallback(() => {
    const target = opener.current;
    // After the dialog's own close steps (they restore focus too): only if
    // focus has nowhere real to be.
    window.setTimeout(() => {
      const active = document.activeElement;
      // Nowhere real: <body>, a removed node, or a control of the dialog
      // that just closed (its close steps gave focus back to <body>, or
      // to nothing, when the dialog opened over a removed control).
      const nowhere = !active || active === document.body || !active.isConnected || Boolean(active.closest('dialog:not([open])'));
      if (usable(target) && nowhere) target.focus();
    }, 0);
  }, []);

  const closeAll = useCallback(() => {
    token.current += 1;
    setProbe(null);
    setRefusal(null);
    setOpening(false);
  }, []);

  const finish = useCallback((result, name) => {
    if (result?.ok) {
      patchShared({ failure: null });
      setProbe(null);
      setRefusal(null);
      focusFrequencySoon(opener.current);
      return;
    }
    if (result?.reason === 'cancelled') {
      const wasOpen = dialogOpenRef.current;
      setProbe(null);
      setRefusal(null);
      if (wasOpen) backToOpener();
      return;
    }
    const reason = result?.probeReason ?? result?.reason ?? 'failed';
    const failed = refusalOf({ reason, name });
    const error = result?.reason === 'failed' ? service?.snapshotStatus?.().error ?? null : null;
    patchShared({ failure: error ? { error, refusal: failed } : null });
    setRefusal(failed);
  }, [service, backToOpener]);

  const open = useCallback(async (picked, choices) => {
    const mine = ++token.current;
    setOpening(true);
    let result;
    patchShared({ opening: shared.opening + 1 });
    inFlight.current = true;
    try {
      result = await service.openIqFile(picked, choices);
    } catch {
      result = { ok: false, reason: 'failed' };
    } finally {
      inFlight.current = false;
      patchShared({ opening: shared.opening - 1 });
    }
    if (mine !== token.current) return;
    setOpening(false);
    finish(result, picked.name);
  }, [service, finish]);

  const openFiles = useCallback(async (files, fromEl) => {
    const list = [...(files ?? [])];
    if (list.length === 0 || !service) return;
    if (fromEl !== undefined) remember(fromEl);
    const mine = ++token.current;
    setOpening(true);
    // A refusal on screen stays until this file's outcome replaces it: its
    // "Choose again" is where focus is after a re-pick (cleared
    // here, it left focus on <body>, and an open dialog closed and opened
    // again around the probe).
    patchShared({ failure: null });
    let probed;
    try {
      probed = await service.probeIqFile(list);
    } catch {
      probed = { ok: false, reason: 'unreadable' };
    }
    if (mine !== token.current) return;
    setOpening(false);
    if (!probed?.ok) {
      setProbe(null);
      setRefusal(refusalOf({ ...probed, name: list[0].name }));
      return;
    }
    setRefusal(null);
    // Complete metadata opens at once, unless the centre it states is not
    // one the receiver can name: then the dialog asks for it.
    if (probed.probe.complete && usableCentre(probed.probe.centreHz)) {
      setProbe(null);
      await open(probed.probe, {});
      return;
    }
    setProbe(probed.probe);
    setProbeKey(key => key + 1);
  }, [service, remember, open]);

  const openPicker = useCallback(fromEl => {
    remember(fromEl);
    const input = dialogOpenRef.current ? dialogInput.current : outerInput.current;
    input?.click();
  }, [remember]);

  // `name` is the row's file name, which a refusal names (the service
  // answers with a reason only).
  const openRecording = useCallback(async (recordingId, fromEl, { name = '' } = {}) => {
    if (!service) return;
    remember(fromEl);
    const mine = ++token.current;
    setOpening(true);
    setRefusal(null);
    let result;
    patchShared({ opening: shared.opening + 1 });
    try {
      result = await service.openRecordingAsSource(recordingId);
    } catch {
      result = { ok: false, reason: 'failed' };
    } finally {
      patchShared({ opening: shared.opening - 1 });
    }
    if (mine !== token.current) return;
    setOpening(false);
    finish(result, name);
  }, [service, remember, finish]);

  // A refusal or a probe that replaced the control focus was on (a "Choose
  // again" whose refusal went away): back to the opener, never <body>. The
  // open dialog re-homes its own focus (IqFileDialog).
  useLayoutEffect(() => {
    if (dialogOpen || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    if (usable(opener.current)) opener.current.focus();
  }, [refusal, probe, dialogOpen]);

  // Closed while the service opens the file (Cancel after Play): the
  // dialog goes, the outcome still counts: a file that opens gets the
  // frequency field, a refusal is said (in place or in the dialog again).
  const onDialogClose = useCallback(() => {
    if (inFlight.current) {
      setProbe(null);
      setRefusal(null);
    } else closeAll();
    backToOpener();
  }, [closeAll, backToOpener]);

  // The session error a file open left (or any error while one runs): this
  // flow says it, the card's stick banner does not.
  const isOwnError = useCallback(
    error => error !== null && error !== undefined && (store.opening > 0 || store.failure?.error === error),
    [store],
  );
  const chooseAgain = () => openPicker(opener.current);
  // A failure another instance saw (the Recording section's open, gone with
  // the grid), shown in the card while its error is still the session's.
  const inherited = inlineAlert && store.failure && store.failure.error === sessionError ? store.failure.refusal : null;

  return {
    openPicker,
    openFiles,
    openRecording,
    opening,
    isOwnError,
    input: <IqFileInput ref={outerInput} onFiles={picked => openFiles(picked)} />,
    dialog: (
      <IqFileDialog
        open={dialogOpen}
        probe={probe}
        probeKey={probeKey}
        refusal={dialogOpen ? refusal : null}
        busy={opening}
        inputRef={dialogInput}
        onFiles={picked => openFiles(picked)}
        onSubmit={choices => { if (probe) open(probe, choices); }}
        onClose={onDialogClose}
        onChooseAgain={chooseAgain}
      />
    ),
    alert: inlineAlert && !dialogOpen && (refusal ?? inherited)
      ? <IqFileRefusal refusal={refusal ?? inherited} onChooseAgain={chooseAgain} />
      : null,
  };
}

export default useOpenIqFile;
