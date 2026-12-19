'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { dockBounds, snapPlacement, foldedBounds, titlebarSpace, DEFAULT_PLACEMENT,
  STRIP_WIDTH, STRIP_MAX_WIDTH, STRIP_HEIGHT, FOLDED_WIDTH, TITLEBAR_LEFT, TITLEBAR_RIGHT, TITLEBAR_INSET } = require('../desktop/docking');

const work = { x: 0, y: 0, width: 1600, height: 1000 };
const host = { x: 100, y: 100, width: 1000, height: 600 };
const size = { width: STRIP_WIDTH, height: STRIP_HEIGHT };

test('bottom docking uses space outside the host and follows movement', () => {
  const placement = { edge: 'bottom', offset: 16 };
  const first = dockBounds(host, size, work, placement);
  const moved = dockBounds({ ...host, x: 150, y: 180 }, size, work, placement);
  assert.equal(first.y, 702);
  assert.equal(moved.x - first.x, 50);
  assert.equal(moved.y - first.y, 80);
});
test('maximized hosts keep the entire strip in the work area and vertically centered', () => {
  const result = dockBounds({ x: -8, y: -8, width: 1616, height: 1016 }, size, work);
  assert.ok(result.x >= 0 && result.y >= 0);
  assert.ok(result.x + result.width <= work.width);
  assert.ok(result.y + result.height <= work.height);
  assert.equal(result.y, TITLEBAR_INSET);
  assert.equal(result.y + (result.height - 1) / 2, 24.5);
});
test('magnetic docking recognizes inside and outside edges and releases when far away', () => {
  assert.equal(snapPlacement({ x: 300, y: 702, width: 760, height: 40 }, host).side, 'outside');
  assert.equal(snapPlacement({ x: 300, y: 658, width: 760, height: 40 }, host).side, 'inside');
  assert.equal(snapPlacement({ x: 300, y: 350, width: 600, height: 40 }, host), null);
});
test('negative monitor origins and narrow screens remain visible', () => {
  const display = { x: -800, y: 0, width: 800, height: 600 };
  const result = dockBounds({ x: -800, y: 0, width: 800, height: 600 }, { width: 1000, height: 284 }, display, { edge: 'bottom', offset: 16 });
  assert.equal(result.width, 800);
  assert.equal(result.x, -800);
  assert.ok(result.y >= 0 && result.y + result.height <= 600);
});

test('default docking centers within the titlebar free of menus and window controls', () => {
  const wide = { x: 100, y: 100, width: 1400, height: 800 };
  const first = dockBounds(wide, size, work);
  assert.equal(TITLEBAR_RIGHT, 224);
  assert.equal(TITLEBAR_INSET, 9);
  assert.deepEqual(first, { x: 688, y: 109, width: STRIP_WIDTH, height: STRIP_HEIGHT });
  assert.equal((first.y - wide.y) + (first.height - 1) / 2, 24.5);
  const resized = dockBounds({ ...wide, width: 1500 }, size, work);
  assert.equal(resized.x - first.x, 50);
  assert.equal(resized.y, first.y);
  assert.ok(first.x >= wide.x + TITLEBAR_LEFT);
  assert.ok(first.x + first.width <= wide.x + wide.width - TITLEBAR_RIGHT);
});

test('narrow titlebars shrink the strip while keeping right-side titlebar controls clear', () => {
  const retainsBoth = dockBounds({ ...host, width: 740 }, size, work);
  assert.deepEqual(retainsBoth, { x: 440, y: 109, width: 176, height: STRIP_HEIGHT });

  const relaxed = dockBounds({ ...host, width: 650 }, size, work);
  assert.deepEqual(relaxed, { x: 366, y: 109, width: 160, height: STRIP_HEIGHT });
  assert.equal(relaxed.x + relaxed.width, host.x + 650 - TITLEBAR_RIGHT);

  for (const width of [550, 450, 350, 280]) {
    const small = { ...host, width };
    const strip = dockBounds(small, size, work);
    const folded = foldedBounds(strip, work, titlebarSpace(small).right);
    assert.ok(strip.width >= FOLDED_WIDTH);
    assert.ok(strip.x >= small.x + 12);
    assert.ok(strip.x + strip.width <= small.x + width - TITLEBAR_RIGHT);
    assert.equal(folded.width, FOLDED_WIDTH);
    assert.ok(folded.x + folded.width <= small.x + width - TITLEBAR_RIGHT);
  }

  const tiny = { ...host, width: 250 };
  const tinyStrip = dockBounds(tiny, size, work);
  assert.equal(tinyStrip.width, FOLDED_WIDTH);
  assert.equal(tinyStrip.x, tiny.x + 12);
  assert.ok(tiny.x + tiny.width - (tinyStrip.x + tinyStrip.width) >= 205);
});

test('the titlebar strip grows within its width cap as the host expands', () => {
  const display = { x: 0, y: 0, width: 3000, height: 1600 };
  const adaptiveSize = { ...size, maxWidth: STRIP_MAX_WIDTH };
  const widthAt = width => dockBounds({ x: 0, y: 0, width, height: 1000 }, adaptiveSize, display).width;
  assert.equal(widthAt(650), 160);
  assert.equal(widthAt(740), 176);
  assert.equal(widthAt(1000), STRIP_WIDTH);
  assert.equal(widthAt(1200), 413);
  assert.equal(widthAt(1400), 543);
  assert.equal(widthAt(2400), STRIP_MAX_WIDTH);
});

