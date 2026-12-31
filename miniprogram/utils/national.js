/**
 * 小程序本地验证用全国公开数据快照（CommonJS，纯同步、无网络、无 wx 依赖）。
 *
 * 数据由 `node scripts/build-mini-national.mjs` 从现有 Go `build --web` 公开产物
 * 生成，位于 `miniprogram/snapshots/national.js`；不写入受默认生成器管理的
 * `miniprogram/data/`，也不改动旧上海 bundled 快照。
 *
 * 本模块的返回结构与现有 `utils/data.js` 异步接口保持一致，便于后续页面迁移：
 *
 *   const national = require('../../utils/national.js');
 *   national.listCities();
 *   // => [{ id: 'shanghai', name: '上海', prefix: 'sh',
 *   //       bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 51 },
 *   //     { id: 'beijing', name: '北京', prefix: 'bj', ... },
 *   //     { id: 'guangzhou', name: '广州', prefix: 'gz', ..., count: 0 }, ...]
 *   //     （按 data/cities.json 契约顺序返回全部城市，含空城 count=0）
 *
 *   national.version();
 *   // => '2026.12.30-f8074fd3'
 *
 *   national.defaultCity();
 *   // => 'shanghai'（取 miniprogram/config.js 的 defaultCity；无效时取首个城市）
 *
 *   national.city('beijing');
 *   // => 与 data.loadCityData('beijing') resolve 同形：
 *   //    { city: 'beijing',
 *   //      cityPkg: { city: 'beijing', city_name: '北京', version: '...',
 *   //                 generated_at: '...', updated_at: '...',
 *   //                 store_count: 17, observation_count: 0,
 *   //                 stores: [ ...门店摘要... ], observations: [ ... ] },
 *   //      catalog: { version: '...', generated_at: '...', boxes: [ ...8 盒... ] },
 *   //      manifest: { version: '...', generated_at: '...', counts: {...},
 *   //                  cities: {...}, catalog: {...} },
 *   //      source: 'bundled', stale: false }
 *   // 空城（如 national.city('guangzhou')）返回 store_count=0、stores=[]、
 *   // observations=[]，绝不回退到其他城市或上海数据。
 *
 *   national.boxes();
 *   // => [ { id: 'box-pass-24', box_no: '24.0', name: '...', ... }, ... ]
 *   //    （8 条公开盒号目录）
 *
 *   national.allStores();
 *   // => [ ...全部 78 家可见门店摘要，顺序按城市契约 + 门店 id... ]
 *
 *   national.store('store-bj-001');
 *   // => 门店摘要对象 { id: 'store-bj-001', name: '...', city: 'beijing',
 *   //    city_name: '北京', mall, floor, address, latitude, longitude,
 *   //    coordinate_precision, status, arknights_level, product_types,
 *   //    verification, last_verified_at, updated_at, source_count,
 *   //    observation_count, box_ids }；未知/不可见返回 null
 *
 *   national.detail('store-bj-001');
 *   // => 与 data.getStoreDetail('store-bj-001') resolve 同形：
 *   //    { detail: { id, name, city, city_name, mall, floor, address, latitude,
 *   //                longitude, coordinate_system, coordinate_precision, status,
 *   //                arknights_level, product_types, verification,
 *   //                last_verified_at, updated_at, sources: [...],
 *   //                notes, observations: [...], boxes: [...] },
 *   //      source: 'bundled', stale: false }
 *   // 未知/不可见返回 null。
 *
 *   national.cityOf('store-bj-001');
 *   // => 'beijing'；未知返回 null。
 *
 * 受控 ID：城市/门店 ID 必须是安全的小写字母数字连字符（不接受路径、`..`、
 * `__proto__` 等）；格式非法直接抛出 Error。未知城市调用 city() 抛出 Error。
 */
const config = require('../config.js');
const snapshotCodec = require('./snapshot-codec.js');

// 快照仍为单份 CommonJS；体积敏感字段（packages/门店详情）经确定性压缩编码，
// 加载时一次性解码为与旧快照完全相同的对象，对外 API 与返回结构保持不变。
let cachedSnapshot = null;

function snapshotData() {
  if (cachedSnapshot === null) {
    cachedSnapshot = snapshotCodec.decodeSnapshot(require('../snapshots/national.js'));
  }
  return cachedSnapshot;
}

