import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import { startAnalytics } from './track';
import { classifyError, durationBucket, startFrictionTracker, trackFlowLeave, trackFlowStep } from './frictionTracker';

const events = name => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === name);
let stop;

// jsdom cannot follow a link: keep test clicks on <a href> from trying.
const stayOnPage = event => event.preventDefault();

beforeEach(() => {
  document.addEventListener('click', stayOnPage);
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests();
  document.head.innerHTML = ''; document.body.innerHTML = '';
  window.dataLayer = undefined; window.gtag = undefined;
});
afterEach(() => {
  stop?.(); stop = undefined; vi.useRealTimers();
  document.getSelection()?.removeAllRanges();
  document.removeEventListener('click', stayOnPage);
});

const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };
// A pointer click: `detail` counts the presses, as a browser does. Keyboard
// activation (Enter, Space) and script clicks have detail 0.
const click = (el, detail = 1) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }));

it('classifyError keeps the error name and never the message', () => {
  const out = classifyError(new Error('SP9XYZ 7100 kHz'));
  expect(out).not.toMatch(/SP9XYZ|7100|kHz/);
  expect(classifyError(new DOMException('Port busy at 7100', 'NetworkError'))).toBe('NetworkError');
  const hostile = new Error('x'); hostile.name = 'SP9XYZ 7100 kHz';
  expect(classifyError(hostile)).not.toMatch(/SP9XYZ|7100/);
  expect(classifyError(null)).toEqual(expect.any(String));
  expect(classifyError('SP9XYZ')).not.toMatch(/SP9XYZ/);
});

it('durationBucket is monotone over a small fixed set', () => {
  const samples = [0, 400, 999, 1000, 2500, 5000, 12000, 29000, 31000, 600000];
  const buckets = samples.map(durationBucket);
  expect(new Set(buckets).size).toBeLessThanOrEqual(6);
  expect(new Set(buckets).size).toBeGreaterThan(2);
  // never decreasing: the same bucket or a later first-seen one
  const order = [...new Set(buckets)];
  expect(buckets.map(b => order.indexOf(b))).toEqual([...buckets.map(b => order.indexOf(b))].sort((a, b) => a - b));
  expect(durationBucket(NaN)).toEqual(expect.any(String));
});

it('without consent no listener touches dataLayer', () => {
  stop = startFrictionTracker();
  document.body.innerHTML = '<button id="b">Tune 7100</button><div data-flow="firmware_wizard" data-flow-step="3"></div>';
  const b = document.getElementById('b');
  click(b); click(b); click(b);
  window.dispatchEvent(new Event('pagehide'));
  expect(window.dataLayer).toBeUndefined();
});

it('three clicks on one element within a second is one rage_click without text', () => {
  consent();
  document.body.innerHTML = '<button id="b">SP9XYZ 7100 kHz</button>';
  stop = startFrictionTracker();
  const b = document.getElementById('b');
  click(b); click(b); click(b);
  const sent = events('rage_click');
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sent)).not.toMatch(/SP9XYZ|7100/);
  expect(sent[0][2].target).toBe('button');
  click(b); // the run was consumed: one more click is not a new rage
  expect(events('rage_click')).toHaveLength(1);
});

it('data-track names the target when present', () => {
  consent();
  document.body.innerHTML = '<div role="tab" data-track="scanner-tab">x</div>';
  stop = startFrictionTracker();
  const el = document.querySelector('div');
  click(el); click(el); click(el);
  expect(events('rage_click')[0][2].target).toBe('scanner-tab');
});

it('two clicks, or three spread over time, or on different elements are not a rage', () => {
  vi.useFakeTimers();
  try {
    consent();
    document.body.innerHTML = '<button id="a">a</button><button id="b">b</button>';
    stop = startFrictionTracker();
    const a = document.getElementById('a'); const b = document.getElementById('b');
    click(a); click(a);
    expect(events('rage_click')).toHaveLength(0);
    vi.advanceTimersByTime(1500); click(a); vi.advanceTimersByTime(600); click(a); vi.advanceTimersByTime(600); click(a);
    click(b); click(a); click(b);
    expect(events('rage_click')).toHaveLength(0);
  } finally { vi.useRealTimers(); }
});

