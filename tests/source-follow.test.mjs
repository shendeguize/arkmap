import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  canonicalizeUrl,
  isManualOnlyHost,
  isTrustedHost,
  runSourceFollow,
  validatePublicSourceUrl,
} from '../scripts/research/source-follow.mjs';
import { validateData } from '../scripts/lib/validate.mjs';
import { loadData } from '../scripts/lib/io.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/research/source-follow.mjs');
const NOW = new Date('2026-12-27T12:00:00Z');

function makeRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-source-follow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'schemas'), path.join(dir, 'schemas'), { recursive: true });
  return dir;
}

function nextObservationIdFor(root, prefix = 'sh') {
  let max = 0;
  const re = new RegExp(`^obs-${prefix}-(\\d+)$`);
  for (const name of fs.readdirSync(path.join(root, 'data/observations'))) {
    if (!name.endsWith('.json')) continue;
    const m = name.slice(0, -5).match(re);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `obs-${prefix}-${String(max + 1).padStart(3, '0')}`;
}

// 与 follow.mjs 一致：跳过人工核验平台，仅统计可自动抓取的规范化来源 URL。
function autoStoreUrls(root) {
  const urls = new Set();
  for (const name of fs.readdirSync(path.join(root, 'data/stores'))) {
    if (!name.endsWith('.json')) continue;
    const store = JSON.parse(fs.readFileSync(path.join(root, 'data/stores', name), 'utf8'));
    for (const source of store.sources || []) {
      let parsed;
      try {
        parsed = new URL(source.url);
      } catch {
        continue;
      }
      if (isManualOnlyHost(parsed.hostname)) continue;
      const check = validatePublicSourceUrl(source.url);
      if (check.ok) urls.add(check.url);
    }
  }
  return [...urls];
}

function writeBatch(dir, name, candidates) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify({ candidates }, null, 2) + '\n');
  return file;
}

function candidate(overrides = {}) {
  return {
    store_id: 'store-sh-001',
    product_types: ['official_goods'],
    box_ids: [],
    observed_at: '2026-12-26',
    source: {
      type: 'news_article',
      title: '公开来源线索',
      url: 'https://www.thepaper.cn/newsDetail_forward_99999999',
      author: '公开作者',
      published_at: '2026-12-26',
      note: '仅用于离线测试',
    },
    notes: '离线测试候选',
    ...overrides,
  };
}

test('来源 URL 校验：仅受信公开 https 域名，拒绝 http/凭据/非白名单/追踪参数规范化', () => {
  assert.equal(isTrustedHost('www.thepaper.cn'), true);
  assert.equal(isTrustedHost('evil.example.com'), false);
  assert.equal(validatePublicSourceUrl('https://www.thepaper.cn/newsDetail_forward_1').ok, true);
  assert.equal(validatePublicSourceUrl('http://www.thepaper.cn/newsDetail_forward_1').ok, false);
  assert.equal(validatePublicSourceUrl('https://user:pass@www.thepaper.cn/a').ok, false);
  assert.equal(validatePublicSourceUrl('https://www.thepaper.cn:8443/a').ok, false);
  assert.equal(validatePublicSourceUrl('https://evil.example.com/a').ok, false);
  assert.equal(validatePublicSourceUrl('https://weibo.com.evil.example/a').ok, false);
  assert.equal(validatePublicSourceUrl('javascript:alert(1)').ok, false);
  const normalized = canonicalizeUrl(
    'https://www.bilibili.com/video/BV1xx/?utm_source=share&spm_id_from=1&b=2&a=1#frag'
  );
  assert.equal(normalized, 'https://www.bilibili.com/video/BV1xx?a=1&b=2');
});

test('dry-run：合法候选仅进入计划，不写入 data/ 且不修改门店/盒号', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  writeBatch(input, 'batch.json', [candidate()]);
  const beforeStores = fs.readFileSync(path.join(root, 'data/stores/store-sh-001.json'), 'utf8');
  const beforeObs = fs.readdirSync(path.join(root, 'data/observations')).sort();
  const expectedId = nextObservationIdFor(root);
  const report = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(report.mode, 'dry-run');
  assert.equal(report.scanned, 1);
  assert.equal(report.accepted, 1);
  assert.equal(report.applied, 0);
  assert.equal(report.planned[0].id, expectedId);
  assert.deepEqual(fs.readdirSync(path.join(root, 'data/observations')).sort(), beforeObs);
  assert.equal(fs.readFileSync(path.join(root, 'data/stores/store-sh-001.json'), 'utf8'), beforeStores);
});

test('apply：追加 community-reported 目击并通过现有数据校验，二次运行幂等', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  writeBatch(input, 'batch.json', [candidate()]);
  const expectedId = nextObservationIdFor(root);
  const report = runSourceFollow({ root, input, apply: true, now: NOW });
  assert.equal(report.accepted, 1);
  assert.equal(report.applied, 1);
  const file = path.join(root, 'data/observations', `${expectedId}.json`);
  const obs = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(obs.id, expectedId);
  assert.equal(obs.store_id, 'store-sh-001');
  assert.equal(obs.verification, 'community-reported');
  assert.equal(obs.freshness, 'recent');
  assert.equal(obs.source_url, 'https://www.thepaper.cn/newsDetail_forward_99999999');
  assert.equal(obs.product_types[0], 'official_goods');
  const validation = validateData(loadData(root), { root, now: NOW });
  assert.deepEqual(validation.errors, []);

  const second = runSourceFollow({ root, input, apply: true, now: NOW });
  assert.equal(second.accepted, 0);
  assert.equal(second.applied, 0);
  assert.equal(second.duplicates.length, 1);
  assert.match(second.duplicates[0].reason, /来源链接已存在/);
});

test('去重：现有 URL（含追踪参数）、批内 URL、现有与批内 门店/日期/商品组合', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  writeBatch(input, 'batch.json', [
    // 现有来源链接，仅多了 utm 参数与结尾斜杠，应规范化后判重
    candidate({
      source: {
        type: 'news_article',
        title: '重复来源',
        url: 'https://www.jiemian.com/article/11984362.html/?utm_source=test#top',
      },
    }),
    // 批内第一条有效候选
    candidate(),
    // 批内重复 URL
    candidate({
      source: {
        type: 'news_article',
        title: '批内重复',
        url: 'https://www.thepaper.cn/newsDetail_forward_99999999?spm=1',
      },
    }),
    // 与现有 obs-sh-001 同门店/日期/商品组合，但 URL 不同
    candidate({
      store_id: 'store-sh-001',
      observed_at: '2024-09-12',
      product_types: ['official_goods'],
      box_ids: [],
      source: {
        type: 'news_article',
        title: '组合重复',
        url: 'https://www.thepaper.cn/newsDetail_forward_88888888',
      },
    }),
  ]);
  const report = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(report.accepted, 1);
  assert.equal(report.duplicates.length, 3);
  assert.match(report.duplicates[0].reason, /已存在于现有数据/);
  assert.match(report.duplicates[1].reason, /批内重复来源/);
  assert.match(report.duplicates[2].reason, /组合已存在/);
});

