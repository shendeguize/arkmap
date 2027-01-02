/* 静态游客查店站公开数据层：只读同站公开白名单文件。
 * 全国数据位于 ./web-map-data/（与 dist 同构），旧上海兼容数据仍读取 ./map-data/。
 * 无依赖、无 import；加载失败时回退最后一份经过校验的本地快照，门店详情按版本按需读取。
 */
(function (global) {
  'use strict';

  var SNAPSHOT_KEY = 'arkmap.guide.snapshot.v1';
  var DETAIL_KEY = 'arkmap.guide.details.v1';
  var INDEX_KEY = 'arkmap.guide.cities.v1';
  var CITY_KEY = 'shanghai';
  var DEFAULT_CITY_FILE = 'cities/shanghai.json';
  var DEFAULT_CATALOG_FILE = 'catalog/boxes.json';
  var DEFAULT_INDEX_FILE = 'index.json';
  var LEGACY_BASE = './map-data/';
  var NATIONAL_BASE = './web-map-data/';
  var CHANNEL_LEGACY = 'legacy';
  var CHANNEL_NATIONAL = 'national';
  var DEFAULT_TIMEOUT = 8000;
  var MAX_DETAIL_ENTRIES = 100;
  var NATIONAL_CONCURRENCY = 3;

  var SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
  var SAFE_STORE_ID_RE = /^store-([a-z]{2,4})-[0-9]{3}$/;
  var SAFE_CITY_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
  var SAFE_CITY_FILE_RE = /^cities\/[a-z0-9-]{2,32}\.json$/;
  var SAFE_CATALOG_FILE_RE = /^catalog\/[a-z0-9_-]+\.json$/;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  // 全国索引不可用时，上海旧渠道仅需这份兜底元信息；全国可用时城市元信息始终来自 index.json。
  var SHANGHAI_FALLBACK_META = {
    id: 'shanghai',
    name: '上海',
    prefix: 'sh',
    bounds: [120.8, 30.6, 122.2, 31.9],
    target: 100,
    count: 0,
  };

  var latestVersion = '';
  var catalogCache = null;
  var inflightCatalog = {};
  var inflightLoad = null;
  var inflightDetails = {};
  var latestVersions = {};
  var channelByCityVersion = {};
  var indexCache = null;
  var inflightIndex = null;
  var inflightNationalCity = {};
  var inflightAutoCity = {};
  var nationalDataCache = {};
  var dataContexts = typeof WeakMap === 'function' ? new WeakMap() : null;

  function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  }

  function nonEmptyString(value) {
    return typeof value === 'string' && value.length > 0;
  }

  function isFiniteNumber(value) {
    return typeof value === 'number' && isFinite(value);
  }

  function isNonNegInt(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 && Math.floor(value) === value;
  }

  function safeId(value) {
    return typeof value === 'string' && SAFE_ID_RE.test(value);
  }

  function safeCityId(value) {
    return typeof value === 'string' && SAFE_CITY_ID_RE.test(value);
  }

  function timeoutMs() {
    var configured = global && global.ARKMAP_GUIDE_TIMEOUT_MS;
    return isFiniteNumber(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT;
  }

  // 可选数据（manifest/目录）只给很短汇合窗口，超时不阻塞首屏，也不打断其后续完成。
  function optionalGraceMs() {
    var configured = global && global.ARKMAP_GUIDE_OPTIONAL_GRACE_MS;
    return isFiniteNumber(configured) && configured >= 0 ? configured : 400;
  }

  function waitSettled(promise, ms) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve();
      }, ms);
      promise.then(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      });
    });
  }

  function baseFor(channel) {
    var rel = channel === CHANNEL_NATIONAL ? NATIONAL_BASE : LEGACY_BASE;
    try {
      if (typeof document !== 'undefined' && document && document.baseURI) {
        return new URL(rel, document.baseURI).href;
      }
    } catch (e) {
      /* 回退到 location */
    }
    try {
      if (typeof location !== 'undefined' && location && location.href) {
        return new URL(rel, location.href).href;
      }
    } catch (e) {
      /* 回退到相对路径 */
    }
    return rel;
  }

  function dataUrl(rel, channel) {
    return new URL(rel, baseFor(channel || CHANNEL_LEGACY)).href;
  }

  function requestJson(url, timeout) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var controller = null;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (controller) {
          try {
            controller.abort();
          } catch (e) {
            /* ignore */
          }
        }
        reject(new Error('请求超时'));
      }, timeout);
      function finish(fn, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      }
      var init = { method: 'GET' };
      try {
        if (typeof AbortController === 'function') {
          controller = new AbortController();
          init.signal = controller.signal;
        }
      } catch (e) {
        controller = null;
      }
      var pending;
      try {
        pending = fetch(url, init);
      } catch (err) {
        finish(reject, err instanceof Error ? err : new Error('网络请求失败'));
        return;
      }
      Promise.resolve(pending)
        .then(function (res) {
          if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
          return res.json();
        })
        .then(
          function (value) {
            finish(resolve, value);
          },
          function (err) {
            finish(reject, err instanceof Error ? err : new Error('响应解析失败'));
          }
        );
    });
  }

  function isValidStoreSummary(store) {
    return (
      isPlainObject(store) &&
      safeId(store.id) &&
      nonEmptyString(store.name) &&
      isFiniteNumber(store.latitude) &&
      isFiniteNumber(store.longitude)
    );
  }

  function isValidObservation(obs) {
    return isPlainObject(obs) && nonEmptyString(obs.id) && nonEmptyString(obs.store_id);
  }

  function isValidBox(box) {
    return isPlainObject(box) && nonEmptyString(box.id);
  }

  function isValidCityPackage(pkg, cityKey) {
    if (!isPlainObject(pkg)) return false;
    if (pkg.city !== cityKey) return false;
    if (!nonEmptyString(pkg.version)) return false;
    if (!Array.isArray(pkg.stores) || !Array.isArray(pkg.observations)) return false;
    if (isNonNegInt(pkg.store_count) && pkg.store_count !== pkg.stores.length) return false;
    if (isNonNegInt(pkg.observation_count) && pkg.observation_count !== pkg.observations.length) return false;
    if (!pkg.stores.every(isValidStoreSummary)) return false;
    if (!pkg.observations.every(isValidObservation)) return false;
    var seen = Object.create(null);
    for (var i = 0; i < pkg.stores.length; i++) {
      if (seen[pkg.stores[i].id]) return false;
      seen[pkg.stores[i].id] = true;
    }
    return true;
  }

  function isValidCatalog(catalog) {
    return (
      isPlainObject(catalog) &&
      nonEmptyString(catalog.version) &&
      Array.isArray(catalog.boxes) &&
      catalog.boxes.every(isValidBox)
    );
  }

  function isValidManifest(manifest, cityKey) {
    if (!isPlainObject(manifest) || !nonEmptyString(manifest.version)) return false;
    if (!isPlainObject(manifest.cities) || !isPlainObject(manifest.catalog)) return false;
    var key = cityKey || CITY_KEY;
    var city = manifest.cities[key];
    if (!isPlainObject(city) || typeof city.file !== 'string' || !SAFE_CITY_FILE_RE.test(city.file)) return false;
    var catalogFile = manifest.catalog.file;
    return typeof catalogFile === 'string' && SAFE_CATALOG_FILE_RE.test(catalogFile);
  }

  function isValidCityMeta(city) {
    if (!isPlainObject(city) || !safeCityId(city.id) || !nonEmptyString(city.name)) return false;
    if (typeof city.prefix !== 'string' || !/^[a-z]{2,4}$/.test(city.prefix)) return false;
    if (!Array.isArray(city.bounds) || city.bounds.length !== 4) return false;
    for (var bi = 0; bi < 4; bi++) {
      if (!isFiniteNumber(city.bounds[bi])) return false;
    }
    if (city.bounds[0] >= city.bounds[2] || city.bounds[1] >= city.bounds[3]) return false;
    if (!isNonNegInt(city.count) || !isNonNegInt(city.target)) return false;
    return true;
  }

  function cloneCityMeta(city) {
    return {
      id: city.id,
      name: city.name,
      prefix: city.prefix,
      bounds: city.bounds.slice(0, 4),
      target: city.target,
      count: city.count,
    };
  }

  function cloneIndex(index) {
    return {
      version: index.version,
      cities: index.cities.map(cloneCityMeta),
    };
  }

  function isValidIndex(index) {
    if (!isPlainObject(index) || !nonEmptyString(index.version)) return false;
    if (!Array.isArray(index.cities)) return false;
    var seen = Object.create(null);
    for (var i = 0; i < index.cities.length; i++) {
      var city = index.cities[i];
      if (!isValidCityMeta(city)) return false;
      if (seen[city.id]) return false;
      seen[city.id] = true;
    }
    return true;
  }

  function isValidNationalManifest(manifest) {
    return (
      isPlainObject(manifest) &&
      nonEmptyString(manifest.version) &&
      isPlainObject(manifest.cities) &&
      isPlainObject(manifest.catalog) &&
      typeof manifest.catalog.file === 'string' &&
      SAFE_CATALOG_FILE_RE.test(manifest.catalog.file)
    );
  }

  function mismatchError(message) {
    var err = new Error(message);
    err.code = 'ARKMAP_CITY_MISMATCH';
    return err;
  }

  function isValidDetail(detail, id) {
    return (
      isPlainObject(detail) &&
      detail.id === id &&
      nonEmptyString(detail.name) &&
      isFiniteNumber(detail.latitude) &&
      isFiniteNumber(detail.longitude) &&
      Array.isArray(detail.observations) &&
      Array.isArray(detail.boxes) &&
      Array.isArray(detail.sources)
    );
  }

  function formatDate(value) {
    if (typeof value !== 'string') return '';
    var m = value.match(/\d{4}-\d{2}-\d{2}/);
    if (!m || !DATE_RE.test(m[0])) return '';
    var parsed = new Date(m[0] + 'T00:00:00Z');
    if (!parsed || isNaN(parsed.getTime())) return '';
    return m[0];
  }

  function todayDate() {
    try {
      return new Date().toISOString().slice(0, 10);
    } catch (e) {
      return '1970-01-01';
    }
  }

  function getStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        return localStorage;
      }
    } catch (e) {
      /* 本地存储不可用 */
    }
    return null;
  }

  function removeItem(key) {
    var storage = getStorage();
    if (!storage) return;
    try {
      if (typeof storage.removeItem === 'function') storage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
  }

  function isValidSnapshot(value) {
    return (
      isPlainObject(value) &&
      nonEmptyString(value.version) &&
      typeof value.updatedAt === 'string' &&
      DATE_RE.test(value.updatedAt) &&
      Array.isArray(value.stores) &&
      value.stores.every(isValidStoreSummary) &&
      Array.isArray(value.observations) &&
      value.observations.every(isValidObservation) &&
      Array.isArray(value.boxes) &&
      value.boxes.every(isValidBox)
    );
  }

  function readSnapshot() {
    var storage = getStorage();
    if (!storage) return null;
    var raw;
    try {
      raw = storage.getItem(SNAPSHOT_KEY);
    } catch (e) {
      return null;
    }
    if (!raw) return null;
    try {
      var value = JSON.parse(raw);
      if (isValidSnapshot(value)) return value;
    } catch (e) {
      /* 损坏快照按不存在处理 */
    }
    removeItem(SNAPSHOT_KEY);
    return null;
  }

  function writeSnapshot(snapshot) {
    var storage = getStorage();
    if (!storage) return;
    try {
      if (typeof storage.setItem === 'function') {
        storage.setItem(
          SNAPSHOT_KEY,
          JSON.stringify({
            version: snapshot.version,
            updatedAt: snapshot.updatedAt,
            stores: snapshot.stores,
            observations: snapshot.observations,
            boxes: snapshot.boxes,
          })
        );
      }
    } catch (e) {
      /* 配额或隐私模式失败时忽略缓存写入 */
    }
  }

  function readDetailMap() {
    return readDetailMapByKey(DETAIL_KEY);
  }

  function readDetailMapByKey(storageKey) {
    var storage = getStorage();
    if (!storage) return {};
    var raw;
    try {
      raw = storage.getItem(storageKey);
    } catch (e) {
      return {};
    }
    if (!raw) return {};
    try {
      var value = JSON.parse(raw);
      if (isPlainObject(value)) return value;
    } catch (e) {
      /* 损坏详情缓存直接清理 */
    }
    removeItem(storageKey);
    return {};
  }

  function readCachedDetail(id, version) {
    if (!version) return null;
    var map = readDetailMap();
    var entry = map[id];
    if (!isPlainObject(entry) || entry.version !== version) return null;
    if (!isValidDetail(entry.detail, id)) return null;
    if (isStaleRelocationStore(entry.detail)) return null;
    return entry.detail;
  }

  function writeCachedDetail(id, version, detail) {
    if (!version) return;
    if (latestVersion && version !== latestVersion) return;
    var storage = getStorage();
    if (!storage || typeof storage.setItem !== 'function') return;
    var map = readDetailMap();
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key !== id && (!isPlainObject(map[key]) || map[key].version !== version)) delete map[key];
    }
    map[id] = { version: version, detail: detail };
    keys = Object.keys(map);
    while (keys.length > MAX_DETAIL_ENTRIES) {
      delete map[keys.shift()];
    }
    try {
      storage.setItem(DETAIL_KEY, JSON.stringify(map));
    } catch (e) {
      /* ignore */
    }
  }

  /* ---------- 全国索引与分城缓存 ---------- */

  function citiesStorageKey() {
    return INDEX_KEY;
  }

  function snapshotStorageKey(cityId) {
    return 'arkmap.guide.snapshot.v2.' + cityId;
  }

  function detailStorageKey(cityId) {
    return 'arkmap.guide.details.v2.' + cityId;
  }

  function readCachedIndex() {
    var storage = getStorage();
    if (!storage) return null;
    var raw;
    try {
      raw = storage.getItem(citiesStorageKey());
    } catch (e) {
      return null;
    }
    if (!raw) return null;
    try {
      var value = JSON.parse(raw);
      if (isValidIndex(value)) return value;
    } catch (e) {
      /* 损坏索引按不存在处理 */
    }
    removeItem(citiesStorageKey());
    return null;
  }

  function writeCachedIndex(index) {
    var storage = getStorage();
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
      storage.setItem(citiesStorageKey(), JSON.stringify(index));
    } catch (e) {
      /* ignore */
    }
  }

  function fetchIndex() {
    if (indexCache) return Promise.resolve(indexCache);
    if (inflightIndex) return inflightIndex;
    inflightIndex = requestJson(dataUrl(DEFAULT_INDEX_FILE, CHANNEL_NATIONAL), timeoutMs())
      .then(function (value) {
        if (!isValidIndex(value)) throw new Error('全国城市索引数据无效');
        indexCache = cloneIndex(value);
        writeCachedIndex(indexCache);
        return indexCache;
      })
      .catch(function (err) {
        var cached = readCachedIndex();
        if (cached) return cloneIndex(cached);
        throw err;
      })
      .then(
        function (value) {
          inflightIndex = null;
          return value;
        },
        function (err) {
          inflightIndex = null;
          throw err;
        }
      );
    return inflightIndex;
  }

  function indexById(index) {
    var map = Object.create(null);
    for (var i = 0; i < index.cities.length; i++) {
      map[index.cities[i].id] = index.cities[i];
    }
    return map;
  }

  function isValidNationalSnapshot(value, cityId) {
    if (!isValidSnapshot(value)) return false;
    if (value.cityId !== cityId) return false;
    for (var i = 0; i < value.stores.length; i++) {
      var city = value.stores[i].city;
      if (city !== undefined && city !== null && city !== '' && city !== cityId) return false;
    }
    return true;
  }

  function readNationalSnapshot(cityId) {
    var storage = getStorage();
    if (!storage) return null;
    var key = snapshotStorageKey(cityId);
    var raw;
    try {
      raw = storage.getItem(key);
    } catch (e) {
      return null;
    }
    if (!raw) return null;
    try {
      var value = JSON.parse(raw);
      if (isValidNationalSnapshot(value, cityId)) return value;
    } catch (e) {
      /* 损坏快照按不存在处理 */
    }
    removeItem(key);
    return null;
  }

  function writeNationalSnapshot(cityId, snapshot) {
    var storage = getStorage();
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
      storage.setItem(
        snapshotStorageKey(cityId),
        JSON.stringify({
          version: snapshot.version,
          updatedAt: snapshot.updatedAt,
          stores: snapshot.stores,
          observations: snapshot.observations,
          boxes: snapshot.boxes,
          cityId: cityId,
          cityName: snapshot.cityName,
          cityMeta: snapshot.cityMeta,
        })
      );
    } catch (e) {
      /* ignore */
    }
  }

  function readCachedNationalDetail(cityId, id, version) {
    if (!version) return null;
    var map = readDetailMapByKey(detailStorageKey(cityId));
    var entry = map[id];
    if (!isPlainObject(entry) || entry.version !== version) return null;
    if (!isValidDetail(entry.detail, id)) return null;
    var detail = entry.detail;
    if (String(detail.city || '').toLowerCase() !== cityId) return null;
    if (isStaleRelocationStore(detail)) return null;
    return detail;
  }

  function writeCachedNationalDetail(cityId, id, version, detail) {
    if (!version) return;
    var latest = latestVersions[CHANNEL_NATIONAL + '|' + cityId];
    if (latest && version !== latest) return;
    var storage = getStorage();
    if (!storage || typeof storage.setItem !== 'function') return;
    var key = detailStorageKey(cityId);
    var map = readDetailMapByKey(key);
    var entries = Object.keys(map);
    for (var i = 0; i < entries.length; i++) {
      var entryKey = entries[i];
      if (entryKey !== id && (!isPlainObject(map[entryKey]) || map[entryKey].version !== version)) {
        delete map[entryKey];
      }
    }
    map[id] = { version: version, detail: detail };
    entries = Object.keys(map);
    while (entries.length > MAX_DETAIL_ENTRIES) {
      delete map[entries.shift()];
    }
    try {
      storage.setItem(key, JSON.stringify(map));
    } catch (e) {
      /* ignore */
    }
  }

  function setDataContext(data, context) {
    if (dataContexts && data && typeof data === 'object') {
      dataContexts.set(data, context);
    }
    if (data && typeof data === 'object' && context && typeof context.channel === 'string') {
      try {
        Object.defineProperty(data, 'channel', {
          value: context.channel,
          enumerable: false,
          configurable: true,
          writable: true,
        });
      } catch (e) {
        data.channel = context.channel;
      }
    }
    return data;
  }

  function getDataContext(data, store) {
    if (!isPlainObject(data)) return null;
    var version = typeof data.version === 'string' ? data.version : '';
    if (dataContexts && dataContexts.has(data)) {
      var saved = dataContexts.get(data);
      if (saved && saved.version === version) return saved;
    }
    if (typeof data.cityId === 'string' && data.cityId) {
      return { channel: CHANNEL_NATIONAL, cityId: data.cityId, version: version };
    }
    var storeCity = isPlainObject(store) && typeof store.city === 'string' ? store.city.trim().toLowerCase() : '';
    if (storeCity && safeCityId(storeCity)) {
      if (nationalDataCache[storeCity] && nationalDataCache[storeCity].data.version === version) {
        return { channel: CHANNEL_NATIONAL, cityId: storeCity, version: version };
      }
      if (latestVersions[CHANNEL_NATIONAL + '|' + storeCity] && latestVersions[CHANNEL_NATIONAL + '|' + storeCity] === version) {
        return { channel: CHANNEL_NATIONAL, cityId: storeCity, version: version };
      }
    }
    return { channel: CHANNEL_LEGACY, cityId: CITY_KEY, version: version };
  }

  function attachCityInfo(data, cityId, cityName, cityMeta, enumerable) {
    var fields = { cityId: cityId, cityName: cityName, cityMeta: cityMeta };
    Object.keys(fields).forEach(function (key) {
      if (enumerable) {
        data[key] = fields[key];
      } else {
        try {
          Object.defineProperty(data, key, {
            value: fields[key],
            enumerable: false,
            configurable: true,
            writable: true,
          });
        } catch (e) {
          data[key] = fields[key];
        }
      }
    });
    return data;
  }

  function isMismatchError(err) {
    return Boolean(err && err.code === 'ARKMAP_CITY_MISMATCH');
  }

  function versionMismatch(message) {
    return mismatchError(message || '城市数据版本不一致');
  }

  async function loadNationalCityPackage(cityId, meta, index) {
    var timeout = timeoutMs();
    var manifestBox = { done: false, value: null };
    var catalogBox = { done: false, value: null };
    var manifestReq = requestJson(dataUrl('manifest.json', CHANNEL_NATIONAL), timeout).then(
      function (v) { manifestBox.done = true; manifestBox.value = v; },
      function () { manifestBox.done = true; }
    );
    var catalogReq = requestJson(dataUrl(DEFAULT_CATALOG_FILE, CHANNEL_NATIONAL), timeout).then(
      function (v) { catalogBox.done = true; catalogBox.value = v; },
      function () { catalogBox.done = true; }
    );

    var defaultCityFile = 'cities/' + cityId + '.json';
    var cityFile = defaultCityFile;
    var pkg = null;
    var version = index.version;
    var updatedAt = '';

    async function readCity(rel) {
      var value;
      try {
        value = await requestJson(dataUrl(rel, CHANNEL_NATIONAL), timeout);
      } catch (err) {
        return { ok: false, network: true };
      }
      if (!isPlainObject(value)) return { ok: false, network: false };
      if (value.city !== cityId) return { ok: false, mismatch: true };
      if (value.version !== index.version) return { ok: false, mismatch: true };
      if (!isValidCityPackage(value, cityId)) return { ok: false, network: false };
      pkg = value;
      version = value.version;
      updatedAt = formatDate(value.updated_at) || formatDate(value.generated_at) || '';
      return { ok: true };
    }

    var cityResult = await readCity(defaultCityFile);
    if (!cityResult.ok && !cityResult.mismatch) {
      await Promise.race([
        manifestReq,
        new Promise(function (resolve) {
          setTimeout(resolve, timeout);
        }),
      ]);
      if (manifestBox.done && isPlainObject(manifestBox.value) && isPlainObject(manifestBox.value.cities)) {
        var declared = manifestBox.value.cities[cityId];
        if (isPlainObject(declared) && typeof declared.file === 'string' && SAFE_CITY_FILE_RE.test(declared.file)) {
          if (declared.file !== defaultCityFile) throw mismatchError('城市数据文件与城市不匹配');
          cityFile = declared.file;
          if (cityFile !== defaultCityFile) cityResult = await readCity(cityFile);
        }
      }
    }
    if (cityResult.mismatch) {
      throw mismatchError('城市数据与全国索引不匹配');
    }

    if (!manifestBox.done) await waitSettled(manifestReq, optionalGraceMs());
    var manifest = null;
    if (manifestBox.done && isValidNationalManifest(manifestBox.value)) {
      manifest = manifestBox.value;
      if (manifest.version !== index.version) throw versionMismatch('全国清单与城市索引版本不一致');
      var declaredCity = manifest.cities[cityId];
      if (isPlainObject(declaredCity)) {
        if (typeof declaredCity.file !== 'string' || declaredCity.file !== 'cities/' + cityId + '.json') {
          throw mismatchError('全国清单中的城市文件与城市不匹配');
        }
        if (declaredCity.version && declaredCity.version !== index.version) {
          throw versionMismatch('全国清单中的城市版本不一致');
        }
      } else if (meta.count > 0) {
        throw mismatchError('全国清单缺少公开店城市');
      }
    }

    if (!cityResult.ok) {
      var cachedCity = readNationalSnapshot(cityId);
      if (cachedCity && cachedCity.version === index.version) {
        if (manifest) {
          var manifestCityEntry = manifest.cities[cityId];
          if (!manifestCityEntry && meta.count > 0) throw mismatchError('全国清单缺少公开店城市');
        }
        var staleNational = filterStaleRelocationData(cachedCity.stores, cachedCity.observations);
        return {
          version: cachedCity.version,
          updatedAt: cachedCity.updatedAt,
          stores: staleNational.stores,
          observations: staleNational.observations,
          boxes: cachedCity.boxes,
          cached: true,
          staleRelocationIds: staleNational.hiddenIds,
          staleRelocationCount: staleNational.hiddenIds.length,
          cityMeta: meta,
          cityName: meta.name,
        };
      }
      // 可见门店数为 0 的城市可能没有单独城市包；按契约返回同版本空数据。
      if (meta.count === 0 && cityResult.network) {
        if (!catalogBox.done) await waitSettled(catalogReq, optionalGraceMs());
        var emptyCatalog = catalogBox.done && isValidCatalog(catalogBox.value) ? catalogBox.value : null;
        if (emptyCatalog && emptyCatalog.version !== index.version) emptyCatalog = null;
        return {
          version: index.version,
          updatedAt: formatDate(manifest && manifest.generated_at) || todayDate(),
          stores: [],
          observations: [],
          boxes: emptyCatalog ? emptyCatalog.boxes : [],
          cached: false,
          cityMeta: meta,
          cityName: meta.name,
        };
      }
      throw new Error('城市公开数据加载失败');
    }

    if (!catalogBox.done) await waitSettled(catalogReq, optionalGraceMs());
    var catalog = catalogBox.done && isValidCatalog(catalogBox.value) ? catalogBox.value : null;
    if (!catalog && manifest && manifest.catalog.file !== DEFAULT_CATALOG_FILE) {
      var altCatalog = await requestJson(dataUrl(manifest.catalog.file, CHANNEL_NATIONAL), timeout).catch(function () {
        return null;
      });
      if (isValidCatalog(altCatalog)) catalog = altCatalog;
    }
    if (catalog && catalog.version !== version) catalog = null;

    var cached = readNationalSnapshot(cityId);
    var boxes = [];
    if (catalog) boxes = catalog.boxes;
    else if (cached && cached.version === version) boxes = cached.boxes;

    var snapshot = {
      version: version,
      updatedAt: updatedAt || todayDate(),
      stores: pkg.stores,
      observations: pkg.observations,
      boxes: boxes,
      cityId: cityId,
      cityName: meta.name,
      cityMeta: cloneCityMeta(meta),
    };
    latestVersions[CHANNEL_NATIONAL + '|' + cityId] = version;
    writeNationalSnapshot(cityId, snapshot);
    return {
      version: snapshot.version,
      updatedAt: snapshot.updatedAt,
      stores: snapshot.stores,
      observations: snapshot.observations,
      boxes: snapshot.boxes,
      cached: false,
      cityMeta: cloneCityMeta(meta),
      cityName: meta.name,
    };
  }

  function finalizeNationalData(cityId, meta, result, cached) {
    var data = {
      version: result.version,
      updatedAt: result.updatedAt,
      stores: result.stores,
      observations: result.observations,
      boxes: result.boxes,
      cached: Boolean(cached),
      staleRelocationIds: Array.isArray(result.staleRelocationIds) ? result.staleRelocationIds.slice() : [],
      staleRelocationCount: isNonNegInt(result.staleRelocationCount) ? result.staleRelocationCount : 0,
      cityId: cityId,
      cityName: meta.name,
      cityMeta: cloneCityMeta(meta),
    };
    setDataContext(data, { channel: CHANNEL_NATIONAL, cityId: cityId, version: data.version });
    return data;
  }

  function loadNationalCity(cityId, index) {
    var meta = indexById(index)[cityId];
    if (!meta) return Promise.reject(mismatchError('城市不在全国索引中'));
    var cachedEntry = nationalDataCache[cityId];
    if (cachedEntry && cachedEntry.version === index.version) return Promise.resolve(cachedEntry.data);
    // 索引声明公开可见门店数为 0 时直接返回同版本空数据，不请求城市包/manifest/目录，避免空城 404。
    if (meta.count === 0) {
      var emptyData = finalizeNationalData(
        cityId,
        meta,
        {
          version: index.version,
          updatedAt: todayDate(),
          stores: [],
          observations: [],
          boxes: [],
          cached: false,
        },
        false
      );
      latestVersions[CHANNEL_NATIONAL + '|' + cityId] = index.version;
      nationalDataCache[cityId] = { data: emptyData, version: index.version };
      return Promise.resolve(emptyData);
    }
    var inflightKey = cityId + '@' + index.version;
    if (inflightNationalCity[inflightKey]) return inflightNationalCity[inflightKey];
    var promise = loadNationalCityPackage(cityId, meta, index)
      .then(
        function (result) {
          var data = finalizeNationalData(cityId, meta, result, result.cached);
          if (!result.cached) {
            latestVersions[CHANNEL_NATIONAL + '|' + cityId] = data.version;
            nationalDataCache[cityId] = { data: data, version: index.version };
          }
          return data;
        },
        function (err) {
          throw err;
        }
      )
      .then(
        function (value) {
          delete inflightNationalCity[inflightKey];
          return value;
        },
        function (err) {
          delete inflightNationalCity[inflightKey];
          throw err;
        }
      );
    inflightNationalCity[inflightKey] = promise;
    return promise;
  }

  async function loadLegacyFresh() {
    var timeout = timeoutMs();
    var manifestBox = { done: false, value: null };
    var catalogBox = { done: false, value: null };
    var manifestReq = requestJson(dataUrl('manifest.json', CHANNEL_LEGACY), timeout).then(
      function (v) { manifestBox.done = true; manifestBox.value = v; },
      function () { manifestBox.done = true; }
    );
    var catalogReq = requestJson(dataUrl(DEFAULT_CATALOG_FILE, CHANNEL_LEGACY), timeout).then(
      function (v) { catalogBox.done = true; catalogBox.value = v; },
      function () { catalogBox.done = true; }
    );
    var cityPkg = null;
    var version = '';
    var updatedAt = '';

    async function readCity(rel) {
      var pkg = await requestJson(dataUrl(rel, CHANNEL_LEGACY), timeout).catch(function () {
        return null;
      });
      if (!isValidCityPackage(pkg, CITY_KEY)) return false;
      cityPkg = pkg;
      version = pkg.version;
      updatedAt = formatDate(pkg.updated_at) || formatDate(pkg.generated_at) || '';
      return true;
    }

    // 城市 JSON 独立支撑首屏：默认路径并行直读，不等待 manifest。
    var cityOk = await readCity(DEFAULT_CITY_FILE);
    if (!cityOk) {
      // 默认路径失败时尝试 manifest 声明的其他同城文件；manifest 挂起不得拖死首屏。
      await Promise.race([
        manifestReq,
        new Promise(function (resolve) {
          setTimeout(resolve, timeout);
        }),
      ]);
      if (manifestBox.done && isValidManifest(manifestBox.value) && manifestBox.value.cities[CITY_KEY].file !== DEFAULT_CITY_FILE) {
        cityOk = await readCity(manifestBox.value.cities[CITY_KEY].file);
      }
    }
    if (!cityOk) throw new Error('城市公开数据加载失败');

    // 可选数据（manifest 版本一致性、盒号目录）仅等待很短汇合窗口，超时不拖累首屏。
    if (!manifestBox.done) await waitSettled(manifestReq, optionalGraceMs());
    var manifest = manifestBox.done && isValidManifest(manifestBox.value) ? manifestBox.value : null;
    if (!catalogBox.done) await waitSettled(catalogReq, optionalGraceMs());
    var catalog = catalogBox.done && isValidCatalog(catalogBox.value) ? catalogBox.value : null;

    if (!catalog && manifest && manifest.catalog.file !== DEFAULT_CATALOG_FILE) {
      var altCatalog = await requestJson(dataUrl(manifest.catalog.file, CHANNEL_LEGACY), timeout).catch(function () {
        return null;
      });
      if (isValidCatalog(altCatalog)) catalog = altCatalog;
    }

    var manifestMatches = Boolean(manifest && manifest.version === version);
    if (catalog && catalog.version !== version) catalog = null;
    if (!updatedAt && manifestMatches) updatedAt = formatDate(manifest.generated_at);

    var cached = readSnapshot();
    var boxes = [];
    if (catalog) {
      boxes = catalog.boxes;
    } else if (cached && cached.version === version) {
      // 可选目录失败时只复用同版本快照中的盒号，不混用其他版本。
      boxes = cached.boxes;
    }

    var snapshot = {
      version: version,
      updatedAt: updatedAt || todayDate(),
      stores: cityPkg.stores,
      observations: cityPkg.observations,
      boxes: boxes,
    };
    latestVersion = version;
    writeSnapshot(snapshot);
    return {
      version: snapshot.version,
      updatedAt: snapshot.updatedAt,
      stores: snapshot.stores,
      observations: snapshot.observations,
      boxes: snapshot.boxes,
      cached: false,
    };
  }

  async function loadLegacyDefault() {
    var freshError = null;
    try {
      var fresh = await loadLegacyFresh();
      setDataContext(fresh, { channel: CHANNEL_LEGACY, cityId: CITY_KEY, version: fresh.version });
      return fresh;
    } catch (err) {
      freshError = err;
    }
    var cached = readSnapshot();
    if (cached) {
      latestVersion = cached.version;
      var staleLegacy = filterStaleRelocationData(cached.stores, cached.observations);
      var data = {
        version: cached.version,
        updatedAt: cached.updatedAt,
        stores: staleLegacy.stores,
        observations: staleLegacy.observations,
        boxes: cached.boxes,
        cached: true,
        staleRelocationIds: staleLegacy.hiddenIds,
        staleRelocationCount: staleLegacy.hiddenIds.length,
      };
      setDataContext(data, { channel: CHANNEL_LEGACY, cityId: CITY_KEY, version: cached.version });
      return data;
    }
    throw freshError || new Error('公开数据加载失败');
  }

  function loadLegacy(options) {
    if (inflightLoad) return inflightLoad;
    inflightLoad = loadLegacyDefault().then(
      function (result) {
        inflightLoad = null;
        if (options && options.attachLegacyCityInfo) {
          var indexMeta = null;
          var knownIndex = indexCache || readCachedIndex();
          if (knownIndex && isPlainObject(knownIndex.cities)) {
            for (var i = 0; i < knownIndex.cities.length; i++) {
              if (knownIndex.cities[i].id === CITY_KEY) { indexMeta = cloneCityMeta(knownIndex.cities[i]); break; }
            }
          }
          var meta = indexMeta || {
            id: CITY_KEY,
            name: SHANGHAI_FALLBACK_META.name,
            prefix: SHANGHAI_FALLBACK_META.prefix,
            bounds: SHANGHAI_FALLBACK_META.bounds.slice(0, 4),
            target: SHANGHAI_FALLBACK_META.target,
            count: result.stores.length,
          };
          attachCityInfo(result, meta.id, meta.name, meta, false);
        } else {
          attachCityInfo(
            result,
            CITY_KEY,
            SHANGHAI_FALLBACK_META.name,
            {
              id: CITY_KEY,
              name: SHANGHAI_FALLBACK_META.name,
              prefix: SHANGHAI_FALLBACK_META.prefix,
              bounds: SHANGHAI_FALLBACK_META.bounds.slice(0, 4),
              target: SHANGHAI_FALLBACK_META.target,
              count: result.stores.length,
            },
            false
          );
        }
        return result;
      },
      function (err) {
        inflightLoad = null;
        throw err;
      }
    );
    return inflightLoad;
  }

  async function loadNationalRequestedCity(cityId) {
    if (!safeCityId(cityId)) throw new Error('城市 id 无效');
    var index;
    try {
      index = await fetchIndex();
    } catch (indexErr) {
      if (cityId === CITY_KEY) {
        return loadLegacy({ attachLegacyCityInfo: true });
      }
      throw indexErr;
    }
    var meta = indexById(index)[cityId];
    if (!meta) {
      if (cityId === CITY_KEY) return loadLegacy({ attachLegacyCityInfo: true });
      throw mismatchError('城市不在全国索引中');
    }
    try {
      return await loadNationalCity(cityId, index);
    } catch (err) {
      if (isMismatchError(err)) throw err;
      if (cityId === CITY_KEY) {
        return loadLegacy({ attachLegacyCityInfo: true });
      }
      throw err;
    }
  }

  function load(options) {
    if (arguments.length === 0) return loadLegacy();
    if (!isPlainObject(options)) return Promise.reject(new Error('加载参数无效'));
    var city = options.city === undefined ? CITY_KEY : options.city;
    if (typeof city !== 'string' || !safeCityId(city)) {
      return Promise.reject(new Error('城市 id 无效'));
    }
    return loadNationalRequestedCity(city);
  }

  function findPublicStore(data, storeId, cityId) {
    if (!isPlainObject(data) || !Array.isArray(data.stores)) return null;
    for (var i = 0; i < data.stores.length; i++) {
      var store = data.stores[i];
      if (!isPlainObject(store) || store.id !== storeId) continue;
      var storeCity = typeof store.city === 'string' ? store.city.toLowerCase() : '';
      if (storeCity && storeCity !== cityId) return null;
      return store;
    }
    return null;
  }

  // 仅接受受控格式的公开门店 ID；完全依据公开 index.json 与公开城市包解析城市并校验门店可见。
  // 绝不把调用方传入的原始字符串拼入文件路径，也不探测未公开/白名单外路径。
  async function resolveStore(storeId) {
    if (typeof storeId !== 'string' || !SAFE_STORE_ID_RE.test(storeId)) {
      return { ok: false, reason: 'invalid' };
    }
    var prefix = /^store-([a-z]{2,4})-[0-9]{3}$/.exec(storeId)[1];
    var index;
    try {
      index = await fetchIndex();
    } catch (indexErr) {
      if (prefix === SHANGHAI_FALLBACK_META.prefix) {
        try {
          var legacy = await loadLegacy({ attachLegacyCityInfo: true });
          if (findPublicStore(legacy, storeId, CITY_KEY)) {
            var legacyMeta = isPlainObject(legacy.cityMeta) ? cloneCityMeta(legacy.cityMeta) : null;
            return {
              ok: true,
              cityId: CITY_KEY,
              cityName: legacy.cityName || SHANGHAI_FALLBACK_META.name,
              cityMeta: legacyMeta,
              storeId: storeId,
            };
          }
          if (Array.isArray(legacy.staleRelocationIds) && legacy.staleRelocationIds.indexOf(storeId) !== -1) {
            return {
              ok: false,
              reason: 'stale',
              cityId: CITY_KEY,
              cityName: legacy.cityName || SHANGHAI_FALLBACK_META.name,
              cityMeta: isPlainObject(legacy.cityMeta) ? cloneCityMeta(legacy.cityMeta) : null,
            };
          }
        } catch (legacyErr) {
          /* 无法解析时按不可用处理 */
        }
      }
      return { ok: false, reason: 'unavailable' };
    }
    var meta = null;
    var matches = 0;
    for (var i = 0; i < index.cities.length; i++) {
      if (index.cities[i].prefix === prefix) {
        meta = index.cities[i];
        matches += 1;
      }
    }
    if (matches !== 1 || !meta) return { ok: false, reason: 'not-found' };
    var data;
    try {
      data = await loadNationalCity(meta.id, index);
    } catch (err) {
      return { ok: false, reason: isMismatchError(err) ? 'invalid' : 'unavailable' };
    }
    if (findPublicStore(data, storeId, meta.id)) {
      return {
        ok: true,
        cityId: meta.id,
        cityName: meta.name,
        cityMeta: cloneCityMeta(meta),
        storeId: storeId,
      };
    }
    if (Array.isArray(data.staleRelocationIds) && data.staleRelocationIds.indexOf(storeId) !== -1) {
      return {
        ok: false,
        reason: 'stale',
        cityId: meta.id,
        cityName: meta.name,
        cityMeta: cloneCityMeta(meta),
      };
    }
    return { ok: false, reason: 'not-found' };
  }

  function catalogChannelFor(data) {
    if (data.channel === CHANNEL_NATIONAL || data.channel === CHANNEL_LEGACY) return data.channel;
    var ctx = getDataContext(data);
    if (ctx && (ctx.channel === CHANNEL_NATIONAL || ctx.channel === CHANNEL_LEGACY)) return ctx.channel;
    return data.cityId && safeCityId(data.cityId) ? CHANNEL_NATIONAL : CHANNEL_LEGACY;
  }

  function catalogCityIdFor(data) {
    var ctx = getDataContext(data);
    if (ctx && ctx.cityId) return ctx.cityId;
    return typeof data.cityId === 'string' ? data.cityId : '';
  }

  function catalog(data) {
    return Promise.resolve().then(function () {
      if (!isPlainObject(data)) throw new Error('数据对象无效');
      var version = typeof data.version === 'string' ? data.version : '';
      if (!version) throw new Error('数据版本无效');
      var own = Array.isArray(data.boxes) ? data.boxes.filter(isValidBox) : [];
      if (own.length) return own.slice();
      var channel = catalogChannelFor(data);
      var cityId = catalogCityIdFor(data);
      function readCatalog(ch) {
        var key = version + '|' + ch;
        if (catalogCache && catalogCache.version === version && catalogCache.channel === ch) {
          return Promise.resolve(catalogCache.boxes.slice());
        }
        if (inflightCatalog[key]) return inflightCatalog[key];
        var pending = requestJson(dataUrl(DEFAULT_CATALOG_FILE, ch), timeoutMs()).then(
          function (value) {
            if (!isValidCatalog(value) || value.version !== version) {
              throw versionMismatch('盒号目录与当前数据版本不一致');
            }
            catalogCache = { version: version, channel: ch, boxes: value.boxes };
            return value.boxes.slice();
          }
        );
        var tracked = pending.then(
          function (boxes) {
            delete inflightCatalog[key];
            return boxes;
          },
          function (err) {
            delete inflightCatalog[key];
            throw err;
          }
        );
        inflightCatalog[key] = tracked;
        return tracked;
      }
      var primary = readCatalog(channel);
      if (channel === CHANNEL_NATIONAL && cityId === CITY_KEY) {
        return primary.catch(function (err) {
          if (isMismatchError(err)) throw err;
          return readCatalog(CHANNEL_LEGACY);
        });
      }
      return primary;
    });
  }

  function cities() {
    return fetchIndex().then(function (index) {
      return cloneIndex(index);
    });
  }

  function national(query) {
    return fetchIndex().then(function (index) {
      var metas = index.cities.slice();
      var loaded = new Array(metas.length);
      var failed = new Array(metas.length);
      var cursor = 0;
      var workerCount = Math.min(NATIONAL_CONCURRENCY, metas.length);
      var workers = [];
      for (var w = 0; w < workerCount; w++) {
        workers.push(
          (function () {
            async function run() {
              while (cursor < metas.length) {
                var i = cursor++;
                var meta = metas[i];
                try {
                  loaded[i] = await loadNationalCity(meta.id, index);
                } catch (err) {
                  failed[i] = meta.id;
                }
              }
            }
            return run();
          })()
        );
      }
      return Promise.all(workers).then(function () {
        var results = [];
        var failedIds = [];
        var catalogBoxes = [];
        for (var c = 0; c < loaded.length; c++) {
          if (loaded[c] && Array.isArray(loaded[c].boxes) && loaded[c].boxes.length) {
            catalogBoxes = loaded[c].boxes;
            break;
          }
        }
        var nowDate = new Date();
        var lastBoxesRef = null;
        var lastBoxCtx = null;
        for (var i = 0; i < metas.length; i++) {
          if (failed[i]) {
            failedIds.push(failed[i]);
            continue;
          }
          var data = loaded[i];
          if (!data) {
            failedIds.push(metas[i].id);
            continue;
          }
          var matched = search(data, query);
          var cityName = metas[i].name;
          var cityBoxes = Array.isArray(data.boxes) && data.boxes.length ? data.boxes : catalogBoxes;
          if (cityBoxes !== lastBoxesRef) {
            lastBoxesRef = cityBoxes;
            lastBoxCtx = singleBoxForQuery(cityBoxes, query);
          }
          var box = lastBoxCtx;
          for (var j = 0; j < matched.length; j++) {
            var item = { cityId: metas[i].id, cityName: cityName, store: matched[j] };
            // 全国筛选“有目击”仅统计本城包内真实分店记录：排除品牌公告与旧址历史目击。
            item.hasObs = branchObservations(matched[j], data.observations).length > 0;
            if (box && nonEmptyString(box.id) && nonEmptyString(box.box_no)) {
              var boxDate = latestBoxObservedAt(matched[j], box.id, data.observations, nowDate);
              if (boxDate) {
                item.boxNo = box.box_no;
                item.boxDate = boxDate;
              }
            }
            results.push(item);
          }
        }
        return { results: results, failed: failedIds };
      });
    });
  }

  function detail(store, data) {
    return Promise.resolve().then(function () {
      if (!isPlainObject(store) || !safeId(store.id)) throw new Error('门店 id 无效');
      var id = store.id;
      if (isStaleRelocationStore(store)) {
        var staleErr = new Error('门店已迁址，请联网更新');
        staleErr.code = 'ARKMAP_STALE_MOVE';
        throw staleErr;
      }
      if (!isPlainObject(data)) throw new Error('数据对象无效');
      var context = getDataContext(data, store);
      var channel = context && context.channel === CHANNEL_NATIONAL ? CHANNEL_NATIONAL : CHANNEL_LEGACY;
      var cityId = channel === CHANNEL_NATIONAL ? context.cityId : CITY_KEY;
      if (channel === CHANNEL_NATIONAL && !safeCityId(cityId)) throw new Error('城市 id 无效');
      if (isPlainObject(data) && data.cityId !== undefined && data.cityId !== cityId) {
        throw mismatchError('城市数据不匹配');
      }
      if (isPlainObject(store) && typeof store.city === 'string' && store.city && store.city.toLowerCase() !== cityId) {
        throw mismatchError('门店不属于当前城市');
      }
      var version = typeof data.version === 'string' ? data.version : '';
      if (channel === CHANNEL_LEGACY) {
        if (latestVersion && version && latestVersion !== version) {
          throw new Error('数据版本已更新，请重新加载');
        }
      } else {
        var latest = latestVersions[CHANNEL_NATIONAL + '|' + cityId];
        if (latest && version && latest !== version) {
          throw versionMismatch('数据版本已更新，请重新加载');
        }
      }
      var key = channel + '|' + cityId + '|' + version + '|' + id;
      if (inflightDetails[key]) return inflightDetails[key];
      var rel = 'stores/' + encodeURIComponent(id) + '.json';
      var request = requestJson(dataUrl(rel, channel), timeoutMs()).then(
        function (value) {
          if (channel === CHANNEL_LEGACY) {
            if (latestVersion && version && latestVersion !== version) {
              throw new Error('数据版本已更新，请重新加载');
            }
          } else {
            var latestNow = latestVersions[CHANNEL_NATIONAL + '|' + cityId];
            if (latestNow && version && latestNow !== version) {
              throw versionMismatch('数据版本已更新，请重新加载');
            }
          }
          if (!isValidDetail(value, id)) throw new Error('门店详情数据无效');
          if (channel === CHANNEL_NATIONAL && typeof value.city === 'string' && value.city && value.city !== cityId) {
            throw mismatchError('门店详情与城市不匹配');
          }
          if (channel === CHANNEL_LEGACY) writeCachedDetail(id, version, value);
          else writeCachedNationalDetail(cityId, id, version, value);
          return value;
        }
      );
      var promise = request
        .catch(function (err) {
          if (isMismatchError(err)) throw err;
          if (channel === CHANNEL_LEGACY) {
            if (latestVersion && version && latestVersion !== version) throw err;
            var cached = readCachedDetail(id, version);
            if (cached) return cached;
            throw err;
          }
          var latestCheck = latestVersions[CHANNEL_NATIONAL + '|' + cityId];
          if (latestCheck && version && latestCheck !== version) throw err;
          var cachedNational = readCachedNationalDetail(cityId, id, version);
          if (cachedNational) return cachedNational;
          throw err;
        })
        .then(
          function (value) {
            delete inflightDetails[key];
            return value;
          },
          function (err) {
            delete inflightDetails[key];
            throw err;
          }
        );
      inflightDetails[key] = promise;
      return promise;
    });
  }

  /* ---------- 检索：沿用小程序同义词、商圈别名、全半角、多词与盒号规则 ---------- */

  var PINYIN = {
    三: 'san', 月: 'yue', 兽: 'shou', 百: 'bai', 联: 'lian', 创: 'chuang', 趣: 'qu',
    场: 'chang', 店: 'dian', 上: 'shang', 海: 'hai', 市: 'shi', 黄: 'huang', 浦: 'pu',
    区: 'qu', 南: 'nan', 京: 'jing', 东: 'dong', 路: 'lu', 号: 'hao', 通: 'tong',
    行: 'xing', 证: 'zheng', 认: 'ren', 官: 'guan', 方: 'fang', 周: 'zhou', 边: 'bian',
    盲: 'mang', 抽: 'chou', 盒: 'he', 模: 'mo', 玩: 'wan', 熊: 'xiong', 其: 'qi',
    他: 'ta', 猫: 'mao', 受: 'shou', 屋: 'wu', 萌: 'meng', 果: 'guo', 酱: 'jiang',
    万: 'wan', 代: 'dai', 魂: 'hun', 潮: 'chao', 星: 'xing', 球: 'qiu', 新: 'xin',
    世: 'shi', 界: 'jie', 城: 'cheng', 西: 'xi', 肆: 'si', 街: 'jie', 主: 'zhu',
    题: 'ti', 餐: 'can', 厅: 'ting', 墟: 'xu', 弥: 'mi', 谷: 'gu', 乐: 'le',
    漫: 'man', 二: 'er', 次: 'ci', 番: 'fan', 领: 'ling', 汇: 'hui', 中: 'zhong',
    古: 'gu', 魔: 'mo', 伊: 'yi', 岛: 'dao', 光: 'guang', 荣: 'rong', 特: 'te',
    库: 'ku', 摩: 'mo', 心: 'xin', 卡: 'ka', 普: 'pu', 空: 'kong', 静: 'jing',
    安: 'an', 大: 'da', 悦: 'yue', 北: 'bei', 座: 'zuo', 藏: 'cang', 樱: 'ying',
    书: 'shu', 多: 'duo', 八: 'ba', 吉: 'ji', 徐: 'xu', 肇: 'zhao', 嘉: 'jia',
    浜: 'bang', 胶: 'jiao', 布: 'bu', 五: 'wu', 角: 'jiao', 达: 'da', 广: 'guang',
    待: 'dai', 确: 'que', 杨: 'yang', 邯: 'han', 郸: 'dan', 学: 'xue', 具: 'ju',
    体: 'ti', 门: 'men', 牌: 'pai', 迪: 'di', 美: 'mei', 陀: 'tuo', 金: 'jin',
    沙: 'sha', 江: 'jiang', 明: 'ming', 日: 'ri', 舟: 'zhou', 亚: 'ya', 克: 'ke',
    力: 'li', 挂: 'gua', 件: 'jian', 再: 'zai', 贩: 'fan', 塔: 'ta', 露: 'lu',
    拉: 'la', 陈: 'chen', 兰: 'lan', 德: 'de', 子: 'zi', 干: 'gan', 员: 'yuan',
    色: 'se', 手: 'shou', 狗: 'gou', 姐: 'jie', 系: 'xi', 列: 'lie', 第: 'di',
    弹: 'dan', 期: 'qi', 卷: 'juan', 动: 'dong', 元: 'yuan', 办: 'ban', 型: 'xing',
    人: 'ren', 物: 'wu', 复: 'fu', 刻: 'ke', 返: 'fan', 版: 'ban', 蛋: 'dan',
    着: 'zhe', 游: 'you', 萨: 'sa', 斯: 'si', 群: 'qun', 档: 'dang', 罗: 'luo',
    阿: 'a', 米: 'mi', 娅: 'ya', 凯: 'kai', 尔: 'er', 希: 'xi', 银: 'yin', 灰: 'hui',
    能: 'neng', 天: 'tian', 使: 'shi', 塞: 'sai', 雷: 'lei', 白: 'bai', 艾: 'ai',
    雅: 'ya', 法: 'fa', 煌: 'huang', 山: 'shan', 棘: 'ji', 刺: 'ci', 风: 'feng',
    笛: 'di', 温: 'wen', 蒂: 'di', 傀: 'kui', 影: 'ying', 莫: 'mo', 提: 'ti',
    马: 'ma', 泥: 'ni', 岩: 'yan', 俄: 'e', 柏: 'bai', 黑: 'hei', 键: 'jian',
    龙: 'long', 羊: 'yang', 送: 'song', 葬: 'zang', 临: 'lin', 瑕: 'xia', 令: 'ling',
    年: 'nian', 夕: 'xi', 重: 'zhong', 岳: 'yue', 炼: 'lian', 澄: 'cheng', 闪: 'shan',
    焰: 'yan', 苇: 'wei', 草: 'cao', 仇: 'chou', 丰: 'feng', 锏: 'jian', 左: 'zuo',
    黍: 'shu', 余: 'yu', 佩: 'pei', 逻: 'luo', 各: 'ge', 维: 'wei', 娜: 'na',
    什: 'shi', 戴: 'dai', 托: 'tuo', 菲: 'fei', 梅: 'mei', 莱: 'lai', 妮: 'ni',
    死: 'si', 芒: 'mang', 赫: 'he', 烛: 'zhu', 遥: 'yao', 丝: 'si', 仁: 'ren',
    图: 'tu', 耶: 'ye', 望: 'wang', 荒: 'huang', 芜: 'wu', 圣: 'sheng', 约: 'yue',
    啊: 'a', 末: 'mo', 的: 'de', 了: 'le', 在: 'zai', 有: 'you',
  };

  var ALIAS_GROUPS = [
    ['通行证', '通行认证', '通行认证盲盒', '通行证盲盒'],
    ['谷子', '谷', '谷店', '谷子店', '周边', '动漫周边', '二次元周边', '官方周边', '官谷', 'goods', '商品'],
    ['谷店', '周边店', '动漫店', '二次元店', '模型店', '手办店', '潮玩', '潮玩店'],
    ['明日方舟', '方舟', '舟游', 'arknights', 'ark', '明日方舟周边'],
    ['角色', '干员', '人物', '角色名', '干员名', 'operators'],
    ['盲盒', '盲抽', '抽盒', '盒蛋', '盲盒挂件'],
    ['中古', '二手', '二手中古', '古着', 'second hand', 'secondhand'],
    ['再贩', '复刻', '返场', '再版', 'reprint'],
    ['亚克力', 'acrylic', '亚克力挂件', '挂件'],
  ];

  // 明确店名品牌别名：仅依据 store.name 注入索引（不展开商场/地址/目击正文），
  // 让同一品牌的中英文/全角/重音写法互为等价，且不波及其他品牌。
  var BRAND_ALIAS_GROUPS = [
    ['sanrio', '三丽鸥'],
    ['pokemon', 'pokémon', '宝可梦'],
    ['animate', '安利美特'],
    ['akiba go', 'akibago'],
    ['gundam base', '高达基地', '高达'],
  ];

  function brandFold(value) {
    return toHalfWidth(value).toLowerCase().replace(/[éèêë]/g, 'e').replace(/\s+/g, '');
  }

  function brandAliasFoldedList() {
    var out = [];
    for (var i = 0; i < BRAND_ALIAS_GROUPS.length; i++) {
      var group = BRAND_ALIAS_GROUPS[i];
      for (var j = 0; j < group.length; j++) {
        var folded = brandFold(group[j]);
        if (folded && out.indexOf(folded) === -1) out.push(folded);
      }
    }
    return out;
  }

  // 品牌词整体匹配：字母数字边界（Animated 不算 animate），允许品牌词内部空白差异（AKIBA GO / akibago）。
  function brandAliasHit(text, alias) {
    var hay = toHalfWidth(text).toLowerCase().replace(/[éèêë]/g, 'e');
    var folded = brandFold(alias);
    if (!hay || !folded) return false;
    var pattern = folded
      .split('')
      .map(function (ch) { return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); })
      .join('\\s*');
    return new RegExp('(^|[^a-z0-9])' + pattern + '(?![a-z0-9])').test(hay);
  }

  // 中文别名按字面包含识别（英文与中文连写时没有字母边界，如 "THE GUNDAM BASE 高达基地"）。
  function brandGroupHit(text, group) {
    if (group.some(function (alias) { return brandAliasHit(text, alias); })) return true;
    var hay = brandFold(text);
    return group.some(function (alias) {
      return /[\u3400-\u9fff]/.test(alias) && hay.indexOf(brandFold(alias)) !== -1;
    });
  }

  // 仅返回店名中明确出现品牌别名时的全部等价写法（含原写法）。
  function brandNameAliases(name) {
    var out = [];
    for (var i = 0; i < BRAND_ALIAS_GROUPS.length; i++) {
      var group = BRAND_ALIAS_GROUPS[i];
      if (!brandGroupHit(name, group)) continue;
      out = out.concat(group);
    }
    return out;
  }

  function brandAliasToken(token) {
    var norm = brandFold(token);
    if (!norm) return '';
    var folded = brandAliasFoldedList();
    return folded.indexOf(norm) !== -1 ? norm : '';
  }

  // 判断词中是否出现未按字母数字边界完整的品牌片段（如 Animated 不是 animate）。
  function brandBoundaryViolation(token) {
    var folded = brandFold(token);
    if (!folded) return false;
    var aliases = brandAliasFoldedList();
    for (var i = 0; i < aliases.length; i++) {
      var alias = aliases[i];
      if (!alias) continue;
      var from = 0;
      while (true) {
        var at = folded.indexOf(alias, from);
        if (at === -1) break;
        var before = at > 0 ? folded.charAt(at - 1) : '';
        var after = folded.charAt(at + alias.length);
        if (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after)) return true;
        from = at + 1;
      }
    }
    return false;
  }

  function brandMultiWordFoldedList() {
    var out = [];
    for (var i = 0; i < BRAND_ALIAS_GROUPS.length; i++) {
      var group = BRAND_ALIAS_GROUPS[i];
      for (var j = 0; j < group.length; j++) {
        var alias = toHalfWidth(group[j]).trim();
        if (!/\s/.test(alias)) continue;
        var folded = brandFold(alias);
        if (folded && out.indexOf(folded) === -1) out.push(folded);
      }
    }
    return out;
  }

  function brandCityNames() {
    var out = [];
    var ids = Object.keys(CITY_NAMES);
    for (var i = 0; i < ids.length; i++) {
      var name = toHalfWidth(CITY_NAMES[ids[i]]).toLowerCase();
      if (!name) continue;
      if (out.indexOf(name) === -1) out.push(name);
      if (name.charAt(name.length - 1) !== '市' && out.indexOf(name + '市') === -1) out.push(name + '市');
    }
    out.sort(function (a, b) { return b.length - a.length; });
    return out;
  }

  function brandPhraseFrom(rest, tokens, nextIndex, brands, multiBrands) {
    var folded = brandFold(rest);
    if (brands.indexOf(folded) !== -1) return { brand: folded, consumed: 1 };
    var combined = rest;
    for (var n = 1; n <= 2 && nextIndex + n - 1 < tokens.length; n++) {
      combined += tokens[nextIndex + n - 1];
      folded = brandFold(combined);
      if (multiBrands.indexOf(folded) !== -1) return { brand: folded, consumed: 1 + n };
    }
    return null;
  }

  // 仅在完整城市名与完整品牌词组合（可有/无空格）时拆分，输出等价的分词结果；
  // 不改动原查询，也不拆“北京路”“南京东路”等街道或 Animated 等非完整品牌词。
  function normalizeBrandCityQuery(value) {
    var raw = toHalfWidth(value).toLowerCase();
    var tokens = raw.split(/\s+/).filter(Boolean);
    if (!tokens.length) return value;
    var brands = brandAliasFoldedList();
    var multiBrands = brandMultiWordFoldedList();
    var cities = brandCityNames();
    var out = [];
    var i = 0;
    while (i < tokens.length) {
      var tok = tokens[i];
      var matched = false;
      for (var c = 0; c < cities.length && !matched; c++) {
        var city = cities[c];
        if (tok.length > city.length && tok.indexOf(city) === 0) {
          var phrase = brandPhraseFrom(tok.slice(city.length), tokens, i + 1, brands, multiBrands);
          if (phrase) {
            out.push(city);
            out.push(phrase.brand);
            i += phrase.consumed;
            matched = true;
          }
        }
      }
      if (matched) continue;
      for (var k = 1; k <= 3 && i + k <= tokens.length && !matched; k++) {
        var last = tokens[i + k - 1];
        for (var c2 = 0; c2 < cities.length && !matched; c2++) {
          var city2 = cities[c2];
          if (last.length > city2.length && last.slice(last.length - city2.length) === city2) {
            var prefixOfLast = last.slice(0, last.length - city2.length);
            var combined = '';
            for (var t = 0; t < k - 1; t++) combined += tokens[i + t];
            combined += prefixOfLast;
            var folded = brandFold(combined);
            var valid = k === 1 ? brands.indexOf(folded) !== -1 : multiBrands.indexOf(folded) !== -1;
            if (valid) {
              out.push(folded);
              out.push(city2);
              i += k;
              matched = true;
            }
          }
        }
      }
      if (matched) continue;
      for (var k2 = 1; k2 <= 3 && i + k2 <= tokens.length && !matched; k2++) {
        var combined2 = '';
        for (var t2 = 0; t2 < k2; t2++) combined2 += tokens[i + t2];
        var folded2 = brandFold(combined2);
        var valid2 = k2 === 1 ? brands.indexOf(folded2) !== -1 : multiBrands.indexOf(folded2) !== -1;
        if (valid2) {
          out.push(folded2);
          i += k2;
          matched = true;
        }
      }
      if (matched) continue;
      out.push(tok);
      i += 1;
    }
    return out.join(' ');
  }

  // 干员/角色词本身只命中盒号目录（不命中门店）；门店仅在店名/地址完整出现时才命中。
  var OPERATOR_ALIAS_GROUPS = [
    ['拉普兰德', '拉狗', '拉普', 'lapulande', 'lpld'],
    ['塔露拉', '塔姐', 'taluola'],
    ['陈', '陈sir', '陈晖洁', 'chen'],
  ];

  // 明确方舟词（中英文别名与组合词）。门店需有明确方舟相关度或真实分店级记录才命中。
  var ARKNIGHTS_TERMS = [
    '明日方舟', '方舟', '舟游', 'arknights', 'ark', 'mrfz', '明日方舟周边', '明日方舟 谷子', '明日方舟谷子',
  ];

  // 明确方舟证据等级（与 LEVEL_LABELS 同源）：仅这些等级视为明确方舟相关度证据。
  var ARK_EVIDENCE_LEVELS = { main: true, many: true, some: true, formerly: true };

  // 与 data/cities.json 规范 city id 对应（名称不含“市”，匹配时允许尾部“市”）；仅用于完整独立词。
  var CITY_NAMES = {
    shanghai: '上海',
    beijing: '北京',
    shenzhen: '深圳',
    guangzhou: '广州',
    chengdu: '成都',
    hangzhou: '杭州',
    nanjing: '南京',
    wuhan: '武汉',
    chongqing: '重庆',
    xian: '西安',
    suzhou: '苏州',
    tianjin: '天津',
    changsha: '长沙',
    zhengzhou: '郑州',
    qingdao: '青岛',
    jinan: '济南',
    shenyang: '沈阳',
    xiamen: '厦门',
    fuzhou: '福州',
    kunming: '昆明',
  };

  var BOX_SERIES_ALIASES = {
    通行认证: ['通行证', '通行认证', '通行证盲盒', '通行认证盲盒'],
  };

  // 经核定的迁址元数据（与搜索别名同处数据层）：仅在门店 ID、城市、新址商场/楼层/地址
  // 与核对日期（不早于迁址日）全部匹配时生效；未匹配或未迁址的记录不产生任何作用。
  var STORE_RELOCATIONS = {
    'store-sh-049': {
      city: 'shanghai',
      from_label: '大学路旧店',
      from_names: ['Animate（大学路店）', 'Animate 上海大学路店', 'animate 大学路店', '大学路店', '大学路旧店'],
      from_mall: '大学路',
      from_address: '上海市杨浦区大学路288号',
      from_address_prefix: '上海市杨浦区大学路',
      to_area: '五角场',
      to_mall: '百联ZX造趣场',
      to_floor: '1F',
      to_address: '上海市杨浦区四平路2500号百联ZX造趣场1F',
      moved_on: '2025-05-01',
    },
  };

  var DISTRICT_RULES = [
    {
      places: ['人民广场', '华盛小亭', '华盛街', '百米香榭', '迪美购物中心', '新世界城', '第一百货'],
      aliases: ['人广', '人民广场', '华盛小亭', '华盛街'],
    },
    {
      places: ['五角场', '百联ZX造趣场'],
      aliases: ['五角场'],
    },
  ];

  var PRODUCT_LABELS = {
    pass: '通行证/通行认证',
    official_goods: '官方周边',
    blind_box: '盲抽/盲盒',
    second_hand: '中古',
    other: '其他',
  };

  var LEVEL_LABELS = {
    main: '主营方舟谷',
    many: '方舟谷较多',
    some: '有方舟谷',
    formerly: '曾经有售',
    none: '目前无方舟谷',
    unknown: '方舟相关度待核实',
  };

  function toHalfWidth(value) {
    return String(value || '')
      .replace(/[！-～]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
      })
      .replace(/　/g, ' ');
  }

  function districtAliases() {
    var values = [];
    for (var i = 0; i < arguments.length; i++) values.push(arguments[i]);
    var norm = toHalfWidth(values.filter(Boolean).join(' ')).toLowerCase().replace(/\s+/g, '');
    if (!norm) return [];
    var out = [];
    for (var r = 0; r < DISTRICT_RULES.length; r++) {
      var rule = DISTRICT_RULES[r];
      var hit = rule.places.some(function (place) {
        return norm.indexOf(toHalfWidth(place).toLowerCase()) !== -1;
      });
      if (hit) out = out.concat(rule.aliases);
    }
    return out;
  }

  // 识别完整独立城市词：返回 { cityId } 或 null；“南京东路”“北京路”等完整街道不算城市词。
  function matchCityToken(token) {
    var text = toHalfWidth(token).toLowerCase().replace(/市$/, '');
    if (!text) return null;
    var ids = Object.keys(CITY_NAMES);
    for (var i = 0; i < ids.length; i++) {
      if (CITY_NAMES[ids[i]].toLowerCase() === text) return { cityId: ids[i] };
    }
    return null;
  }

  // 返回查询中出现的完整独立城市词（city id 列表，保持出现顺序去重）。
  function queryCityIds(query) {
    var tokens = toHalfWidth(query).toLowerCase().split(/\s+/).filter(Boolean);
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      var matched = matchCityToken(tokens[i]);
      if (matched && out.indexOf(matched.cityId) === -1) out.push(matched.cityId);
    }
    return out;
  }

  // 判断查询是否明确包含方舟词（中英文别名与组合词，如“明日方舟 谷子”“上海 方舟”“方舟 三月兽”）。
  // 按完整词/完整中文词匹配：英文 ark 不做 park/mark 子串，中文“方舟子”等不算。
  // 返回 { term: 命中词 } 或 null。
  function arkQueryInfo(query) {
    var text = toHalfWidth(query).toLowerCase().trim();
    if (!text) return null;
    var tokens = text.split(/\s+/).filter(Boolean);
    var asciiTerms = ARKNIGHTS_TERMS.filter(function (t) { return /^[a-z0-9]+$/.test(t); });
    for (var i = 0; i < asciiTerms.length; i++) {
      if (tokens.indexOf(asciiTerms[i]) !== -1) return { term: asciiTerms[i] };
    }
    function isBox(token) {
      return /^(?:第?\d{1,3}(?:\.\d+)?(?:弹|期|卷)?|box-?pass-?\d{1,3}|盒号)$/.test(token);
    }
    var restTokens = tokens
      .filter(function (token) { return !matchCityToken(token) && !isBox(token); })
      .map(function (token) {
        return token.replace(/(?:第?\d{1,3}(?:\.\d+)?(?:弹|期|卷)?|box-?pass-?\d{1,3})$/, '');
      })
      .filter(Boolean);
    var cjkTerms = ARKNIGHTS_TERMS.filter(function (t) { return /[一-鿿]/.test(t); }).map(function (t) {
      return { term: toHalfWidth(t).toLowerCase().replace(/\s+/g, '') };
    });
    var compact = restTokens.join('');
    if (compact) {
      for (var a = 0; a < cjkTerms.length; a++) {
        if (compact === cjkTerms[a].term) return { term: cjkTerms[a].term };
      }
      for (var b = 0; b < cjkTerms.length; b++) {
        if (restTokens.indexOf(cjkTerms[b].term) !== -1) return { term: cjkTerms[b].term };
      }
    }
    return null;
  }

  // 干员/角色查询（含拼音/简称）：仅用于盒号目录，不匹配门店；完整街道路名不受影响。
  function isOperatorQuery(query) {
    var compact = toHalfWidth(query).toLowerCase().replace(/\s+/g, '');
    if (!compact) return false;
    for (var g = 0; g < OPERATOR_ALIAS_GROUPS.length; g++) {
      var group = OPERATOR_ALIAS_GROUPS[g];
      for (var i = 0; i < group.length; i++) {
        if (toHalfWidth(group[i]).toLowerCase().replace(/\s+/g, '') === compact) return true;
      }
    }
    return false;
  }

  function pinyinFull(value) {
    var text = String(value || '');
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (/[a-z0-9]/i.test(ch)) out += ch.toLowerCase();
      else if (ch === '³') out += '3';
      else if (PINYIN[ch]) out += PINYIN[ch];
      else if (/[一-鿿]/.test(ch)) out += ' ';
    }
    return out;
  }

  function pinyinInitials(value) {
    var text = String(value || '');
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (/[a-z0-9]/i.test(ch)) out += ch.toLowerCase();
      else if (ch === '³') out += '3';
      else if (PINYIN[ch]) out += PINYIN[ch].charAt(0);
      else if (/[一-鿿]/.test(ch)) out += ' ';
    }
    return out;
  }

  function boxIdVariants(boxId) {
    var raw = String(boxId || '');
    var out = [raw];
    var m = raw.match(/(?:^|[-_])(\d+)(?:\.0)?$/);
    if (m) {
      var n = m[1];
      out.push(n + '.0', n + '弹', '第' + n + '弹', n + '期', n + '卷');
    }
    return out;
  }

  function aliasExpand(text, opts) {
    var norm = toHalfWidth(text).toLowerCase().replace(/\s+/g, '');
    if (!norm) return [];
    var skipGroups = opts && opts.skipGroups ? opts.skipGroups : null;
    var skipArkGroups = Boolean(opts && opts.skipArkGroups);
    var exactGroups = Boolean(opts && opts.exactGroups);
    var includeOperators = Boolean(opts && opts.includeOperators);
    var skipOperators = Boolean(opts && opts.skipOperators);
    var exactOperators = Boolean(opts && opts.exactOperators);
    var out = [];
    if (!skipOperators) {
      for (var oi = 0; oi < OPERATOR_ALIAS_GROUPS.length; oi++) {
        var opGroup = OPERATOR_ALIAS_GROUPS[oi].map(function (x) {
          return toHalfWidth(x).toLowerCase().replace(/\s+/g, '');
        });
        // 查询侧的干员词按完整词匹配，避免“陈翔公路”被拆成“陈”误命中盒号；数据侧仍按包含匹配。
        var opHit = exactOperators
          ? opGroup.indexOf(norm) !== -1
          : opGroup.some(function (x) { return x && norm.indexOf(x) !== -1; });
        if (opHit) out = out.concat(opGroup);
      }
    }
    for (var gi = 0; gi < ALIAS_GROUPS.length; gi++) {
      if (skipGroups && skipGroups.indexOf(ALIAS_GROUPS[gi]) !== -1) continue;
      if (skipArkGroups && ALIAS_GROUPS[gi].indexOf('明日方舟') !== -1) continue;
      var members = ALIAS_GROUPS[gi].map(function (x) {
        return toHalfWidth(x).toLowerCase().replace(/\s+/g, '');
      });
      var groupHit = exactGroups
        ? members.indexOf(norm) !== -1
        : members.some(function (x) { return x && norm.indexOf(x) !== -1; });
      if (groupHit) {
        out = out.concat(members);
      }
    }
    Object.keys(BOX_SERIES_ALIASES).forEach(function (key) {
      var keyNorm = toHalfWidth(key).toLowerCase().replace(/\s+/g, '');
      var group = BOX_SERIES_ALIASES[key].map(function (x) {
        return toHalfWidth(x).toLowerCase().replace(/\s+/g, '');
      });
      if (norm.indexOf(keyNorm) !== -1 || group.some(function (x) { return norm.indexOf(x) !== -1; })) {
        out.push(keyNorm);
        out = out.concat(group);
      }
    });
    var tokens = toHalfWidth(text).toLowerCase().split(/\s+/).filter(Boolean);
    var nums = [];
    for (var ti = 0; ti < tokens.length; ti++) {
      var token = tokens[ti];
      var whole = token.match(/^(?:第?(\d{1,3})(?:\.0)?(?:弹|期|卷)?|box-?pass-?(\d{1,3}))$/i);
      if (whole) {
        nums.push(whole[1] || whole[2]);
        continue;
      }
      var embedded = token.match(/(?:第?(\d{1,3})(?:\.0|弹|期|卷)|box-?pass-?(\d{1,3}))/i);
      if (embedded) nums.push(embedded[1] || embedded[2]);
    }
    for (var ni = 0; ni < nums.length; ni++) {
      var num = nums[ni];
      out.push(num + '.0', num + '弹', '第' + num + '弹', num + '期', num + '卷', 'boxpass' + num);
    }
    return out;
  }

  function normalize(value) {
    return toHalfWidth(value)
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’、]/g, '');
  }

  function splitTokens(value) {
    return toHalfWidth(value)
      .replace(/³/g, '3')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
  }

  function numericTokens(raw) {
    var text = toHalfWidth(raw).toLowerCase();
    var out = [];
    var re = /\d+(?:\.\d+)?/g;
    var m;
    while ((m = re.exec(text))) {
      var token = m[0];
      if (/^\d+\.0$/.test(token)) out.push(token.slice(0, -2));
      else if (/^\d+$/.test(token)) out.push(token);
    }
    return Array.from(new Set(out));
  }

  function boxTokenInfo(token) {
    var text = toHalfWidth(token).toLowerCase().replace(/\s+/g, '');
    if (!text) return null;
    var m = text.match(/^(?:第?(\d{1,3})(?:\.0)?(?:弹|期|卷)?|box-?pass-?(\d{1,3}))$/);
    if (m) {
      return { num: m[1] || m[2], pureNumeric: /^\d{1,3}$/.test(text) };
    }
    m = text.match(/box-?pass-?(\d{1,3})/);
    if (m) return { num: m[1], pureNumeric: false };
    m = text.match(/第?\s*(\d{1,3})\s*(?:\.0|弹|期|卷)/);
    if (m) return { num: m[1], pureNumeric: false };
    if (/通行证|通行认证/.test(text)) {
      m = text.match(/(\d{1,3})/);
      if (m) return { num: m[1], pureNumeric: false };
    }
    return null;
  }

  function buildIndex(parts, boxNumbers, opts) {
    var raw = parts.filter(function (x) { return x !== undefined && x !== null && x !== ''; }).join(' ');
    var norm = normalize(raw);
    var expanded = aliasExpand(raw, opts).map(normalize).filter(Boolean);
    return {
      raw: raw,
      norm: norm,
      extended: [norm].concat(expanded).join('|'),
      pinyin: pinyinFull(raw),
      initials: pinyinInitials(raw),
      numbers: numericTokens(raw),
      boxNumbers: Array.from(new Set(boxNumbers || [])),
    };
  }

  function pendingFloorBToken(token) {
    var text = toHalfWidth(token == null ? '' : token).toLowerCase().trim();
    return /(?:^|[^a-z0-9])b[1-9](?![0-9a-z])/.test(text);
  }

  function matchToken(index, token, joined, opts) {
    var qNorm = normalize(token);
    if (!qNorm) return true;
    if (/[\u0000-\u001f\u007f]/.test(qNorm)) return false;
    if (index.pendingFloor && pendingFloorBToken(token)) return false;
    if (joined) return index.extended.indexOf(qNorm) !== -1 || aliasKeyHit(index, qNorm);
    var expanded = aliasExpand(token, opts).map(normalize).filter(Boolean);
    var candidates = [qNorm].concat(expanded).filter(Boolean);
    var boxInfo = boxTokenInfo(token);
    if (boxInfo) {
      var exactBox = index.boxNumbers.indexOf(boxInfo.num) !== -1;
      if (boxInfo.pureNumeric) {
        if (exactBox) return true;
        return index.numbers.indexOf(boxInfo.num) !== -1;
      }
      if (!exactBox) return false;
      if (/[一-鿿]/.test(token)) {
        return candidates.some(function (c) {
          return /[一-鿿]/.test(c) && index.extended.indexOf(c) !== -1;
        });
      }
      return true;
    }
    var brandTok = brandAliasToken(token);
    if (brandTok) {
      if (typeof index.brandText !== 'string' || !index.brandText) return false;
      return brandAliasHit(index.brandText, brandTok);
    }
    for (var i = 0; i < candidates.length; i++) {
      if (index.extended.indexOf(candidates[i]) !== -1) return true;
    }
    if (aliasKeyHit(index, qNorm)) return true;
    if (brandBoundaryViolation(token)) return false;
    var isAsciiWord = /^[a-z0-9]+$/.test(qNorm);
    if (isAsciiWord && /[a-z]/.test(qNorm)) {
      var py = pinyinFull(token).replace(/\s+/g, '');
      if (py && index.pinyin.indexOf(py) !== -1) return true;
      if (qNorm.length >= 2 && index.initials.indexOf(qNorm) !== -1) return true;
    }
    return false;
  }

  function matchIndex(index, query, opts) {
    var tokens = splitTokens(normalizeBrandCityQuery(query));
    if (tokens.length === 0) return true;
    if (tokens.every(function (token) { return matchToken(index, token, false, opts); })) return true;
    if (tokens.some(function (token) { return boxTokenInfo(token); })) return false;
    return tokens.length > 1 && matchToken(index, tokens.join(''), true, opts);
  }

  function boxNumbersOfStore(store) {
    return (store.box_ids || [])
      .map(function (id) {
        var m = String(id).match(/(\d+)$/);
        return m ? m[1] : '';
      })
      .filter(Boolean);
  }

  function isoDateValid(value) {
    var text = String(value || '');
    if (!DATE_RE.test(text)) return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!m) return false;
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    var dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  }

  // 与 review/guide.js、review/contribute.js 一致的北京 UTC+8 口径。
  var BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
  var ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

  function beijingDateFromMs(ms) {
    return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
  }

  // 北京 UTC+8 计日（不依赖运行环境本地时区）；保留 now 参数契约：Date/可解析时间值/缺省当前时间。
  function localTodayDate(now) {
    try {
      var d = now instanceof Date ? now : now ? new Date(now) : new Date();
      if (isNaN(d.getTime())) d = new Date();
      return beijingDateFromMs(d.getTime());
    } catch (e) {
      return '1970-01-01';
    }
  }

  // 仅接受完整合法 YYYY-MM-DD 或带时区的标准 ISO 时间戳，并拒绝非法日期与晚于参考日（默认今天）的日期。
  function validObservedDate(value, today) {
    var raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) return '';
    var date = '';
    if (DATE_RE.test(raw)) {
      if (!isoDateValid(raw)) return '';
      date = raw;
    } else {
      var m = ISO_TIMESTAMP_RE.exec(raw);
      if (!m) return '';
      if (!isoDateValid(m[1] + '-' + m[2] + '-' + m[3])) return '';
      var hh = Number(m[4]);
      var mi = Number(m[5]);
      var ss = m[6] === undefined ? 0 : Number(m[6]);
      if (hh > 23 || mi > 59 || ss > 59) return '';
      var tz = m[7];
      // 与小程序 record-scope.js 对齐：仅接受 ±14:00 边界内的偏移（±14:01 起拒绝）。
      if (tz !== 'Z') {
        var tzH = Number(tz.slice(1, 3));
        var tzM = Number(tz.slice(4, 6));
        if (tzH > 14 || tzM > 59 || (tzH === 14 && tzM > 0)) return '';
      }
      var ms = Date.parse(raw);
      if (!isFinite(ms)) return '';
      date = beijingDateFromMs(ms);
    }
    if (today && date > today) return '';
    return date;
  }

  function validRelocationRule(rule) {
    if (!isPlainObject(rule)) return false;
    if (!isoDateValid(rule.moved_on)) return false;
    var fields = ['city', 'from_label', 'from_mall', 'from_address', 'from_address_prefix', 'to_area', 'to_mall', 'to_floor', 'to_address'];
    for (var i = 0; i < fields.length; i++) {
      if (!nonEmptyString(rule[fields[i]])) return false;
    }
    if (!Array.isArray(rule.from_names) || !rule.from_names.length) return false;
    for (var j = 0; j < rule.from_names.length; j++) {
      if (!nonEmptyString(rule.from_names[j])) return false;
    }
    return true;
  }

  function relocationFor(store) {
    if (!isPlainObject(store) || !safeId(store.id)) return null;
    if (!Object.prototype.hasOwnProperty.call(STORE_RELOCATIONS, store.id)) return null;
    var rule = STORE_RELOCATIONS[store.id];
    if (!validRelocationRule(rule)) return null;
    if (String(store.city || '') !== rule.city) return null;
    if (String(store.mall || '') !== rule.to_mall) return null;
    if (String(store.floor || '') !== rule.to_floor) return null;
    if (String(store.address || '') !== rule.to_address) return null;
    if (store.status !== 'open') return null;
    var verified = String(store.last_verified_at || '').slice(0, 10);
    if (!isoDateValid(verified) || verified < rule.moved_on) return null;
    return {
      storeId: store.id,
      movedOn: rule.moved_on,
      fromLabel: rule.from_label,
      oldNames: rule.from_names.slice(),
      oldAddress: rule.from_address,
      toArea: rule.to_area,
      toMall: rule.to_mall,
      toFloor: rule.to_floor,
      toAddress: rule.to_address,
      notice:
        rule.from_label + '于 ' + rule.moved_on + ' 迁至' + rule.to_area + '（' + rule.to_mall + ' ' + rule.to_floor + '）；历史目击仅限旧址，不代表现址。来源见下方公开来源。',
    };
  }

  function isLegacyObservation(store, obs) {
    var rel = relocationFor(store);
    if (!rel) return false;
    if (!isPlainObject(obs) || obs.store_id !== store.id) return false;
    var observed = String(obs.observed_at || '').slice(0, 10);
    if (!isoDateValid(observed)) return false;
    return observed < rel.movedOn;
  }

  // 已核定迁址门店的“失效旧址记录”判定：必须同 ID + 同城，且明确匹配旧址商场/路名/旧名；
  // 已符合现址条件的新记录或未来同名 ID 的新店不会被误判为失效缓存。
  function isStaleRelocationStore(store) {
    if (!isPlainObject(store) || !safeId(store.id)) return false;
    if (!Object.prototype.hasOwnProperty.call(STORE_RELOCATIONS, store.id)) return false;
    var rule = STORE_RELOCATIONS[store.id];
    if (!validRelocationRule(rule)) return false;
    if (String(store.city || '').toLowerCase() !== rule.city) return false;
    if (relocationFor(store)) return false;
    var name = String(store.name || '').trim();
    var mall = String(store.mall || '').trim();
    var address = String(store.address || '').trim();
    var oldName = rule.from_names.indexOf(name) !== -1 || name === rule.from_label;
    var oldMall = mall === rule.from_mall;
    var oldAddr = address.indexOf(rule.from_address_prefix) !== -1 || address === rule.from_address;
    if (!oldName && !oldMall && !oldAddr) return false;
    if (mall === rule.to_mall && address === rule.to_address) return false;
    return true;
  }

  function filterStaleRelocationData(stores, observations) {
    var hidden = [];
    var hiddenSet = Object.create(null);
    var keptStores = [];
    (Array.isArray(stores) ? stores : []).forEach(function (store) {
      if (isStaleRelocationStore(store)) {
        hidden.push(store.id);
        hiddenSet[store.id] = true;
        return;
      }
      keptStores.push(store);
    });
    var keptObs = (Array.isArray(observations) ? observations : []).filter(function (obs) {
      return !(isPlainObject(obs) && hiddenSet[String(obs.store_id || '')]);
    });
    return { stores: keptStores, observations: keptObs, hiddenIds: hidden };
  }

  // 已核对品牌级公告：仅以下受控记录（ID + 门店 + 日期 + 来源路径 + 官方账号类型全部匹配）视为品牌公告，
  // 不计作分店目击、盒号关联或最近目击；来源仅存主机路径片段，不内置外部协议地址。
  var BRAND_ANNOUNCEMENTS = {
    'obs-sh-013': { store_id: 'store-sh-001', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
    'obs-sh-014': { store_id: 'store-sh-028', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
    'obs-sh-015': { store_id: 'store-sh-048', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
    'obs-sh-016': { store_id: 'store-sh-042', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
  };

  function isBrandAnnouncement(obs) {
    if (!isPlainObject(obs)) return false;
    var id = String(obs.id || '');
    if (!Object.prototype.hasOwnProperty.call(BRAND_ANNOUNCEMENTS, id)) return false;
    var rule = BRAND_ANNOUNCEMENTS[id];
    if (String(obs.store_id || '') !== rule.store_id) return false;
    if (String(obs.observed_at || '').slice(0, 10) !== rule.observed_at) return false;
    if (String(obs.source_type || '') !== 'official_account') return false;
    if (String(obs.source_url || '').indexOf(rule.source_path) === -1) return false;
    return true;
  }

  // 本店真实分店级记录：同店且不是品牌公告、不是仅限旧址的历史目击。
  function branchObservations(store, obsList) {
    if (!isPlainObject(store) || !safeId(store.id) || !Array.isArray(obsList)) return [];
    return obsList.filter(function (obs) {
      if (!isPlainObject(obs) || obs.store_id !== store.id) return false;
      if (isBrandAnnouncement(obs)) return false;
      if (isLegacyObservation(store, obs)) return false;
      return true;
    });
  }

  // 本店该盒号在真实分店记录中的最新有效 observed_at；排除品牌公告、旧址历史、其他门店、
  // 其他盒号/无盒号记录、非法与未来日期。无证据返回空串，不编造。
  function latestBoxObservedAt(store, boxId, obsList, now) {
    if (!isPlainObject(store) || !nonEmptyString(boxId)) return '';
    var today = localTodayDate(now);
    var branch = branchObservations(store, obsList);
    var latest = '';
    for (var i = 0; i < branch.length; i++) {
      var obs = branch[i];
      if (!Array.isArray(obs.box_ids) || obs.box_ids.indexOf(boxId) === -1) continue;
      var date = validObservedDate(obs.observed_at, today);
      if (!date) continue;
      if (!latest || date > latest) latest = date;
    }
    return latest;
  }

  function brandBoxContext(observations) {
    var brand = Object.create(null);
    var backed = Object.create(null);
    function add(map, storeId, id) {
      var key = String(id || '');
      if (!key) return;
      if (!map[storeId]) map[storeId] = Object.create(null);
      map[storeId][key] = true;
    }
    (Array.isArray(observations) ? observations : []).forEach(function (obs) {
      if (!isPlainObject(obs)) return;
      var storeId = String(obs.store_id || '');
      if (!storeId) return;
      var target = isBrandAnnouncement(obs) ? brand : backed;
      (Array.isArray(obs.box_ids) ? obs.box_ids : []).forEach(function (id) {
        add(target, storeId, id);
      });
    });
    return { brand: brand, backed: backed, observations: Array.isArray(observations) ? observations : [] };
  }

  function effectiveStoreBoxIds(store, brandContext) {
    var ids = Array.isArray(store.box_ids) ? store.box_ids : [];
    if (!brandContext || !isPlainObject(store)) return ids;
    var storeId = String(store.id || '');
    var brand = brandContext.brand[storeId];
    if (!brand) return ids;
    var backed = brandContext.backed[storeId] || {};
    return ids.filter(function (id) {
      var key = String(id || '');
      return !(brand[key] && !backed[key]);
    });
  }

  // 门店是否具备明确方舟证据：受控相关度等级，或真实分店级记录（排除品牌公告与仅旧址）携带盒号记录。
  // 品牌公告、旧址历史记录与“待核实”均不构成证据，也不靠店名/品牌推断。
  function hasArknightsEvidence(store, observations) {
    if (!isPlainObject(store)) return false;
    if (store.arknights_level && ARK_EVIDENCE_LEVELS[store.arknights_level]) return true;
    var list = Array.isArray(observations) ? observations : [];
    for (var i = 0; i < list.length; i++) {
      var obs = list[i];
      if (!isPlainObject(obs) || obs.store_id !== store.id) continue;
      if (isBrandAnnouncement(obs) || isLegacyObservation(store, obs)) continue;
      if (Array.isArray(obs.box_ids) && obs.box_ids.length > 0) return true;
    }
    return false;
  }

  // 搜索用商场别名组：按「城市 + 门店原始 mall 标签」精确匹配，仅同组门店共享别名；
  // 每组内的别名互为同一实体（不可重复叠加），不同组之间可组合；BitCity/次元小镇只挂在自身 mall 上。
  var MALL_SEARCH_ALIAS_GROUPS = {
    wuhan: [
      {
        malls: ['武汉X118（潮流盒子）', '潮流盒子武汉X118'],
        aliases: ['武汉X118', 'X118', '潮流盒子', '武汉潮流盒子'],
      },
    ],
    shenzhen: [
      {
        malls: ['深圳前海壹方城', '深圳壹方城', '前海壹方城'],
        aliases: ['深圳前海壹方城', '前海壹方城', '深圳壹方城', '壹方城'],
      },
      {
        malls: ['大中华国际交易广场', 'BitCity次元小镇（大中华国际交易广场）', '大中华国际交易广场 BitCity 次元小镇'],
        aliases: ['大中华国际交易广场'],
      },
      {
        malls: ['BitCity次元小镇（大中华国际交易广场）', '大中华国际交易广场 BitCity 次元小镇'],
        aliases: ['BitCity', '次元小镇', 'BitCity次元小镇'],
      },
    ],
    beijing: [
      {
        malls: ['王府井喜悦', '王府井喜悦购物中心'],
        aliases: ['王府井喜悦', '王府井喜悦购物中心'],
      },
      {
        malls: ['北京荟聚购物中心', '北京荟聚中心'],
        aliases: ['北京荟聚购物中心', '北京荟聚中心', '荟聚购物中心', '荟聚中心'],
      },
    ],
    shanghai: [
      {
        malls: ['上海龙之梦购物中心（龙之梦城市生活中心）', '龙之梦城市生活中心（上海龙之梦购物中心）'],
        aliases: ['上海龙之梦购物中心', '龙之梦城市生活中心', '龙之梦购物中心'],
      },
      {
        malls: ['静安大悦城（北座）'],
        aliases: ['静安大悦城（北座）', '静安大悦城北座', '静安北座', '上海静安北座', '静安大悦城'],
        allowCompactFloor: true,
      },
      {
        malls: ['静安大悦城（南座）'],
        aliases: ['静安大悦城（南座）', '静安大悦城南座', '静安南座', '上海静安南座', '静安大悦城'],
        allowCompactFloor: true,
      },
    ],
    chengdu: [
      {
        malls: ['天府红购物中心'],
        aliases: ['天府红', '成都天府红'],
        allowCompactFloor: true,
      },
    ],
    guangzhou: [
      {
        malls: ['动漫星城'],
        aliases: ['动漫星城', '广州动漫星城'],
      },
    ],
    chongqing: [
      {
        malls: ['方圆LIVE'],
        aliases: ['方圆LIVE', '重庆方圆LIVE'],
      },
    ],
    suzhou: [
      {
        malls: ['苏州中心星悦汇', '星悦汇', '星悦汇购物中心'],
        aliases: ['苏州中心星悦汇', '星悦汇', '星悦汇购物中心'],
      },
    ],
    changsha: [
      {
        malls: ['长沙IFS（国金中心）', '长沙IFS国金中心'],
        aliases: ['长沙IFS', '长沙IFS国金中心', '国金中心'],
      },
    ],
    hangzhou: [
      {
        malls: ['湖滨银泰in77 B区'],
        aliases: ['in77B区', '湖滨银泰in77B区'],
      },
      {
        malls: ['湖滨银泰in77 C1区'],
        aliases: ['in77C1区', '湖滨银泰in77C1区'],
      },
      {
        malls: ['湖滨银泰in77 C2区'],
        aliases: ['in77C2区', '湖滨银泰in77C2区', 'in77 C2', 'in77 C2区', 'in77C2'],
      },
    ],
    xian: [
      {
        malls: ['小寨银泰百货（银泰城）'],
        aliases: ['IDS创世岛', '创世岛', '小寨银泰', '小寨银泰城', '小寨银泰百货'],
        allowCompactFloor: true,
      },
    ],
  };

  function searchMallAliasGroups(mall, city) {
    var raw = typeof mall === 'string' ? mall.trim() : '';
    if (!raw) return [];
    var cid = typeof city === 'string' ? city.trim() : '';
    if (!cid || !Object.prototype.hasOwnProperty.call(MALL_SEARCH_ALIAS_GROUPS, cid)) return [];
    var groups = MALL_SEARCH_ALIAS_GROUPS[cid];
    var out = [];
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].malls.indexOf(raw) === -1) continue;
      if (groups[i].aliases.length) out.push(groups[i]);
    }
    return out;
  }

  function searchMallAliases(mall, city) {
    var groups = searchMallAliasGroups(mall, city);
    var out = [];
    for (var i = 0; i < groups.length; i++) {
      for (var j = 0; j < groups[i].aliases.length; j++) {
        if (out.indexOf(groups[i].aliases[j]) === -1) out.push(groups[i].aliases[j]);
      }
    }
    return out;
  }

  // 独立别名键（含城市前缀组合），不拼入原始索引，避免污染拼音字段与控制字符。
  function storeSearchAliasKeys(store) {
    var out = [];
    var aliases = searchMallAliases(store.mall, store.city);
    if (!aliases.length) return out;
    var cityKeys = [store.city_name, store.cityName, CITY_NAMES[store.city]];
    var cities = [];
    for (var i = 0; i < cityKeys.length; i++) {
      var base = normalizeCompactCityName(cityKeys[i]);
      if (!base) continue;
      if (cities.indexOf(base) === -1) cities.push(base);
      if (cities.indexOf(base + '市') === -1) cities.push(base + '市');
    }
    var push = function (raw) {
      var key = normalize(raw);
      if (key && out.indexOf(key) === -1) out.push(key);
    };
    for (var a = 0; a < aliases.length; a++) {
      push(aliases[a]);
      var aliasBase = normalizeCompactCityName(aliases[a]);
      var cityPrefixed = false;
      for (var c = 0; c < cities.length; c++) {
        if (aliasBase.indexOf(cities[c]) === 0) { cityPrefixed = true; break; }
      }
      if (cityPrefixed) continue;
      for (var c2 = 0; c2 < cities.length; c2++) push(cities[c2] + aliases[a]);
    }
    return out;
  }

  function aliasKeyHit(index, key) {
    return Boolean(key) && Array.isArray(index.aliases) && index.aliases.indexOf(key) !== -1;
  }

  // 店名以括号分店名结尾且已含商场名时，名称尾与 mall 字段相邻会拼出重复商场实体；
  // 在两者间插入不可见分隔符，避免“动漫星城动漫星城”类查询被拼接误中。
  function mallTailDuplicate(name, mall) {
    var rawName = String(name || '').trim();
    var rawMall = String(mall || '').trim();
    if (!rawName || !rawMall) return false;
    if (!/[）)]$/.test(rawName)) return false;
    var baseMall = rawMall.replace(/[（(].*$/, '').trim() || rawMall;
    var nameNorm = normalize(rawName);
    var baseNorm = normalize(baseMall);
    if (!baseNorm || baseNorm.length < 2) return false;
    return nameNorm.length > baseNorm.length && nameNorm.slice(-baseNorm.length) === baseNorm;
  }

  function storeIndex(store, brandContext) {
    var boxVariants = [];
    var storeBoxIds = effectiveStoreBoxIds(store, brandContext);
    storeBoxIds.forEach(function (id) {
      boxVariants = boxVariants.concat(boxIdVariants(id));
    });
    var types = Array.isArray(store.product_types) ? store.product_types : [];
    var evidence = hasArknightsEvidence(store, brandContext && brandContext.observations);
    var level = evidence ? LEVEL_LABELS[store.arknights_level] : '';
    var relocation = relocationFor(store);
    var relocationParts = relocation ? relocation.oldNames : [];
    var nameMallParts = [store.name];
    if (mallTailDuplicate(store.name, store.mall)) nameMallParts.push('\u0001');
    nameMallParts.push(store.mall);
    var index = buildIndex(
      nameMallParts
        .concat(relocationParts)
        .concat(relocation ? [relocation.oldAddress, relocation.fromLabel] : [])
        .concat(districtAliases(store.mall, store.address))
        .concat([
          store.floor,
          store.address,
          PRODUCT_LABELS[types[0]] || '',
        ])
        .concat(types.map(function (p) { return PRODUCT_LABELS[p] || p; }))
        .concat(types.indexOf('pass') !== -1 ? ['通行证'] : [])
        .concat(storeBoxIds)
        .concat(boxVariants)
        .concat(evidence ? [level || '', ARKNIGHTS_TERMS.join(' ')] : []),
      boxNumbersOfStore({ box_ids: storeBoxIds }),
      { skipOperators: true, skipArkGroups: true }
    );
    index.brandText = brandNameAliases(store.name).map(brandFold).join('|');
    index.aliases = storeSearchAliasKeys(store);
    index.pendingFloor = /^待确认/.test(String(store.floor || '').trim());
    return index;
  }

  // 仅去掉“盒号”引导前缀（紧接数字或空格/全半角冒号+数字），不改原查询值。
  function stripBoxCodePrefix(query) {
    return String(query).replace(/^\s*盒号(?:\s*[:：]\s*|\s*)(?=[0-9０-９])/, '');
  }

  // 去掉查询中的完整独立城市词（如“南京”“北京市”“上海市”），保留“南京东路”“北京路”等完整街道。
  function stripCityTokens(value) {
    var raw = toHalfWidth(value).toLowerCase();
    var tokens = raw.split(/\s+/);
    var kept = tokens.filter(function (token) {
      if (!token) return false;
      return !matchCityToken(token);
    });
    return kept.join(' ');
  }

  // 无空格连续查询兜底：整段必须能拆成该店完整城市名、完整商场名、完整品牌名/已知别名，
  // 或店名内以连续完整词出现的具体词；英文按完整短语参与匹配，重复或内嵌同一实体不命中。
  var COMPACT_SPLIT_RE = /[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’、\s]+/;
  var COMPACT_SEGMENT_RE = /[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’、]+/;
  var COMPACT_ASCII_TOKEN_RE = /^[a-z0-9]+$/;
  var COMPACT_ASCII_PHRASE_RE = /^[a-z0-9][a-z0-9\s&'.-]*$/;
  var COMPACT_GENERIC_AREA_RE = /^[东西南北中上下前后主副新老旧负]?(?:[a-z]?\d*|[一二三四五六七八九十]+)?(?:座|区|馆|楼|层|期|栋|幢|号|号楼|铺|位|厅|室|f)$/;
  var COMPACT_GENERIC_AREA_WORDS = {
    地下: true,
    地上: true,
    主楼: true,
    副楼: true,
    裙楼: true,
    塔楼: true,
    新馆: true,
    老馆: true,
    旧馆: true,
    高区: true,
    低区: true,
    高层: true,
    低层: true,
    中庭: true,
    内街: true,
    外街: true,
    商场: true,
    购物中心: true,
    广场: true,
    中心: true,
    百货: true,
    商厦: true,
    大厦: true,
    商城: true,
    商业街: true,
    步行街: true,
  };
  var COMPACT_ORIGINAL_NAME_RE = /^(?:原(?:名|称)?|旧名|旧称|曾用名|曾用名称|前身|前名)\s*/;
  var COMPACT_MALL_GENERIC_LATIN = {
    mall: true,
    live: true,
    shop: true,
    shopping: true,
    store: true,
    park: true,
    plaza: true,
    square: true,
    center: true,
    centre: true,
    outlet: true,
    building: true,
    tower: true,
    city: true,
    world: true,
    mega: true,
    plus: true,
    max: true,
    pro: true,
  };
  var COMPACT_MALL_WEAK_SEGMENT_RE = /(?:地块|期|号楼|号|栋|幢|座|区|馆|楼|层|铺|位|厅|室|商铺)$/;

  function foldCompactText(value) {
    return toHalfWidth(value)
      .toLowerCase()
      .replace(/\s+/g, '');
  }

  function splitCompactPieces(value) {
    return String(value || '')
      .split(COMPACT_SPLIT_RE)
      .map(function (piece) { return foldCompactText(piece); })
      .filter(Boolean);
  }

  function compactEntityAllowed(key) {
    if (!key || key.length < 2) return false;
    if (key === 'lg') return true;
    if (/^[a-z0-9]+$/.test(key) && key.length < 4) return false;
    return true;
  }

  function removeCompactEntities(text, blockers) {
    var out = text;
    for (var i = 0; i < blockers.length; i++) {
      var key = blockers[i];
      if (!key || key.length < 2) continue;
      var from = 0;
      while (true) {
        var at = out.indexOf(key, from);
        if (at === -1) break;
        out = out.slice(0, at) + '|' + out.slice(at + key.length);
        from = at + 1;
      }
    }
    return out;
  }

  // 将店名拆成中文词与连续英文短语：连续英文词整体参与，避免 base/shop/guangzhou 等残词单独入表。
  function compactNameParts(name) {
    var out = [];
    var segments = toHalfWidth(String(name || '')).toLowerCase().split(COMPACT_SEGMENT_RE);
    for (var s = 0; s < segments.length; s++) {
      var segment = segments[s].trim();
      if (!segment) continue;
      if (COMPACT_ASCII_PHRASE_RE.test(segment)) {
        var phrase = foldCompactText(segment);
        if (phrase) {
          out.push({ key: phrase, latin: true });
          var words = segment.split(/\s+/).filter(Boolean);
          if (words.length > 1 && words[0] === 'the') {
            var rest = words.slice(1).join('');
            if (rest) out.push({ key: rest, latin: true });
          }
        }
        continue;
      }
      var tokens = segment.split(/\s+/).filter(Boolean);
      var run = [];
      var flushRun = function () {
        if (!run.length) return;
        out.push({ key: run.join(''), latin: true });
        if (run.length > 1 && run[0] === 'the') {
          var restRun = run.slice(1).join('');
          if (restRun) out.push({ key: restRun, latin: true });
        }
        run = [];
      };
      for (var t = 0; t < tokens.length; t++) {
        var folded = foldCompactText(tokens[t]);
        if (!folded) continue;
        if (COMPACT_ASCII_TOKEN_RE.test(folded)) {
          run.push(folded);
          continue;
        }
        flushRun();
        out.push({ key: folded, latin: false });
      }
      flushRun();
    }
    return out;
  }

  function compactMallAliasAllowed(key) {
    if (!compactEntityAllowed(key)) return false;
    if (COMPACT_GENERIC_AREA_RE.test(key)) return false;
    if (COMPACT_GENERIC_AREA_WORDS[key]) return false;
    return true;
  }

  function compactMallParenGroups(mall) {
    var text = String(mall || '');
    var groups = [];
    var depth = 0;
    var start = -1;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === '（' || ch === '(') {
        if (depth === 0) start = i + 1;
        depth++;
      } else if (ch === '）' || ch === ')') {
        if (depth > 0) {
          depth--;
          if (depth === 0 && start !== -1) {
            groups.push(text.slice(start, i));
            start = -1;
          }
        }
      }
    }
    return groups;
  }

  function stripCompactNestedParens(text) {
    var out = String(text || '');
    var prev;
    do {
      prev = out;
      out = out.replace(/[（(][^（）()]*[）)]/g, '');
    } while (out !== prev);
    return out;
  }

  // 含数字的特征性商场名去掉“购物中心”后缀（如 湖滨88购物中心 → 湖滨88），纯数字或过短不取。
  function compactMallSuffixAliases(key) {
    var suffix = '购物中心';
    if (!key || key.length <= suffix.length || !/\d/.test(key)) return [];
    if (key.slice(-suffix.length) !== suffix) return [];
    var core = key.slice(0, -suffix.length);
    if (!/[^0-9]/.test(core)) return [];
    return [core];
  }

  function compactKeysNested(keys, key) {
    for (var i = 0; i < keys.length; i++) {
      var other = keys[i];
      if (!other) continue;
      if (other.indexOf(key) !== -1 || key.indexOf(other) !== -1) return true;
    }
    return false;
  }

  function normalizeCompactCityName(value) {
    return toHalfWidth(value).toLowerCase().trim().replace(/市$/, '');
  }

  function storeCompactVocabulary(store) {
    var seen = Object.create(null);
    var entries = [];
    function add(raw, group) {
      var key = foldCompactText(raw);
      if (!compactEntityAllowed(key) || seen[key]) return;
      seen[key] = true;
      entries.push({ key: key, group: group || 'name:' + key });
    }
    function addWithStoreSuffix(part, group) {
      if (!part || part.length < 2) return;
      add(part, group);
      if (part.length > 2 && part.slice(-1) === '店') add(part.slice(0, -1), group);
    }
    var cityKeys = [store.city_name, store.cityName, CITY_NAMES[store.city]];
    var blockers = [];
    var cityForms = [];
    for (var i = 0; i < cityKeys.length; i++) {
      var base = normalizeCompactCityName(cityKeys[i]);
      if (!base) continue;
      var cityGroup = 'city:' + foldCompactText(base);
      var withSuffixBase = base + '市';
      add(base, cityGroup);
      add(withSuffixBase, cityGroup);
      var cityKey = foldCompactText(base);
      var suffixKey = foldCompactText(withSuffixBase);
      if (cityKey && cityForms.indexOf(cityKey) === -1) cityForms.push(cityKey);
      if (suffixKey && cityForms.indexOf(suffixKey) === -1) cityForms.push(suffixKey);
      if (cityKey && blockers.indexOf(cityKey) === -1) blockers.push(cityKey);
      if (suffixKey && blockers.indexOf(suffixKey) === -1) blockers.push(suffixKey);
    }
    var mall = nonEmptyString(store.mall) ? store.mall : '';
    if (mall) {
      var mallGroup = 'mall:' + foldCompactText(mall);
      var baseMall = mall.replace(/[（(].*$/, '');
      var baseMallFolded = foldCompactText(baseMall || mall);
      var mallFolded = foldCompactText(mall);
      var aliasGroupByName = Object.create(null);
      var aliasGroupForKey = Object.create(null);
      var searchAliasGroups = searchMallAliasGroups(mall, store.city);
      for (var agi = 0; agi < searchAliasGroups.length; agi++) {
        var agDef = searchAliasGroups[agi];
        var agShares = false;
        for (var agk = 0; agk < agDef.aliases.length; agk++) {
          var foldedAlias = foldCompactText(agDef.aliases[agk]);
          if (foldedAlias === mallFolded || foldedAlias === baseMallFolded) { agShares = true; break; }
        }
        var agName = agShares ? mallGroup : 'alias:' + agi + ':' + mallFolded;
        aliasGroupByName[agi] = agName;
        for (var agj = 0; agj < agDef.aliases.length; agj++) {
          aliasGroupForKey[foldCompactText(agDef.aliases[agj])] = agName;
        }
      }
      var addMallVariant = function (raw) {
        if (!raw) return;
        var key = foldCompactText(raw);
        add(raw, mallGroup);
        if (key && blockers.indexOf(key) === -1) blockers.push(key);
        for (var ci = 0; ci < cityForms.length; ci++) {
          var city = cityForms[ci];
          if (city && key.length > city.length + 1 && key.indexOf(city) === 0) {
            var core = key.slice(city.length);
            add(core, mallGroup);
            if (blockers.indexOf(core) === -1) blockers.push(core);
          }
        }
      };
      var addMallAlias = function (raw, group) {
        if (!raw) return;
        var target = group || mallGroup;
        var key = foldCompactText(raw);
        if (!key) return;
        if (compactMallAliasAllowed(key)) add(key, target);
        for (var ci = 0; ci < cityForms.length; ci++) {
          var city = cityForms[ci];
          if (city && key.length > city.length + 1 && key.indexOf(city) === 0) {
            var core = key.slice(city.length);
            if (compactMallAliasAllowed(core)) add(core, target);
          }
        }
        var stripped = compactMallSuffixAliases(key);
        for (var si = 0; si < stripped.length; si++) {
          if (compactMallAliasAllowed(stripped[si])) add(stripped[si], target);
        }
      };
      var addMallSegment = function (key, group) {
        if (!key || !compactMallAliasAllowed(key)) return;
        if (brandAliasToken(key)) return;
        if (/^[a-z0-9]+$/.test(key)) {
          if (COMPACT_MALL_GENERIC_LATIN[key]) return;
        } else if (!/[a-z0-9]/.test(key) && key.length < 3) {
          return;
        }
        if (COMPACT_MALL_WEAK_SEGMENT_RE.test(key)) return;
        add(key, group || aliasGroupForKey[key] || 'mallseg:' + key);
      };
      var addMallSegments = function (raw, group) {
        var text = foldCompactText(raw);
        var runs = text.match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) || [];
        for (var ri = 0; ri < runs.length; ri++) {
          var seg = runs[ri];
          if (cityForms.indexOf(seg) !== -1) continue;
          addMallSegment(seg, group);
          for (var ci2 = 0; ci2 < cityForms.length; ci2++) {
            var city2 = cityForms[ci2];
            if (!city2 || seg.length <= city2.length + 1) continue;
            var core2 = null;
            if (seg.indexOf(city2) === 0) core2 = seg.slice(city2.length);
            else if (seg.slice(-city2.length) === city2) core2 = seg.slice(0, -city2.length);
            if (core2) addMallSegment(core2, group);
          }
        }
      };
      addMallVariant(mall);
      if (baseMall && baseMall !== mall) addMallVariant(baseMall);
      addMallAlias(baseMall || mall);
      addMallSegments(baseMall || mall);
      for (var ai = 0; ai < searchAliasGroups.length; ai++) {
        var def = searchAliasGroups[ai];
        var aliasGroup = aliasGroupByName[ai];
        for (var aj = 0; aj < def.aliases.length; aj++) {
          addMallAlias(def.aliases[aj], aliasGroup);
          addMallSegments(def.aliases[aj], aliasGroup);
        }
      }
      var parenGroups = compactMallParenGroups(mall);
      for (var gi = 0; gi < parenGroups.length; gi++) {
        var parenEntries = stripCompactNestedParens(parenGroups[gi]).split(/[，,]/);
        for (var ei = 0; ei < parenEntries.length; ei++) {
          var entry = parenEntries[ei].trim();
          if (!entry) continue;
          entry = entry.replace(COMPACT_ORIGINAL_NAME_RE, '');
          if (!entry) continue;
          addMallAlias(entry);
          addMallSegments(entry);
        }
      }
    }
    var name = nonEmptyString(store.name) ? store.name : '';
    var floorKey = foldCompactText(store.floor);
    if (floorKey === 'lg层' || floorKey === 'lg') add('lg', 'floor:lg');
    if (mall) {
      var aliasText = searchMallAliases(mall, store.city).join(' ');
      if (aliasText && name) {
        for (var g0 = 0; g0 < BRAND_ALIAS_GROUPS.length; g0++) {
          var group0 = BRAND_ALIAS_GROUPS[g0];
          if (!brandGroupHit(name, group0) && !brandGroupHit(aliasText, group0)) continue;
          for (var a0 = 0; a0 < group0.length; a0++) add(group0[a0], 'brand:' + g0);
        }
      }
    }
    if (name) {
      for (var g = 0; g < BRAND_ALIAS_GROUPS.length; g++) {
        var group = BRAND_ALIAS_GROUPS[g];
        if (!brandGroupHit(name, group)) continue;
        for (var a = 0; a < group.length; a++) add(group[a], 'brand:' + g);
      }
    }
    blockers.sort(function (a, b) { return b.length - a.length; });
    if (name) {
      var latinPrefix = (foldCompactText(name).match(/^[a-z][a-z0-9]{3,}/) || [])[0];
      if (latinPrefix) add(latinPrefix, 'latinprefix:' + latinPrefix);
      var parts = compactNameParts(name);
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p];
        if (!part.key || part.key.length < 2) continue;
        if (part.latin) {
          add(part.key, 'latin:' + part.key);
          continue;
        }
        var piece = part.key;
        var stripped = removeCompactEntities(piece, blockers);
        if (stripped === piece) {
          addWithStoreSuffix(piece, 'name:' + piece);
          continue;
        }
        var rest = splitCompactPieces(stripped);
        for (var j = 0; j < rest.length; j++) addWithStoreSuffix(rest[j], 'name:' + rest[j]);
      }
    }
    entries.sort(function (a, b) { return b.key.length - a.key.length; });
    return entries;
  }

  function compactCandidates(vocabulary, query) {
    var candidates = [];
    for (var i = 0; i < vocabulary.length; i++) {
      var entry = vocabulary[i];
      if (entry.key.length <= query.length && query.indexOf(entry.key) !== -1) candidates.push(entry);
    }
    return candidates;
  }

  function compactQueryMatchesStore(vocabulary, query) {
    var candidates = compactCandidates(vocabulary, query);
    if (!candidates.length) return false;
    var maxSegments = Math.floor(query.length / 2);
    var used = Object.create(null);
    var keys = [];
    var steps = 0;
    function dfs(pos, depth) {
      if (pos === query.length) return depth >= 2;
      if (depth >= maxSegments) return false;
      if (++steps > 1024) return false;
      for (var k = 0; k < candidates.length; k++) {
        var item = candidates[k];
        if (used[item.group] || query.indexOf(item.key, pos) !== pos) continue;
        if (compactKeysNested(keys, item.key)) continue;
        used[item.group] = true;
        keys.push(item.key);
        if (dfs(pos + item.key.length, depth + 1)) return true;
        keys.pop();
        delete used[item.group];
        if (steps > 1024) return false;
      }
      return false;
    }
    return dfs(0, 0);
  }

  function compactFallbackQuery(normalizedQuery, boxNums, isBox) {
    if (boxNums && boxNums.length > 0) return '';
    if (isBox) return '';
    var half = toHalfWidth(normalizedQuery);
    if (!half) return '';
    var key = foldCompactText(half);
    if (!compactEntityAllowed(key) || key.length > 80) return '';
    return key;
  }

  // 商场+楼层结构化解析：只读真实 floor 字段，口径与楼层展示排序一致；地址/铺位号不参与。
  var STRUCT_FLOOR_CACHE = Object.create(null);
  function structStripBrackets(text) {
    var out = '';
    var depth = 0;
    var s = String(text == null ? '' : text);
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '（' || ch === '(' || ch === '【' || ch === '[') { depth++; out += ' '; }
      else if (ch === '）' || ch === ')' || ch === '】' || ch === ']') { if (depth > 0) depth--; out += ' '; }
      else out += depth > 0 ? ' ' : ch;
    }
    return out;
  }
  function structCnNumber(token) {
    var map = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
    if (/^\d+$/.test(token)) return Number(token);
    if (token === '十') return 10;
    if (token.length === 1 && Object.prototype.hasOwnProperty.call(map, token)) return map[token];
    if (token.length === 2 && token.charAt(0) === '十' && Object.prototype.hasOwnProperty.call(map, token.charAt(1))) return 10 + map[token.charAt(1)];
    return NaN;
  }
  function structParseFloorPart(rawPart) {
    var p = String(rawPart == null ? '' : rawPart).trim().toUpperCase();
    if (!p) return [];
    if (/^待确认/.test(p)) return [];
    p = p.replace(/^(?:(?:[东南西北中]|[A-Z]\d+)区)\s*/, '').trim();
    var m;
    if (/^地下商业街$/.test(p)) return ['地下商业街'];
    if (/^B层$/.test(p) || /^BF$/.test(p)) return ['BF'];
    if (/^A层$/.test(p)) return ['A层'];
    if (/^GF$/.test(p) || /^G层$/.test(p) || /^G$/.test(p)) return ['G'];
    if (/^UG(?:F|层)?$/.test(p)) return ['UG'];
    if ((m = p.match(/^LG(\d*)(?:F|层)?$/))) return [m[1] ? 'LG' + Number(m[1]) : 'LG'];
    if ((m = p.match(/^(?:B|负|地下)\s*([0-9]+|[零〇一二两三四五六七八九十]+)\s*(?:F|层|楼)?$/))) {
      var bn = structCnNumber(m[1]);
      if (isFinite(bn) && bn > 0) return ['B' + bn];
    }
    if ((m = p.match(/^L\s*(\d+)\s*(?:F|层|楼)?$/))) return ['F' + Number(m[1])];
    if ((m = p.match(/^(\d+)\s*(?:F|层|楼)$/))) return ['F' + Number(m[1])];
    if ((m = p.match(/^第?([零〇一二两三四五六七八九十]+)\s*(?:层|楼)$/))) {
      var cn = structCnNumber(m[1]);
      if (isFinite(cn) && cn > 0) return ['F' + cn];
    }
    if ((m = p.match(/^([0-9]+|[零〇一二两三四五六七八九十]+)\s*楼$/))) {
      var cn2 = structCnNumber(m[1]);
      if (isFinite(cn2) && cn2 > 0) return ['F' + cn2];
    }
    return [];
  }
  function structStoreFloors(raw) {
    var cacheKey = String(raw == null ? '' : raw);
    if (Object.prototype.hasOwnProperty.call(STRUCT_FLOOR_CACHE, cacheKey)) return STRUCT_FLOOR_CACHE[cacheKey];
    var cleaned = structStripBrackets(cacheKey).toUpperCase();
    var out = [];
    if (cleaned.trim()) {
      var parts = cleaned.split(/[；;、，,]/);
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i].trim();
        if (!part) continue;
        var parsed = structParseFloorPart(part);
        for (var j = 0; j < parsed.length; j++) {
          if (out.indexOf(parsed[j]) === -1) out.push(parsed[j]);
        }
      }
    }
    out.sort();
    STRUCT_FLOOR_CACHE[cacheKey] = out;
    return out;
  }

  // 导览楼层分组：仅当同一商场当前集合存在两种及以上等价的纯单层写法时，合并为该楼层标准写法（如 1F、2F、B1）；
  // 独立单一写法、带区域/分座/括号附注/铺位、多层、未知及 GF/LG/UG/夹层等一律逐字保留分开。
  var FLOOR_GROUP_CACHE = Object.create(null);
  function floorGroupCnNumber(token) {
    if (/^\d+$/.test(token)) return Number(token);
    var digits = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
    var total = 0;
    var current = 0;
    var seen = false;
    for (var i = 0; i < token.length; i++) {
      var ch = token.charAt(i);
      if (Object.prototype.hasOwnProperty.call(digits, ch)) { current = digits[ch]; seen = true; }
      else if (ch === '十') { if (!current) current = 1; total += current * 10; current = 0; seen = true; }
      else if (ch === '百') { if (!current) current = 1; total += current * 100; current = 0; seen = true; }
      else return NaN;
    }
    return seen ? total + current : NaN;
  }
  function floorGroupToken(raw) {
    var rawText = String(raw == null ? '' : raw).trim();
    if (!rawText || /^待确认/.test(rawText)) return '';
    if (/[（()\[\]【】；;、，,\/]/.test(rawText)) return '';
    var text = rawText.toUpperCase().replace(/\s+/g, '');
    if (/^(?:GF|G|G层|BF|B层|A层|UG.*|LG.*|夹层|夹楼|地下商业街)$/.test(text)) return '';
    var m;
    var n;
    if ((m = text.match(/^F(\d+)$/))) {
      n = Number(m[1]);
      return n > 0 ? 'F' + n : '';
    }
    if ((m = text.match(/^L(\d+)(?:F|层|楼)?$/))) {
      n = Number(m[1]);
      return n > 0 ? 'F' + n : '';
    }
    if ((m = text.match(/^第?(\d+)(?:F|层|楼)$/))) {
      n = Number(m[1]);
      return n > 0 ? 'F' + n : '';
    }
    if ((m = text.match(/^第?([零〇一二两三四五六七八九十百]+)(?:F|层|楼)$/))) {
      n = floorGroupCnNumber(m[1]);
      return isFinite(n) && n > 0 ? 'F' + n : '';
    }
    if ((m = text.match(/^(?:B|负|地下)(\d+|[零〇一二两三四五六七八九十百]+)(?:F|层|楼)?$/))) {
      n = floorGroupCnNumber(m[1]);
      return isFinite(n) && n > 0 ? 'B' + n : '';
    }
    return '';
  }
  function floorGroupLabel(token) {
    var num = Number(token.slice(1));
    return token.charAt(0) === 'F' ? num + 'F' : 'B' + num;
  }
  function floorGroupInfo(raw, rawFloors) {
    var cacheKey = String(raw == null ? '' : raw);
    var floors = Array.isArray(rawFloors) ? rawFloors : null;
    var rawText = cacheKey.trim();
    var token = floorGroupToken(rawText);
    var merge = false;
    if (token && floors) {
      var writings = Object.create(null);
      writings[rawText] = true;
      var distinct = 1;
      for (var i = 0; i < floors.length; i++) {
        var other = String(floors[i] == null ? '' : floors[i]).trim();
        if (other === rawText || writings[other]) continue;
        if (floorGroupToken(other) === token) {
          writings[other] = true;
          distinct += 1;
        }
      }
      merge = distinct >= 2;
    }
    var cacheSignature = token && floors ? token + '|' + (merge ? 'merge' : 'single') : '';
    var memoKey = cacheKey + '\u0001' + cacheSignature;
    if (token && floors && Object.prototype.hasOwnProperty.call(FLOOR_GROUP_CACHE, memoKey)) return FLOOR_GROUP_CACHE[memoKey];
    var info;
    if (!rawText || rawText === '待确认') {
      info = { key: 'raw:楼层待确认', label: '楼层待确认' };
    } else if (/^待确认/.test(rawText)) {
      info = { key: 'raw:' + rawText, label: rawText };
    } else if (token && merge) {
      info = { key: 'floor:' + token, label: floorGroupLabel(token) };
    } else {
      info = { key: 'raw:' + rawText, label: rawText };
    }
    if (token && floors) FLOOR_GROUP_CACHE[memoKey] = info;
    return info;
  }

  function structFold(value) {
    return toHalfWidth(value)
      .replace(/³/g, '3')
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/（/g, '(')
      .replace(/）/g, ')')
      .replace(/【/g, '[')
      .replace(/】/g, ']');
  }

  var STRUCT_FLOOR_ALIAS_PAIRS = (function () {
    var pairs = [];
    function add(alias, key) { pairs.push([alias, key]); }
    add('地下商业街', '地下商业街');
    add('a层', 'A层');
    add('b层', 'BF');
    add('bf层', 'BF');
    add('bf', 'BF');
    add('g层', 'G');
    add('gf', 'G');
    add('g', 'G');
    add('ug层', 'UG');
    add('ugf', 'UG');
    add('ug', 'UG');
    add('lg层', 'LG');
    add('lgf', 'LG');
    add('lg', 'LG');
    add('lg1层', 'LG1');
    add('lg1f', 'LG1');
    add('lg1', 'LG1');
    add('lg2层', 'LG2');
    add('lg2f', 'LG2');
    add('lg2', 'LG2');
    var cn = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    for (var n = 1; n <= 10; n++) {
      var cnNum = n === 10 ? '十' : cn[n];
      var ns = String(n);
      add('第' + ns + '层', 'F' + n);
      add('第' + cnNum + '层', 'F' + n);
      add('l' + ns + '层', 'F' + n);
      add('l' + ns + 'f', 'F' + n);
      add('l' + ns, 'F' + n);
      add(ns + 'f', 'F' + n);
      add('f' + ns, 'F' + n);
      add(ns + '层', 'F' + n);
      add(cnNum + '层', 'F' + n);
      add(cnNum + '楼', 'F' + n);
      add(ns + '楼', 'F' + n);
      add('b' + ns + '层', 'B' + n);
      add('b' + ns + 'f', 'B' + n);
      add('b' + ns + '楼', 'B' + n);
      add('b' + ns, 'B' + n);
      add('负' + ns + '层', 'B' + n);
      add('负' + ns + '楼', 'B' + n);
      add('负' + cnNum + '层', 'B' + n);
      add('负' + cnNum + '楼', 'B' + n);
      add('地下' + ns + '层', 'B' + n);
      add('地下' + cnNum + '层', 'B' + n);
    }
    pairs.sort(function (a, b) { return b[0].length - a[0].length; });
    return pairs;
  })();

  function structQueryFloorPrefix(rest) {
    var text = String(rest || '');
    if (!text) return null;
    text = text.replace(/^(?:[东南西北中]区)/, '');
    if (!text) return null;
    for (var i = 0; i < STRUCT_FLOOR_ALIAS_PAIRS.length; i++) {
      var alias = STRUCT_FLOOR_ALIAS_PAIRS[i][0];
      if (text.indexOf(alias) !== 0) continue;
      var next = text.charAt(alias.length);
      if (next && /[0-9]/.test(next)) continue;
      if (next && /[a-z]/.test(next) && /[a-z]$/.test(alias) && !/^(?:\d+|[bl]\d+)f$/.test(alias)) continue;
      return { key: STRUCT_FLOOR_ALIAS_PAIRS[i][1], rest: text.slice(alias.length) };
    }
    return null;
  }

  function structLeadingCityInfo(folded) {
    var ids = Object.keys(CITY_NAMES);
    var best = null;
    for (var i = 0; i < ids.length; i++) {
      var name = toHalfWidth(CITY_NAMES[ids[i]]).toLowerCase();
      var variants = [name, name + '市'];
      for (var j = 0; j < variants.length; j++) {
        var label = variants[j];
        if (!label || folded.indexOf(label) !== 0) continue;
        if (!best || label.length > best.label.length) best = { cityId: ids[i], label: label };
      }
    }
    return best;
  }

  function structBuildMallRegistry(stores) {
    var rawEntries = [];
    var rawSeen = Object.create(null);
    var aliasMap = Object.create(null);
    var compactFloorKeys = Object.create(null);
    function addAlias(key, target, allowCompactFloor) {
      if (!key || key.length < 2) return;
      if (!aliasMap[key]) aliasMap[key] = [];
      if (allowCompactFloor) compactFloorKeys[key] = true;
      var list = aliasMap[key];
      for (var i = 0; i < list.length; i++) {
        if (list[i].city === target.city && list[i].groupMall === target.groupMall) return;
      }
      list.push(target);
    }
    for (var s = 0; s < stores.length; s++) {
      var store = stores[s];
      if (!isPlainObject(store)) continue;
      var mall = typeof store.mall === 'string' ? store.mall.trim() : '';
      if (!mall) continue;
      var city = String(store.city || '');
      var groupMall = mallGroupLabel(mall, city);
      var target = { city: city, groupMall: groupMall };
      var rawKey = structFold(mall);
      if (!rawKey) continue;
      if (!rawSeen[rawKey]) {
        rawSeen[rawKey] = true;
        rawEntries.push({ key: rawKey, city: city, groupMall: groupMall });
      }
      var aliasGroups = searchMallAliasGroups(mall, city);
      for (var ag = 0; ag < aliasGroups.length; ag++) {
        var groupDef = aliasGroups[ag];
        var groupCompactFloor = Boolean(groupDef.allowCompactFloor);
        for (var aj = 0; aj < groupDef.aliases.length; aj++) {
          addAlias(structFold(groupDef.aliases[aj]), target, groupCompactFloor);
        }
      }
      var parenAt = mall.search(/[（(]/);
      if (parenAt > 0) {
        var baseRaw = mall.slice(0, parenAt).trim();
        var baseKey = structFold(baseRaw);
        addAlias(baseKey, target);
        var cityName = toHalfWidth(CITY_NAMES[city] || '').toLowerCase();
        if (cityName && baseKey.indexOf(cityName) === 0) {
          var restBase = baseKey.slice(cityName.length).replace(/^市/, '');
          addAlias(restBase, target);
        }
        var insideMatch = mall.match(/[（(]([^（）()]+)[）)]/);
        if (insideMatch) {
          var insideKey = structFold(insideMatch[1]);
          if (insideKey.length >= 4) addAlias(insideKey, target);
        }
      }
    }
    rawEntries.sort(function (a, b) { return b.key.length - a.key.length; });
    var aliasEntries = [];
    var aliasKeys = Object.keys(aliasMap);
    for (var k = 0; k < aliasKeys.length; k++) {
      aliasEntries.push({
        key: aliasKeys[k],
        targets: aliasMap[aliasKeys[k]],
        allowCompactFloor: Boolean(compactFloorKeys[aliasKeys[k]]),
      });
    }
    aliasEntries.sort(function (a, b) { return b.key.length - a.key.length; });
    return { rawEntries: rawEntries, aliasEntries: aliasEntries };
  }

  function structPickTargets(targets, prefixCity) {
    var filtered = [];
    for (var i = 0; i < targets.length; i++) {
      if (prefixCity && targets[i].city !== prefixCity) continue;
      filtered.push(targets[i]);
    }
    return filtered;
  }

  function structPickTarget(targets, prefixCity) {
    var filtered = structPickTargets(targets, prefixCity);
    if (filtered.length !== 1) return null;
    return filtered[0];
  }

  function structFindMallMatch(registry, fullFold, strippedFold, spaced, prefixCity) {
    var best = null;
    var r;
    for (r = 0; r < registry.rawEntries.length; r++) {
      var rawFull = registry.rawEntries[r];
      if (fullFold.indexOf(rawFull.key) !== 0) continue;
      if (best && best.key.length >= rawFull.key.length) continue;
      best = {
        key: rawFull.key,
        target: { city: rawFull.city, groupMall: rawFull.groupMall },
        rest: fullFold.slice(rawFull.key.length)
      };
    }
    if (best) return best;
    if (strippedFold && strippedFold !== fullFold) {
      for (r = 0; r < registry.rawEntries.length; r++) {
        var rawStripped = registry.rawEntries[r];
        if (strippedFold.indexOf(rawStripped.key) !== 0) continue;
        if (prefixCity && rawStripped.city !== prefixCity) continue;
        if (best && best.key.length >= rawStripped.key.length) continue;
        best = {
          key: rawStripped.key,
          target: { city: rawStripped.city, groupMall: rawStripped.groupMall },
          rest: strippedFold.slice(rawStripped.key.length)
        };
      }
    }
    if (best || !spaced) return best || null;
    var candidates = [{ text: fullFold, pref: false }];
    if (strippedFold && strippedFold !== fullFold) candidates.push({ text: strippedFold, pref: true });
    for (var c2 = 0; c2 < candidates.length; c2++) {
      var text2 = candidates[c2].text;
      for (var a = 0; a < registry.aliasEntries.length; a++) {
        var entry = registry.aliasEntries[a];
        if (text2.indexOf(entry.key) !== 0) continue;
        if (best && best.key.length >= entry.key.length) continue;
        var pickedTargets = structPickTargets(entry.targets, candidates[c2].pref ? prefixCity : '');
        if (!pickedTargets.length) continue;
        best = { key: entry.key, target: pickedTargets[0], targets: pickedTargets, rest: text2.slice(entry.key.length) };
      }
    }
    return best || null;
  }

  // 连写别名+楼层：仅对显式声明 allowCompactFloor 的别名组生效，且商场名之后必须紧跟楼层词；
  // 普通别名连写楼层（如“长沙国金中心LG1”“武汉潮流盒子3楼”）保持不命中。
  function structCompactAliasFloorSearch(base, normalizedQuery, prefixCity, fullFold, strippedFold) {
    if (/\s/.test(String(normalizedQuery == null ? '' : normalizedQuery))) return null;
    var registry = structBuildMallRegistry(base);
    var candidates = [{ text: fullFold, pref: false }];
    if (strippedFold && strippedFold !== fullFold) candidates.push({ text: strippedFold, pref: true });
    for (var c = 0; c < candidates.length; c++) {
      var text = candidates[c].text;
      for (var a = 0; a < registry.aliasEntries.length; a++) {
        var entry = registry.aliasEntries[a];
        if (!entry.allowCompactFloor) continue;
        if (text.indexOf(entry.key) !== 0) continue;
        var floorInfo = structQueryFloorPrefix(text.slice(entry.key.length));
        if (!floorInfo) continue;
        var targets = structPickTargets(entry.targets, candidates[c].pref ? prefixCity : '');
        if (!targets.length) continue;
        var remainder = floorInfo.rest;
        var out = [];
        for (var i = 0; i < base.length; i++) {
          var store = base[i];
          if (!isPlainObject(store)) continue;
          var cityId = String(store.city || '');
          var storeGroup = mallGroupLabel(store.mall, cityId);
          var targetHit = false;
          for (var ti = 0; ti < targets.length; ti++) {
            if (targets[ti].city === cityId && targets[ti].groupMall === storeGroup) { targetHit = true; break; }
          }
          if (!targetHit) continue;
          if (structStoreFloors(store.floor).indexOf(floorInfo.key) === -1) continue;
          if (remainder && !structRemainderMatches(remainder, store)) continue;
          out.push(store);
        }
        return out;
      }
    }
    return null;
  }

  // 楼层括号附注：查询末尾的括号内容（原查询或去空格后）必须与门店真实 floor 的括号附注一致。
  function structFloorNotesMatch(noteFold, store) {
    if (!noteFold) return true;
    var raw = String(store && store.floor == null ? '' : store.floor);
    var notes = [];
    var re = /[（(【\[]([^（）()【】\[\]]+)[）)】\]]/g;
    var m;
    while ((m = re.exec(raw))) notes.push(structFold(m[1]));
    if (!notes.length) return false;
    for (var i = 0; i < notes.length; i++) {
      if (notes[i] === noteFold) return true;
    }
    return false;
  }

  function structRemainderMatches(restFold, store, noteFold) {
    if (noteFold) return structFloorNotesMatch(noteFold, store);
    var nameFold = structFold(store && store.name);
    if (!restFold) return true;
    if (!nameFold) return false;
    if (/^[\u3400-\u9fff]$/.test(restFold)) return false;
    if (nameFold === restFold || nameFold.indexOf(restFold) !== -1) return true;
    for (var g = 0; g < BRAND_ALIAS_GROUPS.length; g++) {
      var group = BRAND_ALIAS_GROUPS[g];
      var restIsAlias = false;
      for (var i = 0; i < group.length; i++) {
        if (brandFold(group[i]) === restFold) { restIsAlias = true; break; }
      }
      if (restIsAlias && brandGroupHit(store.name, group)) return true;
    }
    return false;
  }

  function structMallFloorSearch(base, normalizedQuery) {
    var original = String(normalizedQuery == null ? '' : normalizedQuery);
    var spaced = /\s/.test(original);
    var fullFold = structFold(original);
    if (!fullFold) return null;
    var prefixInfo = structLeadingCityInfo(fullFold);
    var prefixCity = prefixInfo ? prefixInfo.cityId : '';
    var strippedFold = prefixInfo ? fullFold.slice(prefixInfo.label.length) : '';
    var registry = structBuildMallRegistry(base);
    var match = structFindMallMatch(registry, fullFold, strippedFold, spaced, prefixCity);
    if (!match) return structCompactAliasFloorSearch(base, original, prefixCity, fullFold, strippedFold);
    var floorInfo = structQueryFloorPrefix(match.rest);
    if (!floorInfo) return null;
    var remainder = floorInfo.rest;
    var noteFold = '';
    if (remainder) {
      var noteMatch = remainder.match(/^[（(【\[]([^（）()【】\[\]]+)[）)】\]]$/);
      if (noteMatch) {
        noteFold = structFold(noteMatch[1]);
        if (!noteFold) return null;
        remainder = '';
      }
    }
    var targets = match.targets || [match.target];
    var out = [];
    for (var i = 0; i < base.length; i++) {
      var store = base[i];
      if (!isPlainObject(store)) continue;
      var cityId = String(store.city || '');
      var storeGroup = mallGroupLabel(store.mall, cityId);
      var targetHit = false;
      for (var ti = 0; ti < targets.length; ti++) {
        if (targets[ti].city === cityId && targets[ti].groupMall === storeGroup) { targetHit = true; break; }
      }
      if (!targetHit) continue;
      var floors = structStoreFloors(store.floor);
      if (floors.indexOf(floorInfo.key) === -1) continue;
      if (noteFold) {
        if (!structFloorNotesMatch(noteFold, store)) continue;
      } else if (remainder && !structRemainderMatches(remainder, store)) {
        continue;
      }
      out.push(store);
    }
    return out;
  }

  function brandCityOnlyQuery(rawTokens) {
    if (!rawTokens || rawTokens.length < 2) return false;
    var nonCity = [];
    var hasCity = false;
    for (var i = 0; i < rawTokens.length; i++) {
      if (matchCityToken(rawTokens[i])) hasCity = true;
      else nonCity.push(rawTokens[i]);
    }
    if (!hasCity || !nonCity.length) return false;
    if (brandAliasToken(nonCity.join(' '))) return true;
    return Boolean(brandAliasToken(nonCity.join('')));
  }

  function fullNameLiteralSearch(base, normalizedQuery, brandCityQuery) {
    var rawTokens = toHalfWidth(normalizedQuery).toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (brandCityOnlyQuery(rawTokens)) return null;
    var rawNorm = rawTokens.join(' ');
    if (brandCityQuery !== rawNorm) return null;
    var folded = structFold(normalizedQuery);
    if (!folded) return null;
    var hits = [];
    var i;
    for (i = 0; i < base.length; i++) {
      var store = base[i];
      if (isPlainObject(store) && structFold(store.name) === folded) hits.push(store);
    }
    if (hits.length) {
      var cityInfo = structLeadingCityInfo(folded);
      var cityRest = cityInfo ? folded.slice(cityInfo.label.length) : '';
      if (cityRest && hits.length === 1) {
        var otherCityHit = false;
        for (i = 0; i < base.length; i++) {
          var other = base[i];
          if (!isPlainObject(other) || other.id === hits[0].id) continue;
          if (String(other.city || '') === cityInfo.cityId) continue;
          if (structFold(other.name) === cityRest) { otherCityHit = true; break; }
        }
        if (otherCityHit) return null;
      }
      return hits;
    }
    var cityInfo2 = structLeadingCityInfo(folded);
    if (!cityInfo2) return null;
    var rest = folded.slice(cityInfo2.label.length);
    if (!rest) return null;
    for (i = 0; i < base.length; i++) {
      var s2 = base[i];
      if (!isPlainObject(s2)) continue;
      if (String(s2.city || '') !== cityInfo2.cityId) continue;
      if (structFold(s2.name) === rest) hits.push(s2);
    }
    return hits.length ? hits : null;
  }

  function search(data, query) {
    var source = Array.isArray(data) ? data : data && Array.isArray(data.stores) ? data.stores : [];
    var brandContext = Array.isArray(data) ? null : brandBoxContext(data && data.observations);
    var obsList = brandContext && brandContext.observations ? brandContext.observations : [];
    var normalizedQuery = stripBoxCodePrefix(query);
    var rawTokens = splitTokens(normalizedQuery);
    if (rawTokens.length === 0) return source;
    var brandCityQuery = normalizeBrandCityQuery(normalizedQuery);
    var cityIds = queryCityIds(brandCityQuery);
    var arkInfo = arkQueryInfo(normalizedQuery);
    // 干员/角色词与拼音简称只用于盒号目录，不把路名/拼音子串当门店命中；
    // 完整街道路名（如“陈翔公路”）不是干员词，仍按原路名匹配。
    if (isOperatorQuery(normalizedQuery)) return [];
    var matchQuery = stripCityTokens(brandCityQuery);
    var tokens = splitTokens(matchQuery);
    var base = source.filter(function (store) {
      if (!isPlainObject(store)) return false;
      if (isStaleRelocationStore(store)) return false;
      if (cityIds.length > 0 && !cityIds.every(function (id) { return id === String(store.city || ''); })) return false;
      if (arkInfo && !hasArknightsEvidence(store, obsList)) return false;
      return true;
    });
    if (tokens.length === 0) return base;
    var literalFullName = fullNameLiteralSearch(base, normalizedQuery, brandCityQuery);
    if (literalFullName) return literalFullName;
    var structuredMallFloor = structMallFloorSearch(base, normalizedQuery);
    if (structuredMallFloor) return structuredMallFloor;
    var indexed = base.map(function (store) {
      return { store: store, ids: effectiveStoreBoxIds(store, brandContext), index: storeIndex(store, brandContext) };
    });
    var storeMatchOpts = { skipOperators: true, skipArkGroups: true, exactGroups: true };
    var boxNums = tokens
      .map(function (token) { return boxTokenInfo(token); })
      .filter(Boolean)
      .map(function (info) { return info.num; });
    if (boxNums.length > 0) {
      var exact = indexed
        .filter(function (item) {
          return boxNums.every(function (n) { return item.index.boxNumbers.indexOf(n) !== -1; });
        })
        .filter(function (item) { return matchIndex(item.index, matchQuery, storeMatchOpts); });
      if (exact.length > 0) return exact.map(function (item) { return item.store; });
    }
    var loose = indexed
      .filter(function (item) { return matchIndex(item.index, matchQuery, storeMatchOpts); })
      .map(function (item) { return item.store; });
    var compactKey = compactFallbackQuery(normalizedQuery, boxNums, isBoxQuery(normalizedQuery));
    if (compactKey) {
      var compactIds = Object.create(null);
      var compactCount = 0;
      for (var ci = 0; ci < indexed.length; ci++) {
        var cStore = indexed[ci].store;
        if (compactQueryMatchesStore(storeCompactVocabulary(cStore), compactKey)) {
          compactIds[cStore.id] = true;
          compactCount++;
        }
      }
      if (compactCount > 0) {
        var hitIds = Object.create(null);
        loose.forEach(function (store) { hitIds[store.id] = true; });
        Object.keys(compactIds).forEach(function (id) { hitIds[id] = true; });
        var merged = indexed
          .filter(function (item) { return hitIds[item.store.id]; })
          .map(function (item) { return item.store; });
        if (merged.length > 0) return merged;
      }
    }
    if (loose.length > 0) return loose;
    // 组合查询（盒号 + 商品名）：门店索引不含目录商品名时，用同版本盒号目录匹配盒号再回查门店记录。
    var catalogBoxes = !Array.isArray(data) && data && Array.isArray(data.boxes) ? data.boxes : [];
    if (!catalogBoxes.length) return loose;
    var matchedBoxes = catalogBoxes.filter(function (box) {
      return (
        isPlainObject(box) &&
        safeId(box.id) &&
        matchIndex(boxCatalogIndex(box), matchQuery, { includeOperators: true, exactOperators: true, skipArkGroups: true })
      );
    });
    if (!matchedBoxes.length) return loose;
    // 泛词（如“干员”“角色”）命中全部盒号时不派生为全部门店，避免无意义门店结果。
    if (matchedBoxes.length === catalogBoxes.length) return loose;
    var boxIds = Object.create(null);
    matchedBoxes.forEach(function (box) { boxIds[box.id] = true; });
    return indexed
      .filter(function (item) {
        return item.ids.some(function (id) { return boxIds[id]; });
      })
      .map(function (item) { return item.store; });
  }

  function boxCatalogIndex(box) {
    var boxNo = nonEmptyString(box.box_no) ? box.box_no : '';
    var name = nonEmptyString(box.name) ? box.name : '';
    var series = nonEmptyString(box.series) ? box.series : '';
    var id = nonEmptyString(box.id) ? box.id : '';
    var productType = nonEmptyString(box.product_type) ? box.product_type : '';
    var operators = Array.isArray(box.operators) ? box.operators : [];
    var nums = numericTokens(boxNo).concat(numericTokens(id));
    var parts = [boxNo, name, series, id, productType, PRODUCT_LABELS[productType] || ''];
    if (series && Object.prototype.hasOwnProperty.call(BOX_SERIES_ALIASES, series)) {
      parts = parts.concat(BOX_SERIES_ALIASES[series]);
    }
    parts = parts.concat(operators).concat(['干员 角色']).concat(boxIdVariants(box.id));
    return buildIndex(parts, Array.from(new Set(nums)), { includeOperators: true });
  }

  function isBoxQuery(query) {
    var normalized = stripBoxCodePrefix(query);
    var tokens = splitTokens(normalized);
    if (!tokens.length) return false;
    return tokens.some(function (token) { return Boolean(boxTokenInfo(token)); });
  }

  function searchBoxes(boxes, query) {
    var list = Array.isArray(boxes)
      ? boxes.filter(function (b) { return isPlainObject(b) && safeId(b.id); })
      : [];
    var normalized = stripBoxCodePrefix(query);
    if (splitTokens(normalized).length === 0) return list;
    return list.filter(function (box) {
      return matchIndex(boxCatalogIndex(box), normalized, { includeOperators: true, exactOperators: true, skipArkGroups: true });
    });
  }

  // 门店结果里的唯一盒号上下文：与门店检索一样忽略完整独立城市词，仅当盒号目录恰好命中 1 个盒号时返回该盒号。
  function singleBoxForQuery(boxes, query) {
    var normalized = stripCityTokens(normalizeBrandCityQuery(stripBoxCodePrefix(query)));
    if (splitTokens(normalized).length === 0) return null;
    var matched = searchBoxes(boxes, normalized);
    return matched.length === 1 ? matched[0] : null;
  }

  // 仅对已逐店核实的“城市 + 完整商场名”做展示分组；其余名称保持原样，不做模糊或按距离合并。
  var MALL_GROUP_ALIASES = {
    wuhan: {
      '武汉X118（潮流盒子）': '武汉X118（潮流盒子）',
      '潮流盒子武汉X118': '武汉X118（潮流盒子）',
    },
    shenzhen: {
      '大中华国际交易广场': '大中华国际交易广场',
      'BitCity次元小镇（大中华国际交易广场）': '大中华国际交易广场',
      '大中华国际交易广场 BitCity 次元小镇': '大中华国际交易广场',
      '深圳前海壹方城': '深圳前海壹方城',
      '深圳壹方城': '深圳前海壹方城',
      '前海壹方城': '深圳前海壹方城',
    },
    beijing: {
      '王府井喜悦': '王府井喜悦购物中心',
      '王府井喜悦购物中心': '王府井喜悦购物中心',
      '北京荟聚购物中心': '北京荟聚购物中心',
      '北京荟聚中心': '北京荟聚购物中心',
    },
    shanghai: {
      '上海龙之梦购物中心（龙之梦城市生活中心）': '上海龙之梦购物中心（龙之梦城市生活中心）',
      '龙之梦城市生活中心（上海龙之梦购物中心）': '上海龙之梦购物中心（龙之梦城市生活中心）',
    },
    suzhou: {
      '苏州中心星悦汇': '苏州中心星悦汇',
      '星悦汇': '苏州中心星悦汇',
      '星悦汇购物中心': '苏州中心星悦汇',
    },
    changsha: {
      '长沙IFS（国金中心）': '长沙IFS（国金中心）',
      '长沙IFS国金中心': '长沙IFS（国金中心）',
    },
  };

  function mallGroupLabel(mall, cityId) {
    var text = typeof mall === 'string' ? mall.trim() : '';
    if (!text) return '商场待确认';
    var aliases = MALL_GROUP_ALIASES[cityId];
    if (aliases && Object.prototype.hasOwnProperty.call(aliases, text)) return aliases[text];
    return text;
  }

  function canonicalMallName(mall, cityId) {
    var raw = typeof mall === 'string' ? mall.trim() : '';
    if (!raw) return '';
    return mallGroupLabel(raw, cityId);
  }

  // 同商场同伴：仅同城且展示分组名一致的在营门店，排除自己与重复 id；不按坐标、楼层或跨城合并。
  function sameMallCompanions(store, stores, cityId) {
    var cid = typeof cityId === 'string' ? cityId.trim() : '';
    if (!cid || !store || typeof store !== 'object') return [];
    if (typeof store.id !== 'string' || !store.id) return [];
    if (store.city && store.city !== cid) return [];
    var canonical = canonicalMallName(store.mall, cid);
    if (!canonical) return [];
    var list = Array.isArray(stores) ? stores : [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var candidate = list[i];
      if (!candidate || typeof candidate !== 'object') continue;
      if (typeof candidate.id !== 'string' || !candidate.id) continue;
      if (candidate.id === store.id || seen[candidate.id]) continue;
      if (candidate.city && candidate.city !== cid) continue;
      if (candidate.status === 'closed') continue;
      if (canonicalMallName(candidate.mall, cid) !== canonical) continue;
      seen[candidate.id] = true;
      out.push(candidate);
    }
    return out;
  }

  function canonicalMallFilter(value, stores, cityId) {
    var text = typeof value === 'string' ? value.trim() : '';
    if (!text) return '';
    var found = '';
    (Array.isArray(stores) ? stores : []).forEach(function (s) {
      var rawMall = s && typeof s.mall === 'string' ? s.mall.trim() : '';
      if (!rawMall) return;
      if (rawMall === text) found = mallGroupLabel(rawMall, cityId);
      else if (mallGroupLabel(rawMall, cityId) === text) found = text;
    });
    return found;
  }

  // 导览直链 mall 参数解析：与小程序 guide-link 保持一致，依次匹配当前城市已收录门店的
  // 原始商场名/展示分组名（精确、忽略大小写）、既有搜索别名组，再剥离本市中文名前缀后
  // 按同样顺序匹配；跨城前缀不做剥离。多命中按歧义处理，由调用方回落本城导览并提示。
  function canonicalGuideMallDetail(value, stores, cityId) {
    var text = typeof value === 'string' ? value.trim() : '';
    if (!text) return { status: 'unknown', mall: '' };
    var cid = typeof cityId === 'string' ? cityId.trim() : '';
    if (!cid) return { status: 'unknown', mall: '' };
    var list = Array.isArray(stores) ? stores : [];
    function collectLabels(apply) {
      var map = Object.create(null);
      var out = [];
      list.forEach(function (s) {
        var rawMall = s && typeof s.mall === 'string' ? s.mall.trim() : '';
        if (!rawMall) return;
        var label = mallGroupLabel(rawMall, cid);
        apply(rawMall, label, function (hit) {
          if (!hit || map[hit]) return;
          map[hit] = true;
          out.push(hit);
        });
      });
      return out;
    }
    function resultFromHits(hits) {
      if (hits.length === 1) return { status: 'ok', mall: hits[0] };
      if (hits.length > 1) return { status: 'ambiguous', mall: '' };
      return null;
    }
    function collectAliasMatches(candidate, lower) {
      var groups = MALL_SEARCH_ALIAS_GROUPS[cid];
      if (!groups || !Array.isArray(groups)) return [];
      var target = lower ? candidate.toLowerCase() : candidate;
      var groupHits = [];
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i];
        var malls = g && Array.isArray(g.malls) ? g.malls : [];
        var aliases = g && Array.isArray(g.aliases) ? g.aliases : [];
        var hitGroup = false;
        for (var a = 0; a < aliases.length; a++) {
          var alias = typeof aliases[a] === 'string' ? aliases[a].trim() : '';
          if ((lower ? alias.toLowerCase() : alias) === target) {
            hitGroup = true;
            break;
          }
        }
        if (!hitGroup) continue;
        for (var k = 0; k < malls.length; k++) {
          var label = mallGroupLabel(malls[k], cid);
          if (groupHits.indexOf(label) === -1) groupHits.push(label);
        }
      }
      if (!groupHits.length) return [];
      return collectLabels(function (rawMall, label, push) {
        if (groupHits.indexOf(label) !== -1) push(label);
      });
    }
    function resolveCandidate(candidate) {
      var exact = collectLabels(function (rawMall, label, push) {
        if (rawMall === candidate || label === candidate) push(label);
      });
      var result = resultFromHits(exact);
      if (result) return result;
      var lowerCand = candidate.toLowerCase();
      var lower = collectLabels(function (rawMall, label, push) {
        if (rawMall.toLowerCase() === lowerCand || label.toLowerCase() === lowerCand) push(label);
      });
      result = resultFromHits(lower);
      if (result) return result;
      var aliasExact = collectAliasMatches(candidate, false);
      result = resultFromHits(aliasExact);
      if (result) return result;
      var aliasLower = collectAliasMatches(candidate, true);
      result = resultFromHits(aliasLower);
      if (result) return result;
      return null;
    }
    var direct = resolveCandidate(text);
    if (direct) return direct;
    var cityName = toHalfWidth(CITY_NAMES[cid] || '').trim();
    if (cityName) {
      var prefixes = [cityName + '市', cityName].sort(function (a, b) { return b.length - a.length; });
      for (var pi = 0; pi < prefixes.length; pi++) {
        var prefix = prefixes[pi];
        if (!prefix || text.length <= prefix.length || text.indexOf(prefix) !== 0) continue;
        var rest = text.slice(prefix.length).trim();
        if (!rest) return { status: 'unknown', mall: '' };
        return resolveCandidate(rest) || { status: 'unknown', mall: '' };
      }
    }
    return { status: 'unknown', mall: '' };
  }

  function canonicalGuideMall(value, stores, cityId) {
    var detail = canonicalGuideMallDetail(value, stores, cityId);
    return detail.status === 'ok' ? detail.mall : '';
  }

  function canonicalGuideMallStatus(value, stores, cityId) {
    return canonicalGuideMallDetail(value, stores, cityId).status;
  }

  global.ArkData = {
    load: load,
    search: search,
    catalog: catalog,
    searchBoxes: searchBoxes,
    isBoxQuery: isBoxQuery,
    detail: detail,
    cities: cities,
    national: national,
    relocation: relocationFor,
    isLegacyObservation: isLegacyObservation,
    isBrandAnnouncement: isBrandAnnouncement,
    branchObservations: branchObservations,
    latestBoxObservedAt: latestBoxObservedAt,
    singleBoxForQuery: singleBoxForQuery,
    isStaleRelocationStore: isStaleRelocationStore,
    resolveStore: resolveStore,
    mallGroupLabel: mallGroupLabel,
    canonicalMallName: canonicalMallName,
    sameMallCompanions: sameMallCompanions,
    canonicalMallFilter: canonicalMallFilter,
    canonicalGuideMall: canonicalGuideMall,
    canonicalGuideMallStatus: canonicalGuideMallStatus,
    floorGroupInfo: floorGroupInfo,
  };
})(typeof window !== 'undefined' ? window : this);
