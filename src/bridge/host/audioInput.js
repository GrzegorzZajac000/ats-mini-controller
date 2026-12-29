// What the Share dialog says about the audio input:
// typical USB-C dongles are output-only, a MacBook has no
// line input, and a built-in microphone next to the speaker is a poor
// substitute. These pure helpers back the readiness row and its level meter.
// Labels come in the system's language, so they are classified in two tiers
// (`classifyInput`, below) rather than matched against English words.

export const SILENCE_DB = -60;
export const CLIP_DB = -1;
export const SILENCE_MS = 3000;
export const METER_FLOOR_DB = -60;

// Built-in and virtual inputs, as browsers label them on macOS, Windows,
// Linux and Android desktops, in many system languages. Two tiers, because
// Windows calls EVERY capture endpoint "Microphone (…)" (localized:
// "Mikrofon (USB Audio CODEC)"), real line-in interfaces included:
//   builtIn  the label says built-in/internal/integrated, or names a laptop's
//            own array, camera or a headset. Counts toward the block rule.
//   micLike  the label contains a microphone word but nothing says built-in.
//            A warning only, never a block.
//   other    anything else ("Line In (Realtek(R) Audio)", "UCA222").
//   unknown  an empty label (no permission yet): never builtIn.
// macOS Chrome appends " (Built-in)" in English whatever the system language
// ("Mikrofon (MacBook Pro) (Built-in)"). Matching is case-insensitive, NFKC
// normalised and diacritic-insensitive; Latin and Cyrillic words match on
// word starts so a brand such as "Microsoft LifeChat" is not "built-in".

const fold = s => s.normalize('NFKC').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
// stems match a word start (any ending); words match whole; cjk match anywhere
const matcher = ({ stems = [], words = [], cjk = [] }) =>
  new RegExp([...stems.map(s => `${START}(?:${fold(s)})`), ...words.map(w => `${START}(?:${fold(w)})${END}`), ...cjk.map(fold)].join('|'), 'u');

const BUILT_IN = matcher({
  stems: [
    'built[- ]?in', 'internal', 'integr', 'on[- ]?board', 'incorporad', 'microphone array', 'mic array',
    'mac ?book', 'imac', 'mac ?mini', 'mac studio', 'studio display', 'facetime', 'web ?cam', 'camera', 'kamera',
    'headset', 'airpods', 'hands[- ]?free', 'mikrofon[- ]?array',
    'wbudowan', 'wewnętrzn', 'zintegrowan', 'eingebaut', 'ingebouwd', 'vestavěn', 'vstavan',
    'встроен', 'вбудован', 'внутренн', 'tablica mikrofon', 'matriz de micr', 'matrice de micr', 'baie de micr', 'réseau de micr',
  ],
  words: ['array', 'intern(?:e|a|o|i|es|en|em)?'],
  cjk: ['内蔵', '内置', '內建', '내장'],
});

const MIC_LIKE = matcher({
  stems: ['microphon', 'mikrofon', 'microfon', 'микрофон', 'мікрофон'],
  words: ['mics?\\d*', 'micro'],
  cjk: ['マイク', '麦克风', '麥克風', '마이크'],
});

/** 'builtIn' | 'micLike' | 'other' | 'unknown' for a device label. */
export function classifyInput(label) {
  const text = fold(String(label ?? '')).trim();
  if (!text) return 'unknown';
  if (BUILT_IN.test(text)) return 'builtIn';
  return MIC_LIKE.test(text) ? 'micLike' : 'other';
}

const VIRTUAL_IDS = new Set(['default', 'communications']);

/** The inputs worth listing (no "default"/"communications" aliases). */
export const realInputs = devices => (devices ?? []).filter(d => d.kind === 'audioinput' && !VIRTUAL_IDS.has(d.deviceId));

/** True when every real input is a built-in microphone (or there is none). */
export function onlyBuiltIn(devices) {
  const inputs = realInputs(devices);
  return inputs.length === 0 || inputs.every(d => classifyInput(d.label) === 'builtIn');
}

/**
 * True when the chosen input (or, with none chosen, every real input) looks
 * like a microphone but nothing says it is built in: a hint, never a block.
 */
export function looksLikeMic(devices, inputId) {
  const inputs = realInputs(devices);
  const chosen = inputs.find(d => d.deviceId === inputId);
  if (chosen) return classifyInput(chosen.label) === 'micLike';
  const tiers = inputs.map(d => classifyInput(d.label));
  return tiers.includes('micLike') && tiers.every(x => x === 'micLike' || x === 'builtIn');
}

/** Peak of a block of float samples in dBFS (−Infinity for digital silence). */
export function peakDb(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}

/**
 * Feeds peak readings in; tells whether the input has been silent for
 * SILENCE_MS and whether the last reading clipped. `now` in milliseconds.
 */
export function createLevelWatch() {
  let lastSound = null;
  let startedAt = null;
  return {
    push(db, now) {
      if (startedAt === null) startedAt = now;
      if (db > SILENCE_DB) lastSound = now;
      const quietSince = lastSound ?? startedAt;
      return { db, silent: now - quietSince >= SILENCE_MS, clipping: db >= CLIP_DB };
    },
    reset() { lastSound = null; startedAt = null; },
  };
}

/** 0–1 for the meter bar, from a dBFS reading. */
export const meterFraction = db => (Number.isFinite(db) ? Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / -METER_FLOOR_DB)) : 0);
