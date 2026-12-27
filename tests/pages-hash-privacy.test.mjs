import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  DATA_DIR,
  HUB_FILES,
  buildStagedSite,
  writeStagedSite,
  verifyStagedSite,
} from '../scripts/pages-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = path.join(ROOT, 'miniprogram/data');
const HUB_SOURCE = path.join(ROOT, 'review');
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

// 在隔离临时副本中构造数据源与协作台，绝不指向或改动真实项目目录。
function makeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-pages-hash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'dist');
  const hub = path.join(dir, 'review');
  const out = path.join(dir, 'site');
  fs.mkdirSync(path.join(source, 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(source, 'cities'), { recursive: true });
  fs.mkdirSync(path.join(source, 'stores'), { recursive: true });
  fs.copyFileSync(path.join(SNAPSHOT, 'manifest.json'), path.join(source, 'manifest.json'));
  fs.copyFileSync(path.join(SNAPSHOT, 'catalog/boxes.json'), path.join(source, 'catalog/boxes.json'));
  fs.copyFileSync(path.join(SNAPSHOT, 'cities/shanghai.json'), path.join(source, 'cities/shanghai.json'));
  for (const name of fs.readdirSync(path.join(SNAPSHOT, 'stores'))) {
    if (name.endsWith('.json')) {
      fs.copyFileSync(path.join(SNAPSHOT, 'stores', name), path.join(source, 'stores', name));
    }
  }
  for (const rel of HUB_FILES) {
    fs.mkdirSync(path.dirname(path.join(hub, rel)), { recursive: true });
    fs.copyFileSync(path.join(HUB_SOURCE, rel), path.join(hub, rel));
  }
  return { dir, source, hub, out };
}

// 找到能让打包后城市包/盒号目录的 sha256 恰好包含手机号形态数字的合法输入。
function findPhonePatternDigest(source, kind) {
  const file = kind === 'city'
    ? path.join(source, 'cities/shanghai.json')
    : path.join(source, 'catalog/boxes.json');
  const original = fs.readFileSync(file, 'utf8');
  const base = JSON.parse(original);
  for (let i = 0; i < 10000; i++) {
    const next = JSON.parse(JSON.stringify(base));
    if (kind === 'city') next.observations[0].notes = `摘要测试 ${i}`;
    else next.boxes[0].notes = `摘要测试 ${i}`;
    const content = Buffer.from(JSON.stringify(next, null, 2) + '\n');
    const digest = sha256(content);
    if (PHONE_RE.test(digest)) {
      fs.writeFileSync(file, content);
      const manifest = readJson(path.join(source, 'manifest.json'));
      if (kind === 'city') {
        manifest.cities.shanghai.sha256 = digest;
        manifest.cities.shanghai.size = content.length;
      } else {
        manifest.catalog.sha256 = digest;
      }
      writeJson(path.join(source, 'manifest.json'), manifest);
      return { digest, phone: digest.match(PHONE_RE)[0] };
    }
  }
  throw new Error(`未能为 ${kind} 找到含手机号模式的合法摘要`);
}

test('合法 sha256 摘要含手机号模式：城市包与盒号目录均可打包并通过校验', (t) => {
  const { source, hub, out } = makeFixture(t);
  const city = findPhonePatternDigest(source, 'city');
  const catalog = findPhonePatternDigest(source, 'catalog');

  const result = writeStagedSite({ source, hub, out });
  const snapshotManifest = readJson(path.join(SNAPSHOT, 'manifest.json'));
  assert.equal(result.version, snapshotManifest.version);

  const manifest = readJson(path.join(out, DATA_DIR, 'manifest.json'));
  assert.equal(manifest.cities.shanghai.sha256, city.digest);
  assert.match(manifest.cities.shanghai.sha256, PHONE_RE);
  assert.equal(manifest.catalog.sha256, catalog.digest);
  assert.match(manifest.catalog.sha256, PHONE_RE);

  // 摘要字段必须仍然与真实文件校验和一致，verify 通过。
  assert.equal(sha256(fs.readFileSync(path.join(out, DATA_DIR, 'cities/shanghai.json'))), city.digest);
  assert.equal(sha256(fs.readFileSync(path.join(out, DATA_DIR, 'catalog/boxes.json'))), catalog.digest);
  assert.doesNotThrow(() => verifyStagedSite(out));
  assert.doesNotThrow(() => buildStagedSite({ source, hub }));
});

