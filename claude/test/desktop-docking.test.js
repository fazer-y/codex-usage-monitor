'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  dockBounds,
  snapPlacement,
  foldedBounds,
  titlebarSpace,
  toDip,
  toPixels,
  DEFAULT_PLACEMENT,
  STRIP_WIDTH,
  STRIP_MAX_WIDTH,
  STRIP_HEIGHT,
  TITLEBAR_HEIGHT,
  TITLEBAR_LEFT,
  TITLEBAR_RIGHT,
  TITLEBAR_INSET,
  FOLDED_WIDTH,
} = require('../desktop/docking');

const work = { x: 0, y: 0, width: 1600, height: 1000 };
const host = { x: 100, y: 100, width: 1000, height: 600 };
const size = { width: STRIP_WIDTH, height: STRIP_HEIGHT };

test('Claude Desktop titlebar constants match verified 48px geometry', () => {
  assert.equal(TITLEBAR_LEFT, 320);
  assert.equal(TITLEBAR_RIGHT, 320);
  assert.equal(TITLEBAR_INSET, 7);
  assert.equal(TITLEBAR_HEIGHT, 48);
  assert.equal(STRIP_HEIGHT, 34);
  assert.equal(TITLEBAR_INSET * 2 + STRIP_HEIGHT, TITLEBAR_HEIGHT);
  assert.equal(TITLEBAR_INSET + (STRIP_HEIGHT - 1) / 2, 23.5);
});

test('default docking centers within Claude titlebar clear of sidebar and right controls', () => {
  const wide = { x: 100, y: 100, width: 1400, height: 800 };
  const first = dockBounds(wide, size, work);
  // Available span: [100 + 320, 100 + 1400 - 320] = [420, 1180], width = 760, centered 340 => x = 420 + (760 - 340) / 2 = 630
  assert.deepEqual(first, { x: 630, y: 107, width: STRIP_WIDTH, height: STRIP_HEIGHT });
  const resized = dockBounds({ ...wide, width: 1500 }, size, work);
  assert.equal(resized.x - first.x, 50);
  assert.equal(resized.y, first.y);
  assert.ok(first.x >= wide.x + TITLEBAR_LEFT);
  assert.ok(first.x + first.width <= wide.x + wide.width - TITLEBAR_RIGHT);
});

test('bottom and side docking follow host movement and stay within work area', () => {
  const placement = { edge: 'bottom', side: 'outside', offset: 16 };
  const first = dockBounds(host, size, work, placement);
  const moved = dockBounds({ ...host, x: 150, y: 180 }, size, work, placement);
  assert.equal(first.y, 702);
  assert.equal(moved.x - first.x, 50);
  assert.equal(moved.y - first.y, 80);

  const leftInside = dockBounds(host, size, work, { edge: 'left', side: 'inside', offset: 20 });
  assert.equal(leftInside.x, 102);
  assert.equal(leftInside.y, 120);

  const rightOutside = dockBounds(host, size, work, { edge: 'right', side: 'outside', offset: 20 });
  assert.equal(rightOutside.x, 1102);
  assert.equal(rightOutside.y, 120);
});

test('maximized hosts and negative monitor origins remain completely visible', () => {
  const maxResult = dockBounds({ x: -8, y: -8, width: 1616, height: 1016 }, size, work);
  assert.ok(maxResult.x >= 0 && maxResult.y >= 0);
  assert.ok(maxResult.x + maxResult.width <= work.width);
  assert.ok(maxResult.y + maxResult.height <= work.height);
  assert.equal(maxResult.y, TITLEBAR_INSET);

  const negDisplay = { x: -1600, y: -1000, width: 1600, height: 1000 };
  const negWindow = { ...negDisplay, height: 900 };
  const strip = dockBounds(negWindow, size, negDisplay);
  assert.equal(strip.y, -993);
  assert.equal(snapPlacement(strip, negWindow).align, 'center');
  assert.deepEqual(DEFAULT_PLACEMENT, { edge: 'top', side: 'inside', align: 'center', offset: 0 });
});

test('narrow and ultra-narrow windows shrink gracefully without overlapping right controls or WCO buttons', () => {
  // 820px wide: space [420, 600] => 180px available, retains both margins
  const narrow = dockBounds({ ...host, width: 820 }, size, work);
  assert.deepEqual(narrow, { x: 420, y: 107, width: 180, height: STRIP_HEIGHT });

  // 450px wide: left sidebar collapses in Claude Desktop, relax left inset while preserving right 320px margin
  const ultraNarrow = dockBounds({ ...host, width: 450 }, size, work);
  assert.ok(ultraNarrow.width >= FOLDED_WIDTH);
  assert.ok(ultraNarrow.x >= host.x + 12);
  assert.ok(ultraNarrow.x + ultraNarrow.width <= host.x + 450 - TITLEBAR_RIGHT);
  assert.equal(ultraNarrow.y, 107);

  // 320px extreme minimum window: preserves folded width while staying well clear of right [|] (187px) and WCO (139px)
  const minWindow = dockBounds({ ...host, width: 320 }, size, work);
  assert.equal(minWindow.width, FOLDED_WIDTH);
  assert.equal(minWindow.x, host.x + 12);
  assert.ok(host.x + 320 - (minWindow.x + minWindow.width) >= 280);
});

