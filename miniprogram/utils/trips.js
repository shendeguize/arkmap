'use strict';

const floorOrder = require('./floor-order.js');
const mallGroup = require('./mall-group.js');

/*
 * 收藏与按城市逛店路线的本地逻辑层（CommonJS、纯本地、无网络、不读写剪贴板）。
 *
 * 与网页 review/guide-trips.js 的 v1 数据格式互认：
 *   - 本地存储：{ version: 1, cities: { <city>: { favorites: [id], route: [id] } } }
 *   - 路线导出：{ version: 1, city: <city>, route: [id] }
 *   - 分享参数：?city=<city>&route=<id>,<id>
 *
 * 本模块只负责数据与校验；复制、弹窗、页面渲染由调用方完成。
 */

const STORAGE_KEY = 'arkmap:trips.v1';
const WEB_STORAGE_KEY = 'arkmap.trips.v1';
const STORAGE_VERSION = 1;
const MAX_ITEMS = 200;
const MAX_IMPORT_CHARS = 20000;
const MAX_IMPORT_TOKENS = 500;
const MAX_SHARE_TOKENS = 500;
const MAX_SHARE_LENGTH = 4096;
const MAX_SHARE_INPUT_CHARS = 8192;

const ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
const CITY_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validId(value) {
  return typeof value === 'string' && ID_RE.test(value);
}

function validCity(value) {
  return typeof value === 'string' && CITY_RE.test(value);
}

function safeText(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return text.length > max ? text.slice(0, max) : text;
}

function finiteCoord(value) {
  const n = Number(value);
  return isFinite(n) && n !== 0 ? n : 0;
}

function sanitizeStore(raw) {
  if (!isPlainObject(raw) || !validId(raw.id)) return null;
  return {
    id: raw.id,
    name: safeText(raw.name, 120) || '未命名门店',
    mall: safeText(raw.mall, 80),
    floor: safeText(raw.floor, 40),
    address: safeText(raw.address, 200),
    latitude: finiteCoord(raw.latitude),
    longitude: finiteCoord(raw.longitude),
    coordinatePrecision: typeof raw.coordinate_precision === 'string' ? raw.coordinate_precision.trim().slice(0, 20) : '',
  };
}

function normalizeList(list, max) {
  const out = [];
  const limit = max || MAX_ITEMS;
  if (!Array.isArray(list)) return out;
  for (let i = 0; i < list.length && out.length < limit; i++) {
    const id = list[i];
    if (validId(id) && out.indexOf(id) === -1) out.push(id);
  }
  return out;
}

function storeLookup(stores) {
  if (Array.isArray(stores)) {
    const map = Object.create(null);
    for (let i = 0; i < stores.length; i++) {
      const store = stores[i];
      if (store && validId(store.id) && !map[store.id]) map[store.id] = store;
    }
    return map;
  }
  if (!isPlainObject(stores)) return null;
  const map = Object.create(null);
  Object.keys(stores).forEach((id) => {
    const store = stores[id];
    if (store && isPlainObject(store)) map[id] = store;
  });
  return map;
}

// 按商场与楼层整理路线/收藏 ID，仅供只读概览；先按当前集合计算等价标题，
// 再按传入 ID 的原始顺序入组，最后排序商场与楼层组。
function groupByMallFloor(ids, stores, city) {
  const groups = [];
  const byMall = Object.create(null);
  const floorsByMall = Object.create(null);
  const lookup = storeLookup(stores);
  if (!lookup) return groups;
  const list = Array.isArray(ids) ? ids : [];
  const mallFloors = Object.create(null);
  list.forEach((id) => {
    if (typeof id !== 'string') return;
    const store = lookup[id];
    if (!store) return;
    const rawMall = typeof store.mall === 'string' ? store.mall.trim() : '';
    const cityId = city || (typeof store.city === 'string' ? store.city : '');
    const mall = rawMall ? mallGroup.groupMallName(rawMall, cityId) || '商场待确认' : '商场待确认';
    if (!mallFloors[mall]) mallFloors[mall] = [];
    mallFloors[mall].push(floorOrder.floorText(store));
  });
  list.forEach((id) => {
    if (typeof id !== 'string') return;
    const store = lookup[id];
    if (!store) return;
    const rawMall = typeof store.mall === 'string' ? store.mall.trim() : '';
    const cityId = city || (typeof store.city === 'string' ? store.city : '');
    const mall = rawMall ? mallGroup.groupMallName(rawMall, cityId) || '商场待确认' : '商场待确认';
    let group = byMall[mall];
    if (!group) {
      group = { mall: mall, floors: [], count: 0 };
      byMall[mall] = group;
      floorsByMall[mall] = Object.create(null);
      groups.push(group);
    }
    const rawFloor = floorOrder.floorText(store);
    const info = floorOrder.floorGroupInfo(rawFloor);
    let canMerge = false;
    if (info.mergeable) {
      const spellings = Object.create(null);
      for (const floor of mallFloors[mall]) {
        const other = floorOrder.floorGroupInfo(floor);
        if (other.mergeable && other.key === info.key) spellings[other.raw] = true;
      }
      canMerge = Object.keys(spellings).length >= 2;
    }
    const floorKey = canMerge ? 'floor:' + info.key : info.key;
    const floor = canMerge ? info.label : rawFloor;
    let floorGroup = floorsByMall[mall][floorKey];
    if (!floorGroup) {
      floorGroup = { floor: floor, ids: [] };
      floorsByMall[mall][floorKey] = floorGroup;
      group.floors.push(floorGroup);
    }
    floorGroup.ids.push(id);
    group.count += 1;
  });
  groups.sort((a, b) => floorOrder.compareText(a.mall, b.mall));
  groups.forEach((group) => {
    group.floors.sort((a, b) => floorOrder.compareFloor(a.floor, b.floor));
  });
  return groups;
}

