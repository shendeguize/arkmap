import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const APP_JS = read('review/app.js');
const HUB_HTML = read('review/hub.html');
const FRESHNESS_NOTE_TEXT = '时效统计包含待核目击，地图仅显示公开记录。';
const CITIES = JSON.parse(read('data/cities.json'));

function loadHub() {
  const window = {};
  new Function('window', APP_JS)(window);
  assert.ok(window.ArkHub, 'app.js 应暴露 ArkHub 纯函数钩子');
  return window.ArkHub;
}
const ArkHub = loadHub();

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
    focus() {},
  });
  for (const id of ids) elements.set(id, makeEl(id));
  if (elements.has('freshness-note')) {
    const match = HUB_HTML.match(/<div[^>]*\bid="freshness-note"[^>]*>([^<]*)<\/div>/);
    if (match) elements.get('freshness-note').textContent = decodeHtmlText(match[1]).trim();
  }
  return {
    document: {
      activeElement: null,
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
    },
    elements,
  };
}

// 最小真实 HTML 解析器：从 review/hub.html 构建轻量 DOM 树，用于验证真实静态
// 节点在页面脚本运行后的内容与显隐（不引入 jsdom，不启动浏览器）。
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function decodeHtmlText(value) {
  return String(value)
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = re.exec(raw))) {
    const name = match[1].toLowerCase();
    if (name === '/') continue;
    attrs[name] = decodeHtmlText(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function makeDomElement(tag, parent, attrs = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    tagNameLower: tag.toLowerCase(),
    parentNode: parent || null,
    children: [],
    dataset: {},
    listeners: new Map(),
    _innerHTML: null,
    _value: attrMap.get('value') || '',
    get id() {
      return attrMap.get('id') || '';
    },
    get hidden() {
      return attrMap.has('hidden');
    },
    set hidden(value) {
      if (value) attrMap.set('hidden', '');
      else attrMap.delete('hidden');
    },
    get value() {
      return this._value;
    },
    set value(value) {
      this._value = String(value ?? '');
    },
    get href() {
      return attrMap.get('href') || '';
    },
    set href(value) {
      attrMap.set('href', String(value));
    },
    get textContent() {
      if (this._innerHTML != null && this.children.length === 0) return this._innerHTML;
      return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
    },
    set textContent(value) {
      this.children = value ? [String(value)] : [];
      this._innerHTML = null;
    },
    get innerHTML() {
      if (this._innerHTML != null) return this._innerHTML;
      return this.children
        .map((child) => {
          if (typeof child === 'string') return child;
          const attrsText = [...child._attrMap()]
            .map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${v}"`))
            .join('');
          return `<${child.tagNameLower}${attrsText}>${child.innerHTML}</${child.tagNameLower}>`;
        })
        .join('');
    },
    set innerHTML(value) {
      const html = String(value ?? '');
      this._innerHTML = html;
      this.children = [];
      parseHtmlInto(html, this, null);
    },
    _attrMap() {
      return attrMap;
    },
    getAttribute(name) {
      const key = String(name).toLowerCase();
      return attrMap.has(key) ? attrMap.get(key) : null;
    },
    setAttribute(name, value) {
      attrMap.set(String(name).toLowerCase(), String(value));
    },
    hasAttribute(name) {
      return attrMap.has(String(name).toLowerCase());
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) fn(event);
    },
    querySelectorAll(selector) {
      return descendantsOf(this).filter((node) => matchesSelector(node, selector));
    },
    closest(selector) {
      let node = this;
      while (node && node.nodeType === 1) {
        if (matchesSelector(node, selector)) return node;
        node = node.parentNode;
      }
      return null;
    },
    focus() {},
    classList: {
      add(name) {
        const set = new Set((attrMap.get('class') || '').split(/\s+/).filter(Boolean));
        set.add(name);
        attrMap.set('class', [...set].join(' '));
      },
      remove(name) {
        const set = new Set((attrMap.get('class') || '').split(/\s+/).filter(Boolean));
        set.delete(name);
        attrMap.set('class', [...set].join(' '));
      },
      toggle(name, force) {
        const set = new Set((attrMap.get('class') || '').split(/\s+/).filter(Boolean));
        const active = force === undefined ? !set.has(name) : Boolean(force);
        if (active) set.add(name);
        else set.delete(name);
        attrMap.set('class', [...set].join(' '));
        return active;
      },
      contains(name) {
        return (attrMap.get('class') || '').split(/\s+/).includes(name);
      },
    },
  };
  for (const [key, value] of Object.entries(attrs)) {
    if (!key.startsWith('data-')) continue;
    const prop = key
      .slice(5)
      .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    el.dataset[prop] = value;
  }
  return el;
}

