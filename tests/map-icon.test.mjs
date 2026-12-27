import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AVATAR_SIZE,
  COLORS,
  MARKER_SIZE,
  renderAvatarPng,
  renderMarkerPng,
} from '../scripts/generate-map-icon.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/generate-map-icon.mjs');
const MARKER_FILE = path.join(ROOT, 'miniprogram/assets/marker.png');

function parsePng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buffer.subarray(0, 8).equals(signature), 'PNG 签名正确');
  let offset = 8;
  let ihdr = null;
  let idat = Buffer.alloc(0);
  const chunks = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    chunks.push(type);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        interlace: data[12],
      };
    } else if (type === 'IDAT') {
      idat = Buffer.concat([idat, data]);
    }
    offset += 12 + length;
  }
  assert.ok(ihdr, '存在 IHDR');
  const raw = zlib.inflateSync(idat);
  const stride = ihdr.width * 4;
  assert.equal(raw.length, (stride + 1) * ihdr.height, '解压后行长度正确');
  const rows = [];
  for (let y = 0; y < ihdr.height; y += 1) {
    const start = y * (stride + 1);
    assert.equal(raw[start], 0, '行过滤类型为 0，便于确定性校验');
    rows.push(Buffer.from(raw.subarray(start + 1, start + 1 + stride)));
  }
  return { ...ihdr, rows, chunks };
}

function pixel(image, x, y) {
  const row = image.rows[y];
  const i = x * 4;
  return [row[i], row[i + 1], row[i + 2], row[i + 3]];
}

function assertPngBasics(image, size) {
  assert.equal(image.width, size);
  assert.equal(image.height, size);
  assert.equal(image.bitDepth, 8);
  assert.equal(image.colorType, 6, 'RGBA 真彩色');
  assert.equal(image.interlace, 0);
  assert.deepEqual(image.chunks, ['IHDR', 'IDAT', 'IEND'], '仅输出必要 PNG 块');
}

test('地图标记：确定性生成且与仓库文件一致', () => {
  const first = renderMarkerPng();
  const second = renderMarkerPng();
  assert.ok(first.equals(second), '重复生成字节一致');
  const committed = fs.readFileSync(MARKER_FILE);
  assert.ok(first.equals(committed), '仓库 marker.png 与生成器输出一致');
  const image = parsePng(committed);
  assertPngBasics(image, MARKER_SIZE);
});

test('地图标记：透明背景、64x64、尖端底部居中', () => {
  const image = parsePng(renderMarkerPng());
  assertPngBasics(image, 64);
  for (const [x, y] of [
    [0, 0],
    [63, 0],
    [0, 63],
    [63, 63],
    [0, 32],
    [63, 32],
    [32, 0],
  ]) {
    assert.equal(pixel(image, x, y)[3], 0, `背景透明 (${x},${y})`);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  const opaqueByRow = new Map();
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const [r, g, b, a] = pixel(image, x, y);
      if (a === 0) {
        assert.deepEqual([r, g, b], [0, 0, 0], '透明像素颜色为零值');
        continue;
      }
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      if (!opaqueByRow.has(y)) opaqueByRow.set(y, []);
      opaqueByRow.get(y).push(x);
    }
  }
  assert.ok(maxY <= 60 && maxY >= 58, `尖端应到达底部附近，实际 maxY=${maxY}`);
  assert.equal(maxY, 59, '尖端位于 y=59，底部留 1 行透明边距');
  assert.ok(minX >= 8 && maxX <= 55, '左右留有安全边距');
  assert.ok(minY >= 2, '顶部留有边距');

  // 尖端最底行应有可见像素且中心接近 31.5（64 宽的中心）
  const bottomXs = opaqueByRow.get(maxY) || [];
  assert.ok(bottomXs.length > 0, '尖端底部行非空');
  const bottomCenter = (Math.min(...bottomXs) + Math.max(...bottomXs)) / 2;
  assert.ok(Math.abs(bottomCenter - 31.5) <= 1, `尖端底部居中，实际中心=${bottomCenter}`);
  assert.ok(pixel(image, 31, 32)[3] > 200 || pixel(image, 32, 32)[3] > 200, '中心区域可见');
  assert.ok(pixel(image, 31, 32)[3] === 255 || pixel(image, 32, 32)[3] === 255, '中心区域不透明');

  // 颜色只来自项目深绿与白色及其边缘抗锯齿混合
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const [r, g, b, a] = pixel(image, x, y);
      if (a === 0) continue;
      assert.ok(g >= r, '绿色通道不低于红色通道');
      assert.ok(g >= b, '绿色通道不低于蓝色通道');
    }
  }
  const center = pixel(image, 32, 25);
  assert.equal(center[3], 255);
  assert.deepEqual(center, COLORS.deepGreen, '立方盒中心为深绿色');
});

test('头像候选：512x512 填满深绿方形，白色图形位于圆裁安全区', () => {
  const png = renderAvatarPng();
  assert.ok(png.equals(renderAvatarPng()), '头像重复生成字节一致');
  const image = parsePng(png);
  assertPngBasics(image, AVATAR_SIZE);

  for (const [x, y] of [
    [0, 0],
    [AVATAR_SIZE - 1, 0],
    [0, AVATAR_SIZE - 1],
    [AVATAR_SIZE - 1, AVATAR_SIZE - 1],
  ]) {
    const [r, g, b, a] = pixel(image, x, y);
    assert.equal(a, 255, '头像四角不透明');
    assert.deepEqual([r, g, b, a], COLORS.deepGreen, '头像背景填满深绿');
  }

  const radius = AVATAR_SIZE / 2;
  const safeRadius = radius * 0.8;
  let whiteCount = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const [r, g, b, a] = pixel(image, x, y);
      assert.equal(a, 255, '头像无透明像素');
      const isWhite = r > 200 && g > 200 && b > 200;
      if (!isWhite) continue;
      whiteCount += 1;
      const dist = Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
      assert.ok(dist <= safeRadius, `白色图形位于圆裁安全区 (${x},${y}) dist=${dist.toFixed(1)}`);
    }
  }
  assert.ok(whiteCount > 1000, '头像包含可见白色定位针图形');
  const center = pixel(image, AVATAR_SIZE / 2, AVATAR_SIZE / 2 - 16);
  assert.deepEqual(center, COLORS.deepGreen, '头像内立方盒保持深绿');
});

test('命令行隔离输出：指定路径可复现且不改动其他文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-icon-test-'));
  try {
    const markerOut = path.join(dir, 'out', 'marker.png');
    const avatarOut = path.join(dir, 'out', 'avatar.png');
    execFileSync(process.execPath, [SCRIPT, '--marker', markerOut, '--avatar', avatarOut], {
      cwd: dir,
      stdio: 'pipe',
    });
    assert.ok(fs.readFileSync(markerOut).equals(renderMarkerPng()), '命令行 marker 输出一致');
    assert.ok(fs.readFileSync(avatarOut).equals(renderAvatarPng()), '命令行 avatar 输出一致');
    assert.deepEqual(fs.readdirSync(dir), ['out'], '未在 cwd 生成其他文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
