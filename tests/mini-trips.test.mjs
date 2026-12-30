import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'miniprogram/utils/trips.js'), 'utf8');
const require = createRequire(import.meta.url);
const trips = require('../miniprogram/utils/trips.js');

const STORES_SH = [
  {
    id: 'store-sh-001',
    name: '三月兽（百联ZX创趣场店）',
    mall: '百联ZX创趣场',
    floor: '1F',
    address: '上海市黄浦区南京东路340-372号',
    latitude: 31.2370814,
    longitude: 121.4832523,
  },
  {
    id: 'store-sh-002',
    name: '模玩熊（Kuma Toys）',
    mall: '百联ZX创趣场',
    floor: '2F',
    address: '上海市黄浦区南京东路340-372号',
    latitude: 31.2370814,
    longitude: 121.4832523,
  },
  {
    id: 'store-sh-003',
    name: '谷子铺',
    mall: '静安大悦城',
    floor: 'B1',
    address: '上海市静安区西藏北路166号',
    latitude: 31.246,
    longitude: 121.466,
  },
];
const STORES_BJ = [
  {
    id: 'store-bj-001',
    name: '北京店',
    mall: '朝阳大悦城',
    floor: '5F',
    address: '北京市朝阳区',
    latitude: 39.924,
    longitude: 116.518,
  },
];

function makeStorage(initial = {}, opts = {}) {
  const map = new Map(Object.entries(initial));
  const control = {
    failGet: Boolean(opts.failGet),
    failSet: Boolean(opts.failSet),
    failRemove: Boolean(opts.failRemove),
  };
  return Object.assign(control, {
    map,
    getItem(key) {
      if (control.failGet) throw new Error('denied');
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (control.failSet) throw new Error('quota');
      map.set(key, String(value));
    },
    removeItem(key) {
      if (control.failRemove) throw new Error('denied');
      map.delete(key);
    },
  });
}

function makeTrips(options = {}) {
  const storage = options.storage || makeStorage();
  const instance = trips.create({
    storage,
    storageKey: options.storageKey || trips.STORAGE_KEY,
  });
  instance.update(options.city || 'shanghai', options.stores || STORES_SH, {
    staleIds: options.staleIds || [],
  });
  return { instance, storage };
}

