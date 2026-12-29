// App code (not a port).
// Follows: the analyser's textbooks (pulses.js, analyser.js).
// The `ism` decoder: pulse trains at
// 250 kS/s → one `train` row each (timings, a coding guess, and the bit
// string), the last train for the pulses view, and, for each
// protocol in ism/protocols/index.js that recognises the train, a `sensor`
// row. Since 2026-11-03 every row is shown and exported alike
// (the former "mine" marking is gone). Rows newest LAST.
import { analyseTrain } from './analyser.js';
import { createPulseDetector } from './pulses.js';
import { ISM_PROTOCOLS } from './protocols/index.js';

export const ISM_MAX_ROWS = 200;

function sensorText(row) {
  const parts = [`${row.model ?? row.protocol} ${row.sensorId}`];
  if (row.channel !== undefined) parts.push(`ch ${row.channel}`);
  if (Number.isFinite(row.tempC)) parts.push(`${row.tempC.toFixed(1)} °C`);
  if (Number.isFinite(row.humPct)) parts.push(`${Math.round(row.humPct)} %`);
  if (row.battLow) parts.push('batt low');
  return parts.join(' · ');
}

export function createDecoder({ rateHz = 250_000, settings = {}, now = () => Date.now() } = {}) {
  let current = settings;
  let rows = [];
  let dropped = 0;
  let pulses = null;
  let view = null;
  let dirty = false;
  const stats = { messages: 0, trains: 0, sensors: 0 };
  let blockAt = 0;

  function push(row) {
    rows.push(Object.freeze(row));
    stats.messages += 1;
    if (rows.length > ISM_MAX_ROWS) {
      dropped += rows.length - ISM_MAX_ROWS;
      rows = rows.slice(-ISM_MAX_ROWS);
    }
    dirty = true;
  }

  function onTrain(train) {
    const t = analyseTrain(train);
    stats.trains += 1;
    const atMs = Number.isFinite(t.atMs) ? t.atMs : blockAt;
    const freqHz = current.freqHz ?? null;
    push({
      key: `t${stats.messages}`, atMs, freqHz, kind: 'train', modulation: t.modulation, coding: t.coding,
      shortUs: t.shortUs, longUs: t.longUs, gapUs: t.gapUs, pulses: t.pulses, bits: t.bits,
      text: `${t.modulation.toUpperCase()} ${t.coding} · ${t.pulses} · ${t.shortUs}/${t.longUs} µs`,
    });
    pulses = Object.freeze({
      atMs, modulation: t.modulation, coding: t.coding, shortUs: t.shortUs, longUs: t.longUs, gapUs: t.gapUs,
      marks: Object.freeze([...t.marks]), spaces: Object.freeze([...t.spaces]),
    });
    const only = current.protocols ?? 'all';
    if (only === 'none') return;
    for (const protocol of ISM_PROTOCOLS) {
      if (only !== 'all' && only !== protocol.id) continue;
      let fields = null;
      try {
        fields = protocol.tryDecode(t);
      } catch {
        fields = null; // a protocol module never takes the run down (pinned by a fuzz test)
      }
      if (!fields || fields.sensorId === undefined) continue;
      stats.sensors += 1;
      const row = { ...fields, key: `s${stats.messages}`, atMs, freqHz, kind: 'sensor', protocol: protocol.id };
      row.text = sensorText(row);
      push(row);
    }
  }

  const detector = createPulseDetector({ rateHz, modulation: settings.modulation ?? 'auto', onTrain });

  function apply(next) {
    current = next ?? {};
    detector.setModulation(current.modulation ?? 'auto');
  }
  apply(settings);

  return {
    process(block, _rate, atMs) {
      blockAt = Number.isFinite(atMs) ? atMs : now();
      detector.process(block.I, block.Q, blockAt);
    },
    snapshot() {
      if (dirty || !view) {
        if (rows.length === 0 && !pulses) return null;
        view = Object.freeze({ list: Object.freeze({ rows: Object.freeze([...rows]), dropped }), pulses });
        dirty = false;
      }
      return view;
    },
    stats: () => ({ ...stats }),
    /** New settings (modulation, protocols, the frequency); rows already shown stay. */
    setSettings(next) {
      apply(next);
    },
    /** A jump in the stream: the trains and rows so far go (the contract's reset). */
    reset() {
      detector.reset();
      rows = [];
      dropped = 0;
      pulses = null;
      view = null;
      dirty = false;
    },
    dispose() {
      rows = [];
      pulses = null;
      view = null;
    },
  };
}
