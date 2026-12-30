import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const HUB_HTML = read('review/hub.html');
const APP_JS = read('review/app.js');
const CITIES = JSON.parse(read('data/cities.json'));

function makeFakeDom(ids) {
  const elements = new Map();
  const makeEl = (id) => ({
    id,
    innerHTML: '',
    textContent: '',
    hidden: false,
    value: 'all',
    href: '',
    dataset: {},
    attrs: {},
    focused: 0,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return k in this.attrs ? this.attrs[k] : null;
    },
    listeners: new Map(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) fn(event);
    },
    querySelectorAll() {
      return [];
    },
    focus() {
      this.focused += 1;
    },
  });
  for (const id of ids) elements.set(id, makeEl(id));
  const document = {
    activeElement: null,
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelectorAll() {
      return [];
    },
  };
  return { document, elements };
}

const NEEDED_IDS = [
  'error-banner',
  'notice-banner',
  'loading-note',
  'freshness-bar',
  'stat-version',
  'stat-visible',
  'stat-eligible',
  'stat-target',
  'stat-pending',
  'stat-arknights',
  'stat-issues',
  'repo-link',
  'footer-repo',
  'hero-contribute',
  'quick-filters',
  'quick-type-filters',
  'quick-list',
  'quick-empty',
  'quick-note',
  'source-list',
  'source-empty',
  'duplicate-list',
  'duplicate-empty',
  'published-filters',
  'published-list',
  'published-empty',
  'published-note',
  'weekly-body',
  'submit-links',
  'city-select',
  'city-progress',
  'city-status',
];

function indexFixture() {
  return {
    version: '2026.12.30-abcdef12',
    cities: CITIES.map((c) => ({
      id: c.id,
      name: c.name,
      prefix: c.prefix,
      bounds: [...c.bounds],
      target: c.target,
      count: c.id === 'shanghai' ? 38 : 0,
    })),
  };
}

function coverageFixture() {
  return {
    cities: CITIES.map((c) => ({
      id: c.id,
      name: c.name,
      target: c.target,
      visible: c.id === 'shanghai' ? 38 : 0,
      eligible: c.id === 'shanghai' ? 38 : 0,
      pending: c.id === 'shanghai' ? 18 : 0,
      stale: 0,
      duplicates: 0,
      arknights: c.id === 'shanghai' ? 25 : 0,
    })),
    totalEligible: 38,
    totalTarget: 540,
  };
}

async function runHub({ protocol = 'https:', routes = {} } = {}) {
  const { document, elements } = makeFakeDom(NEEDED_IDS);
  for (const id of ['error-banner', 'notice-banner', 'quick-empty', 'source-empty', 'duplicate-empty', 'published-empty', 'published-note']) {
    if (elements.has(id)) elements.get(id).hidden = true;
  }
  const fetchCalls = [];
  const fetchImpl = async (url) => {
    const key = String(url);
    fetchCalls.push(key);
    if (!(key in routes)) {
      return { ok: false, status: 404, async json() { return {}; } };
    }
    return { ok: true, status: 200, async json() { return JSON.parse(JSON.stringify(routes[key])); } };
  };
  const sessionStorage = { getItem: () => null, setItem() {} };
  const window = {
    ARKMAP_CONFIG: { repo: 'shendeguize/arkmap', repoUrl: 'https://github.com/shendeguize/arkmap' },
    location: { protocol },
  };
  const fn = new Function('window', 'document', 'fetch', 'sessionStorage', APP_JS + '\n;return window.ArkHub;');
  fn(window, document, fetchImpl, sessionStorage);
  const loading = elements.get('loading-note');
  for (let i = 0; i < 200 && loading && !loading.hidden; i++) {
    await new Promise((r) => setTimeout(r, 1));
  }
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 1));
  return { elements, fetchCalls };
}

const baseRoutes = () => ({
  'data/overview.json': {
    version: '2026.12.29-42724663',
    counts: { visible_stores: 38 },
    visible_stores: [],
    pending_store_count: 18,
    freshness: {},
  },
  'data/pending.json': { stores: [] },
  'data/coverage.json': coverageFixture(),
  'web-map-data/index.json': indexFixture(),
  'web-map-data/cities/shanghai.json': {
    city: 'shanghai',
    stores: [
      {
        id: 'store-sh-001',
        name: '三月兽',
        city: 'shanghai',
        city_name: '上海',
        mall: '百联ZX',
        address: '南京东路',
        arknights_level: 'some',
        verification: 'corroborated',
        status: 'open',
        source_count: 2,
        observation_count: 2,
        last_verified_at: '2026-12-26',
      },
    ],
  },
  'https://api.github.com/repos/shendeguize/arkmap/issues?state=open&per_page=100&sort=updated&direction=desc': [],
});