test('拒绝：非白名单/非 https/隐私/非法日期/未知门店盒号/字段超长', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  const base = candidate().source;
  writeBatch(input, 'batch.json', [
    candidate({ source: { ...base, url: 'https://evil.example.com/a' } }),
    candidate({ source: { ...base, url: 'http://www.thepaper.cn/a' } }),
    candidate({ notes: '联系人电话 13800138000' }),
    candidate({ source: { ...base, title: '联系 test@example.com' } }),
    candidate({ observed_at: '2026-02-30' }),
    candidate({ observed_at: '2027-01-01' }),
    candidate({ store_id: 'store-sh-999' }),
    candidate({ box_ids: ['box-not-exist'] }),
    candidate({ store_id: undefined, store_name: '不存在的门店XYZ' }),
    candidate({ product_types: [] }),
    candidate({ product_types: ['invalid'] }),
    candidate({ source: { ...base, type: 'invalid' } }),
    candidate({ source: { ...base, url: 'https://www.thepaper.cn/' + 'a'.repeat(520) } }),
    null,
  ]);
  const report = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(report.accepted, 0);
  assert.equal(report.rejected.length, 14);
  const reasons = report.rejected.map((r) => r.reason).join('\n');
  assert.match(reasons, /白名单/);
  assert.match(reasons, /https/);
  assert.match(reasons, /隐私/);
  assert.match(reasons, /observed_at/);
  assert.match(reasons, /晚于今天/);
  assert.match(reasons, /门店不存在/);
  assert.match(reasons, /未知盒号/);
  assert.match(reasons, /找不到匹配门店/);
  assert.match(reasons, /product_types/);
  assert.match(reasons, /source.type/);
  assert.match(reasons, /500/);
  assert.match(reasons, /JSON 对象/);
});

test('门店按名称唯一匹配与盒号规范化，batch 顺序稳定生成递增 ID', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  writeBatch(input, 'batch.json', [
    candidate({
      store_id: undefined,
      store_name: '三月兽（百联ZX创趣场店）',
      box_nos: ['52'],
      product_types: ['pass'],
      source: {
        type: 'official_account',
        title: '盒号目击',
        url: 'https://weibo.com/6415159095/ABC123',
      },
    }),
    candidate({
      store_id: 'store-sh-002',
      observed_at: '2026-12-01',
      source: {
        type: 'web_note',
        title: '第二条线索',
        url: 'https://www.bilibili.com/video/BV1test123/',
      },
    }),
  ]);
  const firstId = nextObservationIdFor(root);
  const secondId = firstId.replace(/\d+$/, (n) => String(Number(n) + 1).padStart(3, '0'));
  const report = runSourceFollow({ root, input, apply: true, now: NOW });
  assert.equal(report.accepted, 2);
  assert.equal(report.planned[0].id, firstId);
  assert.equal(report.planned[1].id, secondId);
  const first = JSON.parse(fs.readFileSync(path.join(root, 'data/observations', `${firstId}.json`), 'utf8'));
  assert.equal(first.store_id, 'store-sh-001');
  assert.deepEqual(first.box_ids, ['box-pass-52']);
  const second = JSON.parse(fs.readFileSync(path.join(root, 'data/observations', `${secondId}.json`), 'utf8'));
  assert.equal(second.freshness, 'confirm-before-visit');
  const validation = validateData(loadData(root), { root, now: NOW });
  assert.deepEqual(validation.errors, []);
});

test('CLI：--dry-run 输出报告不落盘，--apply --report 在临时副本中生效', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  writeBatch(input, 'batch.json', [candidate()]);
  const expectedId = nextObservationIdFor(root);
  const out = execFileSync(
    process.execPath,
    [SCRIPT, '--root', root, '--input', input, '--dry-run', '--now', NOW.toISOString()],
    { encoding: 'utf8' }
  );
  const report = JSON.parse(out);
  assert.equal(report.mode, 'dry-run');
  assert.equal(report.accepted, 1);
  assert.equal(fs.existsSync(path.join(root, 'data/observations', `${expectedId}.json`)), false);

  const reportFile = path.join(root, 'report.json');
  execFileSync(
    process.execPath,
    [SCRIPT, '--root', root, '--input', input, '--apply', '--report', reportFile, '--now', NOW.toISOString()],
    { encoding: 'utf8' }
  );
  const saved = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(saved.mode, 'apply');
  assert.equal(saved.applied, 1);
  assert.equal(fs.existsSync(path.join(root, 'data/observations', `${expectedId}.json`)), true);
});

test('工作流护栏：只读权限、受信来源、无密钥、无自动发布/写入/提交', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github/workflows/source-follow.yml'), 'utf8');
  assert.match(text, /^permissions:\n  contents: read$/m);
  const job = text.slice(text.indexOf('jobs:'));
  assert.match(job, /permissions:\n      contents: read/);
  assert.doesNotMatch(text, /contents:\s*write|issues:\s*write|actions:\s*write|pull-requests:\s*write/);
  assert.doesNotMatch(text, /secrets\.|GITHUB_TOKEN|GH_TOKEN/);
  assert.doesNotMatch(text, /git (push|commit)|gh workflow|gh issue|gh pr|create-pull-request|publish|deploy/i);
  assert.doesNotMatch(text, /pull_request_target|pull_request:/);
  assert.doesNotMatch(text, /--apply/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /node scripts\/research\/source-follow\.mjs --input scripts\/research\/follow-inbox --dry-run/);
  assert.match(text, /timeout-minutes: 5/);
  assert.match(text, /concurrency:\n  group: source-follow/);
});

test('工作流依赖：全新 runner 在运行脚本前以 npm ci --ignore-scripts 安装锁定依赖，不加权限/密钥', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github/workflows/source-follow.yml'), 'utf8');
  assert.match(text, /run: npm ci --ignore-scripts/);
  assert.match(text, /node-version: 24/);
  const installAt = text.indexOf('npm ci --ignore-scripts');
  const followAt = text.indexOf('node scripts/research/follow.mjs');
  const sourceAt = text.indexOf('node scripts/research/source-follow.mjs');
  assert.ok(installAt > 0 && followAt > installAt && sourceAt > installAt);
  assert.ok(installAt < text.indexOf('Restore discovery cursor'));
  assert.doesNotMatch(text, /npm install|npm i\b|npx |yarn |pnpm /);
  assert.doesNotMatch(text, /contents:\s*write|issues:\s*write|actions:\s*write|pull-requests:\s*write|id-token:\s*write/);
  assert.doesNotMatch(text, /secrets\.|GITHUB_TOKEN|GH_TOKEN/);
  // 锁定依赖存在，clean checkout 可直接 npm ci
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.ok(lock.lockfileVersion >= 2);
  assert.ok(lock.packages && lock.packages['node_modules/ajv']);
  assert.ok(lock.packages && lock.packages['node_modules/ajv-formats']);
});

