// What the guest knows about the shared radio, built from the host's
// messages on the two DataChannels. Pure functions over a
// plain object; the session keeps the current value and hands it to React.
// Messages arrive here already validated (validateHostCtl / validateState).

export function initialListener() {
  return {
    session: null, // { protocol, device: { label, firmware }, control, commands, bands, modes }
    slots: [],
    // A `slots` message arrived since control was allowed: only then is an
    // empty list "the radio has none" (the host reads the radio first).
    slotsKnown: false,
    lease: { holder: null, number: null },
    state: null, // the last `state` snapshot
    seq: -1,
    radioLost: false,
    audioLost: false,
  };
}

/** A `state` snapshot. The channel is unordered: an older seq never replaces a newer one. */
export function applyState(model, msg) {
  if (msg.seq <= model.seq) return model;
  return { ...model, seq: msg.seq, state: msg };
}

const FLAGS = { radioLost: ['radioLost', true], radioBack: ['radioLost', false], audioLost: ['audioLost', true], audioBack: ['audioLost', false] };

/**
 * One `ctl` message → { model, events }. Events tell the session what to do
 * beyond keeping the model: { type: 'result', msg }, { type: 'reanswer', msg },
 * { type: 'notice', kind } (announce it), { type: 'stopped' }, { type: 'kicked' },
 * { type: 'iceRestart' } (the host renewed its TURN credentials and asks for
 * a restart over this channel).
 */
export function applyCtl(model, msg) {
  switch (msg.t) {
    case 'session': {
      const { protocol, device, control, commands, bands, modes } = msg;
      return { model: { ...model, session: { protocol, device, control, commands, bands, modes }, slots: control ? model.slots : [], slotsKnown: control && model.slotsKnown }, events: [] };
    }
    case 'slots':
      // A list while control is off is the host withdrawing it (`slots: []` after controlOff),
      // not a report of the radio's memory: the next controlOn waits for a real one.
      return { model: { ...model, slots: [...msg.slots].sort((a, b) => a.slotNumber - b.slotNumber), slotsKnown: Boolean(model.session?.control) }, events: [] };
    case 'lease':
      // `holderNumber` ("Guest 2") is sent by the host; without it the UI
      // says "Another guest".
      return { model: { ...model, lease: { holder: msg.holder, number: Number.isInteger(msg.holderNumber) ? msg.holderNumber : null } }, events: [] };
    case 'result':
      return { model, events: [{ type: 'result', msg }] };
    case 'reanswer':
      return { model, events: [{ type: 'reanswer', msg }] };
    case 'notice':
      return applyNotice(model, msg.kind);
    default:
      return { model, events: [] };
  }
}

function applyNotice(model, kind) {
  if (kind === 'stopping') return { model, events: [{ type: 'stopped' }] };
  if (kind === 'kicked') return { model, events: [{ type: 'kicked' }] };
  if (kind === 'iceRestart') return { model, events: [{ type: 'iceRestart' }] };
  if (kind === 'controlOff' || kind === 'controlOn') {
    const control = kind === 'controlOn';
    const session = model.session ? { ...model.session, control } : model.session;
    // controlOn: the host reads the radio's memory and sends the slots after it.
    return { model: { ...model, session, slots: control ? model.slots : [], slotsKnown: control && model.slotsKnown, lease: control ? model.lease : { holder: null, number: null } }, events: [{ type: 'notice', kind }] };
  }
  if (Object.hasOwn(FLAGS, kind)) {
    const [flag, value] = FLAGS[kind];
    return { model: { ...model, [flag]: value }, events: [{ type: 'notice', kind }] };
  }
  return { model, events: [] };
}

/** 'off' (host does not allow control) | 'free' | 'mine' | 'other'. */
export function leaseOf(model, guestId) {
  if (!model.session?.control) return 'off';
  if (model.lease.holder === null) return 'free';
  return model.lease.holder === guestId ? 'mine' : 'other';
}

/** Whether a command is offered: in the session's list (the host's allowlist ∩ the profile). */
export const canCommand = (model, name) => Boolean(model.session?.commands?.includes(name));
