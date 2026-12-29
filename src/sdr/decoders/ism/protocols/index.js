// App code (not a port).
// The ISM sensor protocols: one
// row per clean-room protocol module, `{ id, titleKey, tryDecode(train) }`.
// `tryDecode` gets a pulse train (analyser.js: `{ modulation, coding,
// shortUs, longUs, gapUs, pulses, marks, spaces, bits }`) and returns the
// sensor's fields `{ model, sensorId, channel?, tempC?, humPct?, battLow? }`
// or null. Each `id` must be one of registry.js's ISM_PROTOCOL_IDS (pinned
// by a test). One line per protocol.
import { oregon } from './oregon.js';

/** @type {ReadonlyArray<{ id: string, titleKey: string, tryDecode: (train: object) => object | null }>} */
export const ISM_PROTOCOLS = Object.freeze([
  oregon,
]);
