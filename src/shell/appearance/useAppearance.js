'use client';

import { useCallback, useSyncExternalStore } from 'react';
import {
  readAppearance, readSystemTheme, setAppearance, subscribeAppearance, subscribeSystemTheme,
} from './appearanceStore';

/**
 * The appearance preference ('system' | 'light' | 'dark'), the theme actually
 * showing ('light' | 'dark') and a setter. The server snapshot is 'system' /
 * 'dark': a prerendered page cannot know the visitor's choice, and the
 * pre-paint script has already put it on <html> before hydration.
 */
export default function useAppearance() {
  const preference = useSyncExternalStore(subscribeAppearance, readAppearance, () => 'system');
  const systemTheme = useSyncExternalStore(subscribeSystemTheme, readSystemTheme, () => 'dark');
  const setPreference = useCallback(next => setAppearance(next), []);
  return {
    preference,
    resolved: preference === 'system' ? systemTheme : preference,
    setPreference,
  };
}