// ---- 自动发现（follow.mjs）离线测试 ----

import {
  DEFAULTS,
  OFFICIAL_ENDPOINTS,
  fetchPublicPage,
  matchKeywords,
  parseOfficialNews,
  runDiscovery,
} from '../scripts/research/follow.mjs';

function makeDiscoverRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-follow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'schemas'), path.join(dir, 'schemas'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts/research/follow-inbox'), { recursive: true });
  return dir;
}

function officialHtml(items) {
  const json = JSON.stringify({ LATEST: { list: items } });
  return `<html><script>self.__next_f.push([1,"e:${json.replace(/"/g, '\\"')}"])</script></html>`;
}

function mockResponse({ status = 200, body = '' }) {
  const buf = Buffer.from(body, 'utf8');
  return {
    status,
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: new Uint8Array(buf) };
          },
          async cancel() {},
        };
      },
    },
  };
}

test('官方端点硬编码且只允许可信域名，解析内嵌 LATEST.list 与关键词匹配', () => {
  assert.equal(OFFICIAL_ENDPOINTS.length, 1);
  assert.equal(OFFICIAL_ENDPOINTS[0].url, 'https://ak.hypergryph.com/news');
  assert.equal(OFFICIAL_ENDPOINTS[0].host, 'ak.hypergryph.com');
  assert.ok(OFFICIAL_ENDPOINTS[0].maxBytes <= 1024 * 1024);
  assert.ok(OFFICIAL_ENDPOINTS[0].timeoutMs <= 10000);
  const html = officialHtml([
    { cid: '8560', title: '通行认证 56.0 线下门店开售 &amp; 快闪', displayTime: 1796184000, brief: '活动说明' },
    { cid: '8560', title: '重复条目', displayTime: 1796184000, brief: '' },
    { cid: '100', title: '普通公告', displayTime: 1796184000, brief: '与周边无关' },
    { cid: 'bad', title: '非法 ID' },
    { cid: '101', title: '' },
  ]);
  const items = parseOfficialNews(html);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, '8560');
  assert.equal(items[0].url, 'https://ak.hypergryph.com/news/8560');
  assert.match(items[0].title, /通行认证 56.0 线下门店开售 & 快闪/);
  assert.equal(items[0].published_at, new Date(1796184000 * 1000).toISOString().slice(0, 10));
  assert.deepEqual(parseOfficialNews('<html>no data</html>'), []);
  assert.deepEqual(parseOfficialNews(''), []);
  assert.deepEqual(matchKeywords('通行认证 线下快闪', ['通行认证', '周边']), ['通行认证']);
  assert.deepEqual(matchKeywords('无关内容', ['周边']), []);
});

test('官方关键词别名带上下文：通行证盒号/再贩再版命中，交通通行证、其他 IP 与无关图书再版不命中', () => {
  const endpoint = OFFICIAL_ENDPOINTS[0];
  const match = (text) => matchKeywords(text, endpoint.keywords, endpoint.contextualKeywords);
  // 正例：与小程序搜索别名一致，覆盖仓库内真实来源措辞
  assert.ok(match('百联ZX创趣场公告：AKIBA GO B1 通行证54.0等当日现货').includes('通行证'));
  assert.ok(match('通行认证 44.0 再贩').includes('再贩'));
  assert.ok(match('通行证 52.0 怪奇梦魇周边').includes('通行证'));
  assert.ok(match('通行证44.0再贩').includes('通行证'));
  assert.ok(match('通行证44.0再贩').includes('再贩'));
  assert.ok(match('通行证 44.0').includes('通行证'));
  assert.ok(match('明日方舟 盲盒亚克力挂件 再版').includes('再版'));
  // 反例：缺少盒号/相关商品上下文不得泛匹配
  assert.deepEqual(match('交通通行证办理指南'), []);
  assert.deepEqual(match('电子通行证 123 使用说明'), []);
  assert.deepEqual(match('交通通行证 44.0 办理指南'), []);
  assert.deepEqual(match('《普通图书》再版说明'), []);
  assert.deepEqual(match('再贩活动通知'), []);
  // 反例：其他 IP 周边/通行证不得仅凭泛词命中
  assert.deepEqual(match('原神周边 新品上市'), []);
  assert.deepEqual(match('原神 通行证 44.0 上线'), []);
  assert.deepEqual(match('王者荣耀通行证 54.0 当日现货'), []);
  assert.deepEqual(match('初音未来 盲盒 亚克力挂件 再贩'), []);
  // 其他 IP 同时有明日方舟明确上下文时仍命中
  assert.ok(match('明日方舟 × 原神 周边 再贩').includes('周边'));
  // 旧关键词行为保持不变
  assert.ok(match('通行认证 线下快闪').includes('通行认证'));
  assert.deepEqual(match('普通公告'), []);
});

