'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};
const isApple = () => /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');

/**
 * The modifier key a shortcut is written with on this machine: ⌘ on Apple
 * platforms, Ctrl elsewhere. Case-insensitive on purpose: Chromium's
 * userAgentData.platform says "macOS", navigator.platform "MacIntel". The server (and the first client render) says
 * ⌘, the design's spelling, so hydration matches; the real key follows.
 */
export default function usePlatformModifier() {
  return useSyncExternalStore(subscribe, () => (isApple() ? '⌘' : 'Ctrl'), () => '⌘');
}
