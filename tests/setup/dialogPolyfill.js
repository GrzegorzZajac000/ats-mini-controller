// jsdom implements HTMLDialogElement#open but not show(), showModal() or
// close() (they are commented out of its webidl). This fills in the parts a
// unit test can meaningfully observe: the open flag, returnValue, the close
// and cancel events, Escape, form[method=dialog] and focus restoration.
//
// It deliberately does NOT fake modality — no focus trap, no inert page, no
// top layer. Those are browser behaviour and are covered by the Playwright
// suite, not here. A test that "proves" a focus trap under this polyfill
// proves nothing.

const previousFocus = new WeakMap();

function invalidState(message) {
  const err = new Error(message);
  err.name = 'InvalidStateError';
  return err;
}

function onKeydown(event) {
  if (event.key !== 'Escape') return;
  const dialog = event.currentTarget;
  if (!dialog.open) return;
  const cancel = new Event('cancel', { cancelable: true });
  dialog.dispatchEvent(cancel);
  if (!cancel.defaultPrevented) dialog.close();
}

function onSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if ((form.getAttribute('method') || '').toLowerCase() !== 'dialog') return;
  event.preventDefault();
  const dialog = form.closest('dialog');
  if (dialog?.open) dialog.close(event.submitter?.value ?? '');
}

function openDialog(dialog, modal) {
  if (dialog.open) {
    throw invalidState(`Failed to execute '${modal ? 'showModal' : 'show'}' on 'HTMLDialogElement': The element already has an 'open' attribute.`);
  }
  if (modal && !dialog.isConnected) {
    throw invalidState("Failed to execute 'showModal' on 'HTMLDialogElement': The element is not in a Document.");
  }
  previousFocus.set(dialog, dialog.ownerDocument.activeElement);
  dialog.setAttribute('open', '');
  dialog.addEventListener('keydown', onKeydown);
  dialog.addEventListener('submit', onSubmit);
  // Real browsers run the dialog focusing steps: the first autofocus
  // descendant, otherwise the first focusable one.
  const target = dialog.querySelector('[autofocus]')
    || dialog.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  if (target instanceof HTMLElement) target.focus();
}

export function installDialogPolyfill() {
  const proto = globalThis.HTMLDialogElement?.prototype;
  if (!proto || proto.__polyfilled) return;

  Object.defineProperty(proto, 'returnValue', {
    configurable: true,
    get() { return this._returnValue ?? ''; },
    set(value) { this._returnValue = String(value); },
  });
  proto.show = function show() { openDialog(this, false); };
  proto.showModal = function showModal() { openDialog(this, true); };
  proto.close = function close(returnValue) {
    if (!this.open) return;
    if (returnValue !== undefined) this.returnValue = returnValue;
    this.removeAttribute('open');
    this.removeEventListener('keydown', onKeydown);
    this.removeEventListener('submit', onSubmit);
    const restore = previousFocus.get(this);
    previousFocus.delete(this);
    if (restore instanceof HTMLElement && restore.isConnected) restore.focus();
    // Browsers fire `close` from a queued task, not synchronously.
    setTimeout(() => this.dispatchEvent(new Event('close')), 0);
  };
  proto.__polyfilled = true;
}