test('官方关键词：复刻区分纯游戏内活动与实体周边/混合公告，按真实 discovery 标题+brief 判定', async (t) => {
  const endpoint = OFFICIAL_ENDPOINTS[0];
  const match = (text) => matchKeywords(text, endpoint.keywords, endpoint.contextualKeywords);
  // 反例：纯游戏内活动复刻（含虚拟商店补货）不得仅凭“复刻”命中
  assert.deepEqual(
    match('《明日方舟》制作组通讯#72期 本期通讯包含后续版本活动安排，复刻活动即将开启，游戏内商店补货'),
    []
  );
  assert.deepEqual(
    match('[活动预告]SideStory「未许之地」复刻即将开启 活动期间游戏内虚拟商店将开放限时补货与礼包'),
    []
  );
  // 正例：实体周边复刻、混合公告、通行认证仍命中
  assert.ok(match('朝陇山 线下门店 周边复刻 开售').includes('复刻'));
  assert.ok(match('明日方舟 实体周边 复刻 现货到店').includes('复刻'));
  assert.ok(match('《明日方舟》制作组通讯#72期 游戏内活动复刻，同步线下快闪店周边复刻').includes('复刻'));
  assert.ok(match('通行认证 44.0 复刻 门店开售').includes('通行认证'));

  // 按真实 discovery 内嵌 LATEST.list 格式跑完整发现流程
  const root = makeDiscoverRoot(t);
  const html = officialHtml([
    {
      cid: '2804',
      title: '《明日方舟》制作组通讯#72期',
      displayTime: 1796184000,
      brief: '本期制作组通讯包含后续版本活动安排，复刻活动即将开启，游戏内商店补货。',
    },
    {
      cid: '4912',
      title: '[活动预告]SideStory「未许之地」复刻即将开启',
      displayTime: 1796185000,
      brief: '活动期间游戏内虚拟商店将开放限时补货，完成关卡可获得奖励。',
    },
    {
      cid: '5001',
      title: '朝陇山 线下门店 周边复刻 即将开售',
      displayTime: 1796186000,
      brief: '实体周边复刻，到店现货。',
    },
    {
      cid: '5002',
      title: '《明日方舟》制作组通讯#73期',
      displayTime: 1796187000,
      brief: '游戏内活动复刻，同步线下快闪店周边复刻。',
    },
    {
      cid: '5003',
      title: '通行认证 56.0 线下门店开售',
      displayTime: 1796188000,
      brief: '快闪活动',
    },
  ]);
  const report = await runDiscovery({
    root,
    cursorPath: path.join(root, '.follow-cursor/state.json'),
    fetchImpl: async () => mockResponse({ status: 200, body: html }),
    minIntervalMs: 0,
    maxStoreUrls: 0,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  const urls = report.candidates.map((c) => c.url).sort();
  assert.deepEqual(urls, [
    'https://ak.hypergryph.com/news/5001',
    'https://ak.hypergryph.com/news/5002',
    'https://ak.hypergryph.com/news/5003',
  ]);
});

test('fetchPublicPage：禁止重定向、拒绝非 200/超时/超限，正常响应返回哈希', async () => {
  const redirect = await fetchPublicPage('https://ak.hypergryph.com/news', {
    fetchImpl: async () => mockResponse({ status: 302, body: '' }),
  });
  assert.equal(redirect.ok, false);
  assert.match(redirect.reason, /redirect/);
  const notFound = await fetchPublicPage('https://ak.hypergryph.com/news', {
    fetchImpl: async () => mockResponse({ status: 404, body: '' }),
  });
  assert.equal(notFound.ok, false);
  assert.match(notFound.reason, /404/);
  const timeout = await fetchPublicPage('https://ak.hypergryph.com/news', {
    fetchImpl: async () => {
      const err = new Error('aborted');
      err.name = 'TimeoutError';
      throw err;
    },
  });
  assert.equal(timeout.ok, false);
  assert.match(timeout.reason, /timeout/);
  const tooBig = await fetchPublicPage('https://ak.hypergryph.com/news', {
    maxBytes: 4,
    fetchImpl: async () => mockResponse({ status: 200, body: '0123456789' }),
  });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.reason, /大小上限/);
  const ok = await fetchPublicPage('https://ak.hypergryph.com/news', {
    fetchImpl: async () => mockResponse({ status: 200, body: officialHtml([{ cid: '1', title: '通行认证' }]) }),
  });
  assert.equal(ok.ok, true);
  assert.match(ok.hash, /^[0-9a-f]{64}$/);
});

test('runDiscovery：增量发现公开候选、链接去重、内容变更、6h 游标与频率限制', async (t) => {
  const root = makeDiscoverRoot(t);
  const cursorPath = path.join(root, '.follow-cursor/state.json');
  const outputPath = path.join(root, 'out/candidates.json');
  let calls = [];
  let page = officialHtml([
    { cid: '8560', title: '通行认证 56.0 线下门店开售', displayTime: 1796184000, brief: '快闪活动' },
    { cid: '100', title: '普通公告', displayTime: 1796184000, brief: '无关' },
  ]);
  let storeBody = 'store page v1';
  const fetchImpl = async (url, init) => {
    calls.push({ url, redirect: init.redirect });
    if (url === 'https://ak.hypergryph.com/news') return mockResponse({ status: 200, body: page });
    return mockResponse({ status: 200, body: `${storeBody}:${url}` });
  };
  const autoCount = autoStoreUrls(root).length;
  const first = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls: autoCount,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(first.candidates.length, 1);
  assert.equal(first.candidates[0].url, 'https://ak.hypergryph.com/news/8560');
  assert.equal(first.candidates[0].change, 'new');
  assert.equal(first.candidates[0].first_seen, true);
  assert.equal(first.changes.length, autoCount);
  assert.ok(first.changes.every((c) => c.status === 'new'));
  assert.ok(calls.every((c) => c.redirect === 'manual'));
  assert.ok(calls.length <= autoCount + 1);
  const saved = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  assert.equal(saved.candidates.length, 1);
  assert.equal(fs.existsSync(cursorPath), true);

  // 6 小时内再次运行：全部跳过，不发起请求
  calls = [];
  const throttled = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls: autoCount,
    now: new Date('2026-12-27T13:00:00Z'),
  });
  assert.equal(calls.length, 0);
  assert.equal(throttled.requests, 0);
  assert.ok(throttled.skipped.length >= 1);

  // 超过 6 小时：标题变化产出 title_changed 候选，未变的不重复，门店页面变化标记 changed
  storeBody = 'store page v2';
  page = officialHtml([
    { cid: '8560', title: '通行认证 56.0 线下门店开售（更新）', displayTime: 1796184000, brief: '快闪活动' },
    { cid: '8561', title: '新增快闪活动', displayTime: 1796185000, brief: '周边' },
  ]);
  calls = [];
  const second = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls: autoCount,
    now: new Date('2026-12-27T18:30:00Z'),
  });
  assert.ok(calls.length <= autoCount + 1);
  assert.equal(second.candidates.length, 2);
  assert.ok(second.candidates.some((c) => c.url.endsWith('/8560') && c.change === 'title_changed'));
  assert.ok(second.candidates.some((c) => c.url.endsWith('/8561') && c.change === 'new'));
  assert.equal(second.changes.length, autoCount);
  assert.ok(second.changes.every((c) => c.status === 'changed'));
});