it('pagehide reports an unfinished flow with its step, and only that', () => {
  consent();
  document.body.innerHTML = '<div data-flow="firmware_wizard" data-flow-step="3"></div><div data-flow="share_radio"></div>';
  stop = startFrictionTracker();
  window.dispatchEvent(new Event('pagehide'));
  const sent = events('flow_abandon');
  expect(sent).toHaveLength(1);
  expect(sent[0][2]).toEqual({ flow: 'firmware_wizard', step: '3', exit: 'close' });
});

it.each([
  ['a slider', '<input type="range" id="x">'],
  ['a text field', '<input type="text" id="x">'],
  ['a textarea', '<textarea id="x"></textarea>'],
  ['an ARIA slider', '<div role="slider" id="x" tabindex="0"></div>'],
  ['a spinbutton', '<div role="spinbutton" id="x" tabindex="0"></div>'],
  ['a repeatable stepper button', '<button data-repeatable id="x"><svg></svg></button>'],
  ['an icon inside a repeatable button', '<button data-repeatable><svg id="x"></svg></button>'],
])('three quick clicks on %s send nothing', (_name, html) => {
  consent();
  document.body.innerHTML = html;
  stop = startFrictionTracker();
  const el = document.getElementById('x') ?? document.querySelector('svg');
  click(el); click(el); click(el); click(el);
  expect(events('rage_click')).toHaveLength(0);
});

it('a tagged control sends one rage_click carrying its slug, even when the click lands on its icon', () => {
  consent();
  document.body.innerHTML = '<button data-track="connect-button"><svg id="i"></svg></button>';
  stop = startFrictionTracker();
  const icon = document.getElementById('i');
  click(icon); click(icon); click(icon);
  const sent = events('rage_click');
  expect(sent).toHaveLength(1);
  expect(sent[0][2].target).toBe('connect-button');
});

// --- rage_click: the control, its state and its area -----------------------
const pointerUp = el => el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, isPrimary: true, button: 0 }));
const rages = () => events('rage_click').map(e => e[2]);
const thrice = (...els) => { for (let i = 0; i < 3; i += 1) click(els[i % els.length]); };

it('label, padding and icon of one control make one run with one name', () => {
  consent();
  document.body.innerHTML = '<button id="b"><span id="s">SP9XYZ 7100</span></button><button id="i" aria-label="Volume up"><svg id="svg"><path id="p"></path></svg></button>';
  stop = startFrictionTracker();
  const [b, s, svg, p, i] = ['b', 's', 'svg', 'p', 'i'].map(id => document.getElementById(id));
  click(s); click(s); click(b);
  click(svg); click(p); click(i);
  expect(rages()).toEqual([{ target: 'button' }, { target: 'button' }]);
  expect(JSON.stringify(window.dataLayer)).not.toMatch(/SP9XYZ|7100|Volume/);
});

it('an image inside a link is the link, an image on its own is the image', () => {
  consent();
  document.body.innerHTML = '<a href="/gear"><img id="linked" alt="x"></a><img id="alone" alt="y">';
  stop = startFrictionTracker();
  thrice(document.getElementById('linked'));
  thrice(document.getElementById('alone'));
  expect(rages().map(r => r.target)).toEqual(['a', 'img']);
});

it('a surface slug names clicks on the surface, never a control inside it', () => {
  consent();
  document.body.innerHTML = '<div data-track="stepper"><button id="b"><svg id="i"></svg></button><output id="o">FM</output></div>';
  stop = startFrictionTracker();
  thrice(document.getElementById('i'));
  thrice(document.getElementById('o'));
  expect(rages().map(r => r.target)).toEqual(['button', 'stepper']);
});

it('the state says when the control refused the presses: busy before disabled', () => {
  consent();
  document.body.innerHTML = `
    <button id="busy" data-track="connect" aria-disabled="true" aria-busy="true"><span id="label">Connect</span></button>
    <button id="off" aria-disabled="true">x</button>
    <a id="dead" role="link" aria-disabled="true"><svg id="deadIcon"></svg></a>
    <button id="on">y</button>`;
  stop = startFrictionTracker();
  thrice(document.getElementById('label'));
  thrice(document.getElementById('off'));
  thrice(document.getElementById('deadIcon'));
  thrice(document.getElementById('on'));
  expect(rages()).toEqual([
    { target: 'connect', state: 'busy' },
    { target: 'button', state: 'disabled' },
    { target: 'a/link', state: 'disabled' },
    { target: 'button' },
  ]);
});

