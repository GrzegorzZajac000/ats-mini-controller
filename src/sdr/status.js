// The SDR session's lifecycle states. A module of its own so the layout's
// light pieces (SdrProvider, sdrStore, the device switcher) can name them
// without importing SdrService, which statically pulls in the whole DSP
// engine; SdrService re-exports this same object.
export const SDR_STATUS = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  RUNNING: 'running',
  STOPPING: 'stopping',
  ERROR: 'error',
});
