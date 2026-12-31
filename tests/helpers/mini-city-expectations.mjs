import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');
export const MINI = path.join(ROOT, 'miniprogram');
export const SNAPSHOT_PATH = path.join(MINI, 'snapshots/national.js');
export const NATIONAL_PATH = path.join(MINI, 'utils/national.js');
export const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);

const require = createRequire(import.meta.url);

function readJsonDir(rel) {
  const dir = path.join(ROOT, rel);
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
}

// 独立公开源（data/）期望：不读取 miniprogram/snapshots/national.js。
export function loadSource() {
  const cities = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));
  const stores = readJsonDir('data/stores');
  const observations = readJsonDir('data/observations');
  const boxes = readJsonDir('data/catalog/boxes').sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const visibleStores = stores.filter(
    (store) => VISIBLE_VERIFICATIONS.has(store.verification) && store.status !== 'closed'
  );
  const visibleByCity = {};
  for (const city of cities) visibleByCity[city.id] = 0;
  for (const store of visibleStores) {
    visibleByCity[store.city] = (visibleByCity[store.city] || 0) + 1;
  }
  const pendingIds = stores
    .filter((store) => !VISIBLE_VERIFICATIONS.has(store.verification) || store.status === 'closed')
    .map((store) => store.id);
  const totalVisible = visibleStores.length;
  return { cities, stores, visibleStores, observations, boxes, visibleByCity, pendingIds, totalVisible };
}

export function loadSnapshot() {
  const raw = JSON.parse(
    fs.readFileSync(SNAPSHOT_PATH, 'utf8')
      .replace(/^module\.exports = /, '')
      .replace(/;\n$/, '')
  );
  // 快照体积敏感字段使用确定性压缩编码；此处解码回与旧格式一致的对象再断言。
  return require(path.join(MINI, 'utils/snapshot-codec.js')).decodeSnapshot(raw);
}

export function loadNationalFresh() {
  for (const key of Object.keys(require.cache)) {
    if (key === NATIONAL_PATH || key === SNAPSHOT_PATH) delete require.cache[key];
  }
  return require(NATIONAL_PATH);
}

export function loadNationalLive() {
  return require(NATIONAL_PATH);
}

export function sourceCityById(id) {
  return loadSource().cities.find((city) => city.id === id) || null;
}

export function sourceCityNames() {
  return loadSource().cities.map((city) => city.name);
}

export function expectedCityCount(cityId) {
  return loadSource().visibleByCity[cityId] || 0;
}

export function snapshotCityCount(cityId) {
  const snapshot = loadSnapshot();
  const city = snapshot.cities.find((item) => item.id === cityId);
  return city ? city.count : 0;
}

export function expectedBoxes() {
  return loadSource().boxes;
}

export function expectedStoreHits(cityId, query, options = {}) {
  const source = loadSource();
  const recordScope = require(path.join(MINI, 'utils/record-scope.js'));
  const excludeCity = options.excludeCity || '';
  let stores = cityId
    ? source.visibleStores.filter((store) => store.city === cityId)
    : source.visibleStores;
  let observations = source.observations;
  if (excludeCity) {
    stores = stores.filter((store) => store.city !== excludeCity);
    const hiddenIds = new Set(
      source.visibleStores.filter((store) => store.city === excludeCity).map((store) => store.id)
    );
    observations = observations.filter((obs) => !hiddenIds.has(obs.store_id));
  }
  return recordScope
    .searchStores(stores, source.boxes, observations, query)
    .map((store) => store.id)
    .sort();
}

export function expectedBoxHits(boxNo, options = {}) {
  return expectedStoreHits(null, boxNo, options);
}

export function cityNameOf(cityId) {
  const city = loadSource().cities.find((item) => item.id === cityId);
  return city ? city.name : '';
}

function fixtureCityId(source, preferred) {
  const protectedIds = new Set(['shanghai', 'beijing', 'shenzhen']);
  if (preferred && source.cities.some((city) => city.id === preferred)) return preferred;
  const candidates = source.cities.filter((city) => !protectedIds.has(city.id));
  const pool = candidates.length ? candidates : source.cities;
  return pool[pool.length - 1].id;
}

function loadRealNational() {
  return loadNationalFresh();
}

