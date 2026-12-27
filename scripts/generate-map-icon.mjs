#!/usr/bin/env node
/**
 * 从纯几何基元程序化生成 arkmap 的原创地图标记与头像候选。
 *
 * 设计约束：
 * - 无外部依赖，仅使用 Node 内置模块；
 * - 不读取任何现有图片、商标、角色或外部素材；
 * - 只使用项目深绿 #1e6b4c 与白色 #ffffff；
 * - 同一输入与运行时下输出确定性一致（固定采样网格与固定压缩参数）。
 *
 * 用法：
 *   node scripts/generate-map-icon.mjs
 *   node scripts/generate-map-icon.mjs --marker <path> --avatar <path>
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const COLORS = Object.freeze({
  deepGreen: Object.freeze([30, 107, 76, 255]),
  white: Object.freeze([255, 255, 255, 255]),
});

export const MARKER_SIZE = 64;
export const AVATAR_SIZE = 512;
export const AVATAR_SCALE = 6;
export const AVATAR_OFFSET = (AVATAR_SIZE - MARKER_SIZE * AVATAR_SCALE) / 2;

const PIN_OUTLINE_HALF = 1.15;
const CUBE_EDGE_HALF = 1.0;
const MARKER_SAMPLES = 8;
const AVATAR_SAMPLES = 4;

/**
 * 定位针 = 圆 + 与圆相切的两条边到下方尖端的三角形（并集）。
 * 设计坐标系固定为 64x64，尖端位于 (32, 60)，圆心 (32, 25)。
 */
export function buildPinGeometry() {
  const cx = 32;
  const cy = 25;
  const r = 22;
  const tipY = 60;
  const d = tipY - cy;
  const dy = (r * r) / d;
  const dx = (r * Math.sqrt(d * d - r * r)) / d;
  const tangentY = cy + dy;
  return {
    cx,
    cy,
    r,
    tip: { x: cx, y: tipY },
    left: { x: cx - dx, y: tangentY },
    right: { x: cx + dx, y: tangentY },
    tangentY,
  };
}

/**
 * 定位针内部的简化等距小立方盒：顶部菱形填充，外轮廓与三条内棱描边。
 */
export function buildCubeGeometry() {
  const cx = 32;
  const cy = 25;
  const h = 13;
  const w = (h * Math.sqrt(3)) / 2;
  const O = { x: cx, y: cy };
  const T = { x: cx, y: cy - h };
  const UR = { x: cx + w, y: cy - h / 2 };
  const LR = { x: cx + w, y: cy + h / 2 };
  const B = { x: cx, y: cy + h };
  const LL = { x: cx - w, y: cy + h / 2 };
  const UL = { x: cx - w, y: cy - h / 2 };
  return {
    O,
    T,
    UR,
    LR,
    B,
    LL,
    UL,
    topFace: [T, UR, O, UL],
    outerEdges: [
      [T, UR],
      [UR, LR],
      [LR, B],
      [B, LL],
      [LL, UL],
      [UL, T],
    ],
    innerEdges: [
      [O, UR],
      [O, UL],
      [O, B],
    ],
  };
}