test('the titlebar strip grows smoothly up to STRIP_MAX_WIDTH as the host expands', () => {
  const display = { x: 0, y: 0, width: 3000, height: 1600 };
  const adaptiveSize = { ...size, maxWidth: STRIP_MAX_WIDTH };
  const widthAt = width => dockBounds({ x: 0, y: 0, width, height: 1000 }, adaptiveSize, display).width;
  assert.equal(widthAt(820), 180);
  assert.equal(widthAt(1050), STRIP_WIDTH);
  assert.ok(widthAt(1200) > STRIP_WIDTH && widthAt(1200) < STRIP_MAX_WIDTH);
  assert.ok(widthAt(1405) > widthAt(1200));
  assert.equal(widthAt(2400), STRIP_MAX_WIDTH);
});

test('DPI scaling round-trips titlebar geometry cleanly from 100% to 200%', () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
    const rawHost = {
      x: Math.round(100 * scale),
      y: Math.round(80 * scale),
      width: Math.round(1405 * scale),
      height: Math.round(931 * scale),
    };
    const rawWork = { x: 0, y: 0, width: Math.round(2560 * scale), height: Math.round(1400 * scale) };
    const dipHost = toDip(rawHost, scale);
    const dipWork = toDip(rawWork, scale);
    const dipStrip = dockBounds(dipHost, { width: STRIP_WIDTH, maxWidth: STRIP_MAX_WIDTH, height: STRIP_HEIGHT }, dipWork);
    const pxStrip = toPixels(dipStrip, scale);
    assert.equal(pxStrip.height, Math.round(STRIP_HEIGHT * scale));
    assert.equal(pxStrip.y, Math.round((dipHost.y + TITLEBAR_INSET) * scale));
    assert.ok(pxStrip.x >= rawHost.x + Math.round(TITLEBAR_LEFT * scale) - 1);
    assert.ok(pxStrip.x + pxStrip.width <= rawHost.x + rawHost.width - Math.round(TITLEBAR_RIGHT * scale) + 1);
  }
});

test('magnetic snapping recognizes inside, outside, center-aligned, and released positions', () => {
  const wide = { x: 100, y: 100, width: 1400, height: 800 };
  const anchor = dockBounds(wide, size, work);
  const centered = snapPlacement(anchor, wide);
  assert.equal(centered.edge, 'top');
  assert.equal(centered.side, 'inside');
  assert.equal(centered.align, 'center');
  assert.deepEqual(dockBounds(wide, size, work, centered), anchor);

  assert.equal(snapPlacement({ ...anchor, y: wide.y - size.height - 2 }, wide).side, 'outside');
  assert.equal(snapPlacement({ x: 300, y: 702, width: 400, height: 34 }, host).side, 'outside');
  assert.equal(snapPlacement({ x: 300, y: 664, width: 400, height: 34 }, host).side, 'inside');
  assert.equal(snapPlacement({ x: 300, y: 350, width: 400, height: 34 }, host), null);
});

test('folded handle aligns to right titlebar edge clear of Claude controls and stays accessible on negative monitors', () => {
  const display = { x: 0, y: 0, width: 3000, height: 1600 };
  const wide = { x: 100, y: 100, width: 2400, height: 1000 };
  const strip = dockBounds(wide, size, display);
  const folded = foldedBounds(strip, display, titlebarSpace(wide).right);
  assert.equal(folded.width, FOLDED_WIDTH);
  assert.equal(folded.x + folded.width, wide.x + wide.width - TITLEBAR_RIGHT);
  assert.ok(folded.x > strip.x + strip.width);
  assert.equal(folded.y, strip.y);
  assert.equal(folded.height, STRIP_HEIGHT);

  // Live 1405px Claude Desktop geometry: folded < button sits in open white titlebar space
  // cleanly left of "What's new" (hit box ~293px from right), right [|] toggle (187px), and WCO (139px)
  const liveHost = { x: 609, y: 380, width: 1405, height: 931 };
  const liveStrip = dockBounds(liveHost, { ...size, maxWidth: STRIP_MAX_WIDTH }, display);
  const liveFolded = foldedBounds(liveStrip, display, titlebarSpace(liveHost).right);
  assert.equal(liveFolded.x - liveHost.x, 1057);
  assert.equal(liveFolded.x + liveFolded.width, liveHost.x + liveHost.width - TITLEBAR_RIGHT);
  assert.ok(liveFolded.x + liveFolded.width <= liveHost.x + liveHost.width - 293 - 20);
  assert.ok(liveStrip.x + liveStrip.width <= liveHost.x + liveHost.width - TITLEBAR_RIGHT);
  assert.ok(liveFolded.x > liveStrip.x + liveStrip.width);

  const negDisplay = { x: -1600, y: -1000, width: 1600, height: 1000 };
  const clamped = foldedBounds({ x: -1200, y: -1100, width: 500, height: 34 }, negDisplay, 600);
  assert.equal(clamped.x + clamped.width, 0);
  assert.equal(clamped.y, -1000);
});