test('runDiscovery：现有来源已收录 URL 不重复产出，受限来源仅手动收件箱，私人收件箱文件被忽略', async (t) => {
  const root = makeDiscoverRoot(t);
  const cursorPath = path.join(root, '.follow-cursor/state.json');
  const html = officialHtml([
    { cid: '1', title: '通行认证 56.0', displayTime: 1796184000, brief: '门店' },
  ]);
  // 把官网新闻链接加入现有数据来源，模拟已收录
  const storeFile = path.join(root, 'data/stores/store-sh-001.json');
  const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
  store.sources.push({
    type: 'official_site',
    title: '明日方舟官网情报中心',
    url: 'https://ak.hypergryph.com/news/1',
    accessed_at: '2026-12-26',
  });
  fs.writeFileSync(storeFile, JSON.stringify(store, null, 2) + '\n');
  const report = await runDiscovery({
    root,
    cursorPath,
    fetchImpl: async () => mockResponse({ status: 200, body: html }),
    minIntervalMs: 0,
    maxStoreUrls: 0,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(report.candidates.length, 0);
  assert.equal(report.changes.length, 0);

  // 私人收件箱文件与受限来源 JSON 不参与自动发现，也不会被 source-follow 读取
  const inbox = path.join(root, 'scripts/research/follow-inbox');
  const privateFile = path.join(inbox, 'notes.private.json');
  fs.writeFileSync(privateFile, JSON.stringify({ candidates: [candidate({ notes: '私人内容' })] }));
  const normalFile = path.join(inbox, 'manual.json');
  fs.writeFileSync(normalFile, JSON.stringify({ candidates: [] }));
  const followReport = runSourceFollow({ root, input: inbox, apply: false, now: NOW });
  assert.equal(followReport.scanned, 0);
  assert.equal(followReport.accepted, 0);
  const report2 = await runDiscovery({
    root,
    cursorPath: path.join(root, '.follow-cursor/state2.json'),
    fetchImpl: async () => mockResponse({ status: 200, body: html }),
    minIntervalMs: 0,
    maxStoreUrls: 0,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(report2.candidates.length, 0);
});

test('工作流护栏（发现）：6h 定时、只读权限、cache 游标、artifact 候选、无密钥/写入/自动发布', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github/workflows/source-follow.yml'), 'utf8');
  assert.match(text, /cron: "30 \*\/6 \* \* \*"/);
  assert.match(text, /permissions:\n  contents: read/);
  assert.doesNotMatch(text, /contents:\s*write|issues:\s*write|actions:\s*write|pull-requests:\s*write/);
  assert.doesNotMatch(text, /secrets\.|GITHUB_TOKEN|GH_TOKEN/);
  assert.doesNotMatch(text, /git (push|commit)|gh workflow|gh issue|gh pr|create-pull-request|publish|deploy/i);
  assert.doesNotMatch(text, /--apply|--input\s+\S+\.private\.json/);
  assert.match(text, /actions\/cache\/restore@v4/);
  assert.match(text, /actions\/cache\/save@v4/);
  assert.match(text, /actions\/upload-artifact@v4/);
  assert.match(text, /--min-interval-hours 6/);
  assert.match(text, /--min-interval-ms 1500/);
  assert.match(text, /--max-store-urls 20/);
  assert.match(text, /node scripts\/research\/follow\.mjs/);
  assert.doesNotMatch(text, /run:.*https?:\/\//);
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(ignore, /follow-inbox\/\*\.private\.json/);
  assert.match(ignore, /\.follow-cursor\//);
});

test('runDiscovery：最久未查优先轮转、403 进入人工受限不自动重试、覆盖统计', async (t) => {
  const root = makeDiscoverRoot(t);
  const cursorPath = path.join(root, '.follow-cursor/state.json');
  const outputPath = path.join(root, 'out/candidates.json');
  const storeUrls = autoStoreUrls(root);
  const uniqueCount = storeUrls.length;
  assert.ok(storeUrls.every((u) => !isManualOnlyHost(new URL(u).hostname)), '人工核验平台不得进入自动抓取列表');
  let calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('baike.baidu.com')) return mockResponse({ status: 403, body: 'forbidden' });
    return mockResponse({ status: 200, body: `page:${url}` });
  };
  const first = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls: uniqueCount,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  // 上限覆盖全部可自动抓取的唯一门店来源 + 1 个官方端点，不遗漏
  assert.equal(first.coverage.store_urls_total, uniqueCount);
  assert.equal(first.coverage.store_urls_fetched, uniqueCount);
  assert.equal(first.restricted.length, 1);
  assert.match(first.restricted[0].url, /baike\.baidu\.com/);
  assert.equal(first.coverage.store_urls_restricted, 1);
  assert.equal(first.coverage.store_urls_remaining, 0);
  assert.equal(first.coverage.official_endpoints_ok, 1);
  assert.ok(calls.length <= uniqueCount + 1);

  // 超过 6 小时后再次运行：403 受限来源不再请求，其余轮转；先最久未查排序稳定
  calls = [];
  const second = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls: uniqueCount,
    now: new Date('2026-12-27T18:30:00Z'),
  });
  assert.ok(calls.every((u) => !u.includes('baike.baidu.com')));
  assert.equal(second.restricted.length, 0);
  assert.equal(second.coverage.store_urls_fetched, uniqueCount - 1);
  assert.equal(second.coverage.store_urls_restricted, 1);
  assert.equal(second.coverage.store_urls_remaining, 0);
  const saved = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
  assert.equal(saved.sources['store:https://baike.baidu.com/item/%E8%BF%AA%E7%BE%8EM%C2%B3/69854180'].restricted, true);
});

test('runDiscovery：默认上限 20 轮换 21 个来源，首轮 20、次轮补漏 1 个，403 不重试', async (t) => {
  assert.equal(DEFAULTS.maxStoreUrls, 20);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-follow-21-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'data/stores'), { recursive: true });
  const sources = [
    { type: 'web_note', title: '403 来源', url: 'https://baike.baidu.com/item/mock-403', accessed_at: '2026-12-26' },
    ...Array.from({ length: 20 }, (_, i) => ({
      type: 'web_note',
      title: `公开来源 ${i}`,
      url: `https://www.thepaper.cn/newsDetail_forward_${1000 + i}`,
      accessed_at: '2026-12-26',
    })),
  ];
  fs.writeFileSync(
    path.join(dir, 'data/stores/store-mock-001.json'),
    JSON.stringify({ id: 'store-mock-001', sources }, null, 2) + '\n'
  );
  const storeUrls = autoStoreUrls(dir);
  assert.equal(storeUrls.length, 21);
  const cursorPath = path.join(dir, '.follow-cursor/state.json');
  const outputPath = path.join(dir, 'out/candidates.json');
  const officialUrl = OFFICIAL_ENDPOINTS[0].url;
  let calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('baike.baidu.com')) return mockResponse({ status: 403, body: 'forbidden' });
    if (url === officialUrl) return mockResponse({ status: 200, body: officialHtml([]) });
    return mockResponse({ status: 200, body: `page:${url}` });
  };

  const first = await runDiscovery({
    root: dir,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  const firstStoreCalls = calls.filter((url) => url !== officialUrl);
  assert.equal(first.coverage.store_urls_total, 21);
  assert.equal(first.coverage.store_urls_fetched, 20, '默认上限 20 首轮只抓取 20 个来源');
  assert.equal(first.coverage.store_urls_remaining, 1);
  assert.equal(first.coverage.store_urls_never_checked, 1);
  assert.equal(first.restricted.length, 1);
  assert.match(first.restricted[0].url, /baike\.baidu\.com/);
  assert.equal(firstStoreCalls.length, 20);
  const missed = storeUrls.find((url) => !firstStoreCalls.includes(url));
  assert.ok(missed, '21 个来源中应有 1 个在首轮未抓取');

  // 同一 6 小时窗口内再次运行：已查来源按最小间隔跳过，只补漏首轮未抓取的 1 个。
  calls = [];
  const second = await runDiscovery({
    root: dir,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    now: new Date('2026-12-27T13:00:00Z'),
  });
  const secondStoreCalls = calls.filter((url) => url !== officialUrl);
  assert.deepEqual(secondStoreCalls, [missed], '次轮应只抓取首轮漏掉的 1 个来源');
  assert.ok(secondStoreCalls.every((url) => !url.includes('baike.baidu.com')), '403 受限来源不重试');
  assert.equal(second.restricted.length, 0);
  assert.equal(second.coverage.store_urls_fetched, 1);
  assert.equal(second.coverage.store_urls_remaining, 19);
  assert.equal(second.coverage.store_urls_restricted, 1);
  assert.equal(second.coverage.store_urls_never_checked, 0);
  const saved = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
  assert.equal(saved.sources['store:https://baike.baidu.com/item/mock-403'].restricted, true);
});

