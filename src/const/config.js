const config = {
  serial: {
    bufferSize: 2 * 1024 * 1024,
    defaultBaudRate: 115200,
    screenshotTimeout: 200,
    commandDebounceDelay: 120,
    // One more open() of the chosen port this long after a NetworkError, when
    // no other tab of this app holds it (UsbSerialTransport._openPort).
    openRetryDelayMs: 800,
  },
  ble: {
    // BLE notify payload is capped at ~40 bytes; a full screenshot
    // arrives in ~2500 fragments. The decoder flushes the buffer after
    // this many ms of silence, so it needs to be longer than USB to
    // tolerate small stalls between fragments without truncating.
    screenshotTimeout: 500,
  },
  transport: {
    storageKey: 'ats-mini-transport',
    default: 'usb',
  },
  sdr: {
    // Which receiver family the controller drives ('ats' | 'rtlsdr').
    // Persisted separately from the ATS firmware choice (that one is
    // per physical serial device; this one is a UI-level selection).
    familyStorageKey: 'ats-mini-device-family',
    familyDefault: 'ats',
    // The last-used sticks for the not-connected card's paired list
    // (USB product/vendor id + serial + label, never sample data).
    pairedStorageKey: 'ats-mini-sdr-paired',
    // Receiver settings + VFOs ("switching devices keeps each one's
    // settings"). Bias-T is NEVER persisted: the dialog asks every time.
    // Bookmarks live in it too (beside the per-stick profiles: a bookmark
    // is a frequency, not a stick's property); there is no separate key.
    settingsStorageKey: 'ats-mini-sdr-settings',
    // Sample rates the Source panel offers, in Hz:
    // 0.25, 0.96, 1.024, 1.2, 1.44, 1.536, 1.8, 1.92, 2.048, 2.4, 2.56,
    // 2.88, 3.2 MS/s. Default 1.8 (measured stable on the real
    // stick, where 2.4 dropped samples); above `unstableAbove` the panel warns
    // that the stick may drop samples.
    defaultSampleRate: 1800000,
    unstableAbove: 2560000,
    sampleRates: [
      250000, 960000, 1024000, 1200000, 1440000, 1536000, 1800000,
      1920000, 2048000, 2400000, 2560000, 2880000, 3200000,
    ],
  },
  terminal: {
    maxLogEntries: 500,
    autoScrollDelay: 100,
  },
  screenshot: {
    minBmpSize: 108,
    autoScreenshotDelay: 50,
    // FIFO cap on the in-memory gallery (each entry is a ~200 KB data-URL).
    galleryMaxItems: 50,
    // Safety net for a screenshot that yields no data (e.g. the device is
    // asleep): without it neither `screenshotProgress` nor `screenshotEnd`
    // ever fires, so screenshot mode stays on and every subsequent byte is
    // swallowed as hex instead of parsed as a status frame. The watchdog
    // force-clears screenshot mode after this many ms of no activity; it is
    // re-armed on every progress event, so a slow-but-live transfer never
    // trips it (once data starts, the decoder's own inactivity flush ends it).
    watchdogMs: 6000,
    // The firmware's screenshot command ('C') disables its own remote logging
    // (remoteLogOn=false), so the status stream goes silent after every capture.
    // After a screenshot we wait this long for a status frame; if none arrives,
    // we toggle logging back on. Long enough to not fire when frames are still
    // flowing, short enough that the tuner's status stream recovers quickly.
    logRestoreProbeMs: 1500,
  },
  connection: {
    reconnectAttempts: 3,
    reconnectDelay: 2000,
  },
  device: {
    volumeMax: 63,
    modes: ['FM', 'AM', 'LSB', 'USB'],
    ssbModes: ['LSB', 'USB', 'CW'],
    nonFmModes: ['AM', 'LSB', 'USB'],
  },
  signal: {
    rssiMax: 60,
    // labelKey resolves against the DeviceStatusPanel.signal messages.
    thresholds: [
      { max: 10, labelKey: 'veryWeak' },
      { max: 20, labelKey: 'weak' },
      { max: 40, labelKey: 'fair' },
      { max: 60, labelKey: 'good' },
    ],
    defaultLabelKey: 'excellent',
    // Discreet antenna-upgrade hint (DeviceStatusPanel): shown only after the
    // RSSI has stayed below `rssiBelow` (the "very weak" band) continuously
    // for `sustainMs` while connected; a dismissal is persisted forever.
    antennaHint: {
      rssiBelow: 10,
      sustainMs: 120_000,
      storageKey: 'ats-mini-antenna-hint-dismissed',
    },
  },
  spots: {
    // The /api/pota and /api/dxc proxies cache upstream responses for 60 s
    // (Cloudflare Cache API), so polling faster would only hit the cache.
    potaRefreshMs: 60_000,
    dxcRefreshMs: 60_000,
    // ATS Mini receives 150 kHz – 30 MHz; spots above this are dropped.
    maxFreqHz: 30_000_000,
    // PSK Reporter MQTT: incoming spots are buffered and flushed to state on
    // an interval so FT8 bursts (15 s cycle) don't render-thrash the list.
    pskFlushMs: 500,
    pskMaxRows: 150,
    // Reconnect pacing recommended by the feed's own dashboard client.
    pskReconnectMs: 5000,
  },
  favorites: {
    // Live-spot frequency match tolerance against favorited EiBi stations (kHz).
    freqToleranceKHz: 2,
    // EiBi schedule check cadence for favorite-broadcast alerts.
    alertCheckMs: 30_000,
    // "Just started" grace window (minutes past the scheduled start).
    startedGraceMin: 2,
    // An alert should mean "someone hears this now": spots reported longer ago
    // than this are matched for the list but never announced. Spots with no
    // usable timestamp are announced (age unknown beats staying silent).
    spotMaxAgeMin: 15,
    // Dedupe TTLs: one toast per broadcast occurrence / per spotted station.
    eibiSeenTtlMs: 6 * 60 * 60 * 1000,
    spotSeenTtlMs: 30 * 60 * 1000,
  },
  tuning: {
    cmdDelayMs: 40,
    bandSwitchDelayMs: 350,
    // Mode change (M/m) triggers a band re-select on the device, so give it
    // the same breathing room as a band switch before issuing the next cmd.
    modeSwitchDelayMs: 350,
    statusTimeoutMs: 3000,
    // Pause between step-size navigation commands, and the extra settle
    // time after the last one registers.
    stepNavDelayMs: 120,
    stepNavSettleMs: 150,
    // Pause after each single fine-tune step before reading status back.
    fineTuneDelayMs: 80,
    maxFineSteps: 100,
    stabilizeTimeoutMs: 12000,
    stabilizeStatusTimeoutMs: 2000,
  },
  logbook: {
    // Pressing "Log it" twice on the same signal is an accident, not two
    // receptions. Same frequency + mode inside this window is ignored.
    dupWindowMs: 60_000,
    // FIFO cap so a long-running session cannot grow IndexedDB without bound,
    // mirroring the screenshot gallery's cap.
    maxEntries: 5000,
  },
};

export default config;