test('静态约束：纯本地 CommonJS，无剪贴板、网络、定位或 DOM 写入', () => {
  assert.match(SOURCE, /module\.exports\s*=/);
  assert.ok(!/setClipboardData|getClipboardData/.test(SOURCE));
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|new Image|\.src\s*=/.test(SOURCE));
  assert.ok(!/https?:\/\//.test(SOURCE));
  assert.ok(!/wx\.(request|getLocation|chooseLocation|openLocation|showModal|navigateTo)/.test(SOURCE));
  assert.ok(!/document\.|innerHTML|outerHTML|eval\s*\(|new Function/.test(SOURCE));
});

test('收藏：切换、取消、去重、外城与非法 ID 拒绝', () => {
  const { instance, storage } = makeTrips();
  const added = instance.toggleFavorite('store-sh-001');
  assert.equal(added.ok, true);
  assert.equal(added.active, true);
  assert.equal(instance.hasFavorite('store-sh-001'), true);
  assert.equal(instance.toggleFavorite('store-sh-001').active, false);
  assert.equal(instance.hasFavorite('store-sh-001'), false);
  assert.equal(instance.toggleFavorite('store-bj-001').ok, false);
  assert.equal(instance.toggleFavorite('store-sh-999').ok, false);
  assert.equal(instance.toggleFavorite('<img src=x onerror=1>').ok, false);
  assert.equal(instance.toggleFavorite(null).ok, false);
  assert.deepEqual(instance.getFavorites(), []);
  assert.deepEqual(JSON.parse(storage.map.get(trips.STORAGE_KEY)).cities, {});
});

test('路线：增删、上移下移、首尾边界、按索引移动与清除', () => {
  const { instance, storage } = makeTrips();
  instance.toggleStop('store-sh-001');
  instance.toggleStop('store-sh-002');
  instance.toggleStop('store-sh-003');
  assert.deepEqual(instance.getRoute(), ['store-sh-001', 'store-sh-002', 'store-sh-003']);
  assert.equal(instance.hasStop('store-sh-002'), true);

  assert.equal(instance.moveStop('store-sh-001', -1).moved, false);
  assert.equal(instance.moveStop('store-sh-003', 1).moved, false);
  assert.equal(instance.moveStop('store-sh-002', 0).ok, false);

  const down = instance.moveStop('store-sh-001', 1);
  assert.equal(down.ok, true);
  assert.equal(down.moved, true);
  assert.equal(down.index, 1);
  assert.deepEqual(instance.getRoute(), ['store-sh-002', 'store-sh-001', 'store-sh-003']);

  const up = instance.moveStopByIndex(2, -1);
  assert.equal(up.moved, true);
  assert.deepEqual(instance.getRoute(), ['store-sh-002', 'store-sh-003', 'store-sh-001']);
  assert.equal(instance.moveStopByIndex(9, -1).ok, false);

  assert.equal(instance.removeStop('store-sh-003').removed, true);
  assert.deepEqual(instance.getRoute(), ['store-sh-002', 'store-sh-001']);
  assert.equal(instance.removeStop('store-sh-003').removed, false);

  const saved = JSON.parse(storage.map.get(trips.STORAGE_KEY));
  assert.deepEqual(saved, {
    version: 1,
    cities: { shanghai: { favorites: [], route: ['store-sh-002', 'store-sh-001'] } },
  });
  assert.equal(instance.clearRoute().changed, true);
  assert.deepEqual(instance.getRoute(), []);
  assert.equal(JSON.parse(storage.map.get(trips.STORAGE_KEY)).cities.shanghai, undefined);
});

test('分城隔离：切城互不串数据，刷新后保留，非法城市/存储键被忽略', () => {
  const storage = makeStorage();
  const a = makeTrips({ storage }).instance;
  a.toggleFavorite('store-sh-001');
  a.toggleStop('store-sh-002');
  a.update('beijing', STORES_BJ);
  assert.equal(a.hasFavorite('store-sh-001'), false);
  assert.equal(a.hasStop('store-sh-002'), false);
  a.toggleFavorite('store-bj-001');
  a.update('shanghai', STORES_SH);
  assert.deepEqual(a.getFavorites(), ['store-sh-001']);
  assert.deepEqual(a.getRoute(), ['store-sh-002']);
  assert.equal(a.hasFavorite('store-bj-001'), false);

  const b = makeTrips({ storage }).instance;
  assert.deepEqual(b.getFavorites(), ['store-sh-001']);
  b.update('beijing', STORES_BJ);
  assert.deepEqual(b.getFavorites(), ['store-bj-001']);

  // 门店数据暂不可用（空列表/空城市）时不清理已保存条目
  const c = makeTrips({ storage }).instance;
  c.update('shanghai', []);
  assert.deepEqual(c.getFavorites(), []);
  c.update('shanghai', STORES_SH);
  assert.deepEqual(c.getFavorites(), ['store-sh-001']);
  c.update('', []);
  c.update('shanghai', STORES_SH);
  assert.deepEqual(c.getFavorites(), ['store-sh-001']);
});

test('容量与去重：单城最多 200 项，存储与导入均去重截断', () => {
  const stores = [];
  for (let i = 0; i < 205; i++) {
    stores.push({ id: 'store-sh-' + String(i + 1).padStart(3, '0'), name: '店' + i });
  }
  const { instance } = makeTrips({ stores });
  for (let i = 0; i < 200; i++) {
    assert.equal(instance.toggleFavorite(stores[i].id).ok, true);
  }
  const full = instance.toggleFavorite(stores[200].id);
  assert.equal(full.ok, false);
  assert.match(full.error, /上限/);
  assert.equal(instance.getFavorites().length, 200);

  const raw = JSON.stringify({
    version: 1,
    cities: {
      shanghai: {
        favorites: ['store-sh-001', 'store-sh-001', 'store-bj-001', 'store-sh-999', 42, null],
        route: ['store-sh-002', 'store-sh-002', 'bad', { id: 'x' }],
      },
      '../evil': { favorites: ['store-sh-001'], route: [] },
    },
  });
  const storage = makeStorage({ [trips.STORAGE_KEY]: raw });
  const { instance: loaded } = makeTrips({ storage, stores });
  assert.deepEqual(loaded.getFavorites(), ['store-sh-001']);
  assert.deepEqual(loaded.getRoute(), ['store-sh-002']);
});

test('导入路线：预览不写入，必须确认，预览后切城/篡改失效', () => {
  const { instance, storage } = makeTrips();
  instance.toggleStop('store-sh-001');
  const before = storage.map.get(trips.STORAGE_KEY);
  const preview = instance.previewImport(
    JSON.stringify({
      version: 1,
      city: 'shanghai',
      route: ['store-sh-002', 'store-bj-001', 'store-sh-999', 'store-sh-002', 42, null],
    })
  );
  assert.equal(preview.ok, true);
  assert.equal(preview.kind, 'import');
  assert.deepEqual(preview.ids, ['store-sh-002']);
  assert.equal(preview.ignored, 4);
  assert.equal(preview.replaces, true);
  assert.equal(preview.needsConfirm, true);
  // 预览阶段不改内存与存储
  assert.deepEqual(instance.getRoute(), ['store-sh-001']);
  assert.equal(storage.map.get(trips.STORAGE_KEY), before);
  assert.equal(instance.getState().hasImportPreview, true);

  // 未明确确认不得写入
  assert.equal(instance.applyImport(preview).ok, false);
  assert.equal(instance.applyImport(preview, { confirm: false }).ok, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-001']);

  // 篡改预览 token 被拒绝
  assert.equal(instance.applyImport({ ...preview, token: 'bad' }, { confirm: true }).ok, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-001']);

  const applied = instance.applyImport(preview, { confirm: true });
  assert.equal(applied.ok, true);
  assert.deepEqual(instance.getRoute(), ['store-sh-002']);
  assert.deepEqual(JSON.parse(storage.map.get(trips.STORAGE_KEY)).cities.shanghai.route, ['store-sh-002']);
  assert.equal(instance.getState().hasImportPreview, false);
  // 同一预览不能重复应用
  assert.equal(instance.applyImport(preview, { confirm: true }).ok, false);

  // 预览后切城失效
  const second = instance.previewImport('{"city":"shanghai","route":["store-sh-001"]}');
  assert.equal(second.ok, true);
  instance.update('beijing', STORES_BJ);
  assert.equal(instance.applyImport(second, { confirm: true }).ok, false);
  assert.deepEqual(instance.getRoute(), []);
});

test('导入校验：损坏、异常、旧版本、跨城、未知/注入、超长、无有效门店', () => {
  const { instance, storage } = makeTrips();
  instance.toggleStop('store-sh-001');
  const before = storage.map.get(trips.STORAGE_KEY);
  const cases = [
    ['', /请粘贴/],
    ['{bad', /JSON 格式无效/],
    ['[]', /顶层应为对象/],
    ['{"version":0,"city":"shanghai","route":["store-sh-002"]}', /version 1/],
    ['{"city":"beijing","route":["store-sh-002"]}', /其他城市/],
    ['{"city":"../evil","route":["store-sh-002"]}', /city 无效/],
    ['{"city":"shanghai"}', /缺少 route/],
    ['{"city":"shanghai","route":"store-sh-002"}', /缺少 route/],
    ['{"city":"shanghai","route":{"0":"store-sh-001"}}', /缺少 route/],
    ['{"city":"shanghai","route":["store-sh-999"]}', /没有可在当前城市导入/],
    ['{"city":"shanghai","route":["<img src=x onerror=1>"]}', /没有可在当前城市导入/],
    ['x'.repeat(20001), /过长/],
    [JSON.stringify({ city: 'shanghai', route: Array.from({ length: 501 }, () => 'store-sh-001') }), /过多/],
  ];
  for (const [input, pattern] of cases) {
    const res = instance.previewImport(input);
    assert.equal(res.ok, false, `应拒绝：${input.slice(0, 80)}`);
    assert.match(res.error, pattern);
  }
  assert.equal(storage.map.get(trips.STORAGE_KEY), before);
  assert.deepEqual(instance.getRoute(), ['store-sh-001']);
  assert.equal(instance.getState().hasImportPreview, false);
});

test('导出：与网页 v1 导出格式一致，导出字符串不含姓名地址等私人信息', () => {
  const { instance } = makeTrips();
  instance.toggleStop('store-sh-001');
  instance.toggleStop('store-sh-003');
  const text = instance.exportRouteJson();
  const parsed = JSON.parse(text);
  assert.deepEqual(parsed, { version: 1, city: 'shanghai', route: ['store-sh-001', 'store-sh-003'] });
  assert.equal(text.includes('三月兽'), false);
  assert.equal(text.includes('南京东路'), false);
  assert.equal(text.includes('latitude'), false);
});

test('真实网页导出样例兼容：可导入网页导出的 v1 JSON，也能生成网页可读数据', () => {
  const webSample = JSON.stringify(
    { version: 1, city: 'shanghai', route: ['store-sh-001', 'store-sh-003'] },
    null,
    2
  );
  const { instance, storage } = makeTrips();
  const preview = instance.previewImport(webSample);
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.ids, ['store-sh-001', 'store-sh-003']);
  assert.equal(instance.applyImport(preview, { confirm: true }).ok, true);
  assert.deepEqual(instance.getRoute(), ['store-sh-001', 'store-sh-003']);

  const saved = JSON.parse(storage.map.get(trips.STORAGE_KEY));
  assert.deepEqual(saved, {
    version: 1,
    cities: { shanghai: { favorites: [], route: ['store-sh-001', 'store-sh-003'] } },
  });

  // 网页 storage 格式可直接读取（通过相同 storageKey 注入）
  const webStorage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: {
        shanghai: { favorites: ['store-sh-001'], route: ['store-sh-003', 'store-sh-001'] },
        beijing: { favorites: ['store-bj-001'], route: [] },
      },
    }),
  });
  const fromWeb = trips.create({ storage: webStorage, storageKey: 'arkmap.trips.v1' });
  fromWeb.update('shanghai', STORES_SH);
  assert.deepEqual(fromWeb.getFavorites(), ['store-sh-001']);
  assert.deepEqual(fromWeb.getRoute(), ['store-sh-003', 'store-sh-001']);
  fromWeb.update('beijing', STORES_BJ);
  assert.deepEqual(fromWeb.getFavorites(), ['store-bj-001']);
});