it('presses on a natively disabled control count from pointerup, which is all it gets', () => {
  consent();
  document.body.innerHTML = '<button id="b" disabled><svg id="i"></svg></button><button id="on">x</button>';
  stop = startFrictionTracker();
  const icon = document.getElementById('i');
  pointerUp(icon); pointerUp(icon); pointerUp(icon);
  expect(rages()).toEqual([{ target: 'button', state: 'disabled' }]);
  // An enabled control is counted from its click alone, never twice.
  const on = document.getElementById('on');
  for (let k = 0; k < 2; k += 1) { pointerUp(on); click(on); }
  expect(rages()).toHaveLength(1);
});

it('a repeatable control is left alone while it works and counted once it refuses', () => {
  consent();
  document.body.innerHTML = `
    <button id="ok" data-repeatable aria-label="Volume up"><svg></svg></button>
    <button id="gate" data-repeatable aria-disabled="true" aria-label="Next band"><svg></svg></button>
    <button id="native" data-repeatable disabled aria-label="Previous band"><svg></svg></button>`;
  stop = startFrictionTracker();
  thrice(document.getElementById('ok'));
  expect(rages()).toEqual([]);
  thrice(document.getElementById('gate'));
  const native = document.getElementById('native');
  pointerUp(native); pointerUp(native); pointerUp(native);
  expect(rages()).toEqual([{ target: 'button', state: 'disabled' }, { target: 'button', state: 'disabled' }]);
});

it('keyboard and script clicks (detail 0) are not rage', () => {
  consent();
  document.body.innerHTML = '<button id="b">x</button>';
  stop = startFrictionTracker();
  const b = document.getElementById('b');
  for (let k = 0; k < 6; k += 1) click(b, 0);
  b.click(); b.click(); b.click();
  expect(rages()).toEqual([]);
});

it('one long mash is one event; after a second of quiet a new mash is another', () => {
  vi.useFakeTimers();
  consent();
  document.body.innerHTML = '<button id="b">x</button>';
  stop = startFrictionTracker();
  const b = document.getElementById('b');
  for (let k = 0; k < 9; k += 1) { click(b); vi.advanceTimersByTime(100); }
  expect(rages()).toHaveLength(1);
  vi.advanceTimersByTime(1500);
  for (let k = 0; k < 3; k += 1) { click(b); vi.advanceTimersByTime(100); }
  expect(rages()).toHaveLength(2);
});

it('a triple-click that selects text is reading, not rage; the same clicks without a selection are', () => {
  consent();
  document.body.innerHTML = '<p id="p">SP9XYZ heard on 7100 kHz</p><dd id="d">7100</dd>';
  stop = startFrictionTracker();
  const p = document.getElementById('p');
  click(p, 1); click(p, 2);
  const range = document.createRange(); range.selectNodeContents(p);
  document.getSelection().addRange(range);
  click(p, 3);
  expect(rages()).toEqual([]);
  document.getSelection().removeAllRanges();
  const d = document.getElementById('d');
  click(d, 1); click(d, 2); click(d, 3);
  expect(rages()).toEqual([{ target: 'dd' }]);
});

it('the area is the nearest data-track-area slug, and absent when there is none or it is not a slug', () => {
  consent();
  document.body.innerHTML = `
    <section data-track-area="cockpit"><div data-track-area="controls"><button id="inner">a</button></div><button id="outer">b</button></section>
    <section data-track-area="Cockpit 7100 kHz"><button id="hostile">c</button></section>
    <button id="none">d</button>`;
  stop = startFrictionTracker();
  for (const id of ['inner', 'outer', 'hostile', 'none']) thrice(document.getElementById(id));
  expect(rages()).toEqual([
    { target: 'button', area: 'controls' },
    { target: 'button', area: 'cockpit' },
    { target: 'button' },
    { target: 'button' },
  ]);
  expect(JSON.stringify(window.dataLayer)).not.toMatch(/7100/);
});

it('a hostile role or data-track never reaches the payload', () => {
  consent();
  document.body.innerHTML = '<div role="button 7100" id="r">x</div><button data-track="SP9XYZ 7100" id="t">y</button><span role="x y" id="s">z</span>';
  stop = startFrictionTracker();
  for (const id of ['r', 't', 's']) thrice(document.getElementById(id));
  expect(rages().map(r => r.target)).toEqual(['div', 'button', 'span']);
  expect(JSON.stringify(window.dataLayer)).not.toMatch(/SP9XYZ|7100/);
});

