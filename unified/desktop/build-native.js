'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const UNIFIED_ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(UNIFIED_ROOT, 'assets');
const ICON_PATH = path.join(ASSETS_DIR, 'icon.ico');
const NATIVE_DIR = path.join(__dirname, 'native');
const BIN_DIR = path.join(NATIVE_DIR, 'bin');
const MANIFEST_PATH = path.join(NATIVE_DIR, 'launcher.manifest');
const SOURCE_PATH = path.join(NATIVE_DIR, 'HubLauncher.cs');
const EXECUTABLE_PATH = path.join(BIN_DIR, 'Token Rate.exe');

const ICON_SIZES = Object.freeze([16, 32, 48, 256]);

// Brand palette (matches unified/web/index.html & official lab accents).
const PALETTE = Object.freeze({
  bgTop: [18, 30, 54],       // subtle highlight above #0d1526
  bgMid: [13, 21, 38],       // #0d1526 dark navy base
  bgBottom: [9, 15, 29],     // subtle bottom depth
  border: [37, 55, 89],      // #253759 hairline border
  borderTop: [56, 82, 130],  // crisp top rim glint
  bars: Object.freeze([
    { name: 'openai', color: [16, 163, 127], x: 5.5, y: 14.5, w: 5.4, h: 12.0 },  // #10A37F
    { name: 'claude', color: [217, 119, 87], x: 13.3, y: 5.5, w: 5.4, h: 21.0 },  // #D97757
    { name: 'gemini', color: [78, 124, 246], x: 21.1, y: 10.0, w: 5.4, h: 16.5 }, // #4E7CF6
  ]),
});

// Precomputed IEEE 802.3 CRC32 table for PNG chunks.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // adaptive filter
  ihdr[12] = 0; // non-interlaced

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = 0; // filter type: None
    rgba.copy(raw, rowOut + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const outside = Math.hypot(ox, oy);
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - r;
}

function renderIconRgba(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const margin = size <= 16 ? 0.25 : size * 0.03125;
  const tileSize = size - margin * 2;
  const halfTile = tileSize * 0.5;
  const center = size * 0.5;
  const tileRadius = tileSize * 0.225;
  const borderWidth = size <= 16 ? 1.0 : Math.max(1.0, size * 0.0155);
  const unit = tileSize / 32.0;

  // Precompute bar boxes in pixel coordinates.
  const bars = PALETTE.bars.map(bar => {
    const left = margin + bar.x * unit;
    const top = margin + bar.y * unit;
    const width = bar.w * unit;
    const height = bar.h * unit;
    const radius = Math.min(width * 0.44, Math.max(0.8, 2.0 * unit));
    return {
      color: bar.color,
      left,
      top,
      bottom: top + height,
      cx: left + width * 0.5,
      cy: top + height * 0.5,
      hw: width * 0.5,
      hh: height * 0.5,
      r: radius,
      glowRadius: 3.4 * unit,
    };
  });

  const aaSamples = 4; // 4x4 stratified supersampling per pixel
  const invSamples = 1 / (aaSamples * aaSamples);
  const glowStrength = size >= 48 ? 0.14 : (size >= 32 ? 0.09 : 0.0);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < aaSamples; sy++) {
        const y = py + (sy + 0.5) / aaSamples;
        for (let sx = 0; sx < aaSamples; sx++) {
          const x = px + (sx + 0.5) / aaSamples;

          const sdTile = sdRoundedBox(x, y, center, center, halfTile, halfTile, tileRadius);
          if (sdTile > 0) {
            continue; // transparent outside rounded square
          }

          // Vertical background gradient anchored on #0d1526.
          const ty = clamp((y - margin) / tileSize, 0, 1);
          let r;
          let g;
          let b;
          if (ty < 0.45) {
            const k = ty / 0.45;
            r = lerp(PALETTE.bgTop[0], PALETTE.bgMid[0], k);
            g = lerp(PALETTE.bgTop[1], PALETTE.bgMid[1], k);
            b = lerp(PALETTE.bgTop[2], PALETTE.bgMid[2], k);
          } else {
            const k = (ty - 0.45) / 0.55;
            r = lerp(PALETTE.bgMid[0], PALETTE.bgBottom[0], k);
            g = lerp(PALETTE.bgMid[1], PALETTE.bgBottom[1], k);
            b = lerp(PALETTE.bgMid[2], PALETTE.bgBottom[2], k);
          }

          // Subtle ambient glow from the 3 bars onto the dark navy card.
          if (glowStrength > 0) {
            for (let i = 0; i < bars.length; i++) {
              const bar = bars[i];
              const sdBar = sdRoundedBox(x, y, bar.cx, bar.cy, bar.hw, bar.hh, bar.r);
              if (sdBar > 0 && sdBar < bar.glowRadius) {
                const t = 1 - sdBar / bar.glowRadius;
                const w = t * t * glowStrength;
                r = lerp(r, bar.color[0], w);
                g = lerp(g, bar.color[1], w);
                b = lerp(b, bar.color[2], w);
              }
            }
          }

          // Crisp hairline inner border (#253759 with subtle top edge catch-light).
          if (sdTile >= -borderWidth) {
            const rimHighlight = clamp(1 - ty * 2.2, 0, 1) * 0.45;
            r = lerp(PALETTE.border[0], PALETTE.borderTop[0], rimHighlight);
            g = lerp(PALETTE.border[1], PALETTE.borderTop[1], rimHighlight);
            b = lerp(PALETTE.border[2], PALETTE.borderTop[2], rimHighlight);
          }

          // Paint the 3 official lab vertical rounded bars.
          for (let i = 0; i < bars.length; i++) {
            const bar = bars[i];
            const sdBar = sdRoundedBox(x, y, bar.cx, bar.cy, bar.hw, bar.hh, bar.r);
            if (sdBar <= 0) {
              const bt = clamp((y - bar.top) / (bar.bottom - bar.top), 0, 1);
              // Gentle top-to-bottom sheen while preserving exact official lab hue.
              const shade = lerp(1.06, 0.94, bt);
              r = clamp(bar.color[0] * shade, 0, 255);
              g = clamp(bar.color[1] * shade, 0, 255);
              b = clamp(bar.color[2] * shade, 0, 255);
              break;
            }
          }

          accR += r;
          accG += g;
          accB += b;
          accA += 1;
        }
      }

      const idx = (py * size + px) * 4;
      if (accA > 0) {
        // Un-premultiply color channels using accumulated coverage.
        rgba[idx] = Math.round(clamp(accR / accA, 0, 255));
        rgba[idx + 1] = Math.round(clamp(accG / accA, 0, 255));
        rgba[idx + 2] = Math.round(clamp(accB / accA, 0, 255));
        rgba[idx + 3] = Math.round(clamp(accA * invSamples * 255, 0, 255));
      }
    }
  }

  return rgba;
}