test('分享：仅编码 city 与合法门店 ID，限制长度，不泄露名称地址', () => {
  const { instance } = makeTrips();
  assert.equal(instance.buildShareQuery().ok, false);
  instance.toggleStop('store-sh-002');
  instance.toggleStop('store-sh-001');
  const built = instance.buildShareUrl('https://example.test/arkmap/');
  assert.equal(built.ok, true);
  assert.equal(built.url, 'https://example.test/arkmap/?city=shanghai&route=store-sh-002,store-sh-001');
  assert.equal(built.url.includes('store-bj'), false);
  assert.equal(built.url.includes('三月兽'), false);
  assert.equal(built.url.includes('南京东路'), false);
  assert.equal(built.url.includes('latitude'), false);
  assert.equal(instance.buildShareUrl('https://x.test/?a=1').ok, false);
  assert.equal(instance.buildShareUrl('https://x.test/#hash').ok, false);
  assert.equal(instance.buildShareUrl('https://x.test/ bad').ok, false);

  // 分享内容仅允许 city 与 route 参数，额外参数被忽略
  const parsed = instance.previewShare('?city=shanghai&route=store-sh-001&name=私人&address=秘密');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.ids, ['store-sh-001']);
  assert.equal(JSON.stringify(parsed).includes('私人'), false);
  assert.equal(JSON.stringify(parsed).includes('秘密'), false);

  // 伪造外城/非法 ID 被忽略
  const mixed = instance.previewShare(
    '?city=shanghai&route=store-sh-002,store-bj-001,store-sh-999,<script>,store-sh-002'
  );
  assert.equal(mixed.ok, true);
  assert.deepEqual(mixed.ids, ['store-sh-002']);
  assert.equal(mixed.ignored, 3);

  // 跨城分享被拒绝
  assert.equal(instance.previewShare('?city=beijing&route=store-bj-001').ok, false);
  assert.equal(instance.previewShare('?route=store-bj-001').empty, true);

  // 长度限制：构造超过 500 个 ID
  const longRoute = Array.from({ length: 501 }, (_, i) => 'store-sh-' + String(i + 1).padStart(3, '0'));
  const tokens = longRoute.join(',');
  const preview = instance.previewShare('?city=shanghai&route=' + tokens);
  assert.equal(preview.ok, true);
  assert.ok(preview.ids.length <= 200);
  assert.equal(instance.previewShare('?city=shanghai&route=' + 'x'.repeat(9000)).ok, false);
});

