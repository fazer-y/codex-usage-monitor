'use strict';

const STRIP_WIDTH = 340;
const STRIP_MAX_WIDTH = 740;
const STRIP_HEIGHT = 32;
const FOLDED_WIDTH = 28;
const SNAP_DISTANCE = 28;
const TITLEBAR_LEFT = 340;
// Clears Antigravity Desktop's right-side titlebar controls (measured at 100% DPI from GetWindowRect,
// which includes a 7-8 DIP DWM invisible border on normal/maximized windows):
// — □ × (24..96), [|] side pane pill (112..140), [≡] artifact pane pill (144..172),
// ⋮ more menu 28px hover pill (176..204; 169..197 from visible edge), plus ~19-20 DIP breathing room.
const TITLEBAR_RIGHT = 224;
// Centers the 32 DIP strip (30 DIP visible pill inside 1px margin) on Antigravity's measured 24.5 DIP
// titlebar midline (A logo, sidebar, Work / ..., ⋮, [≡], [|] at 24.5 DIP; content card divider at 46 DIP):
// y = 9 places the visible pill at 10..39 DIP (midline 24.5 DIP, 6 DIP clear above the y = 46 card border).
const TITLEBAR_INSET = 9;
const MIN_NARROW_LEFT = 12;
const MIN_STRIP_WIDTH = 160;
const DEFAULT_PLACEMENT = Object.freeze({ edge: 'top', side: 'inside', align: 'center', offset: 0 });

function clamp(value, min, max) { return Math.max(min, Math.min(Math.max(min, max), value)); }

function titlebarSpace(host) {
  const relaxedLeft = host.x + MIN_NARROW_LEFT;
  // Always keep right-side titlebar controls (⋮, [≡], [|], — □ ×) clear; on narrow windows,
  // relax the left inset smoothly while preserving at least MIN_STRIP_WIDTH (or FOLDED_WIDTH).
  const right = Math.max(relaxedLeft + FOLDED_WIDTH, host.x + host.width - TITLEBAR_RIGHT);
  const minWidth = Math.min(MIN_STRIP_WIDTH, right - relaxedLeft);
  const left = Math.max(relaxedLeft, Math.min(host.x + TITLEBAR_LEFT, right - minWidth));
  return { left, right };
}

function dockBounds(host, size, workArea, placement = DEFAULT_PLACEMENT) {
  let width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const edge = placement.edge;
  let x = host.x + host.width - width - placement.offset;
  const outside = placement.side !== 'inside';
  let y = outside && host.y + host.height + height + 2 <= workArea.y + workArea.height
    ? host.y + host.height + 2 : host.y + host.height - height - 2;
  if (edge === 'top') {
    if (outside && host.y - height - 2 >= workArea.y) y = host.y - height - 2;
    else {
      const space = titlebarSpace(host);
      const left = Math.max(workArea.x, Math.min(space.left, workArea.x + workArea.width - 1));
      const right = Math.min(workArea.x + workArea.width, Math.max(left + 1, space.right));
      const available = right - left;
      // Keep the middle of the title bar usable as the strip grows.
      width = Math.min(available, clamp(Math.round(available * 0.65), width, size.maxWidth ?? width));
      x = placement.align === 'center' ? left + (right - left - width) / 2
        : clamp(host.x + host.width - width - placement.offset, left, right - width);
      y = Math.max(host.y, workArea.y) + TITLEBAR_INSET;
    }
  }
  if (edge === 'left' || edge === 'right') {
    x = edge === 'left'
      ? (outside && host.x - width - 2 >= workArea.x ? host.x - width - 2 : host.x + 2)
      : (outside && host.x + host.width + width + 2 <= workArea.x + workArea.width ? host.x + host.width + 2 : host.x + host.width - width - 2);
    y = host.y + placement.offset;
  }
  return { x: Math.round(clamp(x, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(y, workArea.y, workArea.y + workArea.height - height)), width, height };
}

function snapPlacement(bounds, host) {
  const overlapX = bounds.x < host.x + host.width && bounds.x + bounds.width > host.x;
  const overlapY = bounds.y < host.y + host.height && bounds.y + bounds.height > host.y;
  const edges = [
    { edge: 'bottom', side: 'inside', distance: Math.abs(bounds.y + bounds.height - (host.y + host.height - 2)), overlap: overlapX,
      offset: host.x + host.width - bounds.x - bounds.width },
    { edge: 'top', side: 'inside', distance: Math.abs(bounds.y - (host.y + TITLEBAR_INSET)), overlap: overlapX,
      offset: host.x + host.width - bounds.x - bounds.width },
    { edge: 'left', side: 'inside', distance: Math.abs(bounds.x - (host.x + 2)), overlap: overlapY, offset: bounds.y - host.y },
    { edge: 'right', side: 'inside', distance: Math.abs(bounds.x + bounds.width - (host.x + host.width - 2)), overlap: overlapY, offset: bounds.y - host.y },
    { edge: 'bottom', side: 'outside', distance: Math.abs(bounds.y - (host.y + host.height + 2)), overlap: overlapX,
      offset: host.x + host.width - bounds.x - bounds.width },
    { edge: 'top', side: 'outside', distance: Math.abs(bounds.y + bounds.height - (host.y - 2)), overlap: overlapX,
      offset: host.x + host.width - bounds.x - bounds.width },
    { edge: 'left', side: 'outside', distance: Math.abs(bounds.x + bounds.width - (host.x - 2)), overlap: overlapY, offset: bounds.y - host.y },
    { edge: 'right', side: 'outside', distance: Math.abs(bounds.x - (host.x + host.width + 2)), overlap: overlapY, offset: bounds.y - host.y },
  ].filter(candidate => candidate.overlap && candidate.distance <= SNAP_DISTANCE)
    .sort((a, b) => a.distance - b.distance);
  if (!edges[0]) return null;
  const match = { edge: edges[0].edge, side: edges[0].side, offset: Math.max(0, Math.round(edges[0].offset)) };
  if (match.edge === 'top' && match.side === 'inside') {
    const space = titlebarSpace(host);
    if (Math.abs(bounds.x + bounds.width / 2 - (space.left + space.right) / 2) <= SNAP_DISTANCE) match.align = 'center';
  }
  return match;
}

function foldedBounds(strip, workArea, rightEdge = strip.x + strip.width) {
  const width = Math.min(FOLDED_WIDTH, workArea.width);
  const height = Math.min(strip.height, workArea.height);
  return {
    x: Math.round(clamp(rightEdge - width, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(strip.y, workArea.y, workArea.y + workArea.height - height)),
    width, height,
  };
}

module.exports = { dockBounds, snapPlacement, foldedBounds, titlebarSpace, DEFAULT_PLACEMENT,
  STRIP_WIDTH, STRIP_MAX_WIDTH, STRIP_HEIGHT, FOLDED_WIDTH, TITLEBAR_LEFT, TITLEBAR_RIGHT, TITLEBAR_INSET };
