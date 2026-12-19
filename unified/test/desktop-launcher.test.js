'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const pkg = require('../package.json');
const {
  UNIFIED_ROOT,
  ICON_PATH,
  MANIFEST_PATH,
  EXECUTABLE_PATH,
  ICON_SIZES,
  generateIcon,
  buildNative,
} = require('../desktop/build-native');
const {
  DEFAULT_DESCRIPTION,
  getShortcutPaths,
  installShortcuts,
  uninstallShortcuts,
  readShortcut,
} = require('../desktop/install-shortcut');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseIcoEntries(buf) {
  assert.ok(buf.length >= 6, 'ICO buffer too short for header');
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  assert.equal(reserved, 0, 'ICO reserved field must be 0');
  assert.equal(type, 1, 'ICO type field must be 1');

  const entries = [];
  for (let i = 0; i < count; i++) {
    const base = 6 + i * 16;
    const rawW = buf.readUInt8(base);
    const rawH = buf.readUInt8(base + 1);
    const width = rawW === 0 ? 256 : rawW;
    const height = rawH === 0 ? 256 : rawH;
    const planes = buf.readUInt16LE(base + 4);
    const bitCount = buf.readUInt16LE(base + 6);
    const bytesInRes = buf.readUInt32LE(base + 8);
    const imageOffset = buf.readUInt32LE(base + 12);

    assert.ok(imageOffset + bytesInRes <= buf.length, `ICO entry ${i} out of bounds`);
    const payload = buf.subarray(imageOffset, imageOffset + bytesInRes);
    entries.push({ rawW, rawH, width, height, planes, bitCount, bytesInRes, imageOffset, payload });
  }
  return entries;
}

test('package.json defines required desktop build and shortcut scripts without altering start/test', () => {
  assert.equal(pkg.scripts.start, 'node server/launch.js');
  assert.equal(pkg.scripts.test, 'node --test test/*.test.js');
  assert.equal(pkg.scripts.build, 'node desktop/build-native.js');
  assert.equal(pkg.scripts['install:shortcut'], 'node desktop/install-shortcut.js');
  assert.equal(pkg.scripts['uninstall:shortcut'], 'node desktop/install-shortcut.js --uninstall');
});

test('launcher.manifest declares PerMonitorV2 DPI awareness', () => {
  const manifest = fs.readFileSync(MANIFEST_PATH, 'utf8');
  assert.match(manifest, /PerMonitorV2/);
  assert.match(manifest, /true\/pm/);
});

test('unified/assets/icon.ico is a valid multi-size PNG-encoded ICO (16, 32, 48, 256)', () => {
  generateIcon({ outputPath: ICON_PATH, force: false });
  assert.ok(fs.existsSync(ICON_PATH), 'icon.ico should exist');

  const buf = fs.readFileSync(ICON_PATH);
  const entries = parseIcoEntries(buf);
  assert.equal(entries.length, ICON_SIZES.length);
  assert.deepEqual(entries.map(e => e.width), [...ICON_SIZES]);
  assert.deepEqual(entries.map(e => e.height), [...ICON_SIZES]);

  // 256x256 entry must use 0 in bWidth/bHeight per ICO specification.
  const entry256 = entries.find(e => e.width === 256);
  assert.equal(entry256.rawW, 0);
  assert.equal(entry256.rawH, 0);

  for (const entry of entries) {
    assert.equal(entry.bitCount, 32);
    assert.ok(entry.payload.length > 33, `PNG payload for ${entry.width}px too small`);
    assert.ok(
      entry.payload.subarray(0, 8).equals(PNG_SIGNATURE),
      `ICO entry ${entry.width}px must be PNG-encoded`,
    );
    const chunkType = entry.payload.subarray(12, 16).toString('ascii');
    assert.equal(chunkType, 'IHDR');
    const pngW = entry.payload.readUInt32BE(16);
    const pngH = entry.payload.readUInt32BE(20);
    const bitDepth = entry.payload.readUInt8(24);
    const colorType = entry.payload.readUInt8(25);
    assert.equal(pngW, entry.width);
    assert.equal(pngH, entry.height);
    assert.equal(bitDepth, 8);
    assert.equal(colorType, 6, 'PNG entry must be RGBA (color type 6)');
  }
});