const SAFE_CITY_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const SAFE_STORE_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  if (value === null || value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function safeCityId(id) {
  return typeof id === 'string' && SAFE_CITY_RE.test(id);
}

function safeStoreId(id) {
  return typeof id === 'string' && SAFE_STORE_RE.test(id);
}

function assertSnapshotShape() {
  if (!isPlainObject(snapshotData())) fail('全国数据快照格式无效');
  if (!isPlainObject(snapshotData().manifest) || !isPlainObject(snapshotData().packages)) fail('全国数据快照缺少 manifest/packages');
  if (!Array.isArray(snapshotData().cities) || snapshotData().cities.length === 0) fail('全国数据快照缺少城市列表');
  if (!isPlainObject(snapshotData().catalog) || !Array.isArray(snapshotData().catalog.boxes)) fail('全国数据快照缺少盒号目录');
  if (!isPlainObject(snapshotData().stores)) fail('全国数据快照缺少门店详情');
  if (snapshotData().manifest.version !== snapshotData().version) fail('全国数据快照版本不一致');
  if (snapshotData().catalog.version !== snapshotData().version) fail('全国数据快照盒号目录版本不一致');
}

function cityMetaById(id) {
  if (!safeCityId(id)) fail('城市 ID 无效: ' + String(id));
  for (const city of snapshotData().cities) {
    if (city && city.id === id) return city;
  }
  return null;
}

function listCities() {
  assertSnapshotShape();
  return snapshotData().cities.map((city) => ({
    id: city.id,
    name: city.name,
    prefix: city.prefix,
    bounds: Array.isArray(city.bounds) ? city.bounds.slice() : [],
    target: city.target,
    count: city.count,
  }));
}

function version() {
  assertSnapshotShape();
  return snapshotData().version;
}

function defaultCity() {
  assertSnapshotShape();
  const configured = config && typeof config.defaultCity === 'string' ? config.defaultCity : '';
  if (configured && cityMetaById(configured)) return configured;
  return snapshotData().cities[0].id;
}

function city(id) {
  assertSnapshotShape();
  const meta = cityMetaById(id);
  if (!meta) fail('城市数据不存在: ' + String(id));
  const pkg = hasOwn(snapshotData().packages, id) ? snapshotData().packages[id] : null;
  if (!isPlainObject(pkg)) fail('城市数据包缺失: ' + String(id));
  if (pkg.city !== id) fail('城市数据包与城市不匹配: ' + String(id));
  if (pkg.version !== snapshotData().version) fail('城市数据包版本不一致: ' + String(id));
  if (!Array.isArray(pkg.stores) || !Array.isArray(pkg.observations)) {
    fail('城市数据包结构无效: ' + String(id));
  }
  return {
    city: id,
    cityPkg: clone(pkg),
    catalog: clone(snapshotData().catalog),
    manifest: clone(snapshotData().manifest),
    source: 'bundled',
    stale: false,
  };
}

function manifest() {
  assertSnapshotShape();
  return clone(snapshotData().manifest);
}

function catalog() {
  assertSnapshotShape();
  return clone(snapshotData().catalog);
}

function boxes() {
  assertSnapshotShape();
  return clone(snapshotData().catalog.boxes);
}

function allStores() {
  assertSnapshotShape();
  const out = [];
  for (const cityInfo of snapshotData().cities) {
    const pkg = hasOwn(snapshotData().packages, cityInfo.id) ? snapshotData().packages[cityInfo.id] : null;
    if (!pkg || !Array.isArray(pkg.stores)) continue;
    for (const store of pkg.stores) out.push(store);
  }
  return clone(out);
}

function locateStore(storeId) {
  if (!safeStoreId(storeId)) fail('门店 ID 无效: ' + String(storeId));
  for (const cityInfo of snapshotData().cities) {
    const pkg = hasOwn(snapshotData().packages, cityInfo.id) ? snapshotData().packages[cityInfo.id] : null;
    if (!pkg || !Array.isArray(pkg.stores)) continue;
    for (const store of pkg.stores) {
      if (store && store.id === storeId) return { cityId: cityInfo.id, store };
    }
  }
  return null;
}

function store(storeId) {
  assertSnapshotShape();
  const found = locateStore(storeId);
  return found ? clone(found.store) : null;
}

function cityOf(storeId) {
  assertSnapshotShape();
  const found = locateStore(storeId);
  return found ? found.cityId : null;
}

function detail(storeId) {
  assertSnapshotShape();
  if (!safeStoreId(storeId)) fail('门店 ID 无效: ' + String(storeId));
  if (!hasOwn(snapshotData().stores, storeId)) return null;
  const found = locateStore(storeId);
  if (!found) return null;
  const value = snapshotData().stores[storeId];
  if (!isPlainObject(value) || value.id !== storeId) fail('门店详情与门店不匹配: ' + storeId);
  if (value.city !== found.cityId) fail('门店详情城市不匹配: ' + storeId);
  return { detail: clone(value), source: 'bundled', stale: false };
}

module.exports = {
  listCities,
  version,
  defaultCity,
  manifest,
  catalog,
  city,
  boxes,
  allStores,
  store,
  cityOf,
  detail,
};