test('runDiscovery：跟进清单仅允许已核实且 auto_fetch 的受信来源，受限/未核实/未知账号不抓取', async (t) => {
  const root = makeDiscoverRoot(t);
  const manifestPath = path.join(root, 'scripts/research/follow-sources.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    version: 1,
    sources: [
      { id: 'ak-official', name: '官网', url: 'https://ak.hypergryph.com/news', status: 'verified', auto_fetch: true, reviewed_at: '2026-12-27', reviewer: 'maintainer', evidence_url: 'https://ak.hypergryph.com/news' },
      { id: 'unverified-account', name: '未核实账号', url: 'https://www.thepaper.cn/newsDetail_forward_1', status: 'pending', auto_fetch: true },
      { id: 'restricted-account', name: '受限账号', url: 'https://weibo.com/u/1', status: 'verified', auto_fetch: true, restricted: true, reviewed_at: '2026-12-27', reviewer: 'maintainer', evidence_url: 'https://weibo.com/u/1' },
      { id: 'untrusted-site', name: '非白名单', url: 'https://evil.example.com/feed', status: 'verified', auto_fetch: true, reviewed_at: '2026-12-27', reviewer: 'maintainer', evidence_url: 'https://evil.example.com/feed' },
    ],
  }, null, 2));
  let calls = [];
  const report = await runDiscovery({
    root,
    cursorPath: path.join(root, '.follow-cursor/state.json'),
    manifestPath,
    fetchImpl: async (url) => { calls.push(url); return mockResponse({ status: 200, body: officialHtml([{ cid: '9', title: '通行认证 线下门店', displayTime: 1796184000, brief: '' }]) }); },
    minIntervalMs: 0,
    maxStoreUrls: 0,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  assert.deepEqual(calls, ['https://ak.hypergryph.com/news']);
  assert.equal(report.candidates.length, 1);
  assert.equal(report.candidates[0].url, 'https://ak.hypergryph.com/news/9');
  const reasons = report.skipped.map((s) => `${s.source}:${s.reason}`).join('\n');
  assert.match(reasons, /unverified-account:unverified_account/);
  assert.match(reasons, /restricted-account:restricted_account/);
  assert.match(reasons, /untrusted-site:untrusted_host/);
  assert.equal(report.coverage.manifest_sources_total, 4);
  assert.equal(report.coverage.manifest_verified, 2);
  assert.equal(report.coverage.manifest_unverified, 1);
  assert.equal(report.coverage.manifest_restricted, 1);
});

test('source-follow：官网候选经人工补证据后允许导入，缺证据被拒；自动候选不直接发布', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  const base = {
    store_id: 'store-sh-001',
    product_types: ['official_goods'],
    box_ids: [],
    observed_at: '2026-12-22',
    source: {
      type: 'official_site',
      title: '《明日方舟》制作组通讯#72期',
      url: 'https://ak.hypergryph.com/news/2804',
      published_at: '2026-12-22',
      note: '官网情报中心公开页面，人工核对后导入',
    },
    notes: '人工复核：仅结构化事实与公开链接',
  };
  writeBatch(input, 'batch.json', [
    base,
    { ...base, observed_at: '2026-12-23', source: { ...base.source, url: 'https://ak.hypergryph.com/news/4912', published_at: undefined } },
    { ...base, observed_at: '2026-12-24', source: { ...base.source, url: 'https://ak.hypergryph.com/other' } },
  ]);
  const report = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(report.accepted, 1);
  assert.equal(report.rejected.length, 2);
  assert.match(report.rejected.map((r) => r.reason).join('\n'), /published_at/);
  assert.match(report.rejected.map((r) => r.reason).join('\n'), /\/news/);
  assert.equal(report.applied, 0);
  assert.equal(validatePublicSourceUrl('https://ak.hypergryph.com/news/2804').ok, true);
  assert.equal(validatePublicSourceUrl('https://ak.hypergryph.com/news').ok, true);
});

test('门店匹配：仅精确唯一名称（格式差异）绑定，模糊/包含名称拒绝，store_id 优先', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  const src = (n) => ({
    type: 'news_article',
    title: `来源 ${n}`,
    url: `https://www.thepaper.cn/newsDetail_forward_${n}`,
  });
  writeBatch(input, 'batch.json', [
    // 精确名称（空白、全半角括号、大小写差异）唯一绑定
    candidate({ store_id: undefined, store_name: ' 广博潮玩(静安大悦城店) ', source: src('7001') }),
    candidate({ store_id: undefined, store_name: 'goodslove（静安大悦城店）', source: src('7002') }),
    // 模糊/包含名称不得自动绑定
    candidate({ store_id: undefined, store_name: '广博潮玩（静安店）', source: src('7003') }),
    candidate({ store_id: undefined, store_name: '三月兽（百联店）', source: src('7004') }),
    candidate({ store_id: undefined, store_name: '百联ZX店', source: src('7005') }),
    // 已验证 store_id 优先：即使名称模糊或指向他店也按 ID 绑定
    candidate({ store_id: 'store-sh-029', store_name: '不存在的门店XYZ', observed_at: '2026-12-25', source: src('7006') }),
    candidate({ store_id: 'store-sh-001', store_name: '广博潮玩（静安大悦城店）', source: src('7007') }),
    // 指定城市但城市不符（当前仅 shanghai）同样拒绝
    candidate({ store_id: undefined, store_name: '广博潮玩（静安大悦城店）', city: 'beijing', source: src('7008') }),
  ]);
  const report = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(report.accepted, 4, JSON.stringify(report));
  assert.deepEqual(
    report.planned.map((p) => p.store_id),
    ['store-sh-029', 'store-sh-023', 'store-sh-029', 'store-sh-001']
  );
  assert.equal(report.rejected.length, 4);
  const reasons = report.rejected.map((r) => r.reason).join('\n');
  assert.match(reasons, /找不到匹配门店/);
});