test('dragging into the titlebar center enables centering on later resizes', () => {
  const wide = { x: 100, y: 100, width: 1400, height: 800 };
  const anchor = dockBounds(wide, size, work);
  const placement = snapPlacement(anchor, wide);
  assert.equal(placement.side, 'inside');
  assert.equal(placement.align, 'center');
  assert.deepEqual(dockBounds(wide, size, work, placement), anchor);
  const outside = snapPlacement({ ...anchor, y: wide.y - size.height - 2 }, wide);
  assert.equal(outside.side, 'outside');
});

test('top docking preserves the strip position on negative monitors', () => {
  const display = { x: -1600, y: -1000, width: 1600, height: 1000 };
  const window = { ...display, height: 900 };
  const strip = dockBounds(window, size, display);
  assert.equal(strip.y, -991);
  assert.equal(snapPlacement(strip, window).align, 'center');
  assert.deepEqual(DEFAULT_PLACEMENT, { edge: 'top', side: 'inside', align: 'center', offset: 0 });
});

test('folded titlebar handle moves to the right clear of Antigravity controls at all DPI scales', () => {
  const display = { x: 0, y: 0, width: 3000, height: 1600 };
  const wide = { x: 100, y: 100, width: 2400, height: 1000 };
  const strip = dockBounds(wide, size, display);
  const folded = foldedBounds(strip, display, titlebarSpace(wide).right);
  assert.equal(folded.width, FOLDED_WIDTH);
  assert.equal(folded.x + folded.width, wide.x + wide.width - TITLEBAR_RIGHT);
  assert.ok(folded.x > strip.x + strip.width);
  assert.equal(folded.y, strip.y);
  assert.equal(folded.height, size.height);
  assert.equal(strip.width, STRIP_WIDTH);

  // Live Antigravity window (1513x1135 GetWindowRect with 7px DWM invisible right border) and
  // maximized window (-8,-8 with 8px border) stay cleanly left of ⋮ (204/205 DIP from WR.Right) across 100%-200% DPI.
  const adaptiveSize = { ...size, maxWidth: STRIP_MAX_WIDTH };
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const rawHost = { x: Math.round(528 * scale), y: Math.round(173 * scale),
      width: Math.round(1513 * scale), height: Math.round(1135 * scale) };
    const rawWork = { x: 0, y: 0, width: Math.round(2512 * scale), height: Math.round(1440 * scale) };
    const dipHost = Object.fromEntries(Object.entries(rawHost).map(([k, v]) => [k, v / scale]));
    const dipWork = Object.fromEntries(Object.entries(rawWork).map(([k, v]) => [k, v / scale]));
    const dipStrip = dockBounds(dipHost, adaptiveSize, dipWork);
    const dipFolded = foldedBounds(dipStrip, dipWork, titlebarSpace(dipHost).right);
    const pxRightEdge = Math.round((dipFolded.x + dipFolded.width) * scale);
    const pxStripRight = Math.round((dipStrip.x + dipStrip.width) * scale);
    assert.ok(rawHost.x + rawHost.width - pxRightEdge >= Math.round(204 * scale) + Math.round(16 * scale));
    assert.ok(rawHost.x + rawHost.width - pxStripRight >= Math.round(TITLEBAR_RIGHT * scale) - 1);
  }
  const maximizedWork = { x: 0, y: 0, width: 1920, height: 1040 };
  const maximizedHost = { x: -8, y: -8, width: 1936, height: 1056 };
  const maxStrip = dockBounds(maximizedHost, adaptiveSize, maximizedWork);
  const maxFolded = foldedBounds(maxStrip, maximizedWork, titlebarSpace(maximizedHost).right);
  assert.equal(maxFolded.x + maxFolded.width, 1920 + 8 - TITLEBAR_RIGHT);
  assert.ok(1920 - (maxFolded.x + maxFolded.width) >= 198 + 16);
  assert.equal(maxStrip.y, TITLEBAR_INSET);
  assert.equal(maxFolded.y, TITLEBAR_INSET);
});

test('floating fold preserves the original right edge and full strip bounds', () => {
  const strip = { x: 250, y: 350, width: 760, height: 40 };
  assert.deepEqual(foldedBounds(strip, work), { x: 1010 - FOLDED_WIDTH, y: 350, width: FOLDED_WIDTH, height: 40 });
});

test('folded handles remain accessible on negative monitors and partially offscreen hosts', () => {
  const display = { x: -1600, y: -1000, width: 1600, height: 1000 };
  const strip = { x: -1260, y: -996, width: 1036, height: 40 };
  assert.deepEqual(foldedBounds(strip, display), { x: -TITLEBAR_RIGHT - FOLDED_WIDTH, y: -996, width: FOLDED_WIDTH, height: 40 });
  const clamped = foldedBounds({ ...strip, y: -1100 }, display, 600);
  assert.equal(clamped.x + clamped.width, 0);
  assert.equal(clamped.y, -1000);
});
