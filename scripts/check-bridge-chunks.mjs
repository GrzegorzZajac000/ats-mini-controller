// After `yarn build` (or `yarn e2e:build`, with NEXT_DIST_DIR=.next-e2e): the
// remote bridge's crypto must stay out of every page's initial load. CPace
// (src/bridge/cpace.js, on @noble) is built into ONE lazy chunk, which two
// next/dynamic imports share: "Share radio" (BridgeHostMount →
// BridgeHost) and the guest page's client (RemoteGuestView →
// GuestApp → createGuestSession). It may sit in none of the entry chunks of
// the locale layout, the controller page or the guest page /[locale]/remote;
// the guest page's own entry chunks carry only the protocol constants
// (`ats-mini-bridge/v1`, protocol.js). The source side of the guest page is
// pinned by tests/unit/remoteGuestPage.test.js (edge-level import-graph pins:
// one inline import() into GuestApp, only GuestApp reaches guestSession, no
// @noble outside GuestApp's subtree, no radio connection code); this script
// checks what the bundler actually emitted.
//
//   node scripts/check-bridge-chunks.mjs
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

// Relative to the working directory, or absolute (a synthetic build in a temp directory).
const distDir = path.resolve(process.cwd(), process.env.NEXT_DIST_DIR || '.next');
// cpace.js's domain separation tag: a string literal, so it survives minification.
const MARKER = 'CPaceRistretto255';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function entryFiles(route) {
  const file = path.join(distDir, 'server/app', route, 'page_client-reference-manifest.js');
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { fail(`no build output for /${route} in ${distDir}: run the build first`); }
  const context = {};
  vm.runInNewContext(text, context);
  return Object.values(context.__RSC_MANIFEST)[0].entryJSFiles;
}

const read = file => readFileSync(path.join(distDir, file), 'utf8');
const controller = entryFiles('[locale]');
const layout = controller['[project]/src/app/[locale]/layout'] ?? [];
const controllerPage = controller['[project]/src/app/[locale]/page'] ?? [];
if (layout.length === 0 || controllerPage.length === 0) fail('no entry chunks for the locale layout or the controller page: has the manifest format changed?');
const remotePage = entryFiles('[locale]/remote')['[project]/src/app/[locale]/remote/page'] ?? [];
if (remotePage.length === 0) fail('no entry chunks for /[locale]/remote: has the manifest format changed, or did the guest page move?');
const initial = [...new Set([...layout, ...controllerPage, ...remotePage])];
const all = readdirSync(path.join(distDir, 'static/chunks'), { recursive: true })
  .filter(name => name.endsWith('.js'))
  .map(name => `static/chunks/${name.split(path.sep).join('/')}`);
const marked = all.filter(file => read(file).includes(MARKER));

// Every entry file must be one of the chunk files read above: an entry named
// any other way (a `/_next/` prefix, a new directory) matches nothing below,
// and a leak would pass unseen.
const missing = initial.filter(file => !all.includes(file));
if (missing.length) fail(`entry chunk(s) not found among ${path.join(distDir, 'static/chunks')}: has the manifest's path format changed?\n  ${missing.join('\n  ')}`);

// The positive control: the host and the guest page run CPace, so SOME built
// chunk (the shared lazy one) carries the marker. If none does, the marker
// went stale and the check below would pass vacuously.
if (marked.length === 0) fail(`"${MARKER}" is in no built chunk, yet "Share radio" and the guest page run CPace: update MARKER`);

const leaked = initial.filter(file => marked.includes(file));
console.log(`locale layout + controller page + guest page: ${initial.length} entry chunk(s); bridge crypto in ${leaked.length}`);
console.log(`bridge crypto found in ${marked.length} chunk(s)`);
if (leaked.length) fail(`CPace is in a page's entry chunks:\n  ${leaked.join('\n  ')}`);
console.log('ok: CPace loads only in the lazy chunk "Share radio" and the guest page\'s client share');
