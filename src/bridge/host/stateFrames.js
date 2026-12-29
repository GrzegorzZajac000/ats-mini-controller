// The messages the host builds from the radio's own state:
// one full `state` snapshot per status frame (never a delta), the `session`
// greeting and the memory `slots`. Each output passes the shared validators
// (tests/unit/bridge/hostLogic.test.js round-trips them).
import { GUEST_MODES } from '../commands.js';
import { PROTOCOL_VERSION } from '../protocol.js';

const str = (v, max) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One status frame → `state`, or null when the frame has no frequency. */
export function stateMessage(status, seq) {
  if (!status || !Number.isFinite(status.frequencyHz) || status.frequencyHz < 0) return null;
  const agc = Number.isInteger(status.agcIdx) && status.agcIdx >= 0 && status.agcIdx <= 255 ? status.agcIdx : null;
  return {
    t: 'state',
    seq,
    frequencyHz: Math.round(status.frequencyHz),
    mode: str(status.mode, 8) ?? '',
    bandName: str(status.bandName, 16) ?? '',
    stepIdx: str(status.stepIdx, 16),
    bandwidthIdx: str(status.bandwidthIdx, 16),
    agcIdx: agc,
    rssi: num(status.rssi),
    snr: num(status.snr),
  };
}

/** What the guest shows after "firmware": "2.42" (official), "Monster 2.33", "" when unknown. */
export function firmwareLabel(deviceId, versionLabel) {
  const version = versionLabel ?? '';
  return (deviceId === 'monster' ? `Monster ${version}`.trim() : version).slice(0, 32);
}

/** Unique band names, in the order given, as the guest's band list. */
export const bandNames = bands => [...new Set(bands.map(b => b.name))].filter(n => typeof n === 'string' && n.length <= 16).slice(0, 64);

export function sessionMessage({ firmware, control, commands, bands }) {
  return {
    t: 'session',
    protocol: PROTOCOL_VERSION,
    device: { label: 'ATS Mini', firmware: String(firmware ?? '').slice(0, 32) },
    control: Boolean(control),
    commands: [...commands],
    bands: bandNames(bands),
    modes: [...GUEST_MODES],
  };
}

/** The radio's memory slots for guests (sent only while control is allowed). */
export function slotsMessage(memorySlots) {
  const slots = (Array.isArray(memorySlots) ? memorySlots : [])
    .filter(s => s && Number.isInteger(s.slotNumber) && s.slotNumber >= 1 && s.slotNumber <= 99 && Number.isFinite(s.frequency) && s.frequency > 0 && s.frequency <= 300_000_000)
    .slice(0, 99)
    .map(s => ({
      slotNumber: s.slotNumber,
      band: String(s.band ?? '').slice(0, 16),
      frequency: Math.round(s.frequency),
      mode: String(s.mode ?? '').slice(0, 8),
      name: String(s.name ?? '').slice(0, 16),
    }));
  return { t: 'slots', slots };
}
