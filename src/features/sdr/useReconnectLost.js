// App code (not a port).
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import { SDR_STATUS } from '@/sdr/status';
import { useSdr } from './SdrProvider/SdrProvider';
import { useSdrCapabilities } from './useSdrCapabilities';

/**
 * The lost-stick state, shared by everything that shows it (the workspace,
 * the banner, the chip menu): one small module store, so a press in the menu
 * and its "plug the stick back in" note reach the banner, and so the loss is
 * still known while a Reconnect opens the stick (status STARTING, `error`
 * already null). It holds, for ONE loss (keyed on its `at`):
 *   remembered  the lost error, kept across STARTING; cleared by RUNNING,
 *               IDLE or any error that is not a loss
 *   busy        a Reconnect / picker press is running
 *   note        'notPlugged' after a refused Reconnect, 'pluggedBack' after
 *               a navigator.usb `connect` event for the lost identity
 *   cancelled   the banner's picker was closed without a choice (the connect
 *               card then shows its quiet "no stick chosen" line once)
 * The navigator.usb listener exists only while some consumer sees the stick
 * lost (reference counted): never for the strip's whole life. A replug only
 * sets the note; nothing reconnects by itself.
 *
 * Reconnect finds the lost device again by vid:pid:serial, which only a
 * WebUSB source has:
 * for any other transport (an IQ file, a network stream) there is no
 * Reconnect and no replug to watch for.
 */
let state = { remembered: null, busy: false, note: null, cancelled: false };
const listeners = new Set();
const patch = next => {
  state = { ...state, ...next };
  for (const listener of [...listeners]) listener();
};
const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const getSnapshot = () => state;

function remember(loss) {
  if (loss === state.remembered) return;
  const sameLoss = loss && state.remembered && loss.at === state.remembered.at;
  patch(sameLoss ? { remembered: loss } : { remembered: loss, busy: false, note: null });
}

// What Reconnect answers for a source it cannot find again (the service
// refuses it the same way).
const UNSUPPORTED = Object.freeze({ ok: false, reason: 'unsupported' });

let pending = null;
function pressReconnect(service, canReconnect) {
  if (!service) return Promise.resolve(null);
  if (!canReconnect) return Promise.resolve(UNSUPPORTED);
  if (pending) return pending;
  patch({ busy: true, note: null });
  pending = service.reconnectLost()
    .then(result => {
      patch({ busy: false, note: !result.ok && result.reason === 'notPlugged' ? 'notPlugged' : null });
      return result;
    })
    .catch(() => {
      patch({ busy: false });
      return null;
    })
    .finally(() => { pending = null; });
  return pending;
}

let pickerPending = null;
function pressChoose(service) {
  if (!service) return Promise.resolve(false);
  if (pickerPending) return pickerPending;
  // The note stays: it is what shows the button that was pressed, and the
  // button keeps focus (loading) while the picker is open.
  patch({ busy: true, cancelled: false });
  pickerPending = service.connect()
    .then(ok => {
      // false without an error is a closed picker, as on the connect card.
      patch({ busy: false, cancelled: !ok && service.snapshotStatus().error === null });
      return ok;
    })
    .catch(() => {
      patch({ busy: false });
      return false;
    })
    .finally(() => { pickerPending = null; });
  return pickerPending;
}

/**
 * Whether the banner's picker was closed without a choice. Reactive: the
 * flag is set when the connect resolves, a moment AFTER the IDLE status has
 * already put the connect card on screen. The card clears it when it goes
 * away or a new attempt starts, and a new session or loss clears it too, so
 * it never shows on an unrelated card later.
 */
export function useCancelledPicker() {
  return useSyncExternalStore(subscribe, () => state.cancelled, () => false);
}
export function clearCancelledPicker() {
  if (state.cancelled) patch({ cancelled: false });
}

// One listener for all watchers.
const watched = new Set();
let usbTarget = null;
const onUsbConnect = event => {
  const d = event.device;
  if (!d) return;
  for (const id of watched) {
    if (d.vendorId === id.vendorId && d.productId === id.productId && (d.serialNumber ?? null) === id.serialNumber) {
      patch({ note: 'pluggedBack' });
      return;
    }
  }
};
function watchReplug(identity) {
  watched.add(identity);
  if (!usbTarget && typeof navigator !== 'undefined' && navigator.usb?.addEventListener) {
    usbTarget = navigator.usb;
    usbTarget.addEventListener('connect', onUsbConnect);
  }
  return () => {
    watched.delete(identity);
    if (watched.size === 0 && usbTarget) {
      usbTarget.removeEventListener('connect', onUsbConnect);
      usbTarget = null;
    }
  };
}

/** For tests: a clean store. */
export function resetLostStore() {
  state = { remembered: null, busy: false, note: null, cancelled: false };
  pending = null;
  pickerPending = null;
}

/**
 * `{ loss, phase, busy, note, canReconnect, reconnect, chooseStick, deviceInfo, service }`.
 * `phase`: 'lost' (status ERROR with code lost), 'reconnecting' (STARTING
 * while a loss is remembered) or null. `loss` is the lost error
 * ({ at, recordingSaved }) in both phases. `canReconnect`: the source is a
 * WebUSB device, so Reconnect can find it again; when false, `reconnect()`
 * resolves `{ ok: false, reason: 'unsupported' }` without asking the service.
 */
export default function useReconnectLost() {
  const { service, status, error, deviceInfo } = useSdr();
  const caps = useSdrCapabilities();
  const canReconnect = caps.transport === 'webusb';
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const lostNow = status === SDR_STATUS.ERROR && error?.code === 'lost';

  useLayoutEffect(() => {
    if (lostNow || status === SDR_STATUS.RUNNING) clearCancelledPicker();
    if (lostNow) remember(error);
    else if (status !== SDR_STATUS.STARTING) remember(null);
  }, [lostNow, error, status]);

  const vendorId = deviceInfo?.vendorId;
  const productId = deviceInfo?.productId;
  const serialNumber = deviceInfo?.serialNumber ?? null;
  useEffect(() => {
    if (!lostNow || !canReconnect) return undefined;
    return watchReplug({ vendorId, productId, serialNumber });
  }, [lostNow, canReconnect, vendorId, productId, serialNumber]);

  const loss = lostNow ? error : status === SDR_STATUS.STARTING ? snap.remembered : null;
  const phase = lostNow ? 'lost' : loss ? 'reconnecting' : null;
  return {
    loss,
    phase,
    busy: snap.busy || phase === 'reconnecting',
    note: phase ? snap.note : null,
    canReconnect,
    reconnect: () => pressReconnect(service, canReconnect),
    chooseStick: () => pressChoose(service),
    deviceInfo,
    service,
  };
}
