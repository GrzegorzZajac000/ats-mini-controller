'use client';

import { useSyncExternalStore } from 'react';
import { demoStatus, isDemo, subscribeDemo } from './demoState';

/** Whether the simulated radio is connected. */
export default function useDemo() {
  return useSyncExternalStore(subscribeDemo, isDemo, () => false);
}

/** 'idle' | 'starting' | 'active' | 'failed' */
export function useDemoStatus() {
  return useSyncExternalStore(subscribeDemo, demoStatus, () => 'idle');
}
