// Shared vocabulary of dashboard section ids — imported by every device
// (to declare its `dashboard`) and by the section registry (to map each id
// to a component). Taken from what src/app/[locale]/page.js actually
// renders as a persistent dashboard area today: the panels that occupy a
// place in the layout, not the modals/overlays a button opens on top of it
// (those are Overlays, mounted by capability rather than through a
// device's `dashboard`).
//
// Relative import with an explicit `.js` extension: reachable from the
// plain-Node suite (scripts/test-devices.mjs), which has no resolver for
// the `@/` alias. See src/devices/Device.js for the same pattern.
export const SECTION_IDS = Object.freeze({
  // ConnectionPanel — transport, baud rate, connect/disconnect.
  CONNECTION: 'connection',
  // DisplayPanel — screenshot + device status readout.
  DISPLAY: 'display',
  // TunePanel — frequency entry and unit switching.
  TUNE: 'tune',
  // ControlButtons — nav/volume/band/mode/step/bandwidth/AGC and every
  // other button group; which groups actually render is decided inside the
  // component from `capabilities`, not from this section id.
  CONTROLS: 'controls',
  // Terminal — the raw serial log viewer.
  TERMINAL: 'terminal',
  // MemorySidebar — memory slots + EiBi tab.
  MEMORY: 'memory',
  // PropagationPanel — solar/band/VHF/weather widgets.
  PROPAGATION: 'propagation',
  // AudioPanel — microphone stream + recording controls.
  AUDIO: 'audio',
  // LogbookPanel — the SWL logbook drawer.
  LOGBOOK: 'logbook',
});
