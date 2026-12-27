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
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function paethPredictor(left, up, upLeft) {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  if (pb <= pc) return up;
  return upLeft;
}

function parsePng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buffer.length >= 8 && buffer.subarray(0, 8).equals(signature), 'PNG 签名正确');
  let offset = 8;
  let ihdr = null;
  let idat = Buffer.alloc(0);
  let seenIdat = false;
  let ended = false;
  const chunks = [];
  while (offset < buffer.length) {
    assert.ok(!ended, 'IEND 后无多余数据');
    assert.ok(offset + 12 <= buffer.length, 'PNG 块头完整');
    const length = buffer.readUInt32BE(offset);
    assert.ok(offset + 12 + length <= buffer.length, 'PNG 块数据不越界');
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    assert.match(type, /^[A-Za-z]{4}$/, 'PNG 块类型有效');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = buffer.readUInt32BE(offset + 8 + length);
    const actualCrc = crc32(buffer.subarray(offset + 4, offset + 8 + length));
    assert.equal(actualCrc, expectedCrc, `PNG 块 ${type} CRC 校验通过`);
    chunks.push(type);
    if (type === 'IHDR') {
      assert.ok(!ihdr, 'IHDR 唯一');
      assert.equal(chunks.length, 1, 'IHDR 位于首个块');
      assert.equal(length, 13, 'IHDR 长度为 13');
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else {
      assert.ok(ihdr, 'IHDR 位于其他块之前');
      if (type === 'IDAT') {
        seenIdat = true;
        idat = Buffer.concat([idat, data]);
      } else if (type === 'IEND') {
        assert.equal(length, 0, 'IEND 长度为 0');
        ended = true;
      }
    }
    offset += 12 + length;
  }
  assert.ok(ihdr, '存在 IHDR');
  assert.ok(seenIdat, '存在 IDAT');
  assert.ok(ended, '存在 IEND');
  assert.ok(ihdr.width > 0 && ihdr.height > 0, 'PNG 尺寸有效');
  assert.equal(ihdr.bitDepth, 8, 'PNG 位深为 8');
  assert.equal(ihdr.colorType, 6, 'PNG 颜色模式为 RGBA');
  assert.equal(ihdr.compression, 0, 'PNG 压缩方法标准');
  assert.equal(ihdr.filter, 0, 'PNG 过滤方法标准');
  assert.equal(ihdr.interlace, 0, 'PNG 非隔行扫描');

  const raw = zlib.inflateSync(idat);
  const stride = ihdr.width * 4;
  assert.equal(raw.length, (stride + 1) * ihdr.height, '解压后行长度正确');
  const rows = [];
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < ihdr.height; y += 1) {
    const start = y * (stride + 1);
    const filterType = raw[start];
    const source = raw.subarray(start + 1, start + 1 + stride);
    const row = Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const left = i >= 4 ? row[i - 4] : 0;
      const up = previous[i];
      const upLeft = i >= 4 ? previous[i - 4] : 0;
      let predictor;
      if (filterType === 0) predictor = 0;
      else if (filterType === 1) predictor = left;
      else if (filterType === 2) predictor = up;
      else if (filterType === 3) predictor = Math.floor((left + up) / 2);
      else if (filterType === 4) predictor = paethPredictor(left, up, upLeft);
      else assert.fail(`未知行过滤类型 ${filterType}`);
      row[i] = (source[i] + predictor) & 255;
    }
    rows.push(row);
    previous = row;
  }
  return { ...ihdr, rows, rgba: Buffer.concat(rows), chunks };
}

function filterScanlines(width, height, rgba, scanlineFilter) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const filterType = typeof scanlineFilter === 'function' ? scanlineFilter(y) : scanlineFilter;
    assert.ok(filterType >= 0 && filterType <= 4, '夹具行过滤类型有效');
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;
    const rawStart = y * (stride + 1);
    raw[rawStart] = filterType;
    for (let i = 0; i < stride; i += 1) {
      const value = rgba[rowStart + i];
      const left = i >= 4 ? rgba[rowStart + i - 4] : 0;
      const up = y > 0 ? rgba[prevRowStart + i] : 0;
      const upLeft = y > 0 && i >= 4 ? rgba[prevRowStart + i - 4] : 0;
      let predictor = 0;
      if (filterType === 1) predictor = left;
      else if (filterType === 2) predictor = up;
      else if (filterType === 3) predictor = Math.floor((left + up) / 2);
      else if (filterType === 4) predictor = paethPredictor(left, up, upLeft);
      raw[rawStart + 1 + i] = (value - predictor + 256) & 255;
    }
  }
  return raw;
}

