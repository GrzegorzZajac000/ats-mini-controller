import { expect, test } from '../../support/test.mjs';

// A phone gets a notice instead of the installer (firmware-handheld.spec.mjs).
test.beforeEach(({ isMobile }) => { test.skip(isMobile, 'the installer is for computers'); });

// Official firmware 2.43 changed the band table format: on its first start
// after 2.42 or older it resets every band's saved frequency, mode, step,
// bandwidth and SSB calibration (memory slots stay). The installer says so
// for a 2.43+ archive and stays quiet for an older one.

// A stored (uncompressed) ZIP: the installer's reader needs no CRC.
function storedZip(entries) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data = new Uint8Array(0) } of entries) {
    const nameBytes = enc.encode(name);
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    locals.push(lh, data);
    centrals.push(cd);
    offset += lh.length + data.length;
  }
  const cdBytes = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdBytes, true);
  ev.setUint32(16, offset, true);
  return Buffer.concat([...locals, ...centrals, eocd].map(p => Buffer.from(p)));
}

function archive(version) {
  const root = `ats-mini-v${version}-qspi/`;
  const fill = (byte, len) => new Uint8Array(len).fill(byte);
  return {
    name: `ats-mini-v${version}-qspi.zip`,
    mimeType: 'application/zip',
    buffer: storedZip([
      { name: root },
      { name: `${root}ats-mini.ino.merged.bin`, data: fill(0xff, 512) },
      { name: `${root}ats-mini.ino.partitions.bin`, data: fill(0xaa, 3072) },
      { name: `${root}ats-mini.ino.bootloader.bin`, data: fill(0xbb, 19968) },
      { name: `${root}ats-mini.ino.bin`, data: fill(0xcc, 4096) },
    ]),
  };
}

const NOTE = /2\.43 and newer reset every band’s saved frequency/;

test.describe('firmware installer: band settings reset note', () => {
  test('a 2.48 archive carries the note, a 2.42 archive does not', async ({ page }) => {
    await page.goto('/en/firmware');
    const input = page.locator('#fw-file');
    await expect(input).toBeAttached();

    await input.setInputFiles(archive('2.48'));
    await expect(page.getByText('2.48', { exact: true })).toBeVisible();
    await expect(page.getByText(NOTE)).toBeVisible();

    await page.getByRole('button', { name: 'Remove this file' }).click();
    await input.setInputFiles(archive('2.42'));
    await expect(page.getByText('2.42', { exact: true })).toBeVisible();
    await expect(page.getByText(NOTE)).toHaveCount(0);
  });
});