// 隔离 fixture：不写仓库文件，仅在当前测试内拦截 national.js 的加载，
// 让一个城市在快照中表现为空城，用于所有城市都有门店时继续覆盖空城契约。
export function installEmptyCityFixture(t, cityId) {
  const source = loadSource();
  const targetId = cityId || fixtureCityId(source);
  const real = loadRealNational();
  const original = real.city(targetId);
  const realStoreCount = original.cityPkg.store_count || original.cityPkg.stores.length;
  const realObservationCount = original.cityPkg.observation_count || original.cityPkg.observations.length;
  const hadManifestCity = Boolean(real.manifest().cities && real.manifest().cities[targetId]);

  function adjustedManifest() {
    const manifest = real.manifest();
    if (manifest.cities) delete manifest.cities[targetId];
    if (manifest.counts) {
      manifest.counts.stores = Math.max(0, (manifest.counts.stores || 0) - realStoreCount);
      manifest.counts.visible_stores = Math.max(0, (manifest.counts.visible_stores || 0) - realStoreCount);
      manifest.counts.observations = Math.max(0, (manifest.counts.observations || 0) - realObservationCount);
      if (hadManifestCity) manifest.counts.cities = Math.max(0, (manifest.counts.cities || 0) - 1);
    }
    return manifest;
  }

  const wrapper = {
    listCities() {
      return real.listCities().map((city) =>
        city.id === targetId ? { ...city, count: 0 } : city
      );
    },
    version() {
      return real.version();
    },
    defaultCity() {
      const fallback = real.defaultCity();
      if (fallback !== targetId) return fallback;
      const next = real.listCities().find((city) => city.id !== targetId);
      return next ? next.id : fallback;
    },
    manifest() {
      return adjustedManifest();
    },
    catalog() {
      return real.catalog();
    },
    city(id) {
      if (id === targetId) {
        const result = real.city(id);
        result.cityPkg = {
          ...result.cityPkg,
          store_count: 0,
          observation_count: 0,
          stores: [],
          observations: [],
        };
        result.manifest = adjustedManifest();
        return result;
      }
      const result = real.city(id);
      result.manifest = adjustedManifest();
      return result;
    },
    boxes() {
      return real.boxes();
    },
    allStores() {
      return real.allStores().filter((store) => store.city !== targetId);
    },
    store(id) {
      let cityIdOfStore = null;
      try {
        cityIdOfStore = real.cityOf(id);
      } catch (err) {
        return real.store(id);
      }
      if (cityIdOfStore === targetId) return null;
      return real.store(id);
    },
    cityOf(id) {
      let cityIdOfStore = null;
      try {
        cityIdOfStore = real.cityOf(id);
      } catch (err) {
        return real.cityOf(id);
      }
      return cityIdOfStore === targetId ? null : cityIdOfStore;
    },
    detail(id) {
      let cityIdOfStore = null;
      try {
        cityIdOfStore = real.cityOf(id);
      } catch (err) {
        return real.detail(id);
      }
      if (cityIdOfStore === targetId) return null;
      return real.detail(id);
    },
  };

  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (parent && parent.filename) {
      let resolved = null;
      try {
        resolved = Module._resolveFilename(request, parent, isMain);
      } catch (err) {
        resolved = null;
      }
      if (resolved === NATIONAL_PATH) return wrapper;
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  t.after(() => {
    Module._load = originalLoad;
  });
  for (const key of Object.keys(require.cache)) {
    if (key === NATIONAL_PATH) delete require.cache[key];
  }
  const city = source.cities.find((item) => item.id === targetId) || null;
  return {
    id: targetId,
    name: city ? city.name : original.cityPkg.city_name,
    bounds: city ? city.bounds.slice() : [],
    isFixture: true,
    national: wrapper,
  };
}

export function ensureEmptyCity(t, options = {}) {
  const source = loadSource();
  const empty = source.cities.find((city) => (source.visibleByCity[city.id] || 0) === 0);
  if (empty) {
    return {
      id: empty.id,
      name: empty.name,
      bounds: empty.bounds.slice(),
      isFixture: false,
      national: loadRealNational(),
    };
  }
  return installEmptyCityFixture(t, fixtureCityId(source, options.fixtureCityId));
}