test('门店匹配：同名歧义必须填写 store_id，不自动绑定', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  const storeDir = path.join(root, 'data/stores');
  const base = JSON.parse(fs.readFileSync(path.join(storeDir, 'store-sh-029.json'), 'utf8'));
  fs.writeFileSync(
    path.join(storeDir, 'store-sh-901.json'),
    JSON.stringify({ ...base, id: 'store-sh-901' }, null, 2) + '\n'
  );
  const src = (n) => ({
    type: 'news_article',
    title: `歧义 ${n}`,
    url: `https://www.thepaper.cn/newsDetail_forward_${n}`,
  });
  writeBatch(input, 'batch.json', [
    candidate({ store_id: undefined, store_name: base.name, source: src('7101') }),
    candidate({ store_id: 'store-sh-901', store_name: base.name, source: src('7102') }),
  ]);
  const report = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(report.accepted, 1);
  assert.equal(report.planned[0].store_id, 'store-sh-901');
  assert.equal(report.rejected.length, 1);
  assert.match(report.rejected[0].reason, /匹配到多家/);
});

test('日期：按上海自然日计算今天，边界时刻 observed_at 校验一致', (t) => {
  // 2026-12-27T16:30Z = 上海 2026-12-28 00:30
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  const src = (n) => ({
    type: 'news_article',
    title: `日期 ${n}`,
    url: `https://www.thepaper.cn/newsDetail_forward_${n}`,
  });
  writeBatch(input, 'batch.json', [
    candidate({ observed_at: '2026-12-28', source: src('7201') }),
    candidate({ observed_at: '2026-12-29', source: src('7202') }),
  ]);
  const shanghaiNextDay = runSourceFollow({
    root,
    input,
    apply: false,
    now: new Date('2026-12-27T16:30:00Z'),
  });
  assert.equal(shanghaiNextDay.accepted, 1);
  assert.equal(shanghaiNextDay.rejected.length, 1);
  assert.match(shanghaiNextDay.rejected[0].reason, /晚于今天/);
  assert.equal(shanghaiNextDay.planned[0].observed_at, '2026-12-28');

  // 2026-12-27T15:59:59Z = 上海 2026-12-27 23:59:59，12-28 仍为未来日期
  const shanghaiSameDay = runSourceFollow({
    root,
    input,
    apply: false,
    now: new Date('2026-12-27T15:59:59Z'),
  });
  assert.equal(shanghaiSameDay.accepted, 0);
  assert.equal(shanghaiSameDay.rejected.length, 2);
  assert.ok(shanghaiSameDay.rejected.every((r) => /晚于今天/.test(r.reason)));
});

// ---- 小红书/微信公众号人工核验笔记离线导入 ----


const XHS_URL = 'https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1';
const WX_URL = 'https://mp.weixin.qq.com/s/AbCdEfGh1234567890';

test('人工核验平台 URL：仅允许小红书 /explore/24位十六进制与公众号 /s/公开文章ID', () => {
  assert.equal(validatePublicSourceUrl(XHS_URL).ok, true);
  assert.equal(validatePublicSourceUrl(XHS_URL).url, XHS_URL);
  assert.equal(validatePublicSourceUrl('https://www.xiaohongshu.com/explore/65A1B2C3D4E5F6A7B8C9D0E1').url, XHS_URL);
  assert.equal(validatePublicSourceUrl(WX_URL).ok, true);
  assert.equal(validatePublicSourceUrl(WX_URL).url, WX_URL);
  // 带参数/片段/凭据/跳转/短链/非标准端口/非 https/其他路径或域名全部拒绝
  const rejected = [
    `${XHS_URL}?xsec_token=secret&utm_source=share`,
    `${XHS_URL}#frag`,
    `https://user:pass@www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1`,
    'https://www.xiaohongshu.com:8443/explore/65a1b2c3d4e5f6a7b8c9d0e1',
    'http://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1',
    'https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e', // 23 位
    'https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1g', // 非十六进制
    'https://www.xiaohongshu.com/discovery/item/65a1b2c3d4e5f6a7b8c9d0e1',
    'https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1/extra',
    'https://xhslink.com/a/abc',
    'https://xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1',
    'https://www.xiaohongshu.com.evil.example/explore/65a1b2c3d4e5f6a7b8c9d0e1',
    `${WX_URL}?scene=1&__biz=MzA&mid=1&idx=1&sn=abc#rd`,
    `${WX_URL}?share_token=abc`,
    'https://user:pass@mp.weixin.qq.com/s/AbCdEfGh1234567890',
    'http://mp.weixin.qq.com/s/AbCdEfGh1234567890',
    'https://mp.weixin.qq.com/s?__biz=MzA&mid=1&idx=1&sn=abc',
    'https://mp.weixin.qq.com/s/',
    'https://mp.weixin.qq.com/s/abc',
    'https://mp.weixin.qq.com/mp/profile_ext?action=home',
    'https://weixin.qq.com/s/AbCdEfGh1234567890',
    'https://mp.weixin.qq.com.evil.example/s/AbCdEfGh1234567890',
  ];
  for (const url of rejected) {
    const result = validatePublicSourceUrl(url);
    assert.equal(result.ok, false, `应拒绝 ${url}`);
  }
  // 规范化不保留任何查询/片段/凭据
  assert.equal(canonicalizeUrl(`${XHS_URL}?xsec_token=secret`), null);
  assert.equal(canonicalizeUrl(`${WX_URL}?share_token=abc`), null);
  assert.equal(isManualOnlyHost('www.xiaohongshu.com'), true);
  assert.equal(isManualOnlyHost('xhslink.com'), true);
  assert.equal(isManualOnlyHost('mp.weixin.qq.com'), true);
  assert.equal(isManualOnlyHost('www.thepaper.cn'), false);
});

