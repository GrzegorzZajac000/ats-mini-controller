// App code (not a port).
// EAS headers, 47 CFR § 11.31(c): ZCZC-ORG-EEE-PSSCCC+TTTT-JJJHHMM-LLLLLLLL-.
import { EVENTS, ORIGINATORS, STATES } from './tables.js';

const HEADER_RE = /^ZCZC-([A-Z]{3})-([A-Z0-9]{3})-(\d{6}(?:-\d{6})*)\+(\d{4})-(\d{3})(\d{2})(\d{2})-([A-Z0-9/ ]{1,8})-/;

/** Three copies of a burst, character by character (§ 11.31(c) sends each header three times). */
export function voteBursts(bursts) {
  if (bursts.length === 0) return '';
  const longest = Math.max(...bursts.map(b => b.length));
  let out = '';
  for (let i = 0; i < longest; i++) {
    const counts = new Map();
    for (const b of bursts) if (i < b.length) counts.set(b[i], (counts.get(b[i]) ?? 0) + 1);
    let best = '';
    let bestCount = 0;
    for (const [ch, count] of counts) if (count > bestCount) { best = ch; bestCount = count; }
    out += best;
  }
  return out;
}

const areaOf = code => {
  const state = STATES[code.slice(1, 3)] ?? code.slice(1, 3);
  return `${state} ${code.slice(3)}${code[0] === '0' ? '' : `/${code[0]}`}`;
};

/** `{ originator, event, eventName, locations, validMinutes, day, hour, minute, sender, header }`, or null. */
export function parseHeader(text) {
  const m = HEADER_RE.exec(text);
  if (!m) return null;
  const [header, originator, event, list, valid, day, hour, minute, sender] = m;
  const dayNo = Number(day);
  if (dayNo < 1 || dayNo > 366 || Number(hour) > 23 || Number(minute) > 59) return null;
  const locations = list.split('-');
  if (locations.length > 31) return null;
  return {
    originator,
    originatorName: ORIGINATORS[originator] ?? originator,
    event,
    eventName: EVENTS[event] ?? event,
    locations,
    areas: locations.map(areaOf),
    validMinutes: Number(valid.slice(0, 2)) * 60 + Number(valid.slice(2)),
    day: dayNo,
    hour: Number(hour),
    minute: Number(minute),
    sender: sender.trim(),
    header,
  };
}
