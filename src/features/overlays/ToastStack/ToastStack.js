'use client';

import { useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import Button from '@/ui/Button/Button';
import Toast from '@/ui/Toast/Toast';
import S from './ToastStack.module.scss';

const ALERT_TONES = new Set(['error', 'warning']);
const TONES = new Set(['success', 'info', 'warning', 'error']);
// A warning raised with { live: 'polite' } keeps its look but is announced
// politely (the remote bridge's "server unreachable" notices).
const isAlert = item => ALERT_TONES.has(item.type) && item.live !== 'polite';

/**
 * The controller's notifications (380 wide, bottom right,
 * 24 px in; above the BottomBar on phones). Both live regions stay mounted
 * and start empty, so a toast written into one is announced (WCAG 4.1.3):
 * polite for info and success, assertive for warnings and errors. Pointer
 * or keyboard focus on a toast pauses its countdown (WCAG 2.2.1).
 *
 * A fullscreen element that asks for the toasts (`data-toast-host`: the
 * RTL-SDR spectrum card) gets this very stack while it is
 * full screen: nothing outside it is drawn then, and a toast's action (Undo,
 * "Use 1.8 MS/s") must stay at hand. The stack moves, live regions and all,
 * so nothing is mirrored and nothing is announced twice (the host keeps a
 * focused toast button focused across the move: `data-toast-stack`).
 *
 * An open modal <dialog> takes it the same way, above a full-screen card
 * too: the dialog draws over the page from the top layer
 * and makes the rest inert, so a toast left outside is hidden and its
 * action unreachable (a popover shown over it stays inert as well). Inside
 * the topmost modal the stack keeps its fixed place on the screen. Only the
 * `open` attribute is watched, and the tree only while a modal holds the
 * stack (a dialog removed while open runs no close steps).
 *
 * Two behaviours accepted with that move: a toast already
 * showing when a dialog opens is drawn relative to the dialog during its
 * ~200–400 ms opening transform (a transformed ancestor is the containing
 * block of a fixed child), then sits in its usual place; and moving the
 * stack recreates its live regions (a portal moves by remounting), so a
 * toast raised in the very commit of a move may not be announced.
 *
 * A toast's action or Dismiss removes the toast under the focus it holds
 * (inside a modal dialog that left focus on <body>). Focus goes back to the
 * element it came from, if that is still connected, visible, enabled and
 * not inert (inside the open dialog, when there is one); else to the host
 * dialog's first enabled button; else to the page's main region. An action
 * that moved focus itself keeps its choice.
 */
// Modals in the order they opened: the last is the topmost.
const modals = [];
const topModal = () => {
  // Every dialog here opens with showModal() (Dialog, useModalDialog, the
  // palette, the cockpit, the logbook note): an open one is modal. (jsdom
  // answers :modal with false, and the unit tests run there.)
  const open = [...document.querySelectorAll('dialog[open]')];
  for (let i = modals.length - 1; i >= 0; i--) if (!open.includes(modals[i])) modals.splice(i, 1);
  for (const dialog of open) if (!modals.includes(dialog)) modals.push(dialog);
  return modals.at(-1) ?? null;
};
const fullscreenHost = () => document.fullscreenElement?.closest('[data-toast-host]') ?? null;
const findHost = () => topModal() ?? fullscreenHost();
const noHost = () => null;
const subscribeHost = notify => {
  const tree = new MutationObserver(notify);
  let watchingTree = false;
  const changed = () => {
    const held = modals.length > 0;
    if (held !== watchingTree) {
      if (held) tree.observe(document.body, { childList: true, subtree: true });
      else tree.disconnect();
      watchingTree = held;
    }
    notify();
  };
  const opened = new MutationObserver(() => {
    topModal();
    changed();
  });
  opened.observe(document.documentElement, { attributes: true, attributeFilter: ['open'], subtree: true });
  document.addEventListener('fullscreenchange', notify);
  topModal();
  changed();
  return () => {
    opened.disconnect();
    tree.disconnect();
    document.removeEventListener('fullscreenchange', notify);
  };
};

const usable = (el, dialog) => el instanceof HTMLElement && el.isConnected
  && !el.closest('[inert]') && !el.closest('[data-toast-stack]') && !el.disabled
  && el.checkVisibility?.() !== false && (!dialog || dialog.contains(el));

function returnFocus(saved) {
  const dialog = topModal();
  const target = (usable(saved, dialog) && saved)
    || (dialog && [...dialog.querySelectorAll('button')].find(b => usable(b, dialog)))
    || document.getElementById('main-content');
  target?.focus();
}

export default function ToastStack() {
  const t = useTranslations('Toast');
  const { toast: { toasts, dismissToast, pauseToast, resumeToast } } = useDeviceControlContext();
  const host = useSyncExternalStore(subscribeHost, findHost, noHost);
  // Where focus came from when it entered the stack.
  const cameFromRef = useRef(null);
  const onStackFocus = event => {
    const from = event.relatedTarget;
    if (from instanceof HTMLElement && !event.currentTarget.contains(from)) cameFromRef.current = from;
  };
  // Run a toast's own work, then put focus back if it is still in the toast.
  const thenRestore = (event, work) => {
    const toast = event.currentTarget.closest('[data-toast-item]');
    work();
    if (toast?.contains(document.activeElement)) returnFocus(cameFromRef.current);
  };

  const render = item => {
    // Resume once neither the pointer nor focus is inside. relatedTarget can
    // be null or the window (leaving the page), neither of which is a Node.
    const leave = event => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || !event.currentTarget.contains(next)) resumeToast(item.id);
    };
    return (
      <Toast
        key={item.id}
        tone={TONES.has(item.type) ? item.type : 'info'}
        message={item.message}
        className={S.toast}
        onMouseEnter={() => pauseToast(item.id)}
        onMouseLeave={leave}
        onFocus={() => pauseToast(item.id)}
        onBlur={leave}
        data-toast-item=""
        onDismiss={event => thenRestore(event, () => dismissToast(item.id))}
        dismissLabel={t('dismiss')}
        action={item.action && (
          <Button
            variant="ghost"
            size="sm"
            onClick={event => thenRestore(event, () => {
              item.action.onClick();
              dismissToast(item.id);
            })}
          >
            {item.action.label}
          </Button>
        )}
      />
    );
  };

  const stack = (
    // Exempt from a phone sheet's inert (useInertOthers): a toast raised
    // while a sheet is open, such as a refused tune, must still be seen and
    // announced. It sits above the sheets for the same reason.
    <div className={S.stack} data-inert-exempt="" data-toast-stack="" onFocus={onStackFocus}>
      <div role="status" className={S.region}>{toasts.filter(item => !isAlert(item)).map(render)}</div>
      <div role="alert" className={S.region}>{toasts.filter(isAlert).map(render)}</div>
    </div>
  );
  return host ? createPortal(stack, host) : stack;
}