test('分享导入：先预览、明确确认后覆盖，忽略不写入，预览后切城失效', () => {
  const { instance, storage } = makeTrips();
  instance.toggleStop('store-sh-003');
  const before = storage.map.get(trips.STORAGE_KEY);
  const preview = instance.previewShare('?city=shanghai&route=store-sh-001,store-sh-002');
  assert.equal(preview.ok, true);
  assert.equal(preview.needsConfirm, true);
  assert.equal(preview.replaces, true);
  assert.deepEqual(preview.ids, ['store-sh-001', 'store-sh-002']);
  assert.deepEqual(instance.getRoute(), ['store-sh-003']);
  assert.equal(storage.map.get(trips.STORAGE_KEY), before);
  assert.equal(instance.applyShare(preview).ok, false);
  assert.equal(instance.applyShare(preview, { confirm: true }).ok, true);
  assert.deepEqual(instance.getRoute(), ['store-sh-001', 'store-sh-002']);
  assert.deepEqual(JSON.parse(storage.map.get(trips.STORAGE_KEY)).cities.shanghai.route, [
    'store-sh-001',
    'store-sh-002',
  ]);

  // 空结果只返回提示，不提供写入
  const empty = instance.previewShare('?city=shanghai&route=store-bj-001,bad');
  assert.equal(empty.ok, true);
  assert.equal(empty.empty, true);
  assert.equal(empty.needsConfirm, false);
  assert.equal(instance.applyShare(empty, { confirm: true }).ok, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-001', 'store-sh-002']);

  // 预览后切城失效
  const second = instance.previewShare('?city=shanghai&route=store-sh-003');
  instance.update('beijing', STORES_BJ);
  assert.equal(instance.applyShare(second, { confirm: true }).ok, false);
  assert.deepEqual(instance.getRoute(), []);
});

test('失败回滚：写入抛错时内存与存储均保持原状', () => {
  const storage = makeStorage({}, { failSet: false });
  const { instance } = makeTrips({ storage });
  instance.toggleFavorite('store-sh-001');
  instance.toggleStop('store-sh-002');
  const beforeStorage = storage.map.get(trips.STORAGE_KEY);

  storage.failSet = true;
  const fav = instance.toggleFavorite('store-sh-003');
  assert.equal(fav.ok, false);
  assert.match(fav.error, /写入失败/);
  assert.equal(instance.hasFavorite('store-sh-003'), false);
  assert.deepEqual(instance.getFavorites(), ['store-sh-001']);
  assert.equal(storage.map.get(trips.STORAGE_KEY), beforeStorage);

  const stop = instance.toggleStop('store-sh-003');
  assert.equal(stop.ok, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-002']);

  assert.equal(instance.moveStop('store-sh-002', 1).moved, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-002']);

  storage.failSet = false;
  instance.toggleStop('store-sh-003');
  storage.failSet = true;
  const moved = instance.moveStop('store-sh-002', 1);
  assert.equal(moved.ok, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-002', 'store-sh-003']);
  storage.failSet = false;

  const preview = instance.previewImport('{"city":"shanghai","route":["store-sh-001"]}');
  assert.equal(preview.ok, true);
  storage.failSet = true;
  const applied = instance.applyImport(preview, { confirm: true });
  assert.equal(applied.ok, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-002', 'store-sh-003']);
  assert.equal(instance.getState().hasImportPreview, true, '失败后预览仍保留，可重试');
  storage.failSet = false;
  assert.equal(instance.applyImport(preview, { confirm: true }).ok, true);
  assert.deepEqual(instance.getRoute(), ['store-sh-001']);

  storage.failSet = true;
  assert.equal(instance.clearRoute().ok, false);
  assert.deepEqual(instance.getRoute(), ['store-sh-001']);
  storage.failSet = false;
  assert.equal(instance.clearRoute().ok, true);
});

test('损坏存储：非法 JSON/结构/版本清理坏数据，读写异常安全降级', () => {
  const bad = makeStorage({ [trips.STORAGE_KEY]: '{bad' });
  const a = makeTrips({ storage: bad }).instance;
  assert.equal(bad.map.has(trips.STORAGE_KEY), false);
  assert.deepEqual(a.getFavorites(), []);
  assert.equal(a.toggleFavorite('store-sh-001').ok, true);

  const wrongVersion = makeStorage({
    [trips.STORAGE_KEY]: JSON.stringify({ version: 2, cities: { shanghai: { favorites: ['store-sh-001'] } } }),
  });
  const b = makeTrips({ storage: wrongVersion }).instance;
  assert.deepEqual(b.getFavorites(), []);

  const denied = makeStorage({}, { failGet: true, failSet: true });
  const c = makeTrips({ storage: denied }).instance;
  assert.equal(c.getState().storageOk, false);
  const res = c.toggleFavorite('store-sh-001');
  assert.equal(res.ok, false);
  assert.equal(c.hasFavorite('store-sh-001'), false);
  assert.deepEqual(c.getFavorites(), []);

  // wx 风格存储适配器与内存兜底
  const wxMap = new Map();
  const wxStorage = {
    getStorageSync(key) {
      return wxMap.has(key) ? wxMap.get(key) : '';
    },
    setStorageSync(key, value) {
      wxMap.set(key, value);
    },
    removeStorageSync(key) {
      wxMap.delete(key);
    },
  };
  const d = trips.create({ storage: wxStorage });
  d.update('shanghai', STORES_SH);
  assert.equal(d.toggleFavorite('store-sh-001').ok, true);
  assert.equal(wxMap.has(trips.STORAGE_KEY), true);

  const memoryOnly = trips.create({ storage: null });
  memoryOnly.update('shanghai', STORES_SH);
  assert.equal(memoryOnly.toggleFavorite('store-sh-002').ok, true);
  assert.equal(memoryOnly.hasFavorite('store-sh-002'), true);
});

test('已迁址旧门店：保留条目，可移除，不允许重新加入或导入', () => {
  const storage = makeStorage({
    [trips.STORAGE_KEY]: JSON.stringify({
      version: 1,
      cities: {
        shanghai: {
          favorites: ['store-sh-049', 'store-sh-001'],
          route: ['store-sh-049', 'store-sh-002'],
        },
      },
    }),
  });
  const { instance } = makeTrips({ storage, staleIds: ['store-sh-049'] });
  assert.equal(instance.hasFavorite('store-sh-049'), true);
  assert.equal(instance.hasStop('store-sh-049'), true);
  assert.equal(instance.toggleStop('store-sh-049').ok, true);
  assert.equal(instance.hasStop('store-sh-049'), false);
  assert.equal(instance.toggleFavorite('store-sh-049').ok, true);
  assert.equal(instance.hasFavorite('store-sh-049'), false);
  assert.equal(instance.toggleFavorite('store-sh-049').ok, false);
  assert.equal(instance.toggleStop('store-sh-049').ok, false);
  const preview = instance.previewImport('{"city":"shanghai","route":["store-sh-049"]}');
  assert.equal(preview.ok, false);
});

test('全量备份导入：网页 v1 cities 备份可预览确认导入当前城市，不写其他城市', () => {
  const { instance, storage } = makeTrips();
  const backup = JSON.stringify({
    version: 1,
    cities: {
      shanghai: {
        favorites: ['store-sh-001', 'store-sh-001', 'store-bj-001'],
        route: ['store-sh-003', 'store-sh-999'],
      },
      beijing: { favorites: ['store-bj-001'], route: [] },
    },
  });
  const before = storage.map.get(trips.STORAGE_KEY);
  const preview = instance.previewBackupImport(backup);
  assert.equal(preview.ok, true);
  assert.equal(preview.kind, 'backup');
  assert.deepEqual(preview.favorites, ['store-sh-001']);
  assert.deepEqual(preview.route, ['store-sh-003']);
  assert.equal(preview.ignored, 3);
  assert.equal(preview.otherCities, 1);
  assert.equal(storage.map.get(trips.STORAGE_KEY), before);
  assert.equal(instance.applyBackupImport(preview).ok, false);
  assert.equal(instance.applyBackupImport(preview, { confirm: true }).ok, true);
  assert.deepEqual(instance.getFavorites(), ['store-sh-001']);
  assert.deepEqual(instance.getRoute(), ['store-sh-003']);
  const saved = JSON.parse(storage.map.get(trips.STORAGE_KEY));
  assert.equal(saved.cities.beijing, undefined, '不跨城写入其他城市');
  assert.equal(instance.previewBackupImport('{"cities":[]}').ok, false);
  assert.equal(instance.previewBackupImport('{"cities":{}}').ok, false);
});


test('API 便捷形态：allStores() 注入、确认布尔、按索引移动与导出对象', () => {
  const visible = STORES_SH.slice();
  const storage = makeStorage();
  const instance = trips.create({
    storage,
    city: 'shanghai',
    allStores() {
      return visible;
    },
  });
  assert.equal(instance.toggleStop('store-sh-001').ok, true);
  assert.equal(instance.toggleStop('store-sh-002').ok, true);
  const preview = instance.previewImport('{"city":"shanghai","route":["store-sh-003"]}');
  assert.equal(instance.applyImport(preview, true).ok, true);
  assert.deepEqual(instance.getRoute(), ['store-sh-003']);
  assert.deepEqual(instance.exportRoute(), {
    version: 1,
    city: 'shanghai',
    route: ['store-sh-003'],
  });
  assert.deepEqual(instance.exportStorage().cities.shanghai, {
    favorites: [],
    route: ['store-sh-003'],
  });
  instance.update('shanghai', null, { allStores: () => visible });
  assert.deepEqual(instance.getRoute(), ['store-sh-003']);
  // 调用方缓存失效时 update 不传数组可重新读取 allStores()
  visible.push({ id: 'store-sh-004', name: '新店', mall: 'M', floor: '1F' });
  instance.update('shanghai');
  assert.equal(instance.toggleFavorite('store-sh-004').ok, true);
});

test('清理：clearAll 清除本机存储，失败返回错误', () => {
  const storage = makeStorage();
  const { instance } = makeTrips({ storage });
  instance.toggleFavorite('store-sh-001');
  instance.update('beijing', STORES_BJ);
  instance.toggleStop('store-bj-001');
  assert.equal(storage.map.has(trips.STORAGE_KEY), true);
  const cleared = instance.clearAll();
  assert.equal(cleared.ok, true);
  assert.equal(storage.map.has(trips.STORAGE_KEY), false);
  assert.deepEqual(instance.getFavorites(), []);
  assert.deepEqual(instance.getRoute(), []);
  instance.update('shanghai', STORES_SH);
  assert.deepEqual(instance.getFavorites(), []);

  storage.failRemove = true;
  assert.equal(instance.clearAll().ok, false);
});