test('人工核验笔记：离线导入仅写 community-reported 目击，不写门店，保留去重', (t) => {
  const root = makeRoot(t);
  const input = path.join(root, 'inbox');
  const beforeStores = fs.readFileSync(path.join(root, 'data/stores/store-sh-001.json'), 'utf8');
  const beforeObs = fs.readdirSync(path.join(root, 'data/observations')).sort();
  const make = (url, type, observed_at, extra = {}) =>
    candidate({
      observed_at,
      source: { type, title: '人工核验笔记', url, published_at: '2026-12-26', note: '人工核对公开链接' },
      ...extra,
    });
  writeBatch(input, 'batch.json', [
    make(XHS_URL, 'web_note', '2026-12-26'),
    make(WX_URL, 'official_account', '2026-12-25'),
    // 批内重复（规范化后同一 URL）
    make('https://www.xiaohongshu.com/explore/65A1B2C3D4E5F6A7B8C9D0E1', 'web_note', '2026-12-24'),
    // 带参数/短链/原文/私人身份/凭据字段全部拒绝
    make(`${XHS_URL}?xsec_token=secret`, 'web_note', '2026-12-23'),
    make('https://xhslink.com/a/abc', 'web_note', '2026-12-22'),
    make(WX_URL.replace('AbCdEfGh1234567890', 'OtherArticle12345'), 'official_account', '2026-12-21', { content: '原文正文' }),
    make(WX_URL.replace('AbCdEfGh1234567890', 'OtherArticle67890'), 'official_account', '2026-12-20', {
      source: { type: 'official_account', title: '含身份', url: WX_URL, author: '公开作者', red_id: 'xhs_red_id_123' },
    }),
    make(WX_URL.replace('AbCdEfGh1234567890', 'OtherArticle99999'), 'official_account', '2026-12-19', {
      source: { type: 'official_account', title: '含凭据', url: WX_URL, token: 'secret-token' },
    }),
  ]);
  const dry = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(dry.accepted, 2, JSON.stringify(dry));
  assert.equal(dry.duplicates.length, 1);
  assert.equal(dry.rejected.length, 5);
  const reasons = dry.rejected.map((r) => r.reason).join('\n');
  assert.match(reasons, /参数|片段/);
  assert.match(reasons, /xhslink\.com|短链/);
  assert.match(reasons, /禁止字段/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'data/observations')).sort(), beforeObs);

  const applied = runSourceFollow({ root, input, apply: true, now: NOW });
  assert.equal(applied.applied, 2);
  assert.equal(fs.readFileSync(path.join(root, 'data/stores/store-sh-001.json'), 'utf8'), beforeStores);
  const obsFiles = fs.readdirSync(path.join(root, 'data/observations')).sort();
  assert.equal(obsFiles.length, beforeObs.length + 2);
  for (const file of obsFiles.filter((f) => !beforeObs.includes(f))) {
    const text = fs.readFileSync(path.join(root, 'data/observations', file), 'utf8');
    const obs = JSON.parse(text);
    assert.equal(obs.verification, 'community-reported');
    assert.match(obs.source_url, /^https:\/\/(www\.xiaohongshu\.com\/explore\/[0-9a-f]{24}|mp\.weixin\.qq\.com\/s\/[A-Za-z0-9_-]+)$/);
    assert.doesNotMatch(text, /xsec_token|share_token|secret|原文正文|red_id/);
  }
  const second = runSourceFollow({ root, input, apply: false, now: NOW });
  assert.equal(second.accepted, 0);
  assert.ok(second.duplicates.length >= 2);
  assert.deepEqual(validateData(loadData(root), { root, now: NOW }).errors, []);
});

test('禁止自动抓取：follow.mjs 跳过人工核验平台（门店来源、清单、硬编码端点）且 fetch 拒绝', async (t) => {
  const root = makeDiscoverRoot(t);
  // 门店来源加入人工核验平台 URL，不得进入自动抓取列表
  const storeFile = path.join(root, 'data/stores/store-sh-001.json');
  const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
  store.sources.push({ type: 'web_note', title: '人工核验', url: XHS_URL, accessed_at: '2026-12-26' });
  store.sources.push({ type: 'official_account', title: '人工核验', url: WX_URL, accessed_at: '2026-12-26' });
  fs.writeFileSync(storeFile, JSON.stringify(store, null, 2) + '\n');
  const manifestPath = path.join(root, 'scripts/research/follow-sources.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    version: 1,
    sources: [
      { id: 'xhs-manual', name: '小红书人工', url: XHS_URL, status: 'verified', auto_fetch: true, reviewed_at: '2026-12-27', reviewer: 'maintainer', evidence_url: XHS_URL },
      { id: 'wx-manual', name: '公众号人工', url: WX_URL, status: 'verified', auto_fetch: true, reviewed_at: '2026-12-27', reviewer: 'maintainer', evidence_url: WX_URL },
    ],
  }, null, 2));
  const calls = [];
  const report = await runDiscovery({
    root,
    cursorPath: path.join(root, '.follow-cursor/state.json'),
    manifestPath,
    endpoints: [
      { id: 'xhs-endpoint', url: XHS_URL, host: 'www.xiaohongshu.com', maxBytes: 1024, timeoutMs: 1000, keywords: ['门店'] },
      ...OFFICIAL_ENDPOINTS,
    ],
    fetchImpl: async (url) => { calls.push(url); return mockResponse({ status: 200, body: 'ok' }); },
    minIntervalMs: 0,
    maxStoreUrls: autoStoreUrls(root).length,
    now: new Date('2026-12-27T12:00:00Z'),
  });
  assert.ok(calls.every((u) => !u.includes('xiaohongshu.com') && !u.includes('mp.weixin.qq.com')));
  assert.ok(calls.includes('https://ak.hypergryph.com/news'));
  assert.equal(report.coverage.store_urls_total, autoStoreUrls(root).length);
  const reasons = report.skipped.map((s) => `${s.source}:${s.reason}`).join('\n');
  assert.match(reasons, /manifest:xhs-endpoint:manual_only_platform/);
  assert.match(reasons, /manifest:xhs-manual:manual_only_platform/);
  assert.match(reasons, /manifest:wx-manual:manual_only_platform/);

  const blocked = await fetchPublicPage(XHS_URL, {
    fetchImpl: async () => { throw new Error('不应发起请求'); },
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /manual_only_platform/);
  const blockedWx = await fetchPublicPage(WX_URL, {
    fetchImpl: async () => { throw new Error('不应发起请求'); },
  });
  assert.equal(blockedWx.ok, false);
  assert.match(blockedWx.reason, /manual_only_platform/);
  // 清单文件本身不加入人工核验平台
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/research/follow-sources.json'), 'utf8'));
  assert.ok(manifest.sources.every((s) => !isManualOnlyHost(new URL(s.url).hostname)));
});