function encodeFixturePng(width, height, rgba, { level = 0, scanlineFilter = 0 } = {}) {
  assert.equal(rgba.length, width * height * 4, '夹具 RGBA 长度正确');
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = filterScanlines(width, height, rgba, scanlineFilter);
  const compressed = zlib.deflateSync(raw, { level });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function findChunk(buffer, targetType) {
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === targetType) {
      return { dataOffset: offset + 8, length, crcOffset: offset + 8 + length };
    }
    offset += 12 + length;
  }
  throw new Error(`未找到 PNG 块 ${targetType}`);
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
  assert.equal(image.compression, 0);
  assert.equal(image.filter, 0);
  assert.equal(image.interlace, 0);
  assert.deepEqual(image.chunks, ['IHDR', 'IDAT', 'IEND'], '仅输出必要 PNG 块');
}

function assertSamePixels(expected, actual, message) {
  assert.equal(actual.width, expected.width, `${message}：宽度一致`);
  assert.equal(actual.height, expected.height, `${message}：高度一致`);
  assert.equal(actual.bitDepth, expected.bitDepth, `${message}：位深一致`);
  assert.equal(actual.colorType, expected.colorType, `${message}：颜色模式一致`);
  assert.equal(actual.interlace, expected.interlace, `${message}：扫描方式一致`);
  assert.ok(expected.rgba.equals(actual.rgba), message);
}

test('地图标记：确定性生成且与仓库文件一致', () => {
  const first = renderMarkerPng();
  const second = renderMarkerPng();
  // 同环境字节确定；不同 Node/zlib 版本的压缩字节可能不同，跨环境以解码后的 RGBA 像素为准。
  assert.ok(first.equals(second), '重复生成字节一致');
  const generated = parsePng(first);
  const committed = parsePng(fs.readFileSync(MARKER_FILE));
  assertPngBasics(generated, MARKER_SIZE);
  assertPngBasics(committed, MARKER_SIZE);
  assertSamePixels(generated, committed, '仓库 marker.png 与生成器输出像素不一致');
});

test('PNG 像素一致性：相同像素不同压缩仍判定一致', () => {
  const marker = renderMarkerPng();
  const baseline = parsePng(marker);
  assertPngBasics(baseline, MARKER_SIZE);

  const alternate = encodeFixturePng(MARKER_SIZE, MARKER_SIZE, baseline.rgba, { level: 0 });
  assert.equal(alternate.equals(marker), false, '测试样本压缩字节与原图不同');
  const decoded = parsePng(alternate);
  assertPngBasics(decoded, MARKER_SIZE);
  assertSamePixels(baseline, decoded, '相同 RGBA 像素应判定一致');

  const filtered = encodeFixturePng(MARKER_SIZE, MARKER_SIZE, baseline.rgba, {
    level: 6,
    scanlineFilter: (y) => y % 5,
  });
  assert.equal(filtered.equals(marker), false, '不同行过滤产生不同压缩字节');
  const decodedFiltered = parsePng(filtered);
  assertPngBasics(decodedFiltered, MARKER_SIZE);
  assertSamePixels(baseline, decodedFiltered, '不同行过滤解码后 RGBA 像素应一致');
});

test('PNG 防篡改：改动像素被拦截且 CRC 拦截损坏数据', () => {
  const baseline = parsePng(renderMarkerPng());
  assertPngBasics(baseline, MARKER_SIZE);

  const changedRgba = Buffer.from(baseline.rgba);
  const index = (25 * MARKER_SIZE + 32) * 4;
  assert.deepEqual([...changedRgba.subarray(index, index + 4)], COLORS.deepGreen);
  changedRgba.fill(255, index, index + 4);
  const changed = parsePng(encodeFixturePng(MARKER_SIZE, MARKER_SIZE, changedRgba, { level: 0 }));
  assertPngBasics(changed, MARKER_SIZE);
  assert.throws(
    () => assertSamePixels(baseline, changed, '像素不一致：单像素改动应被拦截'),
    /像素不一致/
  );

  const valid = renderMarkerPng();
  const idat = findChunk(valid, 'IDAT');
  const corruptedData = Buffer.from(valid);
  corruptedData[idat.dataOffset] ^= 0x01;
  assert.throws(() => parsePng(corruptedData), /CRC/);
  const corruptedCrc = Buffer.from(valid);
  corruptedCrc[idat.crcOffset + 3] ^= 0x01;
  assert.throws(() => parsePng(corruptedCrc), /CRC/);
  const ihdr = findChunk(valid, 'IHDR');
  const corruptedHeader = Buffer.from(valid);
  corruptedHeader[ihdr.dataOffset] ^= 0x01;
  assert.throws(() => parsePng(corruptedHeader), /CRC/);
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
