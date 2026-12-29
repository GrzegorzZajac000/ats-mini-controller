// @vitest-environment node
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import sitemap from '@/app/sitemap';

// The guest page must never load the radio connection code (spec, Testing:
// "a pin that the /remote chunk imports neither ConnectionService nor the
// transports"). This walks the page's own static import graph from its
// route file, following `@/`, relative and dynamic imports. The locale
// layout's shared chunk (DeviceSession) still loads on every page, the
// guest page included, but renders nothing there (src/shell/bareRoute.js);
// the pins here read source only.
// The session code (CPace, @noble) must be reached only through the lazy
// GuestApp, by ONE inline import(): the edge-level pins below read every
// edge of the graph, so a second import() site anywhere (a prefetch, a
// direct import of guestSession) fails. The built Worker is checked by the
// CPaceRistretto255 grep after `yarn opennextjs-cloudflare build`.

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ENTRY = 'src/app/[locale]/remote/page.js';
const FORBIDDEN = [
  /^src\/services\//, // ConnectionService, SerialService, the transports, EibiService, FlasherService
  /^src\/context\//, // the device contexts
  /^src\/devices\//, // firmware profiles
  /^src\/hooks\/useSerial\.js$/,
  /^src\/class\/CommandQueue\.js$/,
  /^src\/features\/controller\/(?!format\.js$)/, // the controller tree; its pure formatter is fine
  /^src\/features\/overlays\//,
];

const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
const IMPORT = /(?:import|export)\s[^'";]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;

function resolve(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = path.posix.join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.posix.join(path.posix.dirname(from), spec);
  else return null; // a package
  for (const candidate of [base, `${base}.js`, `${base}/index.js`]) {
    const abs = path.join(ROOT, candidate);
    if (existsSync(abs) && statSync(abs).isFile()) return candidate;
  }
  throw new Error(`cannot resolve ${spec} from ${from}`);
}

// Every edge of the graph: { from, to, dynamic, spec }.
function edgesOf(file) {
  const text = strip(readFileSync(path.join(ROOT, file), 'utf8'));
  return [...text.matchAll(IMPORT)].flatMap(m => {
    const spec = m[1] ?? m[2] ?? m[3];
    const to = resolve(file, spec);
    return to ? [{ from: file, to, dynamic: m[2] !== undefined, spec }] : [];
  });
}

// All edges reachable from the entry. `skip` files are visited as targets
// but not entered (the lazy GuestApp subtree).
function importGraph(entry, { skip = [] } = {}) {
  const seen = new Set();
  const edges = [];
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith('.js') || skip.includes(file)) continue; // .scss, .json
    for (const edge of edgesOf(file)) {
      edges.push(edge);
      stack.push(edge.to);
    }
  }
  return { files: [...seen].sort(), edges };
}

