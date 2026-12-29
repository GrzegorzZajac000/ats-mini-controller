'use client';

import { installTranslateGuard } from '@/shell/translateGuard';

// Installed when this module first runs in the browser, before React commits
// anything a translator could have touched (see translateGuard.js).
if (typeof window !== 'undefined') installTranslateGuard();

export default function TranslateGuard() {
  return null;
}
