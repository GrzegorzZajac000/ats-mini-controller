// Minimal Node ESM loader-hook shim (Node's module customization hooks —
// https://nodejs.org/api/module.html#customization-hooks), registered from
// scripts/test-flasher.mjs via node:module's `register()`. Sibling to
// firmware-test-loader.mjs (registered from scripts/test-devices.mjs for a
// different substitution), same mechanism, narrower job.
//
// WHY THIS EXISTS: src/services/FlasherService.js is deliberately the ONLY
// module in the app that imports the real `esptool-js` npm package (see
// its own header comment) — a real Web Serial connection to real ESP32-S3
// hardware. That module's error handling once had six defects
// (a leaked, still-open port on a throwing chip getter; a never-reset
// chip after a successful write; a baud-switch failure misreported as a
// flash-hardware failure and vice versa; a null port producing a raw JS
// message instead of a flow error) — all six were reachable, and stayed
// fixed, only once there was something to run them against without real
// hardware. This is that something: it rewrites the bare `esptool-js`
// specifier to scripts/fake-esptool-js.mjs, a configurable fake exposing
// exactly the surface FlasherService.js uses, and touches nothing else —
// every other specifier resolves through Node's own default resolver,
// completely untouched.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'esptool-js') {
    return nextResolve(new URL('./fake-esptool-js.mjs', import.meta.url).href, context);
  }
  return nextResolve(specifier, context);
}
