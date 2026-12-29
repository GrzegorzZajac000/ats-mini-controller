// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). The Demodulator / DemodulatorOptions interfaces as JSDoc.

/**
 * @typedef {Object} Demodulator
 * @property {(I: Float32Array, Q: Float32Array) => Float32Array} demodulate
 * @property {(sampleRate: number) => void} setSampleRate
 * @property {() => number} getSampleRate
 * @property {() => void} reset
 * @property {(level: number) => void} setSquelchLevel
 * @property {() => number} getSquelchLevel
 * @property {() => boolean} isSquelchOpen
 * @property {() => number} getSignalLevel
 * @property {(() => void)|undefined} snapSignalLevel - snap the smoothed
 *   signal level to the next block's instantaneous value (after a retune).
 * @property {((bandwidth: number) => void)|undefined} setBandwidth
 * @property {(() => number)|undefined} getBandwidth
 * @property {(() => number)|undefined} getIdealInputRate - preferred IQ
 *   input rate for this mode; omit to run at the full device rate.
 */

/**
 * @typedef {Object} DemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 */

export {};