test('Token Rate.exe compiles cleanly via .NET 4.8 csc.exe and exists as a valid PE binary', { skip: process.platform !== 'win32' }, () => {
  const tmp = makeTempDir('token-rate-build-');
  try {
    const tmpExe = path.join(tmp, 'Token Rate.exe');
    const tmpIcon = path.join(tmp, 'icon.ico');
    const built = buildNative({ outputExe: tmpExe, iconPath: tmpIcon, forceIcon: true });
    assert.equal(built.executable, tmpExe);
    assert.ok(fs.existsSync(tmpExe), 'Compiled Token Rate.exe should exist');
    assert.ok(fs.existsSync(tmpIcon), 'Generated icon.ico should exist');

    const peHeader = fs.readFileSync(tmpExe).subarray(0, 2).toString('ascii');
    assert.equal(peHeader, 'MZ', 'Compiled executable must have valid PE MZ header');
    assert.ok(fs.statSync(tmpExe).size > 8192, 'Compiled executable should have non-trivial size');

    // Ensure the primary workspace artifact is also present and valid.
    if (!fs.existsSync(EXECUTABLE_PATH)) {
      buildNative();
    }
    assert.ok(fs.existsSync(EXECUTABLE_PATH), 'Workspace Token Rate.exe must exist');
    assert.equal(fs.readFileSync(EXECUTABLE_PATH).subarray(0, 2).toString('ascii'), 'MZ');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('getShortcutPaths resolves real Windows Desktop and Start Menu folders cleanly (read-only)', { skip: process.platform !== 'win32' }, () => {
  const paths = getShortcutPaths();
  assert.ok(path.isAbsolute(paths.desktopDir), 'desktopDir must be absolute');
  assert.ok(path.isAbsolute(paths.startMenuDir), 'startMenuDir must be absolute');
  assert.ok(fs.existsSync(paths.desktopDir), 'resolved Desktop directory must exist');
  assert.ok(fs.existsSync(paths.startMenuDir), 'resolved Start Menu Programs directory must exist');
  assert.equal(path.basename(paths.desktop), 'Token Rate.lnk');
  assert.equal(path.basename(paths.startMenu), 'Token Rate.lnk');
});

test('installShortcuts and uninstallShortcuts create and remove valid .lnk files in isolated temp dirs', { skip: process.platform !== 'win32' }, () => {
  const tmp = makeTempDir('token-rate-shortcuts-');
  const tmpDesktop = path.join(tmp, 'Desktop');
  const tmpStartMenu = path.join(tmp, 'StartMenu');

  try {
    if (!fs.existsSync(EXECUTABLE_PATH)) {
      buildNative();
    }

    const expectedPaths = getShortcutPaths({
      desktopDir: tmpDesktop,
      startMenuDir: tmpStartMenu,
    });
    assert.equal(expectedPaths.desktop, path.join(tmpDesktop, 'Token Rate.lnk'));
    assert.equal(expectedPaths.startMenu, path.join(tmpStartMenu, 'Token Rate.lnk'));

    const installed = installShortcuts({
      desktopDir: tmpDesktop,
      startMenuDir: tmpStartMenu,
    });
    assert.equal(installed.desktop, expectedPaths.desktop);
    assert.equal(installed.startMenu, expectedPaths.startMenu);
    assert.ok(fs.existsSync(installed.desktop), 'Desktop .lnk must be created');
    assert.ok(fs.existsSync(installed.startMenu), 'Start Menu .lnk must be created');

    for (const lnkFile of [installed.desktop, installed.startMenu]) {
      const parsed = readShortcut(lnkFile);
      assert.ok(parsed, `Shortcut ${lnkFile} should be readable`);
      assert.equal(parsed.targetPath.toLowerCase(), EXECUTABLE_PATH.toLowerCase());
      assert.equal(parsed.workingDirectory.toLowerCase(), UNIFIED_ROOT.toLowerCase());
      assert.equal(parsed.iconLocation.toLowerCase(), `${ICON_PATH},0`.toLowerCase());
      assert.equal(parsed.description, DEFAULT_DESCRIPTION);
    }

    const removedFirst = uninstallShortcuts({
      desktopDir: tmpDesktop,
      startMenuDir: tmpStartMenu,
    });
    assert.equal(removedFirst.removed.length, 2);
    assert.equal(fs.existsSync(installed.desktop), false, 'Desktop .lnk should be removed');
    assert.equal(fs.existsSync(installed.startMenu), false, 'Start Menu .lnk should be removed');

    const removedSecond = uninstallShortcuts({
      desktopDir: tmpDesktop,
      startMenuDir: tmpStartMenu,
    });
    assert.equal(removedSecond.removed.length, 0, 'Second uninstall should be idempotent');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
