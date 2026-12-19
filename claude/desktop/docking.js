'use strict';

const STRIP_WIDTH = 340;
const STRIP_MAX_WIDTH = 740;
const STRIP_HEIGHT = 34;
// Measured live Claude Desktop titlebar controls ([Chat | Code], "New session", "What's new",
// right [|] toggle, and Windows WCO — □ ×) are all vertically centered at 23.5 DIP (48 DIP band).
const TITLEBAR_HEIGHT = 48;
const FOLDED_WIDTH = 28;
const SNAP_DISTANCE = 28;
const TITLEBAR_LEFT = 320;
// Clears Claude Desktop's right-side titlebar controls (measured at 100% DPI):
// Windows WCO caption buttons (- □ ×: 1..139), right panel toggle ([|]: 155..187),
// and "What's new" / active-session right tools (~193..293), plus breathing room.
const TITLEBAR_RIGHT = 320;
// Centers the 34 DIP strip (32 DIP visible pill inside 1px margin) on Claude's 23.5 DIP midline:
// y = 7 places the visible pill at 8..39 DIP (midline 23.5 DIP, 7 * 2 + 34 = 48 DIP).
const TITLEBAR_INSET = 7;
const MIN_NARROW_LEFT = 12;
const NARROW_RELAX_THRESHOLD = 80;
const DEFAULT_PLACEMENT = Object.freeze({ edge: 'top', side: 'inside', align: 'center', offset: 0 });

function clamp(value, min, max) {
  return Math.max(min, Math.min(Math.max(min, max), value));
}

