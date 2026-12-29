// Whether the demo (a simulated radio, src/demo/demoRadio.js) is what the app
// is connected to. The one place the interface asks. No imports: the
// connection service, the analytics door and every page's shell read it, and
// the plain-Node suites reach it.

/** @typedef {'idle'|'starting'|'active'|'failed'} DemoStatus */

let status = /** @type {DemoStatus} */ ('idle');
let focusTarget = null;
const listeners = new Set();

export const demoStatus = () => status;
export const isDemo = () => status === 'active';

export function setDemoStatus(next) {
  if (next === status) return;
  status = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeDemo(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Starting and ending the demo replace the card the pressed button was in, so
// focus would fall to <body> (WCAG 2.4.3). The one who acts names where it
// goes next; the component there takes it when it mounts, once.
export function requestDemoFocus(target) {
  focusTarget = target;
}

export function takeDemoFocus(target) {
  if (focusTarget !== target) return false;
  focusTarget = null;
  return true;
}
