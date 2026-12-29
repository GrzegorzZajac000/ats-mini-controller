// Minimal Node ESM loader-hook shim (Node's module customization hooks —
// https://nodejs.org/api/module.html#customization-hooks), registered from
// scripts/test-devices.mjs via node:module's `register()`.
//
// WHY THIS EXISTS: most of this codebase
// uses the `@/` alias (`@/services/ConnectionService`, resolved by Next's
// bundler from jsconfig.json's `"@/*": ["./src/*"]`) and extensionless
// relative imports (`./FirmwareDetector`, resolved by the SAME bundler).
// Plain `node` understands neither, so ConnectionService.js and both
// transports — the modules that actually WIRE the firmware-profile registry
// into the app — had zero test coverage: four invariants (a transport
// resolving commands from the active profile instead of a static map, the
// theme command deriving its character from resolved capabilities instead
// of a re-derived version threshold, the profile-switch refusal for an
// unregistered id, and the profileChanged emission) could each be broken in
// isolation with the whole gate — including this file's own test suite —
// staying green. This ~30-line shim is what makes them reachable.
//
// Two rules, tried in order — deliberately narrow, so this never shadows a
// real resolution failure for anything else:
//   1. A specifier starting with `@/` is rewritten to this repo's `src/`
//      directory (mirrors jsconfig.json exactly).
//   2. Whatever the default resolver can't find, retry ONCE with a literal
//      `.js` appended — covers this codebase's many extensionless relative
//      imports, which Next's bundler resolves but Node's ESM loader does
//      not. Only triggers on ERR_MODULE_NOT_FOUND for a specifier with no
//      extension already — never masks any other resolution error.
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const SRC_DIR_URL = pathToFileURL(
  path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'src') + '/'
);

export async function resolve(specifier, context, nextResolve) {
  const rewritten = specifier.startsWith('@/')
    ? new URL(specifier.slice(2), SRC_DIR_URL).href
    : specifier;
  try {
    return await nextResolve(rewritten, context);
  } catch (err) {
    // Both the `@/`-rewritten form and an ordinary extensionless relative
    // specifier land here — neither carries an extension Node's resolver
    // will find on its own. Two distinct failure shapes, both bundler-style
    // resolution Node's ESM loader does not do on its own:
    //   - `@/devices/registry` names a file with no extension — Node
    //     reports this as ERR_MODULE_NOT_FOUND, same as the next bullet.
    //   - `./FirmwareDetector` names a file with no extension —
    //     ERR_MODULE_NOT_FOUND.
    if (err?.code === 'ERR_UNSUPPORTED_DIR_IMPORT') {
      return nextResolve(`${rewritten}/index.js`, context);
    }
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && !path.extname(rewritten)) {
      return nextResolve(`${rewritten}.js`, context);
    }
    throw err;
  }
}
