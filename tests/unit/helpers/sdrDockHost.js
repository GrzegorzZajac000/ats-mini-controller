// App code (not a port). Test helper: a `host` like RadioDock.js builds,
// with an in-memory fold and spies, for the SDR dock's unit tests.
import { useSyncExternalStore } from 'react';
import { vi } from 'vitest';

export function makeDockHost({ collapsed = false } = {}) {
  let folded = collapsed;
  const listeners = new Set();
  const present = { value: false };
  const push = vi.fn();
  // The locale Link: runs the caller's onClick, then navigates through the
  // router (here: records the push; jsdom has no navigation).
  function Link({ href, children, onClick, ...rest }) {
    return (
      <a href={href} {...rest} onClick={event => { onClick?.(event); event.preventDefault(); push(href); }}>
        {children}
      </a>
    );
  }
  const host = Object.freeze({
    Link,
    useRouter: () => ({ push }),
    id: 'radio-dock',
    attribute: 'data-radio-dock',
    setPresent: vi.fn(value => { present.value = value; }),
    useCollapsed: () => useSyncExternalStore(
      listener => { listeners.add(listener); return () => listeners.delete(listener); },
      () => folded,
      () => false,
    ),
    setCollapsed: vi.fn(value => {
      folded = value;
      for (const listener of [...listeners]) listener();
    }),
  });
  return { host, present, push, isCollapsed: () => folded };
}
