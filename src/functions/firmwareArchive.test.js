// App code (not a port).
import { describe, expect, it } from 'vitest';
import { parseFirmwareArchive } from './firmwareArchive.js';

// A minimal stored (method 0) ZIP: enough for the central-directory reader.
function buildZip(entries) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = entry.name.endsWith('/') ? new Uint8Array(0) : (entry.data ?? new Uint8Array(0));
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, body.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, body.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    locals.push(lh, body);
    centrals.push(cd);
    offset += lh.length + body.length;
  }
  const cdBytes = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdBytes, true);
  ev.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, eocd];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const bin = (byte, len) => new Uint8Array(len).fill(byte);
const ROOT = 'ats-mini-v2.38-ospi/';
const release = (root = ROOT) => [
  { name: root },
  { name: `${root}ats-mini.ino.merged.bin`, data: bin(0xff, 64) },
  { name: `${root}ats-mini.ino.partitions.bin`, data: bin(0xaa, 32) },
  { name: `${root}ats-mini.ino.bootloader.bin`, data: bin(0xbb, 48) },
  { name: `${root}ats-mini.ino.bin`, data: bin(0xcc, 40) },
];

async function codeOf(entries) {
  try {
    await parseFirmwareArchive(buildZip(entries));
    return null;
  } catch (err) {
    return err.code;
  }
}

describe('parseFirmwareArchive: macOS re-zipped release', () => {
  it('ignores the __MACOSX AppleDouble folder Finder\'s "Compress" adds', async () => {
    // Safari unpacks a downloaded .zip by default; Finder's "Compress" then
    // puts the same folder back plus __MACOSX/ resource-fork shadows.
    const parsed = await parseFirmwareArchive(buildZip([
      ...release(),
      { name: '__MACOSX/' },
      { name: `__MACOSX/${ROOT}` },
      { name: `__MACOSX/${ROOT}._ats-mini.ino.bin`, data: bin(0x00, 82) },
      { name: `__MACOSX/._${ROOT.slice(0, -1)}`, data: bin(0x00, 82) },
    ]));
    expect(parsed.variant).toBe('ospi');
    expect(parsed.version).toBe('2.38');
    expect(parsed.files.app).toEqual(bin(0xcc, 40));
  });

  it('ignores Finder .DS_Store files at the top level and inside the root', async () => {
    const parsed = await parseFirmwareArchive(buildZip([
      ...release(),
      { name: '.DS_Store', data: bin(0x01, 16) },
      { name: `${ROOT}.DS_Store`, data: bin(0x01, 16) },
    ]));
    expect(parsed.variant).toBe('ospi');
  });

  it('ignores AppleDouble files left beside the originals instead of under __MACOSX', async () => {
    const parsed = await parseFirmwareArchive(buildZip([
      { name: `._${ROOT.slice(0, -1)}`, data: bin(0x00, 82) },
      ...release(),
      { name: `${ROOT}._ats-mini.ino.bin`, data: bin(0x00, 82) },
    ]));
    expect(parsed.variant).toBe('ospi');
    expect(parsed.files.app).toEqual(bin(0xcc, 40));
  });

  it('still refuses two real roots and a stray non-metadata file', async () => {
    expect(await codeOf([...release(), ...release('ats-mini-v2.38-qspi/')])).toBe('MULTIPLE_ROOTS');
    expect(await codeOf([...release(), { name: 'README.txt', data: bin(0x20, 4) }])).toBe('MULTIPLE_ROOTS');
  });

  it('an archive of macOS metadata only has no root directory', async () => {
    expect(await codeOf([{ name: '.DS_Store', data: bin(0x01, 4) }])).toBe('NO_ROOT_DIR');
  });
});