function cloneCities(cities) {
  return JSON.parse(JSON.stringify(cities || {}));
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    _map: map,
  };
}

function wrapStorage(storage) {
  if (!storage || typeof storage !== 'object') return null;
  if (
    typeof storage.getItem === 'function' &&
    typeof storage.setItem === 'function'
  ) {
    return {
      getItem(key) {
        const value = storage.getItem(key);
        return value === undefined ? null : value;
      },
      setItem(key, value) {
        storage.setItem(key, String(value));
      },
      removeItem(key) {
        if (typeof storage.removeItem === 'function') storage.removeItem(key);
        else storage.setItem(key, '');
      },
    };
  }
  if (
    typeof storage.getStorageSync === 'function' &&
    typeof storage.setStorageSync === 'function'
  ) {
    return {
      getItem(key) {
        const value = storage.getStorageSync(key);
        return value === '' || value === undefined || value === null ? null : value;
      },
      setItem(key, value) {
        storage.setStorageSync(key, String(value));
      },
      removeItem(key) {
        if (typeof storage.removeStorageSync === 'function') {
          storage.removeStorageSync(key);
        } else {
          storage.setStorageSync(key, '');
        }
      },
    };
  }
  return null;
}

function resolveStorage(storage) {
  const injected = wrapStorage(storage);
  if (injected) return injected;
  if (typeof wx !== 'undefined' && wx) {
    const wxAdapter = wrapStorage(wx);
    if (wxAdapter) return wxAdapter;
  }
  return createMemoryStorage();
}

function serializeCities(cities) {
  const source = isPlainObject(cities) ? cities : {};
  const out = {};
  Object.keys(source)
    .sort()
    .forEach((cityId) => {
      if (!validCity(cityId)) return;
      const entry = source[cityId];
      if (!isPlainObject(entry)) return;
      const favorites = normalizeList(entry.favorites, MAX_ITEMS);
      const route = normalizeList(entry.route, MAX_ITEMS);
      if (favorites.length || route.length) {
        out[cityId] = { favorites: favorites, route: route };
      }
    });
  return { version: STORAGE_VERSION, cities: out };
}

function decodePart(part) {
  return decodeURIComponent(String(part).replace(/\+/g, ' '));
}

function parseQuery(input) {
  let text = typeof input === 'string' ? input.trim() : '';
  if (!text) return { error: '分享内容为空。' };
  if (text.length > MAX_SHARE_INPUT_CHARS) {
    return { error: '分享内容过长。' };
  }
  const hashIndex = text.indexOf('#');
  if (hashIndex !== -1) text = text.slice(0, hashIndex);
  const queryIndex = text.indexOf('?');
  if (queryIndex !== -1) text = text.slice(queryIndex + 1);
  if (!text) return { error: '分享内容中没有路线参数。' };
  const params = Object.create(null);
  if (text.indexOf('=') === -1 && text.indexOf('&') === -1) {
    params.route = text;
  } else {
    const parts = text.split('&');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      const eq = part.indexOf('=');
      const rawKey = eq === -1 ? part : part.slice(0, eq);
      const rawValue = eq === -1 ? '' : part.slice(eq + 1);
      let key;
      let value;
      try {
        key = decodePart(rawKey);
        value = decodePart(rawValue);
      } catch (err) {
        return { error: '分享参数编码无效。' };
      }
      if (key && !Object.prototype.hasOwnProperty.call(params, key)) {
        params[key] = value;
      }
    }
  }
  return { params: params };
}