function renderIconPng(size) {
  return encodePngRgba(size, size, renderIconRgba(size));
}

function buildIcoBuffer(sizes = ICON_SIZES) {
  const entries = sizes.map(size => ({
    size,
    png: renderIconPng(size),
  }));

  const headerSize = 6;
  const dirEntrySize = 16;
  const headerAndDir = Buffer.alloc(headerSize + dirEntrySize * entries.length);

  // ICONDIR
  headerAndDir.writeUInt16LE(0, 0);              // reserved
  headerAndDir.writeUInt16LE(1, 2);              // type = 1 (ICO)
  headerAndDir.writeUInt16LE(entries.length, 4); // count

  let offset = headerAndDir.length;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const base = headerSize + i * dirEntrySize;
    const dim = entry.size >= 256 ? 0 : entry.size;
    headerAndDir.writeUInt8(dim, base);                   // bWidth
    headerAndDir.writeUInt8(dim, base + 1);               // bHeight
    headerAndDir.writeUInt8(0, base + 2);                 // bColorCount
    headerAndDir.writeUInt8(0, base + 3);                 // bReserved
    headerAndDir.writeUInt16LE(1, base + 4);              // wPlanes
    headerAndDir.writeUInt16LE(32, base + 6);             // wBitCount
    headerAndDir.writeUInt32LE(entry.png.length, base + 8); // dwBytesInRes
    headerAndDir.writeUInt32LE(offset, base + 12);        // dwImageOffset
    offset += entry.png.length;
  }

  return Buffer.concat([headerAndDir, ...entries.map(e => e.png)]);
}

function generateIcon({ outputPath = ICON_PATH, force = false } = {}) {
  if (!force && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
    return outputPath;
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const icoBuffer = buildIcoBuffer(ICON_SIZES);
  fs.writeFileSync(outputPath, icoBuffer);
  return outputPath;
}

function findCscCompiler() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(candidate)) {
    throw new Error(`.NET Framework 4.8 C# compiler not found at ${candidate}`);
  }
  return candidate;
}

function buildNative({
  outputExe = EXECUTABLE_PATH,
  iconPath = ICON_PATH,
  manifestPath = MANIFEST_PATH,
  sourcePath = SOURCE_PATH,
  forceIcon = false,
} = {}) {
  if (process.platform !== 'win32') {
    throw new Error('The native Token Rate Windows launcher requires Windows.');
  }

  generateIcon({ outputPath: iconPath, force: forceIcon });
  fs.mkdirSync(path.dirname(outputExe), { recursive: true });

  const compiler = findCscCompiler();
  const args = [
    '/nologo',
    '/optimize+',
    '/platform:x64',
    '/target:winexe',
    '/main:HubLauncher',
    '/codepage:65001',
    `/out:${outputExe}`,
    `/win32icon:${iconPath}`,
    `/win32manifest:${manifestPath}`,
    '/r:System.dll',
    '/r:System.Core.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    '/r:System.Web.Extensions.dll',
    sourcePath,
  ];

  const result = spawnSync(compiler, args, { encoding: 'utf8', windowsHide: true });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`csc.exe failed with exit code ${result.status}`);
  }

  return {
    executable: outputExe,
    icon: iconPath,
  };
}

if (require.main === module) {
  const forceIcon = process.argv.includes('--force-icon');
  const result = buildNative({ forceIcon });
  console.log(`Icon: ${result.icon}`);
  console.log(`Built: ${result.executable}`);
}

module.exports = {
  UNIFIED_ROOT,
  ASSETS_DIR,
  ICON_PATH,
  NATIVE_DIR,
  BIN_DIR,
  MANIFEST_PATH,
  SOURCE_PATH,
  EXECUTABLE_PATH,
  ICON_SIZES,
  renderIconRgba,
  renderIconPng,
  buildIcoBuffer,
  generateIcon,
  findCscCompiler,
  buildNative,
};