function pointInPolygon(px, py, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    const intersects =
      a.y > py !== b.y > py &&
      px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distanceToSegment(px, py, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = px - a.x;
  const wy = py - a.y;
  const len2 = vx * vx + vy * vy;
  let t = len2 > 0 ? (wx * vx + wy * vy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = a.x + t * vx;
  const qy = a.y + t * vy;
  return Math.hypot(px - qx, py - qy);
}

export function isInsidePin(px, py, pin = buildPinGeometry()) {
  const dx = px - pin.cx;
  const dy = py - pin.cy;
  if (dx * dx + dy * dy <= pin.r * pin.r) return true;
  return pointInPolygon(px, py, [pin.left, pin.right, pin.tip]);
}

export function distanceToPinBoundary(px, py, pin = buildPinGeometry()) {
  const vx = px - pin.cx;
  const vy = py - pin.cy;
  const len = Math.hypot(vx, vy);
  let arcDistance;
  if (len < 1e-9) {
    arcDistance = pin.r;
  } else {
    const projX = pin.cx + (pin.r * vx) / len;
    const projY = pin.cy + (pin.r * vy) / len;
    if (projY <= pin.tangentY + 1e-9) {
      arcDistance = Math.abs(len - pin.r);
    } else {
      arcDistance = Math.min(
        Math.hypot(px - pin.left.x, py - pin.left.y),
        Math.hypot(px - pin.right.x, py - pin.right.y)
      );
    }
  }
  const leftEdge = distanceToSegment(px, py, pin.left, pin.tip);
  const rightEdge = distanceToSegment(px, py, pin.tip, pin.right);
  return Math.min(arcDistance, leftEdge, rightEdge);
}

export function isCubeGreen(px, py, cube = buildCubeGeometry(), half = CUBE_EDGE_HALF) {
  if (pointInPolygon(px, py, cube.topFace)) return true;
  for (const [a, b] of cube.outerEdges) {
    if (distanceToSegment(px, py, a, b) <= half) return true;
  }
  for (const [a, b] of cube.innerEdges) {
    if (distanceToSegment(px, py, a, b) <= half) return true;
  }
  return false;
}

function mixOpaque(countA, colorA, countB, colorB) {
  const total = countA + countB;
  return [
    Math.round((countA * colorA[0] + countB * colorB[0]) / total),
    Math.round((countA * colorA[1] + countB * colorB[1]) / total),
    Math.round((countA * colorA[2] + countB * colorB[2]) / total),
  ];
}

/**
 * 64x64 RGBA：透明背景，白色定位针 + 深绿描边 + 深绿简化立方盒。
 */
export function renderMarkerRgba() {
  const size = MARKER_SIZE;
  const samples = MARKER_SAMPLES;
  const pin = buildPinGeometry();
  const cube = buildCubeGeometry();
  const out = Buffer.alloc(size * size * 4);
  const totalSamples = samples * samples;
  const green = COLORS.deepGreen;
  const white = COLORS.white;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let greenCount = 0;
      let whiteCount = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        const py = y + (sy + 0.5) / samples;
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples;
          if (!isInsidePin(px, py, pin)) continue;
          const isOutline = distanceToPinBoundary(px, py, pin) <= PIN_OUTLINE_HALF;
          if (isOutline || isCubeGreen(px, py, cube, CUBE_EDGE_HALF)) {
            greenCount += 1;
          } else {
            whiteCount += 1;
          }
        }
      }
      const opaque = greenCount + whiteCount;
      if (opaque === 0) continue;
      const [r, g, b] = mixOpaque(greenCount, green, whiteCount, white);
      const offset = (y * size + x) * 4;
      out[offset] = r;
      out[offset + 1] = g;
      out[offset + 2] = b;
      out[offset + 3] = Math.round((opaque * 255) / totalSamples);
    }
  }
  return out;
}

/**
 * 512x512 RGBA：深绿方形填满背景，白色定位针与深绿立方盒位于圆裁安全区内。
 */
export function renderAvatarRgba() {
  const size = AVATAR_SIZE;
  const samples = AVATAR_SAMPLES;
  const pin = buildPinGeometry();
  const cube = buildCubeGeometry();
  const out = Buffer.alloc(size * size * 4);
  const totalSamples = samples * samples;
  const green = COLORS.deepGreen;
  const white = COLORS.white;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let greenCount = 0;
      let whiteCount = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        const py = y + (sy + 0.5) / samples;
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples;
          const dx = (px - AVATAR_OFFSET) / AVATAR_SCALE;
          const dy = (py - AVATAR_OFFSET) / AVATAR_SCALE;
          if (isInsidePin(dx, dy, pin) && !isCubeGreen(dx, dy, cube, CUBE_EDGE_HALF)) {
            whiteCount += 1;
          } else {
            greenCount += 1;
          }
        }
      }
      const [r, g, b] = mixOpaque(greenCount, green, whiteCount, white);
      const offset = (y * size + x) * 4;
      out[offset] = r;
      out[offset + 1] = g;
      out[offset + 2] = b;
      out[offset + 3] = Math.round(((greenCount + whiteCount) * 255) / totalSamples);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

/**
 * 仅输出 IHDR/IDAT/IEND，不含文本、时间或来源元数据。
 */
export function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function renderMarkerPng() {
  return encodePngRgba(MARKER_SIZE, MARKER_SIZE, renderMarkerRgba());
}

export function renderAvatarPng() {
  return encodePngRgba(AVATAR_SIZE, AVATAR_SIZE, renderAvatarRgba());
}

function parseArgs(argv) {
  const options = {
    marker: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../miniprogram/assets/marker.png'),
    avatar: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--marker') {
      const value = argv[i + 1];
      if (!value) throw new Error('--marker 需要输出路径');
      options.marker = path.resolve(value);
      i += 1;
    } else if (arg === '--avatar') {
      const value = argv[i + 1];
      if (!value) throw new Error('--avatar 需要输出路径');
      options.avatar = path.resolve(value);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write('用法: node scripts/generate-map-icon.mjs [--marker <path>] [--avatar <path>]\n');
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  fs.mkdirSync(path.dirname(options.marker), { recursive: true });
  fs.writeFileSync(options.marker, renderMarkerPng());
  process.stdout.write(`marker: ${options.marker}\n`);
  if (options.avatar) {
    fs.mkdirSync(path.dirname(options.avatar), { recursive: true });
    fs.writeFileSync(options.avatar, renderAvatarPng());
    process.stdout.write(`avatar: ${options.avatar}\n`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
