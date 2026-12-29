import { Headphones, NotebookPen, RadioTower, SquareTerminal } from 'lucide-react';

// The four side panels, in the status bar's order. `title` is the
// panel's heading (Controller.panels.*), `label` its toggle's text.
// `inToolsMenu`: opened from the status bar's Radio tools menu instead of a
// toggle button of its own (the terminal is a tool).
export const PANELS = Object.freeze([
  { id: 'propagation', icon: RadioTower, label: 'propagation', title: 'propagationTitle' },
  { id: 'audio', icon: Headphones, label: 'audio', title: 'audio' },
  { id: 'logbook', icon: NotebookPen, label: 'logbook', title: 'logbook' },
  { id: 'terminal', icon: SquareTerminal, label: 'terminal', title: 'terminal', inToolsMenu: true },
]);