test('自由文本保持隐私校验：真实手机号与伪装成摘要的 64 位文本均被拒绝', (t) => {
  {
    const { source, hub, out } = makeFixture(t);
    const detailFile = path.join(source, 'stores/store-sh-001.json');
    const detail = readJson(detailFile);
    detail.notes = '联系人电话 13800138000';
    writeJson(detailFile, detail);
    assert.throws(() => writeStagedSite({ source, hub, out }), /疑似包含隐私内容（手机号）/);
    assert.ok(!fs.existsSync(out));
  }
  {
    // 自由文本里形似合法 sha256 且含手机号模式：不豁免。
    const { source, hub, out } = makeFixture(t);
    const cityFile = path.join(source, 'cities/shanghai.json');
    const city = readJson(cityFile);
    city.observations[0].notes = '摘要 5cde0a4802c95df55a14551977146da25f8bd70b4b002908389cfe796503fb11';
    fs.writeFileSync(cityFile, JSON.stringify(city, null, 2) + '\n');
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.cities.shanghai.sha256 = sha256(fs.readFileSync(cityFile));
    manifest.cities.shanghai.size = fs.statSync(cityFile).size;
    writeJson(path.join(source, 'manifest.json'), manifest);
    assert.throws(() => writeStagedSite({ source, hub, out }), /疑似包含隐私内容（手机号）/);
    assert.ok(!fs.existsSync(out));
  }
  {
    // manifest 中非明确摘要字段（如 version）即使形似 64 位摘要也不豁免。
    const { source, hub, out } = makeFixture(t);
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.version = '5cde0a4802c95df55a14551977146da25f8bd70b4b002908389cfe796503fb11';
    writeJson(path.join(source, 'manifest.json'), manifest);
    const cityFile = path.join(source, 'cities/shanghai.json');
    const city = readJson(cityFile);
    city.version = manifest.version;
    writeJson(cityFile, city);
    manifest.cities.shanghai.sha256 = sha256(fs.readFileSync(cityFile));
    manifest.cities.shanghai.size = fs.statSync(cityFile).size;
    writeJson(path.join(source, 'manifest.json'), manifest);
    const catalogFile = path.join(source, 'catalog/boxes.json');
    const catalog = readJson(catalogFile);
    catalog.version = manifest.version;
    writeJson(catalogFile, catalog);
    manifest.catalog.sha256 = sha256(fs.readFileSync(catalogFile));
    writeJson(path.join(source, 'manifest.json'), manifest);
    assert.throws(() => writeStagedSite({ source, hub, out }), /疑似包含隐私内容（手机号）/);
  }
  {
    // 城市包内的 sha256 字段不属于 manifest 明确摘要路径，仍做隐私扫描。
    const { source, hub, out } = makeFixture(t);
    writeStagedSite({ source, hub, out });
    const cityFile = path.join(out, DATA_DIR, 'cities/shanghai.json');
    const city = readJson(cityFile);
    city.stores[0].sha256 = '5cde0a4802c95df55a14551977146da25f8bd70b4b002908389cfe796503fb11';
    fs.writeFileSync(cityFile, JSON.stringify(city, null, 2) + '\n');
    const manifestFile = path.join(out, DATA_DIR, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.cities.shanghai.sha256 = sha256(fs.readFileSync(cityFile));
    manifest.cities.shanghai.size = fs.statSync(cityFile).size;
    writeJson(manifestFile, manifest);
    assert.throws(() => verifyStagedSite(out), /疑似包含隐私内容（手机号）/);
  }
});

test('伪造/无效摘要仍被拒绝：不匹配、格式非法、篡改后 verify 失败', (t) => {
  {
    // 含手机号模式但格式非 64 位小写十六进制：格式校验拒绝。
    const { source, hub, out } = makeFixture(t);
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.cities.shanghai.sha256 = '5CDE0A4802C95DF55A14551977146DA25F8BD70B4B002908389CFE796503FB11';
    writeJson(path.join(source, 'manifest.json'), manifest);
    assert.throws(() => writeStagedSite({ source, hub, out }), /sha256 不合法/);
    assert.ok(!fs.existsSync(out));
  }
  {
    // 64 位合法格式但并非真实校验和（伪造摘要）：校验和比对拒绝。
    const { source, hub, out } = makeFixture(t);
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.cities.shanghai.sha256 = '5cde0a4802c95df55a14551977146da25f8bd70b4b002908389cfe796503fb11';
    writeJson(path.join(source, 'manifest.json'), manifest);
    assert.throws(() => writeStagedSite({ source, hub, out }), /sha256 不一致/);
    assert.ok(!fs.existsSync(out));
  }
  {
    // 合法打包后把门店详情改成真实手机号：verify 仍以隐私扫描拒绝。
    const { source, hub, out } = makeFixture(t);
    writeStagedSite({ source, hub, out });
    const detailFile = path.join(out, DATA_DIR, 'stores/store-sh-001.json');
    const detail = readJson(detailFile);
    detail.notes = '联系人 13800138000';
    writeJson(detailFile, detail);
    assert.throws(() => verifyStagedSite(out), /疑似包含隐私内容（手机号）/);
  }
  {
    // 合法打包后把城市包内容篡改为带手机号模式的内容：verify 以校验和不匹配拒绝。
    const { source, hub, out } = makeFixture(t);
    findPhonePatternDigest(source, 'city');
    writeStagedSite({ source, hub, out });
    const cityFile = path.join(out, DATA_DIR, 'cities/shanghai.json');
    const city = readJson(cityFile);
    city.stores[0].name = '联系人 13800138000';
    writeJson(cityFile, city);
    assert.throws(() => verifyStagedSite(out), /校验和不匹配/);
  }
  {
    // manifest 摘要被篡改成另一枚含手机号模式的 64 位值：verify 拒绝。
    const { source, hub, out } = makeFixture(t);
    const digest = findPhonePatternDigest(source, 'city').digest;
    writeStagedSite({ source, hub, out });
    const manifestFile = path.join(out, DATA_DIR, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.cities.shanghai.sha256 = digest === '5cde0a4802c95df55a14551977146da25f8bd70b4b002908389cfe796503fb11'
      ? '719d90d3ee2aa3f251a6dae44bce8e64a858c06acd190eb98e6e28dfa614aeb4'
      : '5cde0a4802c95df55a14551977146da25f8bd70b4b002908389cfe796503fb11';
    writeJson(manifestFile, manifest);
    assert.throws(() => verifyStagedSite(out), /校验和不匹配/);
  }
});
