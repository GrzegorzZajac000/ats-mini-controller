// App code (not a port).
// Touch input for the tablet and phone specs, through the DevTools protocol:
// Input.dispatchTouchEvent makes Chromium emit touch AND pointer events with
// pointerType 'touch' (page.touchscreen only taps). All coordinates are CSS px
// in the viewport.

const sessions = new WeakMap();

async function cdp(page) {
  let session = sessions.get(page);
  if (!session) {
    session = page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  return session;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function send(page, type, points) {
  const session = await cdp(page);
  await session.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map(({ x, y, id }) => ({ x, y, id, radiusX: 1, radiusY: 1, force: 1 })),
  });
}

/** Centre and size of a locator's box, in CSS px. */
export async function boxOf(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('boxOf: the element has no box (not rendered or not visible)');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width, height: box.height, left: box.x, top: box.y };
}

export async function tap(page, x, y, { holdMs = 60 } = {}) {
  await send(page, 'touchStart', [{ x, y, id: 1 }]);
  await sleep(holdMs);
  await send(page, 'touchEnd', []);
}

export async function longPress(page, x, y, { holdMs = 650 } = {}) {
  await tap(page, x, y, { holdMs });
}

export async function drag(page, from, to, { steps = 8, durationMs = 200 } = {}) {
  await send(page, 'touchStart', [{ x: from.x, y: from.y, id: 1 }]);
  for (let i = 1; i <= steps; i++) {
    await sleep(durationMs / steps);
    const f = i / steps;
    await send(page, 'touchMove', [{ x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f, id: 1 }]);
  }
  await send(page, 'touchEnd', []);
}

/** Two fingers on a horizontal line through `center`, `fromGapPx` apart, moved to `toGapPx` apart. */
export async function pinch(page, center, fromGapPx, toGapPx, { steps = 8 } = {}) {
  const at = gap => [
    { x: center.x - gap / 2, y: center.y, id: 1 },
    { x: center.x + gap / 2, y: center.y, id: 2 },
  ];
  await send(page, 'touchStart', at(fromGapPx));
  for (let i = 1; i <= steps; i++) {
    await sleep(16);
    await send(page, 'touchMove', at(fromGapPx + (toGapPx - fromGapPx) * (i / steps)));
  }
  await send(page, 'touchEnd', []);
}

/** Two fingers side by side, both moved `dy` px vertically (a two-finger scroll). */
export async function twoFingerDrag(page, center, dy, { gapPx = 80, steps = 8 } = {}) {
  const at = offset => [
    { x: center.x - gapPx / 2, y: center.y + offset, id: 1 },
    { x: center.x + gapPx / 2, y: center.y + offset, id: 2 },
  ];
  await send(page, 'touchStart', at(0));
  for (let i = 1; i <= steps; i++) {
    await sleep(16);
    await send(page, 'touchMove', at(dy * (i / steps)));
  }
  await send(page, 'touchEnd', []);
}
