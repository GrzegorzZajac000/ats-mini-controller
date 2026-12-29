// Base contract for every device this app can drive over USB serial or
// Bluetooth LE. A concrete device is constructed once and frozen by the
// registry that owns it; every method here is a pure function of its
// arguments plus the instance's own frozen configuration. No device may
// hold mutable state — that is what lets the plain-Node test suite
// construct and execute these classes directly instead of only reading
// them, and execution is what actually catches a wrong wire byte.
//
// A subclass overrides only what it has. Every default below means
// "this device has none of that" rather than guessing at a value.
//
// Contract methods are copied onto each instance as own, enumerable
// properties (see the constructor) rather than left as ordinary
// prototype methods. Plain `class` methods live on the prototype and are
// non-enumerable, so `{ ...device }` — the pattern this app's own test
// doubles use to clone a device with one field swapped — would silently
// drop every method and keep only nothing at all. Copying the function
// reference (deliberately NOT `.bind(this)`) fixes that: every call site
// in this codebase invokes as `device.method(...)`, never as a
// destructured bare reference, so `this` is always the receiver at the
// call site anyway. Binding would freeze that receiver to the ORIGINAL
// instance forever, which is exactly wrong for a spread copy — a bound
// `spread.supportsCommand(...)` would silently keep reading the
// ORIGINAL's `commands`, disagreeing with the override sitting right next
// to it on the same object.
//
// `terminator` applies ONLY to single-character named commands, through
// `buildCommand`. Payload builders (`buildTune`, `buildMemoryWrite`) own
// their complete wire payload including whatever terminator that payload
// needs, and `writeRaw` is byte-exact by definition — neither ever has a
// terminator appended for it.
//
// Relative imports with an explicit `.js` extension throughout this
// hierarchy: reachable from the plain-Node suite (scripts/test-devices.mjs),
// which has no resolver for the `@/` alias.

// Deliberately module-local, not exported: the test suite pins this
// surface against its OWN independently-written list (see
// scripts/test-devices.mjs), not this one — asserting against this array
// directly would mean shrinking it also shrinks what the test checks,
// hiding a removed method instead of catching it.
const CONTRACT_METHODS = Object.freeze([
  'resolveCapabilities',
  'supportsCommand',
  'buildCommand',
  'classifyLine',
  'parseStatusLine',
  'parseMemoryLine',
  'buildTune',
  'buildMemoryWrite',
  'createStatusAggregator',
]);

export class Device {
  constructor({
    id = null,
    label = null,
    docsUrl = null,
    defaultBaudRate = null,
    terminator = '',
    commandGapMs = 0,
    commands = {},
    extraControls = [],
    capabilities = {},
    dashboard = [],
    // A device whose whole page is its own (RTL-SDR) names it here INSTEAD
    // of declaring dashboard sections: a string key
    // (sectionRegistry.getDashboardComponent resolves it to the component),
    // never the component itself. A component import would pull React/JSX
    // into this plain-Node-reachable module; a key keeps devices pure data.
    // ControllerView's `if (device.dashboardComponent)` hatch (pinned by
    // scripts/test-devices.mjs) only ever tests its truthiness.
    dashboardComponent = null,
  } = {}) {
    this.id = id;
    this.label = label;
    this.docsUrl = docsUrl;
    this.dashboardComponent = dashboardComponent;
    this.defaultBaudRate = defaultBaudRate;
    // Appended to a named command's character by `buildCommand`. '' means
    // the bare character is the whole line.
    this.terminator = terminator;
    // Minimum spacing a transport must leave between two writes to this
    // device, in ms. 0 means the device has no such limit.
    this.commandGapMs = commandGapMs;
    // Frozen command-name → single-character map. Empty means no commands.
    this.commands = Object.freeze({ ...commands });
    // Frozen list of `{ command, icon, labelKey }` controls beyond the base set.
    this.extraControls = Object.freeze(extraControls.map(control => Object.freeze({ ...control })));
    // The unknown-version capability baseline, i.e. resolveCapabilities(null)
    // taken at construction time. Always frozen.
    this.capabilities = Object.freeze({ ...capabilities });
    // Frozen ordered list of `{ id, ...options }` dashboard section descriptors.
    this.dashboard = Object.freeze(dashboard.map(section => Object.freeze({ ...section })));

    // Resolve through the full prototype chain (whichever subclass, if
    // any, overrides a given method) and copy the reference onto this
    // instance, unbound — see the header comment above for why.
    for (const method of CONTRACT_METHODS) {
      const implementation = this[method];
      this[method] = implementation;
    }
  }

  /**
   * Capabilities for a specific (possibly unknown) firmware/hardware
   * version. The base implementation ignores `version` and returns the
   * constant baseline — correct for a device whose capabilities never vary
   * by version. Override where they do; never restate a version threshold
   * that already lives elsewhere (see AtsMiniOfficial for the pattern).
   * @param {number|null} [_version] - packed version, null/undefined = unknown
   * @returns {Readonly<Object>}
   */
  resolveCapabilities(_version) {
    return this.capabilities;
  }

  /**
   * Whether this device's command map has a character for `name`. A
   * missing command name is how a device disables a control.
   * @param {string} name
   * @returns {boolean}
   */
  supportsCommand(name) {
    return Object.prototype.hasOwnProperty.call(this.commands, name);
  }

  /**
   * The exact bytes a transport writes for the named command: its
   * character plus this device's `terminator`. `null` — never the string
   * 'undefined' — when the name is absent, which is how a transport
   * recognises a command this device does not have.
   * @param {string} name
   * @returns {string|null}
   */
  buildCommand(name) {
    // Own-property check, same as supportsCommand: a bare lookup would
    // return Object.prototype's own members for names like 'toString' and
    // concatenate a function onto the wire.
    if (!Object.prototype.hasOwnProperty.call(this.commands, name)) return null;
    return this.commands[name] + this.terminator;
  }

  /**
   * Classify a raw, already line-assembled string from the wire.
   * @param {string} _line
   * @returns {{kind: string, payload: string}|null}
   */
  classifyLine(_line) {
    return null;
  }

  /**
   * Parse a status frame.
   * @param {string} _line
   * @returns {Object|null}
   */
  parseStatusLine(_line) {
    return null;
  }

  /**
   * Parse a memory-slot line.
   * @param {string} _line
   * @returns {Object|null}
   */
  parseMemoryLine(_line) {
    return null;
  }

  /**
   * Build the wire payload for an absolute-frequency tune.
   * @param {number} _freqHz
   * @param {string} [_mode]
   * @returns {string|null} null when this device cannot express the tune.
   */
  buildTune(_freqHz, _mode) {
    return null;
  }

  /**
   * Build the wire payload that writes one memory slot.
   * @param {Object} _slot
   * @returns {string|null}
   */
  buildMemoryWrite(_slot) {
    return null;
  }

  /**
   * Create a fresh, independent status aggregator for devices whose status
   * arrives as fragments rather than one monolithic frame. Must never be
   * stored on the device itself — a new call returns a new object every
   * time, with its own private state closed over `ingest`/`snapshot`.
   * @returns {{ingest: (line: string) => void, snapshot: () => Object}|null}
   */
  createStatusAggregator() {
    return null;
  }
}
