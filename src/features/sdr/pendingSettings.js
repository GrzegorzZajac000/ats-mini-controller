'use client';

// App code (not a port). A one-shot request for the receiver settings, left
// by a content page for the receiver page: the SDR dock's
// overload link ("Open the receiver settings") navigates to `/`, and the
// workspace, once its grid is there, takes the request and opens the
// settings at that section (sdrOpenSettings). Module memory in lazy SDR
// code: nothing of it rides the initial load, and a reload forgets it. A
// request not taken within PENDING_SETTINGS_MS (a navigation that never
// arrived) is dropped, so a later connect does not open the settings by
// surprise.

export const PENDING_SETTINGS_MS = 10_000;

let pending = null;

/** Ask the receiver page to open its settings at `section` when it next shows its grid. */
export function requestSettingsOnArrival(section) {
  pending = { section, at: Date.now() };
}

/** The pending section, once (null when none, or when it is stale). */
export function takePendingSettings() {
  const request = pending;
  pending = null;
  if (!request || Date.now() - request.at > PENDING_SETTINGS_MS) return null;
  return request.section;
}
