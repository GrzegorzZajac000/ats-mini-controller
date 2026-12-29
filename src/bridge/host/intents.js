// What the host does with one guest intent from the `ctl` DataChannel.
// Enforcement lives here, host-side only: a disabled button on
// the guest is cosmetic. The checks run in this order so that nothing a
// guest is refused for takes the control lease:
//   control off → rate limit → shape against the radio → lease.
// A frequency outside the radio's bands is a typing mistake a real guest
// makes: refused with `range`, never counted. A command the radio does not
// offer or a slot it does not have is something the guest page never sends:
// counted as invalid (20 disconnect the guest).
// The returned `action` is executed by the host session through the
// controller's own paths (useTuning, the command queue, slot recall).

/**
 * @param msg a validated guest ctl message (tune | cmd | recall | release)
 * @param ctx { guestId, now, control, lease, bucket, commands, bands, slots }
 *   lease/bucket: createLease()/createTokenBucket() for this room/guest;
 *   commands: the guest command allowlist for this radio (guestCommandsFor);
 *   bands: [{ minHz, maxHz }]; slots: the radio's memory slots.
 * @returns { ok: true, action } | { ok: false, reason, invalid?, holder? }
 */
export function checkIntent(msg, { guestId, now, control, lease, bucket, commands, bands, slots }) {
  // release is exempt from the rate limit and the control switch: a guest must
  // always be able to give the lease back.
  if (msg.t === 'release') {
    lease.holder(now);
    return { ok: true, action: { kind: 'release', released: lease.release(guestId) } };
  }
  if (!control) return { ok: false, reason: 'control' };
  if (!bucket.take(now)) return { ok: false, reason: 'rate' };
  let action;
  if (msg.t === 'tune') {
    if (!bands.some(b => msg.hz >= b.minHz && msg.hz <= b.maxHz)) return { ok: false, reason: 'range' };
    action = { kind: 'tune', hz: msg.hz, mode: msg.mode ?? null };
  } else if (msg.t === 'cmd') {
    if (!commands.includes(msg.name)) return { ok: false, reason: 'command', invalid: true };
    action = { kind: 'cmd', name: msg.name };
  } else if (msg.t === 'recall') {
    const slot = slots.find(s => s?.slotNumber === msg.slotNumber && s.frequency > 0);
    if (!slot) return { ok: false, reason: 'slot', invalid: true };
    action = { kind: 'recall', slot };
  } else {
    return { ok: false, reason: 'unknown', invalid: true };
  }
  const claim = lease.claim(guestId, now);
  if (!claim.ok) return { ok: false, reason: 'lease', holder: claim.holder };
  return { ok: true, action, took: claim.took };
}