test('正常生产页面只请求正式契约，不主动请求 data/cities.json 或周报私有 JSON', async () => {
  const routes = baseRoutes();
  const { elements, fetchCalls } = await runHub({ protocol: 'https:', routes });
  const siteCalls = fetchCalls.filter((u) => !u.startsWith('https://api.github.com/'));
  assert.ok(siteCalls.includes('data/coverage.json'));
  assert.ok(siteCalls.includes('web-map-data/index.json'));
  for (const url of siteCalls) {
    assert.ok(!/^https?:\/\//.test(url), `同站读取必须使用相对路径: ${url}`);
    assert.notEqual(url, 'data/cities.json', '正常状态不得请求不会发布的 data/cities.json');
    assert.doesNotMatch(url, /weekly/i, '正常状态不得请求不会发布的周报私有 JSON');
  }
  assert.equal(elements.get('error-banner').hidden, true);
  assert.equal(elements.get('stat-visible').textContent, '38');
  assert.equal(elements.get('stat-eligible').textContent, '38');
  assert.equal(elements.get('stat-target').textContent, '540');
  assert.equal(elements.get('stat-pending').textContent, '18');
  assert.equal(elements.get('stat-arknights').textContent, '25');
  assert.equal(fetchCalls.filter((u) => u === 'data/coverage.json').length, 1);
  assert.equal(fetchCalls.filter((u) => u === 'web-map-data/index.json').length, 1);
});

test('周报入口与只读人工核验文案：周一北京时间 09:00、Actions 链接、不自动改数据', async () => {
  assert.match(HUB_HTML, /每周一北京时间 09:00/);
  assert.match(HUB_HTML, /人工.*核验/);
  assert.match(HUB_HTML, /https:\/\/github\.com\/shendeguize\/arkmap\/actions\/workflows\/weekly-store-review\.yml/);
  assert.match(HUB_HTML, /不自动改数据、不建单、不发布/);
  const { elements } = await runHub({ protocol: 'https:', routes: baseRoutes() });
  const weekly = elements.get('weekly-body').innerHTML;
  assert.match(weekly, /尚未读取到已发布的每周复核周报/);
  assert.match(weekly, /每周一北京时间 09:00/);
  assert.match(weekly, /人工逐店核验/);
  assert.match(weekly, /缺证 —/);
});

test('方舟相关单独计数文案：统计卡、城市提示与口径说明均标明不参与核实营业口径', async () => {
  assert.match(HUB_HTML, /id="stat-arknights"/);
  assert.match(HUB_HTML, /方舟相关（单独计数）/);
  assert.match(HUB_HTML, /单独计数.*不参与核实营业/);
  assert.match(HUB_HTML, /方舟相关度不参与剔除/);
  const { elements } = await runHub({ protocol: 'https:', routes: baseRoutes() });
  const grid = elements.get('city-progress').innerHTML;
  assert.match(grid, /方舟相关 25（单独计数）/);
  assert.match(elements.get('city-status').textContent, /方舟相关 25 家（单独计数）/);
  assert.equal(elements.get('stat-eligible').textContent, '38');
  assert.equal(elements.get('stat-arknights').textContent, '25');
  assert.notEqual(elements.get('stat-eligible').textContent, elements.get('stat-arknights').textContent);
});

test('count=0 城市不请求不存在的城市包；有公开城市包只请求一次，重复选择走缓存', async () => {
  const { elements, fetchCalls } = await runHub({ protocol: 'https:', routes: baseRoutes() });
  const select = elements.get('city-select');
  select.value = 'beijing';
  select.dispatch('change');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(!fetchCalls.includes('web-map-data/cities/beijing.json'), 'count=0 城市不得请求城市包');
  assert.equal(elements.get('published-list').innerHTML, '');
  assert.equal(elements.get('published-empty').hidden, false);
  assert.match(elements.get('published-note').textContent, /公开数量为 0/);

  select.value = 'shanghai';
  select.dispatch('change');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(fetchCalls.filter((u) => u === 'web-map-data/cities/shanghai.json').length, 1);
  assert.match(elements.get('published-list').innerHTML, /三月兽/);
  assert.equal(elements.get('stat-arknights').textContent, '25');

  select.value = 'beijing';
  select.dispatch('change');
  select.value = 'shanghai';
  select.dispatch('change');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetchCalls.filter((u) => u === 'web-map-data/cities/shanghai.json').length, 1, '城市包不应重复请求');
  assert.ok(!fetchCalls.includes('web-map-data/cities/beijing.json'));
});

test('GitHub Issues 失败仍按原样降级并保留公开外链与本地数据', async () => {
  const routes = baseRoutes();
  routes['https://api.github.com/repos/shendeguize/arkmap/issues?state=open&per_page=100&sort=updated&direction=desc'] = {
    __status: 403,
  };
  const { elements } = await runHub({ protocol: 'https:', routes });
  assert.equal(elements.get('notice-banner').hidden, false);
  assert.match(elements.get('notice-banner').textContent, /GitHub Issues 暂时读取失败/);
  assert.match(elements.get('notice-banner').textContent, /原 GitHub 外链/);
});