function createTrips(options) {
  const opts = isPlainObject(options) ? options : {};
  const storageKey =
    typeof opts.storageKey === 'string' && opts.storageKey
      ? opts.storageKey
      : STORAGE_KEY;
  const adapter = resolveStorage(opts.storage);
  let storeSource = typeof opts.allStores === 'function' ? opts.allStores : null;
  let tokenSeq = 0;

  const state = {
    city: '',
    stores: Object.create(null),
    storeIds: [],
    staleIds: Object.create(null),
    cities: {},
    favorites: [],
    route: [],
    storageOk: true,
    pendingImport: null,
    pendingBackup: null,
    pendingShare: null,
  };

  function nextToken() {
    tokenSeq += 1;
    return 'trips-preview-' + tokenSeq;
  }

  function loadCities() {
    let raw;
    try {
      raw = adapter.getItem(storageKey);
    } catch (err) {
      state.storageOk = false;
      return {};
    }
    if (raw === null || raw === undefined || raw === '') {
      state.storageOk = true;
      return {};
    }
    let parsed;
    try {
      parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (err) {
      try {
        adapter.removeItem(storageKey);
      } catch (ignore) {
        /* ignore */
      }
      return {};
    }
    if (!isPlainObject(parsed) || !isPlainObject(parsed.cities)) {
      try {
        adapter.removeItem(storageKey);
      } catch (ignore) {
        /* ignore */
      }
      return {};
    }
    if (parsed.version !== undefined && parsed.version !== STORAGE_VERSION) {
      return {};
    }
    const cities = {};
    Object.keys(parsed.cities).forEach((cityId) => {
      if (!validCity(cityId)) return;
      const entry = parsed.cities[cityId];
      if (!isPlainObject(entry)) return;
      const favorites = normalizeList(entry.favorites, MAX_ITEMS);
      const route = normalizeList(entry.route, MAX_ITEMS);
      if (favorites.length || route.length) {
        cities[cityId] = { favorites: favorites, route: route };
      }
    });
    return cities;
  }

  function writeCities(cities) {
    try {
      adapter.setItem(storageKey, JSON.stringify(serializeCities(cities)));
      state.storageOk = true;
      return { ok: true };
    } catch (err) {
      state.storageOk = false;
      return { ok: false, error: '本地存储写入失败，请稍后重试。' };
    }
  }

  function currentCitiesSnapshot() {
    const next = cloneCities(state.cities);
    if (state.city) {
      const favorites = normalizeList(state.favorites, MAX_ITEMS);
      const route = normalizeList(state.route, MAX_ITEMS);
      if (favorites.length || route.length) {
        next[state.city] = { favorites: favorites, route: route };
      } else {
        delete next[state.city];
      }
    }
    return next;
  }

  function transaction(mutator) {
    const beforeCities = cloneCities(state.cities);
    const beforeFavorites = state.favorites.slice();
    const beforeRoute = state.route.slice();
    const beforePendingImport = state.pendingImport;
    const beforePendingBackup = state.pendingBackup;
    const beforePendingShare = state.pendingShare;
    const result = mutator();
    if (!result || result.ok === false) return result;
    const nextCities = currentCitiesSnapshot();
    const written = writeCities(nextCities);
    if (!written.ok) {
      state.cities = beforeCities;
      state.favorites = beforeFavorites;
      state.route = beforeRoute;
      state.pendingImport = beforePendingImport;
      state.pendingBackup = beforePendingBackup;
      state.pendingShare = beforePendingShare;
      return { ok: false, error: written.error };
    }
    state.cities = nextCities;
    return result;
  }

  function storePrecision(id) {
    const store = validId(id) ? state.stores[id] : null;
    return store ? store.coordinatePrecision : '';
  }

  function isKnownId(id) {
    return Boolean(validId(id) && (state.stores[id] || state.staleIds[id]));
  }

  function resolveStoreList(storeList, updateOpts) {
    if (Array.isArray(storeList)) return storeList;
    if (typeof storeList === 'function') {
      storeSource = storeList;
      try {
        const value = storeList();
        return Array.isArray(value) ? value : [];
      } catch (err) {
        return [];
      }
    }
    const provided = updateOpts && updateOpts.allStores;
    if (Array.isArray(provided)) return provided;
    if (typeof provided === 'function') {
      storeSource = provided;
      try {
        const value = provided();
        return Array.isArray(value) ? value : [];
      } catch (err) {
        return [];
      }
    }
    if (storeSource) {
      try {
        const value = storeSource();
        return Array.isArray(value) ? value : [];
      } catch (err) {
        return [];
      }
    }
    return [];
  }

  function update(cityId, storeList, updateOptions) {
    const updateOpts = isPlainObject(updateOptions) ? updateOptions : {};
    const resolvedStores = resolveStoreList(storeList, updateOpts);
    const cid = validCity(cityId) ? cityId : '';
    const cityChanged = cid !== state.city;
    state.city = cid;
    state.stores = Object.create(null);
    state.storeIds = [];
    state.staleIds = Object.create(null);
    if (Array.isArray(resolvedStores)) {
      for (let i = 0; i < resolvedStores.length; i++) {
        const store = sanitizeStore(resolvedStores[i]);
        if (store && !state.stores[store.id]) {
          state.stores[store.id] = store;
          state.storeIds.push(store.id);
        }
      }
    }
    if (Array.isArray(updateOpts.staleIds)) {
      updateOpts.staleIds.forEach((id) => {
        if (validId(id) && !state.stores[id]) state.staleIds[id] = true;
      });
    }
    if (cityChanged) {
      state.pendingImport = null;
      state.pendingBackup = null;
      state.pendingShare = null;
    }
    const saved = cid && state.cities[cid] ? state.cities[cid] : { favorites: [], route: [] };
    const favorites = normalizeList(saved.favorites, MAX_ITEMS).filter(isKnownId);
    const route = normalizeList(saved.route, MAX_ITEMS).filter(isKnownId);
    const cleaned =
      favorites.length !== normalizeList(saved.favorites, MAX_ITEMS).length ||
      route.length !== normalizeList(saved.route, MAX_ITEMS).length;
    const hasStoreContext =
      resolvedStores.length > 0 || Object.keys(state.staleIds).length > 0;
    state.favorites = favorites;
    state.route = route;
    if (cleaned && cid && hasStoreContext) {
      const beforeCities = cloneCities(state.cities);
      const nextCities = currentCitiesSnapshot();
      const written = writeCities(nextCities);
      if (written.ok) {
        state.cities = nextCities;
      } else {
        state.cities = beforeCities;
      }
    }
    return {
      ok: true,
      city: state.city,
      favorites: state.favorites.slice(),
      route: state.route.slice(),
      cleaned: cleaned,
      storageOk: state.storageOk,
    };
  }

  function hasFavorite(id) {
    return isKnownId(id) && state.favorites.indexOf(id) !== -1;
  }

  function hasStop(id) {
    return isKnownId(id) && state.route.indexOf(id) !== -1;
  }

  function toggleFavorite(id) {
    if (!validId(id)) return { ok: false, error: '无效的门店 ID。' };
    if (!state.city) return { ok: false, error: '请先选择城市。' };
    return transaction(() => {
      const index = state.favorites.indexOf(id);
      if (index !== -1) {
        state.favorites.splice(index, 1);
        return {
          ok: true,
          changed: true,
          active: false,
          favorites: state.favorites.slice(),
        };
      }
      if (!state.stores[id]) {
        return { ok: false, error: '只能收藏当前城市可见的门店。' };
      }
      if (state.favorites.length >= MAX_ITEMS) {
        return { ok: false, error: '收藏已达上限（' + MAX_ITEMS + ' 家）。' };
      }
      state.favorites.push(id);
      return {
        ok: true,
        changed: true,
        active: true,
        favorites: state.favorites.slice(),
      };
    });
  }

  function toggleStop(id) {
    if (!validId(id)) return { ok: false, error: '无效的门店 ID。' };
    if (!state.city) return { ok: false, error: '请先选择城市。' };
    return transaction(() => {
      const index = state.route.indexOf(id);
      if (index !== -1) {
        state.route.splice(index, 1);
        return {
          ok: true,
          changed: true,
          active: false,
          route: state.route.slice(),
        };
      }
      if (!state.stores[id]) {
        return { ok: false, error: '只能把当前城市可见的门店加入路线。' };
      }
      if (state.route.length >= MAX_ITEMS) {
        return { ok: false, error: '路线站点已达上限（' + MAX_ITEMS + ' 站）。' };
      }
      state.route.push(id);
      return {
        ok: true,
        changed: true,
        active: true,
        route: state.route.slice(),
      };
    });
  }

  function removeStop(id) {
    if (!validId(id)) return { ok: false, error: '无效的门店 ID。' };
    if (state.route.indexOf(id) === -1) {
      return { ok: true, changed: false, removed: false, route: state.route.slice() };
    }
    return transaction(() => {
      state.route.splice(state.route.indexOf(id), 1);
      return { ok: true, changed: true, removed: true, route: state.route.slice() };
    });
  }

  function moveStop(id, delta) {
    if (!validId(id)) return { ok: false, error: '无效的门店 ID。' };
    const step = Number(delta);
    if (step !== -1 && step !== 1) {
      return { ok: false, error: '移动方向必须为 -1（上移）或 1（下移）。' };
    }
    const index = state.route.indexOf(id);
    if (index === -1) return { ok: false, error: '路线中没有该门店。' };
    const target = index + step;
    if (target < 0 || target >= state.route.length) {
      return {
        ok: true,
        changed: false,
        moved: false,
        route: state.route.slice(),
      };
    }
    return transaction(() => {
      const tmp = state.route[index];
      state.route[index] = state.route[target];
      state.route[target] = tmp;
      return {
        ok: true,
        changed: true,
        moved: true,
        index: target,
        route: state.route.slice(),
      };
    });
  }

  function moveStopByIndex(index, delta) {
    const numeric = Number(index);
    const step = Number(delta);
    if (!isFinite(numeric) || Math.floor(numeric) !== numeric || numeric < 0 || numeric >= state.route.length) {
      return { ok: false, error: '路线站点索引无效。' };
    }
    return moveStop(state.route[numeric], step);
  }

  function clearRoute() {
    if (!state.route.length) {
      return { ok: true, changed: false, route: [] };
    }
    return transaction(() => {
      state.route = [];
      return { ok: true, changed: true, route: [] };
    });
  }

  function clearFavorites() {
    if (!state.favorites.length) {
      return { ok: true, changed: false, favorites: [] };
    }
    return transaction(() => {
      state.favorites = [];
      return { ok: true, changed: true, favorites: [] };
    });
  }

  function clearCity() {
    if (!state.city) return { ok: false, error: '请先选择城市。' };
    return transaction(() => {
      state.favorites = [];
      state.route = [];
      state.pendingImport = null;
      state.pendingBackup = null;
      state.pendingShare = null;
      return { ok: true, changed: true, favorites: [], route: [] };
    });
  }

  function clearAll() {
    try {
      adapter.removeItem(storageKey);
      state.storageOk = true;
    } catch (err) {
      state.storageOk = false;
      return { ok: false, error: '清理本机数据失败，请稍后重试。' };
    }
    state.cities = {};
    state.favorites = [];
    state.route = [];
    state.pendingImport = null;
    state.pendingBackup = null;
    state.pendingShare = null;
    return { ok: true, changed: true, favorites: [], route: [] };
  }

  function exportRoute() {
    return { version: STORAGE_VERSION, city: state.city, route: state.route.slice() };
  }

  function exportRouteJson() {
    return JSON.stringify(exportRoute(), null, 2);
  }

  function exportStorage() {
    return serializeCities(currentCitiesSnapshot());
  }

  function exportStorageJson() {
    return JSON.stringify(exportStorage(), null, 2);
  }

  function previewImport(text) {
    state.pendingImport = null;
    const raw = typeof text === 'string' ? text.trim() : '';
    if (!raw) return { ok: false, error: '请粘贴路线 JSON 后再预览。' };
    if (raw.length > MAX_IMPORT_CHARS) {
      return { ok: false, error: 'JSON 内容过长，请只粘贴路线数据。' };
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: 'JSON 格式无效，请检查后重试。' };
    }
    if (!isPlainObject(data)) {
      return { ok: false, error: 'JSON 顶层应为对象，包含 city 与 route。' };
    }
    if (data.version !== undefined && data.version !== null && data.version !== STORAGE_VERSION) {
      return { ok: false, error: '仅支持 version 1 的路线数据。' };
    }
    if (!state.city) return { ok: false, error: '请先选择城市。' };
    if (data.city !== undefined && data.city !== null && data.city !== '') {
      if (!validCity(data.city)) return { ok: false, error: 'JSON 中的 city 无效。' };
      if (data.city !== state.city) {
        return { ok: false, error: '该路线属于其他城市，不能导入到当前城市。' };
      }
    }
    let source = data.route;
    if (source === undefined && Array.isArray(data.stops)) {
      source = data.stops.map((item) => (isPlainObject(item) ? item.id : item));
    }
    if (!Array.isArray(source)) {
      return { ok: false, error: 'JSON 缺少 route 数组（门店 ID 列表）。' };
    }
    if (source.length > MAX_IMPORT_TOKENS) {
      return { ok: false, error: '路线站点过多，无法导入。' };
    }
    const ids = [];
    let ignored = 0;
    source.forEach((token) => {
      const id = typeof token === 'string' ? token.trim() : '';
      if (!validId(id) || !state.stores[id]) {
        ignored += 1;
        return;
      }
      if (ids.indexOf(id) === -1 && ids.length < MAX_ITEMS) ids.push(id);
    });
    if (!ids.length) {
      return { ok: false, error: '没有可在当前城市导入的门店，请检查路线内容。' };
    }
    const token = nextToken();
    state.pendingImport = { token: token, city: state.city, ids: ids.slice() };
    return {
      ok: true,
      kind: 'import',
      token: token,
      city: state.city,
      ids: ids.slice(),
      ignored: ignored,
      replaces: state.route.length > 0,
      currentCount: state.route.length,
      needsConfirm: true,
    };
  }

  function applyImport(preview, applyOptions) {
    const confirmed = applyOptions === true || (isPlainObject(applyOptions) && applyOptions.confirm === true);
    if (!confirmed) {
      return { ok: false, error: '导入前必须预览并明确确认。' };
    }
    const pending = state.pendingImport;
    if (
      !pending ||
      !isPlainObject(preview) ||
      preview.token !== pending.token ||
      preview.city !== pending.city
    ) {
      return { ok: false, error: '导入预览已失效，请重新预览。' };
    }
    if (pending.city !== state.city) {
      return { ok: false, error: '城市已切换，请重新预览。' };
    }
    const ids = pending.ids.filter((id) => Boolean(state.stores[id]));
    if (!ids.length) {
      return { ok: false, error: '没有可在当前城市导入的门店，请检查路线内容。' };
    }
    const result = transaction(() => {
      state.route = ids.slice();
      return { ok: true, changed: true, route: state.route.slice(), city: state.city };
    });
    if (result.ok) state.pendingImport = null;
    return result;
  }

  function buildShareQuery() {
    if (!state.city) return { ok: false, error: '请先选择城市。' };
    const ids = [];
    state.route.forEach((id) => {
      if (validId(id) && state.stores[id] && ids.indexOf(id) === -1 && ids.length < MAX_ITEMS) {
        ids.push(id);
      }
    });
    if (!ids.length) return { ok: false, error: '当前路线没有可分享的门店。' };
    const query = 'city=' + encodeURIComponent(state.city) + '&route=' + ids.join(',');
    if (query.length > MAX_SHARE_LENGTH) {
      return { ok: false, error: '分享链接过长，请减少路线站点。' };
    }
    return { ok: true, query: query, city: state.city, ids: ids.slice() };
  }

  function buildShareUrl(baseUrl) {
    const built = buildShareQuery();
    if (!built.ok) return built;
    const base = typeof baseUrl === 'string' ? baseUrl.trim() : '';
    if (
      base.length > 512 ||
      /[\u0000-\u001f\u007f\s]/.test(base) ||
      base.indexOf('?') !== -1 ||
      base.indexOf('#') !== -1
    ) {
      return { ok: false, error: '分享链接前缀无效。' };
    }
    const url = base ? base + '?' + built.query : '?' + built.query;
    if (url.length > MAX_SHARE_LENGTH) {
      return { ok: false, error: '分享链接过长，请减少路线站点。' };
    }
    return {
      ok: true,
      url: url,
      query: built.query,
      city: built.city,
      ids: built.ids,
    };
  }

  function previewShare(input) {
    state.pendingShare = null;
    if (!state.city) return { ok: false, error: '请先选择城市。' };
    const parsed = parseQuery(input);
    if (parsed.error) return { ok: false, error: parsed.error };
    const params = parsed.params;
    if (params.city !== undefined && params.city !== '') {
      if (!validCity(params.city)) return { ok: false, error: '分享链接中的城市无效。' };
      if (params.city !== state.city) {
        return { ok: false, error: '该分享路线属于其他城市，不能导入到当前城市。' };
      }
    }
    if (typeof params.route !== 'string' || !params.route) {
      return { ok: false, error: '分享内容中没有路线参数。' };
    }
    let tokens = params.route.split(',');
    if (tokens.length > MAX_SHARE_TOKENS) tokens = tokens.slice(0, MAX_SHARE_TOKENS);
    const ids = [];
    let ignored = 0;
    tokens.forEach((rawToken) => {
      const id = String(rawToken).trim();
      if (!validId(id) || !state.stores[id]) {
        if (id) ignored += 1;
        return;
      }
      if (ids.indexOf(id) === -1 && ids.length < MAX_ITEMS) ids.push(id);
    });
    const token = nextToken();
    const preview = {
      ok: true,
      kind: 'share',
      token: token,
      city: state.city,
      ids: ids.slice(),
      ignored: ignored,
      empty: ids.length === 0,
      replaces: state.route.length > 0,
      currentCount: state.route.length,
      needsConfirm: ids.length > 0,
    };
    if (ids.length) {
      state.pendingShare = { token: token, city: state.city, ids: ids.slice() };
    }
    return preview;
  }

  function applyShare(preview, applyOptions) {
    const confirmed = applyOptions === true || (isPlainObject(applyOptions) && applyOptions.confirm === true);
    if (!confirmed) {
      return { ok: false, error: '导入分享路线前必须预览并明确确认。' };
    }
    const pending = state.pendingShare;
    if (
      !pending ||
      !isPlainObject(preview) ||
      preview.token !== pending.token ||
      preview.city !== pending.city
    ) {
      return { ok: false, error: '分享预览已失效，请重新预览。' };
    }
    if (pending.city !== state.city) {
      return { ok: false, error: '城市已切换，请重新预览。' };
    }
    const ids = pending.ids.filter((id) => Boolean(state.stores[id]));
    if (!ids.length) {
      return { ok: false, error: '分享路线中没有当前城市的可用门店。' };
    }
    const result = transaction(() => {
      state.route = ids.slice();
      return { ok: true, changed: true, route: state.route.slice(), city: state.city };
    });
    if (result.ok) state.pendingShare = null;
    return result;
  }


  function previewBackupImport(text) {
    state.pendingBackup = null;
    const raw = typeof text === 'string' ? text.trim() : '';
    if (!raw) return { ok: false, error: '请粘贴备份 JSON 后再预览。' };
    if (raw.length > MAX_IMPORT_CHARS) {
      return { ok: false, error: 'JSON 内容过长，请只粘贴路线数据。' };
    }
    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: 'JSON 格式无效，请检查后重试。' };
    }
    if (!isPlainObject(data)) {
      return { ok: false, error: 'JSON 顶层应为对象，包含 cities。' };
    }
    if (data.version !== undefined && data.version !== null && data.version !== STORAGE_VERSION) {
      return { ok: false, error: '仅支持 version 1 的收藏与路线备份。' };
    }
    if (!isPlainObject(data.cities)) {
      return { ok: false, error: 'JSON 缺少 cities 对象。' };
    }
    if (!state.city) return { ok: false, error: '请先选择城市。' };
    const entry = data.cities[state.city];
    if (!isPlainObject(entry)) {
      return { ok: false, error: '备份中没有当前城市的收藏与路线。' };
    }
    if (entry.favorites !== undefined && !Array.isArray(entry.favorites)) {
      return { ok: false, error: '当前城市收藏列表格式无效。' };
    }
    if (entry.route !== undefined && !Array.isArray(entry.route)) {
      return { ok: false, error: '当前城市路线列表格式无效。' };
    }
    const rawFavorites = Array.isArray(entry.favorites) ? entry.favorites : [];
    const rawRoute = Array.isArray(entry.route) ? entry.route : [];
    if (rawFavorites.length > MAX_IMPORT_TOKENS || rawRoute.length > MAX_IMPORT_TOKENS) {
      return { ok: false, error: '备份列表过长，无法导入。' };
    }
    const favorites = [];
    const route = [];
    let ignored = 0;
    rawFavorites.forEach((token) => {
      const id = typeof token === 'string' ? token.trim() : '';
      if (!validId(id) || !state.stores[id] || favorites.indexOf(id) !== -1) {
        ignored += 1;
        return;
      }
      if (favorites.length < MAX_ITEMS) favorites.push(id);
    });
    rawRoute.forEach((token) => {
      const id = typeof token === 'string' ? token.trim() : '';
      if (!validId(id) || !state.stores[id] || route.indexOf(id) !== -1) {
        ignored += 1;
        return;
      }
      if (route.length < MAX_ITEMS) route.push(id);
    });
    if (!favorites.length && !route.length) {
      return { ok: false, error: '没有可在当前城市导入的门店，请检查备份内容。' };
    }
    const otherCities = Object.keys(data.cities).filter(
      (cid) => cid !== state.city && validCity(cid)
    ).length;
    const token = nextToken();
    state.pendingBackup = {
      token: token,
      city: state.city,
      favorites: favorites.slice(),
      route: route.slice(),
    };
    return {
      ok: true,
      kind: 'backup',
      token: token,
      city: state.city,
      favorites: favorites.slice(),
      route: route.slice(),
      ids: route.slice(),
      ignored: ignored,
      otherCities: otherCities,
      replaces: state.favorites.length > 0 || state.route.length > 0,
      currentCount: state.favorites.length + state.route.length,
      needsConfirm: true,
    };
  }

  function applyBackupImport(preview, applyOptions) {
    const confirmed = applyOptions === true || (isPlainObject(applyOptions) && applyOptions.confirm === true);
    if (!confirmed) {
      return { ok: false, error: '导入备份前必须预览并明确确认。' };
    }
    const pending = state.pendingBackup;
    if (
      !pending ||
      !isPlainObject(preview) ||
      preview.token !== pending.token ||
      preview.city !== pending.city
    ) {
      return { ok: false, error: '备份预览已失效，请重新预览。' };
    }
    if (pending.city !== state.city) {
      return { ok: false, error: '城市已切换，请重新预览。' };
    }
    const favorites = pending.favorites.filter((id) => Boolean(state.stores[id]));
    const route = pending.route.filter((id) => Boolean(state.stores[id]));
    if (!favorites.length && !route.length) {
      return { ok: false, error: '没有可在当前城市导入的门店，请检查备份内容。' };
    }
    const result = transaction(() => {
      state.favorites = favorites.slice();
      state.route = route.slice();
      return {
        ok: true,
        changed: true,
        favorites: state.favorites.slice(),
        route: state.route.slice(),
        city: state.city,
      };
    });
    if (result.ok) state.pendingBackup = null;
    return result;
  }

  function getState() {
    return {
      city: state.city,
      favorites: state.favorites.slice(),
      route: state.route.slice(),
      storeCount: state.storeIds.length,
      storageOk: state.storageOk,
      hasImportPreview: Boolean(state.pendingImport),
      hasBackupPreview: Boolean(state.pendingBackup),
      hasSharePreview: Boolean(state.pendingShare),
    };
  }

  function getFavorites() {
    return state.favorites.slice();
  }

  function listSavedCities() {
    const out = [];
    Object.keys(state.cities)
      .sort()
      .forEach((cityId) => {
        if (!validCity(cityId)) return;
        const entry = state.cities[cityId];
        if (!isPlainObject(entry)) return;
        const favorites = normalizeList(entry.favorites, MAX_ITEMS).length;
        const route = normalizeList(entry.route, MAX_ITEMS).length;
        if (!favorites && !route) return;
        out.push({
          id: cityId,
          favorites: favorites,
          route: route,
          total: favorites + route,
        });
      });
    return out;
  }

  function getRoute() {
    return state.route.slice();
  }

  function getRouteGroups() {
    return groupByMallFloor(state.route, state.stores, state.city);
  }

  function getFavoriteGroups() {
    return groupByMallFloor(state.favorites, state.stores, state.city);
  }

  state.cities = loadCities();
  if (
    opts.city !== undefined ||
    opts.stores !== undefined ||
    opts.allStores !== undefined
  ) {
    let initialStores = [];
    if (Array.isArray(opts.stores)) initialStores = opts.stores;
    else if (typeof opts.allStores === 'function') {
      try {
        const value = opts.allStores();
        if (Array.isArray(value)) initialStores = value;
      } catch (err) {
        initialStores = [];
      }
    } else if (Array.isArray(opts.allStores)) {
      initialStores = opts.allStores;
    }
    update(opts.city || '', initialStores, { staleIds: opts.staleIds });
  }

  return {
    update: update,
    hasFavorite: hasFavorite,
    toggleFavorite: toggleFavorite,
    storePrecision: storePrecision,
    hasStop: hasStop,
    toggleStop: toggleStop,
    removeStop: removeStop,
    moveStop: moveStop,
    moveStopByIndex: moveStopByIndex,
    clearRoute: clearRoute,
    clearFavorites: clearFavorites,
    clearCity: clearCity,
    clearAll: clearAll,
    exportRoute: exportRoute,
    exportRouteJson: exportRouteJson,
    exportStorage: exportStorage,
    exportStorageJson: exportStorageJson,
    previewImport: previewImport,
    applyImport: applyImport,
    previewBackupImport: previewBackupImport,
    applyBackupImport: applyBackupImport,
    buildShareQuery: buildShareQuery,
    buildShareUrl: buildShareUrl,
    previewShare: previewShare,
    applyShare: applyShare,
    getState: getState,
    getFavorites: getFavorites,
    getRoute: getRoute,
    getRouteGroups: getRouteGroups,
    getFavoriteGroups: getFavoriteGroups,
    listSavedCities: listSavedCities,
  };
}

module.exports = {
  STORAGE_KEY: STORAGE_KEY,
  WEB_STORAGE_KEY: WEB_STORAGE_KEY,
  STORAGE_VERSION: STORAGE_VERSION,
  MAX_ITEMS: MAX_ITEMS,
  MAX_IMPORT_CHARS: MAX_IMPORT_CHARS,
  MAX_SHARE_LENGTH: MAX_SHARE_LENGTH,
  validId: validId,
  validCity: validCity,
  groupByMallFloor: groupByMallFloor,
  create: createTrips,
  createTrips: createTrips,
  createMemoryStorage: createMemoryStorage,
  parseQuery: parseQuery,
};
