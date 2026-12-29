// App code (not a port).
// Its own module (out of ChannelList.js, so the lazy
// list and the add menu do not share a module): the rule "Decode here"
// uses to add a channel to a running run. No imports.

/**
 * Why `freqHz` cannot join `run` (a running entry with `needs.channels`),
 * as { key, values } for SdrDecoders.reasons.*, or null when it can. The
 * registry's rule, restated (the UI never imports the registry): no
 * duplicate, at most `channels.max`, the span from the lowest to the highest
 * frequency plus `bwHz` within `channels.spanHz`.
 */
export function joinReason(item, run, freqHz) {
  const channels = item?.needs?.channels;
  const list = (run?.channels ?? []).map(c => c.freqHz);
  if (!channels || !Number.isFinite(freqHz)) return { key: 'noVfo', values: {} };
  if (list.includes(freqHz)) return { key: 'channelThere', values: {} };
  if (list.length >= channels.max) return { key: 'channelsFull', values: { max: channels.max } };
  const all = [...list, freqHz];
  if (Math.max(...all) - Math.min(...all) + (item.needs.bwHz ?? 0) > channels.spanHz) return { key: 'channelSpan', values: { spanHz: channels.spanHz } };
  return null;
}
