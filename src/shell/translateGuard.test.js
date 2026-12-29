import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { GUARD_CODES, guardHits, installTranslateGuard, subscribeGuardHits } from './translateGuard';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// What Chrome's and Edge's page translators do to a text node: the node leaves
// the tree and <font> elements holding the translation take its place.
function translate(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const text of texts) {
    const outer = document.createElement('font');
    const inner = document.createElement('font');
    inner.textContent = `[pl] ${text.data}`;
    outer.append(inner);
    text.replaceWith(outer);
  }
}

// The same, but the translator keeps the original node inside its <font>.
function wrap(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const text of texts) {
    const font = document.createElement('font');
    text.replaceWith(font);
    font.append(text);
  }
}

function Step({ busy }) {
  // A sibling makes 'Ready' a text node of its own (a lone text child is set
  // through textContent, which no translator breaks).
  return <p>{busy ? <b>!</b> : 'Ready'}<i>.</i></p>;
}

function List({ on }) {
  return <div>{on && <b>new</b>}Backup done</div>;
}

let root;
let container;
let restore;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restore?.();
  restore = null;
});

describe('without the guard (the bug)', () => {
  it('React throws when it removes a text node a translator replaced', () => {
    act(() => root.render(<Step busy={false} />));
    translate(container);
    expect(() => act(() => root.render(<Step busy />))).toThrow(expect.objectContaining({ name: 'NotFoundError' }));
  });

  it('React throws when it inserts before a text node a translator replaced', () => {
    act(() => root.render(<List on={false} />));
    translate(container);
    expect(() => act(() => root.render(<List on />))).toThrow(expect.objectContaining({ name: 'NotFoundError' }));
  });
});

describe('with the guard', () => {
  beforeEach(() => { restore = installTranslateGuard(); });

  it('an update after translation does not throw and shows the new element', () => {
    act(() => root.render(<Step busy={false} />));
    translate(container);
    act(() => root.render(<Step busy />));
    expect(container.querySelector('b')?.textContent).toBe('!');
  });

  it('an insert before a replaced text node does not throw and keeps the new node', () => {
    act(() => root.render(<List on={false} />));
    translate(container);
    act(() => root.render(<List on />));
    expect(container.querySelector('b')?.textContent).toBe('new');
  });

  it('a node the translator wrapped is removed from its wrapper and inserts land before the wrapper', () => {
    act(() => root.render(<List on={false} />));
    wrap(container);
    act(() => root.render(<List on />));
    const div = container.firstChild;
    expect(div.firstChild.nodeName).toBe('B');
    act(() => root.render(<Step busy={false} />));
    expect(container.textContent).toBe('Ready.');
  });

  it('still throws for a node that lives somewhere else entirely', () => {
    const parent = document.createElement('div');
    const elsewhere = document.createElement('div');
    const child = document.createElement('span');
    elsewhere.append(child);
    expect(() => parent.removeChild(child)).toThrow();
    expect(() => parent.insertBefore(document.createElement('i'), child)).toThrow();
  });

  it('installs once', () => {
    const removeChild = Node.prototype.removeChild;
    const again = installTranslateGuard();
    expect(Node.prototype.removeChild).toBe(removeChild);
    again();
    expect(Node.prototype.removeChild).toBe(removeChild);
  });
});

// Each absorbed call is counted and announced (the error reporter sends one
// app_error per kind, after consent: src/reporting/ClientErrorListener.js).
describe('the hit count', () => {
  let seen;
  let off;
  beforeEach(() => {
    restore = installTranslateGuard();
    seen = [];
    off = subscribeGuardHits(code => seen.push(code));
  });
  afterEach(() => off());

  it('names exactly the two kinds it can absorb', () => {
    expect(GUARD_CODES).toEqual(['removeChild', 'insertBefore']);
  });

  it('counts a removeChild after translation and an insertBefore before a replaced node', () => {
    const removes = guardHits('removeChild');
    const inserts = guardHits('insertBefore');
    act(() => root.render(<Step busy={false} />));
    translate(container);
    act(() => root.render(<Step busy />));
    act(() => root.render(<List on={false} />));
    translate(container);
    act(() => root.render(<List on />));
    expect(seen).toContain('removeChild');
    expect(seen).toContain('insertBefore');
    expect(guardHits('removeChild')).toBeGreaterThan(removes);
    expect(guardHits('insertBefore')).toBeGreaterThan(inserts);
  });

  it('counts the wrapped shapes too', () => {
    act(() => root.render(<List on={false} />));
    wrap(container);
    act(() => root.render(<List on />));
    expect(seen).toEqual(['insertBefore']);
    act(() => root.render(<Step busy={false} />));
    wrap(container);
    act(() => root.render(<Step busy />));
    expect(seen).toEqual(['insertBefore', 'removeChild']);
  });

  it('counts nothing for ordinary calls or for the shape it still throws on', () => {
    act(() => root.render(<Step busy={false} />));
    act(() => root.render(<Step busy />));
    act(() => root.render(<List on={false} />));
    act(() => root.render(<List on />));
    const parent = document.createElement('div');
    const elsewhere = document.createElement('div');
    const child = document.createElement('span');
    elsewhere.append(child);
    expect(() => parent.removeChild(child)).toThrow();
    expect(() => parent.insertBefore(document.createElement('i'), child)).toThrow();
    expect(seen).toEqual([]);
  });

  it('a listener that throws does not break the call it watched', () => {
    const offBad = subscribeGuardHits(() => { throw new Error('listener'); });
    try {
      const lone = document.createElement('b');
      expect(document.body.removeChild(lone)).toBe(lone);
      expect(seen).toEqual(['removeChild']);
    } finally {
      offBad();
    }
  });

  it('an unsubscribed listener hears nothing more', () => {
    off();
    document.body.removeChild(document.createElement('b'));
    expect(seen).toEqual([]);
  });
});
