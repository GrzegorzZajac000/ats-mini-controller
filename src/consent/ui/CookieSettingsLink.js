'use client';

import eventBus from '@/class/EventBus';
import { analyticsAvailable } from '../vendors';

/**
 * "Cookie settings" in a footer: opens the settings dialog on any page
 * (ConsentRoot listens). Nothing without a measurement ID, because then there
 * is nothing to choose.
 */
export default function CookieSettingsLink({ label, className }) {
  if (!analyticsAvailable()) return null;
  return (
    <button type="button" className={className} aria-haspopup="dialog" onClick={() => eventBus.emit('cookie-settings:open')}>
      {label}
    </button>
  );
}
