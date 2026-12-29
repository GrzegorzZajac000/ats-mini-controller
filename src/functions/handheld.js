// Whether this is a phone or a tablet, by what the DEVICE says, never by the
// size of the window: a narrow window on a computer is still a computer.
// An iPad says it is a Mac; a Mac has no touch screen.
export function isHandheld(nav = typeof navigator === 'undefined' ? null : navigator) {
  if (!nav) return false;
  if (nav.userAgentData?.mobile === true) return true;
  const ua = nav.userAgent ?? '';
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return true;
  return /Macintosh/.test(ua) && nav.maxTouchPoints > 1;
}