const source = file => strip(readFileSync(path.join(ROOT, file), 'utf8'));
// A module that imports @noble (today cpace.js, rtc.js, handshake.js).
const importsNoble = file => file.endsWith('.js') && /['"]@noble\//.test(source(file));

describe('the /remote guest page', () => {
  const { files, edges } = importGraph(ENTRY);

  it('reaches the guest session, CPace and the UI primitives (the walk is not vacuous)', () => {
    for (const f of ['src/bridge/guest/guestSession.js', 'src/bridge/cpace.js', 'src/bridge/guest/joinRoom.js', 'src/ui/Stepper/Stepper.js', 'src/features/remote/RemoteGuestView.js', 'src/features/remote/GuestApp.js', 'src/features/remote/GuestPage.js']) {
      expect(files).toContain(f);
    }
  });

  it('never imports ConnectionService, the transports, the device contexts or the controller tree', () => {
    expect(files.filter(f => FORBIDDEN.some(re => re.test(f)))).toEqual([]);
  });

  it('reaches the session code only through one inline next/dynamic, so the server render never carries CPace', () => {
    const APP = 'src/features/remote/GuestApp.js';
    const VIEW = 'src/features/remote/RemoteGuestView.js';
    const SESSION = 'src/bridge/guest/guestSession.js';
    // (a) the only edge into GuestApp is the one import() in the view, inline in dynamic().
    expect(edges.filter(e => e.to === APP).map(e => `${e.from} ${e.dynamic ? 'import()' : 'static'}`)).toEqual([`${VIEW} import()`]);
    const view = source(VIEW);
    expect(view).toMatch(/dynamic\(\(\) => import\('\.\/GuestApp'\), \{\s*ssr: false,/);
    expect(view.match(/\bimport\(/g)).toHaveLength(1);
    expect(view).not.toMatch(/prefetch|preload/i);
    // (b) nothing but GuestApp reaches createGuestSession, by any import form.
    expect(edges.filter(e => e.to === SESSION).map(e => e.from)).toEqual([APP]);
    // (c) outside GuestApp's lazy subtree, no module reaches an @noble importer.
    const outside = importGraph(ENTRY, { skip: [APP] }).files.filter(f => f !== APP);
    expect(outside).toContain('src/features/remote/GuestPage.js');
    expect(outside).not.toContain(SESSION);
    expect(outside.filter(importsNoble)).toEqual([]);
    // The probe itself: the full walk does reach the @noble importers.
    expect(files.filter(importsNoble)).toContain('src/bridge/cpace.js');
  });

  it('is noindex, outside the sitemap, and without the site chrome', () => {
    const page = strip(readFileSync(path.join(ROOT, ENTRY), 'utf8'));
    expect(page).toContain('robots: { index: false, follow: false }');
    expect(sitemap().map(entry => entry.url).filter(url => url.includes('/remote'))).toEqual([]);
    const layout = strip(readFileSync(path.join(ROOT, 'src/app/[locale]/layout.js'), 'utf8'));
    expect(layout).toContain('<ShellChrome><SiteHeader /></ShellChrome>');
    expect(layout).toContain('<ShellChrome><SiteFooter /></ShellChrome>');
    const session = strip(readFileSync(path.join(ROOT, 'src/features/controller/DeviceSession/DeviceSession.js'), 'utf8'));
    expect(session).toMatch(/if \(isBareRoute\(pathname\)\) return children;/);
  });

  it('does not mount the service worker or its update notice on the guest route', () => {
    // A first-time guest's phone must not precache the whole app (~2.8 MB)
    // while joining, and the controller's UpdateNotice has no place here.
    const layout = strip(readFileSync(path.join(ROOT, 'src/app/[locale]/layout.js'), 'utf8'));
    expect(layout).toContain('<ShellChrome><ServiceWorkerRegister /></ShellChrome>');
    expect(layout.match(/<ServiceWorkerRegister/g)).toHaveLength(1);
  });

  it('never dims text with opacity on a container (WCAG 1.4.3: it fails the contrast of labels and values)', () => {
    // Dimming goes on graphical parts (the meters) and on the aria-disabled
    // controls themselves; the .dimmed and .locked containers hold text.
    const css = file => strip(readFileSync(path.join(ROOT, file), 'utf8'));
    const rule = (text, selector) => text.match(new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))?.[1];
    const control = css('src/features/remote/ControlCard.module.scss');
    const display = css('src/features/remote/GuestDisplay.module.scss');
    for (const file of ['ListenerView', 'ControlCard', 'GuestDisplay']) {
      const text = css(`src/features/remote/${file}.module.scss`);
      expect(rule(text, '.dimmed') ?? '').not.toMatch(/opacity/);
      expect(rule(text, '.locked') ?? '').not.toMatch(/opacity/);
    }
    expect(control).toMatch(/\.locked :is\(button, input\)\s*\{[^}]*opacity/);
    expect(display).toMatch(/\[data-dimmed\] \.meter\s*\{[^}]*opacity/);
    // The fill sits inside the track: dimming it too would multiply (0.45 x 0.45).
    expect(display).not.toMatch(/meterFill[^{]*\{[^}]*opacity/);
  });

  it('keeps the phone toasts off the footer Disconnect and the bar name inside 320 px', () => {
    const toasts = strip(readFileSync(path.join(ROOT, 'src/features/remote/GuestToasts.module.scss'), 'utf8'));
    const phone = toasts.slice(toasts.indexOf('@include mobile'));
    expect(phone).toMatch(/top:/);
    expect(phone).toMatch(/bottom:\s*auto/);
    const bar = strip(readFileSync(path.join(ROOT, 'src/features/remote/GuestBar.module.scss'), 'utf8'));
    expect(bar.match(/\.name\s*\{([^}]*)\}/)[1]).toMatch(/overflow-wrap:\s*anywhere/);
    expect(bar.match(/\.name\s*\{([^}]*)\}/)[1]).toMatch(/min-width:\s*0/);
  });
});