function descendantsOf(root) {
  const out = [];
  const walk = (node) => {
    for (const child of node.children || []) {
      if (typeof child === 'string' || child.nodeType !== 1) continue;
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function matchesSelector(el, selector) {
  return String(selector)
    .split(',')
    .map((part) => part.trim())
    .some((part) => {
      if (!part) return false;
      const m = part.match(/^([a-zA-Z][\w-]*)?(?:\.([\w-]+))?(?:\[([^\]=]+)(?:="([^"]*)")?\])?$/);
      if (!m) return false;
      const [, tag, cls, attr, attrValue] = m;
      if (tag && el.tagNameLower !== tag.toLowerCase()) return false;
      if (cls && !el.classList.contains(cls)) return false;
      if (attr) {
        if (!el.hasAttribute(attr)) return false;
        if (attrValue != null && el.getAttribute(attr) !== attrValue) return false;
      }
      return true;
    });
}

function parseHtmlInto(html, root, elementsById) {
  const stack = [root];
  const appendText = (raw) => {
    if (!raw) return;
    const text = decodeHtmlText(raw);
    if (!text) return;
    stack[stack.length - 1].children.push(text);
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      appendText(html.slice(i));
      break;
    }
    appendText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    let j = lt + 1;
    let quote = '';
    while (j < html.length) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    if (j >= html.length) {
      appendText(html.slice(lt));
      break;
    }
    const raw = html.slice(lt + 1, j);
    i = j + 1;
    if (raw.startsWith('/')) {
      const tag = raw.slice(1).trim().toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tagNameLower === tag) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClosing = /\/\s*$/.test(raw);
    const content = selfClosing ? raw.replace(/\/\s*$/, '') : raw;
    const m = content.match(/^([a-zA-Z][^\s/>]*)([\s\S]*)$/);
    if (!m) continue;
    const tag = m[1].toLowerCase();
    const el = makeDomElement(tag, stack[stack.length - 1], parseAttrs(m[2] || ''));
    stack[stack.length - 1].children.push(el);
    if (el.id && elementsById && !elementsById.has(el.id)) elementsById.set(el.id, el);
    if (!selfClosing && !VOID_TAGS.has(tag)) stack.push(el);
  }
}

function makeRealHubDom() {
  const root = makeDomElement('#document', null);
  const elements = new Map();
  parseHtmlInto(HUB_HTML, root, elements);
  const body = descendantsOf(root).find((el) => el.tagNameLower === 'body') || root;
  const document = {
    activeElement: null,
    body,
    getElementById: (id) => elements.get(id) || null,
    querySelectorAll: (selector) => root.querySelectorAll(selector),
  };
  return { root, elements, document };
}

async function runRealHub({ protocol = 'https:', routes = baseRoutes(), sessionStorage = makeSessionStorage() } = {}) {
  const { elements, document } = makeRealHubDom();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const key = String(url);
    calls.push({ url: key, init });
    if (!(key in routes)) {
      return { ok: false, status: 404, async json() { return {}; } };
    }
    return { ok: true, status: 200, async json() { return JSON.parse(JSON.stringify(routes[key])); } };
  };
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
  return { elements, document, calls };
}

const NEEDED_IDS = [
  'error-banner',
  'notice-banner',
  'loading-note',
  'freshness-bar',
  'freshness-note',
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

const ISSUES_URL =
  'https://api.github.com/repos/shendeguize/arkmap/issues?state=open&per_page=100&sort=updated&direction=desc';
const ISSUES_CACHE_KEY = 'arkmap-issues-shendeguize/arkmap';

function indexFixture() {
  return {
    version: '2026.12.30-abcdef12',
    cities: CITIES.map((c) => ({
      id: c.id,
      name: c.name,
      prefix: c.prefix,
      bounds: [...c.bounds],
      target: c.target,
      count: c.id === 'shanghai' ? 56 : 0,
    })),
  };
}

function coverageFixture({ includeVisible = true } = {}) {
  return {
    cities: CITIES.map((c) => {
      const row = {
        id: c.id,
        name: c.name,
        target: c.target,
        eligible: c.id === 'shanghai' ? 25 : 0,
        pending: c.id === 'shanghai' ? 16 : 0,
        stale: 0,
        duplicates: 0,
        arknights: c.id === 'shanghai' ? 22 : 0,
      };
      if (includeVisible) row.visible = c.id === 'shanghai' ? 56 : 0;
      return row;
    }),
    totalEligible: 25,
    totalTarget: 540,
  };
}

function baseRoutes() {
  return {
    'data/overview.json': {
      version: '2027.01.02-c600f9b5',
      counts: { stores: 56, visible_stores: 56, observations: 19, boxes: 8, cities: 1 },
      visible_stores: Array.from({ length: 56 }, (_, i) => ({ id: `store-sh-${String(i + 1).padStart(3, '0')}` })),
      pending_store_count: 16,
      freshness: { recent: 0, recent_intel: 0, confirm_before_visit: 2, historical: 18 },
    },
    'data/pending.json': { version: '2027.01.02-c600f9b5', stores: [], observations: [] },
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
    [ISSUES_URL]: [],
  };
}

function makeSessionStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

async function runHub({ protocol = 'https:', routes = baseRoutes(), sessionStorage = makeSessionStorage() } = {}) {
  const { document, elements } = makeFakeDom(NEEDED_IDS);
  for (const id of [
    'error-banner',
    'notice-banner',
    'quick-empty',
    'source-empty',
    'duplicate-empty',
    'published-empty',
    'published-note',
  ]) {
    if (elements.has(id)) elements.get(id).hidden = true;
  }
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const key = String(url);
    calls.push({ url: key, init });
    if (!(key in routes)) {
      return { ok: false, status: 404, async json() { return {}; } };
    }
    return { ok: true, status: 200, async json() { return JSON.parse(JSON.stringify(routes[key])); } };
  };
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
  return { elements, calls, sessionStorage };
}

test('parseFreshness：兼容 snake_case 与旧 kebab-case、保留 0 值、非法形状降级为 0', () => {
  const snake = ArkHub.parseFreshness({
    recent: 0,
    recent_intel: 3,
    confirm_before_visit: 2,
    historical: 18,
  });
  assert.deepEqual(snake, { recent: 0, recent_intel: 3, confirm_before_visit: 2, historical: 18 });

  // 旧构建产物（kebab-case）仍可被协作台识别，不显示为 0。
  const kebab = ArkHub.parseFreshness({
    recent: '1',
    'recent-intel': 4,
    'confirm-before-visit': 5,
    historical: 11,
  });
  assert.deepEqual(kebab, { recent: 1, recent_intel: 4, confirm_before_visit: 5, historical: 11 });

  // snake_case 优先于 kebab-case，零值不被当作缺失。
  const both = ArkHub.parseFreshness({
    recent_intel: 0,
    'recent-intel': 9,
    confirm_before_visit: 0,
    'confirm-before-visit': 8,
  });
  assert.deepEqual(both, { recent: 0, recent_intel: 0, confirm_before_visit: 0, historical: 0 });

  for (const bad of [null, undefined, 'x', [], {}, { recent: 'bad' }]) {
    assert.deepEqual(ArkHub.parseFreshness(bad), {
      recent: 0,
      recent_intel: 0,
      confirm_before_visit: 0,
      historical: 0,
    });
  }
});

test('协作台 freshness 吊牌：读取 snake_case overview.freshness，近 7 天合并 recent+recent_intel，待核保留全量口径', async () => {
  const routes = baseRoutes();
  const { elements } = await runHub({ protocol: 'https:', routes });
  const bar = elements.get('freshness-bar').innerHTML;
  assert.match(bar, /地图公开 <strong>56<\/strong>/);
  assert.match(bar, /核实营业 <strong>25<\/strong>/);
  assert.match(bar, /目标合计 <strong>540<\/strong>/);
  assert.match(bar, /近 7 天 <strong>0<\/strong>/);
  assert.match(bar, /8～30 天 <strong>2<\/strong>/);
  assert.match(bar, /历史信息 <strong>18<\/strong>/);
  assert.match(bar, /待核实门店 <strong>16<\/strong>/);
  // 总量与待核统计卡只使用公开可见计数 + 审核待核数。
  assert.equal(elements.get('stat-visible').textContent, '56');
  assert.equal(elements.get('stat-pending').textContent, '16');
  assert.equal(elements.get('stat-version').textContent, '2026.12.30');
  const note = elements.get('freshness-note').textContent;
  assert.equal(elements.get('freshness-note').hidden, false);
  assert.equal(note, FRESHNESS_NOTE_TEXT);
  assert.match(note, /时效统计包含待核目击/);
  assert.match(note, /地图仅显示公开记录/);
  assert.doesNotMatch(note, /20|19|obs-sh-|store-sh-|争议|disputed/i);
  // 说明文案只在 hub.html 静态节点定义一次，app.js 不重复定义文案。
  assert.equal((HUB_HTML.match(new RegExp(FRESHNESS_NOTE_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length, 1);
  assert.doesNotMatch(APP_JS, /时效统计包含待核目击|地图仅显示公开记录/);

  // 旧 kebab-case 形状的 overview 也应渲染出相同的 freshness 数值。
  routes['data/overview.json'] = {
    ...routes['data/overview.json'],
    freshness: { recent: 1, 'recent-intel': 3, 'confirm-before-visit': 5, historical: 11 },
  };
  const legacy = await runHub({ protocol: 'https:', routes });
  const legacyBar = legacy.elements.get('freshness-bar').innerHTML;
  assert.match(legacyBar, /近 7 天 <strong>4<\/strong>/);
  assert.match(legacyBar, /8～30 天 <strong>5<\/strong>/);
  assert.match(legacyBar, /历史信息 <strong>11<\/strong>/);
  assert.equal(legacy.elements.get('freshness-note').hidden, false);
});

test('真实 DOM：hub.html 的时效说明节点在全局视图显示、按城市筛选时隐藏，不暴露身份或硬编码数量', async () => {
  const { elements, document } = makeRealHubDom();
  const note = elements.get('freshness-note');
  assert.ok(note, 'review/hub.html 应包含真实的 #freshness-note 节点');
  assert.equal(note.tagNameLower, 'div');
  assert.ok(note.classList.contains('muted'));
  assert.equal(note.hidden, true, '静态 HTML 中说明节点初始隐藏，等待脚本按视图切换');
  assert.equal(note.parentNode, elements.get('freshness-bar').parentNode);
  assert.equal(note.textContent, FRESHNESS_NOTE_TEXT);
  assert.match(note.textContent, /时效统计包含待核目击/);
  assert.match(note.textContent, /地图仅显示公开记录/);
  assert.doesNotMatch(note.textContent, /20|19|obs-sh-|store-sh-|三月兽|墟弥|争议|disputed/i);

  const rendered = await runRealHub();
  const renderedNote = rendered.elements.get('freshness-note');
  assert.equal(renderedNote.hidden, false, '渲染完成后全局视图应显示时效范围说明');
  assert.equal(rendered.elements.get('freshness-bar').hidden, false);
  assert.match(rendered.elements.get('freshness-bar').innerHTML, /近 7 天 <strong>0<\/strong>/);
  assert.equal(renderedNote.textContent, FRESHNESS_NOTE_TEXT);
  assert.equal(renderedNote.textContent, note.textContent);

  const select = rendered.elements.get('city-select');
  select.value = 'shanghai';
  select.dispatch('change', { target: select });
  assert.equal(renderedNote.hidden, true, '选中具体城市后时效说明应隐藏，避免与城市范围口径混淆');
  assert.match(rendered.elements.get('freshness-bar').innerHTML, /地图公开 <strong>56<\/strong>/);

  select.value = 'all';
  select.dispatch('change', { target: select });
  assert.equal(renderedNote.hidden, false, '切回全部城市后应恢复显示时效范围说明');
  assert.equal(rendered.document.getElementById('freshness-note'), renderedNote);
});

test('版本与总量回退：缺 index 时用 overview.version 与 overview.counts.visible_stores，缺 counts 时用 visible_stores 数组长度', () => {
  const overview = {
    version: '2027.01.02-c600f9b5',
    counts: { visible_stores: 56 },
    visible_stores: Array.from({ length: 56 }, (_, i) => ({ id: `store-sh-${i}` })),
    pending_store_count: 16,
  };
  const contract = ArkHub.parseCityContract(CITIES);
  // 仅契约 + overview：无 coverage/index 覆盖，回退 overview 的总量与待核，版本取 overview.version。
  const contractModel = ArkHub.buildCityModel({
    contract,
    coverage: ArkHub.parseCoverage(coverageFixture({ includeVisible: false })),
    overview,
  });
  assert.equal(contractModel.version, '2027.01.02-c600f9b5');
  assert.equal(contractModel.totalVisible, 56);
  assert.equal(contractModel.totalPending, 16);
  assert.equal(contractModel.cities.length, 20);

  // counts 缺失时回退 visible_stores 数组长度。
  const arrayOnly = ArkHub.buildCityModel({
    overview: { version: '2027.01.02-aaaaaaaa', visible_stores: overview.visible_stores, pending_store_count: 16 },
  });
  assert.equal(arrayOnly.version, '2027.01.02-aaaaaaaa');
  assert.equal(arrayOnly.totalVisible, 56);
  assert.equal(arrayOnly.totalPending, 16);

  // counts.visible_stores 为 0 时不应被 visible_stores 数组覆盖（零值有效）。
  const zero = ArkHub.buildCityModel({
    overview: { version: '2027.01.02-bbbbbbbb', counts: { visible_stores: 0 }, visible_stores: overview.visible_stores, pending_store_count: 0 },
  });
  assert.equal(zero.totalVisible, 0);
  assert.equal(zero.totalPending, 0);

  // summarizeModel 在全部城市视图使用回退总量。
  const summary = ArkHub.summarizeModel(contractModel, 'all');
  assert.equal(summary.version, '2027.01.02-c600f9b5');
  assert.equal(summary.visible, 56);
  assert.equal(summary.pending, 16);
});

test('协作台缓存：同站 overview/pending/coverage/index/城市包均 cache=no-store，城市包本次页面只请求一次', async () => {
  const routes = baseRoutes();
  const { elements, calls } = await runHub({ protocol: 'https:', routes });
  const siteCalls = calls.filter((c) => !c.url.startsWith('https://api.github.com/'));
  for (const url of [
    'data/overview.json',
    'data/pending.json',
    'data/coverage.json',
    'web-map-data/index.json',
  ]) {
    const hit = siteCalls.find((c) => c.url === url);
    assert.ok(hit, `应请求 ${url}`);
    assert.equal(hit.init && hit.init.cache, 'no-store', `${url} 必须绕过 HTTP 缓存`);
  }

  const select = elements.get('city-select');
  select.value = 'shanghai';
  select.dispatch('change');
  for (let i = 0; i < 30; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  select.value = 'all';
  select.dispatch('change');
  select.value = 'shanghai';
  select.dispatch('change');
  for (let i = 0; i < 30; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  const cityCalls = calls.filter((c) => c.url === 'web-map-data/cities/shanghai.json');
  assert.equal(cityCalls.length, 1, '同一城市包在本次页面会话内应复用缓存');
  assert.equal(cityCalls[0].init.cache, 'no-store');
  assert.match(elements.get('published-list').innerHTML, /三月兽/);

  // 非 count=0 城市包复用内存缓存后，再次切换不会重复请求；GitHub Issues 请求不带 no-store。
  const issueCalls = calls.filter((c) => c.url === ISSUES_URL);
  assert.equal(issueCalls.length, 1);
  assert.ok(!issueCalls[0].init || issueCalls[0].init.cache !== 'no-store');
});

test('GitHub Issues 5 分钟 sessionStorage 缓存：有效缓存不发请求，过期后重取并刷新缓存', async () => {
  const cachedIssues = [
    {
      number: 7,
      title: '[新增门店] 缓存单',
      html_url: 'https://github.com/shendeguize/arkmap/issues/7',
      labels: [{ name: 'type/new-store' }, { name: 'help/need-source' }],
    },
  ];
  const fresh = makeSessionStorage({
    [ISSUES_CACHE_KEY]: JSON.stringify({ at: Date.now() - 60 * 1000, issues: cachedIssues }),
  });
  const routes = baseRoutes();
  routes[ISSUES_URL] = [
    {
      number: 8,
      title: '[新增门店] 远端新单',
      html_url: 'https://github.com/shendeguize/arkmap/issues/8',
      labels: [{ name: 'type/new-store' }, { name: 'help/need-source' }],
    },
  ];
  const hit = await runHub({ protocol: 'https:', routes, sessionStorage: fresh });
  assert.equal(hit.calls.filter((c) => c.url === ISSUES_URL).length, 0, '5 分钟内应直接用 sessionStorage 缓存');
  assert.equal(hit.elements.get('stat-issues').textContent, '1');
  assert.match(hit.elements.get('quick-list').innerHTML, /缓存单/);

  const expired = makeSessionStorage({
    [ISSUES_CACHE_KEY]: JSON.stringify({ at: Date.now() - 6 * 60 * 1000, issues: cachedIssues }),
  });
  const miss = await runHub({ protocol: 'https:', routes, sessionStorage: expired });
  assert.equal(miss.calls.filter((c) => c.url === ISSUES_URL).length, 1, '超过 5 分钟应重新请求');
  assert.equal(miss.elements.get('stat-issues').textContent, '1');
  assert.match(miss.elements.get('quick-list').innerHTML, /远端新单/);
  const stored = JSON.parse(expired.getItem(ISSUES_CACHE_KEY));
  assert.equal(stored.issues[0].number, 8);
  assert.ok(Date.now() - stored.at < 5 * 60 * 1000);
});
