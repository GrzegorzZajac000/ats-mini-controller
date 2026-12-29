// The RTL-SDR tuner and chip names a report or an analytics event may carry.
// Plain data with no imports, so the Worker (src/functions/reportsStore.js,
// loaded by worker.ts) and the client can share it without the SDR engine.
// The names are the drivers' own: src/sdr/tuner/r820t.js getInfo() ('R820T',
// 'R828D'), src/sdr/tuner/blogV4.js BLOG_V4L_TUNER_NAME ('R828S', the Blog V4L's
// tuner shown under that name) and the RTL2832U driver the one USB driver
// feeds. A new driver adds its name here. Anything else is `other`: a new
// tuner must never lose a report, and free text must never get through.
export const SDR_TUNERS = Object.freeze(['R820T', 'R828D', 'R828S']);
export const SDR_CHIPS = Object.freeze(['RTL2832U']);

const pick = (list, value) => (typeof value === 'string' ? (list.includes(value) ? value : 'other') : undefined);

/** A listed tuner name, `other` for any other string, undefined for a non-string. */
export const knownTuner = value => pick(SDR_TUNERS, value);
/** A listed chip name, `other` for any other string, undefined for a non-string. */
export const knownChip = value => pick(SDR_CHIPS, value);
