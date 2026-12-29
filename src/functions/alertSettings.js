import eventBus from '@/class/EventBus';

// Favorite-alert preferences, persisted in localStorage. Read imperatively by
// the scheduler (useFavoriteAlerts) on every run, so a change takes effect on
// the next check without any re-wiring; the EventBus emit keeps any mounted
// settings UI in sync across component instances.
const STORAGE_KEY = 'ats-mini-favorite-alerts';

export const LEAD_OPTIONS = [5, 10, 15];

const DEFAULTS = { enabled: true, leadMin: 5 };

export function getAlertSettings() {
  if (typeof window === 'undefined') return { ...DEFAULTS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULTS.enabled,
      leadMin: LEAD_OPTIONS.includes(parsed.leadMin) ? parsed.leadMin : DEFAULTS.leadMin,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setAlertSettings(partial) {
  const next = { ...getAlertSettings(), ...partial };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private mode etc. — the setting still applies for this session via the event.
  }
  eventBus.emit('favoriteAlerts:settingsChanged', next);
  return next;
}