it('fuzz: whatever the page holds, every rage_click value is a tag, tag/role or a slug from the code, never page text', () => {
  consent();
  stop = startFrictionTracker();
  const tags = ['div', 'span', 'button', 'a', 'p', 'svg', 'img', 'label', 'li', 'section', 'canvas', 'x-widget'];
  // Page text, which must never leave; attribute values, slugs or hostile.
  const text = ['SP9XYZ', '7100 kHz', 'Témoin', 'QRZ?'];
  const attrs = ['button', 'link', 'tab', 'radio-screen', 'ok', 'a b', 'Cockpit 7100', '', 'é'];
  let seed = 7;
  const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const slugs = new Set();
  for (let round = 0; round < 80; round += 1) {
    document.body.innerHTML = '';
    let parent = document.body;
    for (let depth = 0; depth < 1 + rand(4); depth += 1) {
      const el = document.createElement(tags[rand(tags.length)]);
      if (rand(2)) el.setAttribute('role', attrs[rand(attrs.length)]);
      if (rand(3) === 0) { const v = attrs[rand(attrs.length)]; el.setAttribute('data-track', v); slugs.add(v); }
      if (rand(3) === 0) el.setAttribute('data-track-area', attrs[rand(attrs.length)]);
      if (rand(4) === 0) el.setAttribute('aria-disabled', 'true');
      if (el.tagName === 'A' && rand(2)) el.setAttribute('href', '/x');
      el.append(text[rand(text.length)]);
      parent.append(el);
      parent = el;
    }
    thrice(parent);
    stop(); stop = startFrictionTracker();
  }
  const sent = rages();
  expect(sent.length).toBeGreaterThan(20);
  for (const r of sent) {
    expect(Object.keys(r).every(k => ['target', 'state', 'area'].includes(k))).toBe(true);
    const described = /^[a-z][a-z0-9-]{0,30}(\/[a-z0-9_-]{1,40})?$/.test(r.target);
    expect(described || slugs.has(r.target)).toBe(true);
    if ('state' in r) expect(['disabled', 'busy']).toContain(r.state);
    if ('area' in r) expect(r.area).toMatch(/^[a-z0-9_-]{1,40}$/i);
  }
  expect(JSON.stringify(sent)).not.toMatch(/SP9XYZ|7100|kHz|Témoin|QRZ|é| /);
});

// --- flow helpers ---------------------------------------------------------
it('trackFlowStep sends flow_step, trackFlowLeave a flow_abandon with exit leave; non-slugs are dropped and nothing throws', () => {
  consent();
  trackFlowStep('firmware_wizard', 2);
  trackFlowStep('firmware_wizard', 'done');
  trackFlowLeave('firmware_wizard', '3');
  trackFlowStep('firmware wizard', 2);
  trackFlowLeave('firmware_wizard', 'SP9XYZ 7100');
  trackFlowStep(null, undefined);
  expect(() => trackFlowLeave({ toString() { throw new Error('x'); } }, 1)).not.toThrow();
  expect(events('flow_step').map(e => e[2])).toEqual([{ flow: 'firmware_wizard', step: '2' }, { flow: 'firmware_wizard', step: 'done' }]);
  expect(events('flow_abandon').map(e => e[2])).toEqual([{ flow: 'firmware_wizard', step: '3', exit: 'leave' }]);
});

it('the flow helpers send nothing without consent', () => {
  trackFlowStep('firmware_wizard', 2);
  trackFlowLeave('firmware_wizard', 2);
  expect(window.dataLayer).toBeUndefined();
});

it('pagehide skips a flow whose name or step is not a slug', () => {
  consent();
  document.body.innerHTML = '<div data-flow="firmware_wizard" data-flow-step="SP9XYZ 7100"></div><div data-flow="share_radio" data-flow-step="password"></div>';
  stop = startFrictionTracker();
  window.dispatchEvent(new Event('pagehide'));
  expect(events('flow_abandon').map(e => e[2])).toEqual([{ flow: 'share_radio', step: 'password', exit: 'close' }]);
});
