// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { openOutputTab, pair, typeFrequency } from '../../support/sdr.mjs';

// The worker transport end to end: in the e2e build (NEXT_PUBLIC_SDR_DECODER_PROBE=1) the
// `probeWorker` runs in a module Worker that Turbopack built from
// src/sdr/decoders/probe/loadWorker.js. Its first start (the page's first decoder start) asks for the
// notice; once acknowledged the run card says it runs in a Worker
// (`data-runs-in="worker"`) and rows of key-downs appear.
//
// The signal: the fake stick's `scanner` scenario keys a plain carrier at
// 145.350 MHz 1 s on / 5 s off from 3 s in (and holds 144.800 MHz on),
// both inside the capture pairing leaves (centre 144.9 MHz at 2.4 MS/s).
// probeWorker takes the `iq` tap at the active VFO's frequency, at DC, at
// 48 kS/s: every key-down is one row.
//
// The Decoders tab, the "Add decoder" menu, the notice and the run card are
// read by role and name (the add menu is a
// disclosure of buttons, MenuButton, not an ARIA menu), and the card by its
// `data-decoder-id` / `data-runs-in` attributes.

test.use({ rtlsdrScenario: 'scanner' });

test('probeWorker runs in a Worker: notice once, runs-in worker, rows appear, no console error', async ({ page, rtlsdr }) => {
  const workers = [];
  page.on('worker', worker => workers.push(worker.url()));
  await page.goto('/en');
  await pair(page, { rtlsdr });
  await typeFrequency(page, '145.35M');

  await openOutputTab(page, 'Decoders');
  const output = page.getByTestId('sdr-output-bar');
  await output.getByRole('button', { name: /^Add decoder/ }).click();
  await page.getByRole('button', { name: /^Test decoder in a worker/ }).click();

  const notice = page.getByRole('dialog');
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'I understand' }).click();
  await expect(notice).toBeHidden();

  const card = output.locator('[data-decoder-id="probeWorker"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-runs-in', 'worker');
  // One Worker was created, from Turbopack's worker entry (never a raw source file).
  // Playwright's `worker` event can land after the card already says
  // "worker" (seen once in three repeats), so poll.
  await expect.poll(() => workers.filter(url => /turbopack-worker-/.test(url)).length).toBe(1);
  expect(workers.filter(url => /\/media\/worker\./.test(url))).toHaveLength(0);

  // The keyed carrier: at least one key-down within one 6 s keying period plus margin.
  await expect(card.getByText(/key down/).first()).toBeVisible({ timeout: 15_000 });
  await expect(card).not.toHaveAttribute('data-status', 'error');
});
