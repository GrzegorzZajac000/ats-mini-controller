// The attributes that make a volume control unavailable while the radio is
// shared, without taking it out of the tab order: aria-disabled, and a
// description that adds the lock note to whatever the control already
// pointed at (the pacing countdown on a gated firmware).
export function lockAttrs(locked, noteId, describedBy) {
  if (!locked) return {};
  return { 'aria-disabled': true, 'aria-describedby': [describedBy, noteId].filter(Boolean).join(' ') };
}