function safeScale(scale) {
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function toDip(rect, scale = 1) {
  const factor = safeScale(scale);
  return {
    x: rect.x / factor,
    y: rect.y / factor,
    width: rect.width / factor,
    height: rect.height / factor,
  };
}

function toPixels(rect, scale = 1) {
  const factor = safeScale(scale);
  return {
    x: Math.round(rect.x * factor),
    y: Math.round(rect.y * factor),
    width: Math.max(1, Math.round(rect.width * factor)),
    height: Math.max(1, Math.round(rect.height * factor)),
  };
}

function titlebarSpace(host) {
  const right = host.x + host.width - TITLEBAR_RIGHT;
  let left = host.x + TITLEBAR_LEFT;
  // On ultra-narrow windows where Claude Desktop collapses its left sidebar,
  // relax the left inset while keeping the right-side titlebar controls and WCO caption buttons clear.
  if (right - left < NARROW_RELAX_THRESHOLD) {
    const relaxedLeft = host.x + MIN_NARROW_LEFT;
    const minRight = relaxedLeft + FOLDED_WIDTH;
    const safeRight = Math.max(minRight, right);
    const targetSpan = Math.min(STRIP_WIDTH, Math.max(FOLDED_WIDTH, safeRight - relaxedLeft));
    left = Math.max(relaxedLeft, Math.min(left, safeRight - targetSpan));
    return { left, right: safeRight };
  }
  return { left, right };
}

function dockBounds(host, size, workArea, placement = DEFAULT_PLACEMENT) {
  let width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const edge = placement.edge;
  let x = host.x + host.width - width - placement.offset;
  const outside = placement.side !== 'inside';
  let y = outside && host.y + host.height + height + 2 <= workArea.y + workArea.height
    ? host.y + host.height + 2
    : host.y + host.height - height - 2;

  if (edge === 'top') {
    if (outside && host.y - height - 2 >= workArea.y) {
      y = host.y - height - 2;
    } else {
      const space = titlebarSpace(host);
      const left = Math.max(workArea.x, Math.min(space.left, workArea.x + workArea.width - 1));
      const right = Math.min(workArea.x + workArea.width, Math.max(left + 1, space.right));
      const available = right - left;
      const maxWidth = size.maxWidth ?? width;
      width = Math.min(available, clamp(Math.round(available * 0.68), width, maxWidth));
      x = placement.align === 'center'
        ? left + (right - left - width) / 2
        : clamp(host.x + host.width - width - placement.offset, left, right - width);
      y = Math.max(host.y, workArea.y) + TITLEBAR_INSET;
    }
  }

  if (edge === 'left' || edge === 'right') {
    x = edge === 'left'
      ? (outside && host.x - width - 2 >= workArea.x ? host.x - width - 2 : host.x + 2)
      : (outside && host.x + host.width + width + 2 <= workArea.x + workArea.width
        ? host.x + host.width + 2
        : host.x + host.width - width - 2);
    y = host.y + placement.offset;
  }

  return {
    x: Math.round(clamp(x, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(y, workArea.y, workArea.y + workArea.height - height)),
    width,
    height,
  };
}

function snapPlacement(bounds, host) {
  const overlapX = bounds.x < host.x + host.width && bounds.x + bounds.width > host.x;
  const overlapY = bounds.y < host.y + host.height && bounds.y + bounds.height > host.y;
  const edges = [
    {
      edge: 'bottom', side: 'inside',
      distance: Math.abs(bounds.y + bounds.height - (host.y + host.height - 2)),
      overlap: overlapX, offset: host.x + host.width - bounds.x - bounds.width,
    },
    {
      edge: 'top', side: 'inside',
      distance: Math.abs(bounds.y - (host.y + TITLEBAR_INSET)),
      overlap: overlapX, offset: host.x + host.width - bounds.x - bounds.width,
    },
    {
      edge: 'left', side: 'inside',
      distance: Math.abs(bounds.x - (host.x + 2)),
      overlap: overlapY, offset: bounds.y - host.y,
    },
    {
      edge: 'right', side: 'inside',
      distance: Math.abs(bounds.x + bounds.width - (host.x + host.width - 2)),
      overlap: overlapY, offset: bounds.y - host.y,
    },
    {
      edge: 'bottom', side: 'outside',
      distance: Math.abs(bounds.y - (host.y + host.height + 2)),
      overlap: overlapX, offset: host.x + host.width - bounds.x - bounds.width,
    },
    {
      edge: 'top', side: 'outside',
      distance: Math.abs(bounds.y + bounds.height - (host.y - 2)),
      overlap: overlapX, offset: host.x + host.width - bounds.x - bounds.width,
    },
    {
      edge: 'left', side: 'outside',
      distance: Math.abs(bounds.x + bounds.width - (host.x - 2)),
      overlap: overlapY, offset: bounds.y - host.y,
    },
    {
      edge: 'right', side: 'outside',
      distance: Math.abs(bounds.x - (host.x + host.width + 2)),
      overlap: overlapY, offset: bounds.y - host.y,
    },
  ].filter(candidate => candidate.overlap && candidate.distance <= SNAP_DISTANCE)
    .sort((a, b) => a.distance - b.distance);

  if (!edges[0]) return null;
  const match = {
    edge: edges[0].edge,
    side: edges[0].side,
    offset: Math.max(0, Math.round(edges[0].offset)),
  };
  if (match.edge === 'top' && match.side === 'inside') {
    const space = titlebarSpace(host);
    if (Math.abs(bounds.x + bounds.width / 2 - (space.left + space.right) / 2) <= SNAP_DISTANCE) {
      match.align = 'center';
    }
  }
  return match;
}

function foldedBounds(strip, workArea, rightEdge = strip.x + strip.width) {
  const width = Math.min(FOLDED_WIDTH, workArea.width);
  const height = Math.min(strip.height, workArea.height);
  return {
    x: Math.round(clamp(rightEdge - width, workArea.x, workArea.x + workArea.width - width)),
    y: Math.round(clamp(strip.y, workArea.y, workArea.y + workArea.height - height)),
    width,
    height,
  };
}

module.exports = {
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
  SNAP_DISTANCE,
};
