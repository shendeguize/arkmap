const config = require('../config.js');
const bundled = require('../data/bundled.js');

const PREFIX = 'arkmap:';
const memory = {};
const inflight = {};
const MEMORY_TTL = 5 * 60 * 1000;
let generation = 0;

function memGet(key) {
  const entry = memory[key];
  if (entry && Date.now() - entry.at < MEMORY_TTL) return entry.value;
  return null;
}

function memSet(key, value) {
  memory[key] = { value, at: Date.now() };
}

// 只缓存新鲜、无错误的结果；降级结果（cache/bundled + stale）不写入内存，
// 这样启动失败后网络恢复时下一次调用会重新尝试远程刷新，不会被短缓存钉死。
function isCacheable(value) {
  return Boolean(value) && !value.error && !value.stale;
}

function withMemory(key, loader) {
  const cached = memGet(key);
  if (cached) return Promise.resolve(cached);
  if (inflight[key]) return inflight[key];
  const token = generation;
  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      if (token === generation && isCacheable(value)) memSet(key, value);
      if (inflight[key] === promise) delete inflight[key];
      return value;
    })
    .catch((err) => {
      if (inflight[key] === promise) delete inflight[key];
      throw err;
    });
  inflight[key] = promise;
  return promise;
}

function cacheGet(key) {
  try {
    return wx.getStorageSync(PREFIX + key) || null;
  } catch (e) {
    return null;
  }
}

function cacheSet(key, value) {
  try {
    wx.setStorageSync(PREFIX + key, value);
  } catch (e) {
    // 存储空间不足时忽略缓存失败
  }
}

function cacheRemove(key) {
  try {
    wx.removeStorageSync(PREFIX + key);
  } catch (e) {
    // ignore
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function isCount(value) {
  return typeof value === 'number' && isFinite(value) && value >= 0 && Math.floor(value) === value;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

function isSafeFile(file) {
  if (!isNonEmptyString(file)) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(file)) return false;
  if (file.charAt(0) === '/' || file.indexOf('\\') !== -1) return false;
  return file.split('/').every((part) => part && part !== '.' && part !== '..');
}

function isSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function isValidManifest(manifest) {
  if (!isPlainObject(manifest)) return false;
  if (!isNonEmptyString(manifest.version) || !isNonEmptyString(manifest.generated_at)) return false;
  if (!isPlainObject(manifest.counts)) return false;
  const countKeys = ['stores', 'visible_stores', 'observations', 'boxes', 'cities'];
  if (!countKeys.every((key) => isCount(manifest.counts[key]))) return false;
  if (!isPlainObject(manifest.cities)) return false;
  const cityKeys = Object.keys(manifest.cities);
  if (cityKeys.length === 0) return false;
  const citiesValid = cityKeys.every((key) => {
    const info = manifest.cities[key];
    return (
      isPlainObject(info) &&
      isNonEmptyString(info.name) &&
      isSafeFile(info.file) &&
      isSha256(info.sha256) &&
      isCount(info.size) &&
      isCount(info.store_count) &&
      isNonEmptyString(info.updated_at) &&
      info.version === manifest.version
    );
  });
  if (!citiesValid) return false;
  const catalog = manifest.catalog;
  return (
    isPlainObject(catalog) &&
    isSafeFile(catalog.file) &&
    isSha256(catalog.sha256) &&
    isCount(catalog.box_count)
  );
}

function isValidCatalog(catalog, manifest) {
  if (!isPlainObject(catalog)) return false;
  if (!isNonEmptyString(catalog.version) || !Array.isArray(catalog.boxes)) return false;
  if (manifest && manifest.version && catalog.version !== manifest.version) return false;
  const info = manifest && manifest.catalog;
  if (info && isCount(info.box_count) && catalog.boxes.length !== info.box_count) return false;
  return catalog.boxes.every((box) => isPlainObject(box) && isNonEmptyString(box.id));
}

function isValidStoreSummary(store) {
  return (
    isPlainObject(store) &&
    isNonEmptyString(store.id) &&
    isNonEmptyString(store.name) &&
    isFiniteNumber(store.latitude) &&
    isFiniteNumber(store.longitude)
  );
}

function isValidObservation(obs) {
  return isPlainObject(obs) && isNonEmptyString(obs.id) && isNonEmptyString(obs.store_id);
}

function isValidCityPackage(pkg, cityKey, cityInfo) {
  if (!isPlainObject(pkg)) return false;
  if (pkg.city !== cityKey) return false;
  if (!isNonEmptyString(pkg.version)) return false;
  if (cityInfo && pkg.version !== cityInfo.version) return false;
  if (!Array.isArray(pkg.stores) || !Array.isArray(pkg.observations)) return false;
  if (isCount(pkg.store_count) && pkg.stores.length !== pkg.store_count) return false;
  if (isCount(pkg.observation_count) && pkg.observations.length !== pkg.observation_count) return false;
  if (cityInfo && isCount(cityInfo.store_count) && pkg.stores.length !== cityInfo.store_count) {
    return false;
  }
  return pkg.stores.every(isValidStoreSummary) && pkg.observations.every(isValidObservation);
}

function isValidStoreDetail(detail, id) {
  return (
    isPlainObject(detail) &&
    detail.id === id &&
    isNonEmptyString(detail.name) &&
    isFiniteNumber(detail.latitude) &&
    isFiniteNumber(detail.longitude) &&
    Array.isArray(detail.observations) &&
    Array.isArray(detail.boxes) &&
    Array.isArray(detail.sources)
  );
}

function errorText(err) {
  return String((err && err.message) || err);
}

// 已配置云环境且基础库提供 wx.cloud.callFunction 时，优先通过云函数读取公开数据。
// 空 dataBaseUrl 仍保持只读内置数据契约，不发起云端或 HTTP 请求。
function cloudAvailable() {
  return Boolean(
    config.cloudEnv &&
      config.dataCloudFunction &&
      typeof wx !== 'undefined' &&
      wx.cloud &&
      typeof wx.cloud.callFunction === 'function'
  );
}

let cloudInited = false;
// 云数据通道由 manifest 加载开启（正常启动时 app.onLaunch 会先预加载城市数据），
// 避免在未进入远程数据流程时（例如仅预填门店详情的独立页面）额外触发云函数。
let cloudReady = false;

function cloudUsable() {
  return cloudAvailable() && cloudReady;
}

function ensureCloudInit() {
  if (cloudInited) return;
  cloudInited = true;
  if (wx.cloud && typeof wx.cloud.init === 'function') {
    try {
      wx.cloud.init({ env: config.cloudEnv, traceUser: false });
    } catch (e) {
      // 初始化异常时交由 callFunction 结果决定是否降级
    }
  }
}

function cloudRequest(path, timeout = 8000) {
  return new Promise((resolve, reject) => {
    if (!cloudAvailable()) {
      reject(new Error('云函数不可用'));
      return;
    }
    ensureCloudInit();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('云函数超时'));
    }, timeout);
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    let pending;
    try {
      pending = wx.cloud.callFunction({
        name: config.dataCloudFunction,
        data: { path },
      });
    } catch (err) {
      done(reject, new Error((err && err.errMsg) || '云函数调用失败'));
      return;
    }
    Promise.resolve(pending).then(
      (res) => {
        const result = res && res.result;
        if (!isPlainObject(result)) {
          done(reject, new Error('云函数响应格式无效'));
          return;
        }
        if (!result.ok) {
          done(reject, new Error('云函数返回 ' + (result.code || 'FAILED')));
          return;
        }
        if (!isPlainObject(result.data)) {
          done(reject, new Error('云函数响应内容无效'));
          return;
        }
        done(resolve, result.data);
      },
      (err) => {
        done(reject, new Error((err && (err.errMsg || err.message)) || '云函数调用失败'));
      }
    );
  });
}

// 统一取数：云端优先，失败（含结构校验失败）回退原 HTTPS；全部失败再由调用方走缓存/内置。
async function fetchValidated(path, validate, invalidMessage) {
  if (!cloudUsable()) {
    if (!baseUrl()) throw new Error('数据地址未配置');
    const data = await request(baseUrl() + '/' + path);
    if (!validate(data)) throw new Error(invalidMessage);
    return { data, transport: 'http' };
  }
  const failures = [];
  try {
    const data = await cloudRequest(path);
    if (!validate(data)) throw new Error(invalidMessage);
    return { data, transport: 'cloud' };
  } catch (err) {
    failures.push('云端 ' + errorText(err));
  }
  if (baseUrl()) {
    try {
      const data = await request(baseUrl() + '/' + path);
      if (!validate(data)) throw new Error(invalidMessage);
      return { data, transport: 'http' };
    } catch (err) {
      failures.push('HTTP ' + errorText(err));
    }
  }
  throw new Error(failures.join('；'));
}

function request(url, timeout = 8000) {
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: 'GET',
      timeout,
      success(res) {
        if (!res || res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error('HTTP ' + (res && res.statusCode)));
          return;
        }
        let data = res.data;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (e) {
            reject(new Error('响应不是有效 JSON'));
            return;
          }
        }
        if (!isPlainObject(data)) {
          reject(new Error('响应内容为空或格式无效'));
          return;
        }
        resolve(data);
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || 'request failed'));
      },
    });
  });
}

function baseUrl() {
  return String(config.dataBaseUrl || '').replace(/\/+$/, '');
}

// dataBaseUrl 为空时保持内置数据契约（不发起云端或 HTTP 请求）。
function bundledMode() {
  return !baseUrl();
}

function sourceKey() {
  return baseUrl() || 'bundled';
}

// 记录远程数据的实际通道（cloud / http），用于验收时区分云端成功与 HTTP 证据；
// 保持 source='remote' 兼容现有页面与就绪检查。
function remoteMeta(transport) {
  return { source: 'remote', transport: transport === 'cloud' ? 'cloud' : 'http' };
}

async function getManifest() {
  return withMemory('manifest:' + sourceKey(), async () => {
    if (bundledMode()) {
      return { manifest: bundled.manifest, source: 'bundled', stale: false };
    }
    // manifest 是远程数据入口：确认可用云函数后，后续目录/城市/详情都优先走云端。
    if (cloudAvailable()) cloudReady = true;
    try {
      const fetched = await fetchValidated('manifest.json', isValidManifest, '无效的 manifest 响应');
      cacheSet('manifest', { data: fetched.data, fetchedAt: Date.now() });
      return { manifest: fetched.data, stale: false, ...remoteMeta(fetched.transport) };
    } catch (err) {
      const error = errorText(err);
      const cached = cacheGet('manifest');
      if (cached && isValidManifest(cached.data)) {
        return { manifest: cached.data, source: 'cache', stale: true, error };
      }
      if (cached) cacheRemove('manifest');
      return {
        manifest: bundled.manifest,
        source: 'bundled',
        stale: true,
        error,
      };
    }
  });
}

async function getCatalog(manifest) {
  // 内置模式或 manifest 已回退内置数据时，直接使用内置目录，避免与远程版本混用。
  if (bundledMode() || manifest === bundled.manifest) {
    return { catalog: bundled.catalog, source: 'bundled', stale: false };
  }
  const info = manifest && manifest.catalog;
  if (!isPlainObject(manifest) || !isPlainObject(info) || !isSafeFile(info.file)) {
    return {
      catalog: bundled.catalog,
      source: 'bundled',
      stale: true,
      error: 'manifest 缺少盒号目录信息',
    };
  }
  const versionKey = info.sha256 || manifest.version || 'bundled';
  return withMemory('catalog:' + versionKey, async () => {
    const cached = cacheGet('catalog');
    const cacheValid =
      cached &&
      cached.version === versionKey &&
      isValidCatalog(cached.data, manifest)
        ? cached.data
        : null;
    if (cacheValid) {
      return { catalog: cacheValid, source: 'cache', stale: false };
    }
    if (cached) cacheRemove('catalog');
    try {
      const fetched = await fetchValidated(
        info.file,
        (data) => isValidCatalog(data, manifest),
        '无效的盒号目录响应'
      );
      cacheSet('catalog', { version: versionKey, data: fetched.data, fetchedAt: Date.now() });
      return { catalog: fetched.data, stale: false, ...remoteMeta(fetched.transport) };
    } catch (err) {
      return {
        catalog: bundled.catalog,
        source: 'bundled',
        stale: true,
        error: errorText(err),
      };
    }
  });
}

function bundledCityResult(cityKey, error) {
  const cityPkg = bundled.cities[cityKey];
  if (!cityPkg) {
    if (error) throw new Error(String(error));
    throw new Error('内置城市数据不存在: ' + cityKey);
  }
  const result = {
    city: cityKey,
    cityPkg,
    catalog: bundled.catalog,
    manifest: bundled.manifest,
    source: 'bundled',
    stale: Boolean(error),
  };
  if (error) result.error = String(error);
  return result;
}

async function loadCityData(city) {
  const cityKey = city || config.defaultCity || 'shanghai';
  const manifestResult = await getManifest();
  const manifest = manifestResult.manifest;
  const cityInfo = manifest.cities && manifest.cities[cityKey];
  if (!cityInfo) throw new Error('城市数据不存在: ' + cityKey);
  const cityVersion = cityInfo.version || manifest.version || 'bundled';
  return withMemory(
    'city:' + cityKey + ':' + sourceKey() + ':' + cityVersion,
    async () => {
      const catalogResult = await getCatalog(manifest);
      if (bundledMode() || manifest === bundled.manifest) {
        return bundledCityResult(cityKey, manifestResult.error);
      }
      // 目录与 manifest 版本不一致时整套回退内置，禁止把不同版本拼在一起。
      if (!catalogResult.catalog || catalogResult.catalog.version !== manifest.version) {
        return bundledCityResult(
          cityKey,
          catalogResult.error || '盒号目录版本与 manifest 不一致'
        );
      }

      const cacheKey = 'city:' + cityKey;
      const cached = cacheGet(cacheKey);
      const cachedValid =
        cached &&
        cached.version === cityInfo.version &&
        isValidCityPackage(cached.data, cityKey, cityInfo)
          ? cached.data
          : null;
      if (cachedValid) {
        return {
          city: cityKey,
          cityPkg: cachedValid,
          catalog: catalogResult.catalog,
          manifest,
          source: 'cache',
          stale: Boolean(manifestResult.stale || catalogResult.stale),
        };
      }
      if (cached) cacheRemove(cacheKey);
      try {
        const fetched = await fetchValidated(
          cityInfo.file,
          (data) => isValidCityPackage(data, cityKey, cityInfo),
          '无效的城市数据响应: ' + cityKey
        );
        cacheSet(cacheKey, {
          version: cityInfo.version,
          data: fetched.data,
          fetchedAt: Date.now(),
        });
        return {
          city: cityKey,
          cityPkg: fetched.data,
          catalog: catalogResult.catalog,
          manifest,
          stale: Boolean(catalogResult.stale),
          ...remoteMeta(fetched.transport),
        };
      } catch (err) {
        return bundledCityResult(cityKey, errorText(err));
      }
    }
  );
}

async function getStoreDetail(id) {
  if (!id) return null;
  return withMemory('store:' + id + ':' + sourceKey(), async () => {
    if (bundledMode()) {
      const detail = bundled.stores && bundled.stores[id];
      return isValidStoreDetail(detail, id) ? { detail, source: 'bundled', stale: false } : null;
    }
    const cacheKey = 'store:' + id;
    const cached = cacheGet(cacheKey);
    const cachedDetail =
      cached && isValidStoreDetail(cached.data, id) ? cached.data : null;
    if (cached && !cachedDetail) cacheRemove(cacheKey);
    try {
      const fetched = await fetchValidated(
        'stores/' + encodeURIComponent(id) + '.json',
        (data) => isValidStoreDetail(data, id),
        '无效的门店详情响应: ' + id
      );
      cacheSet(cacheKey, { data: fetched.data, fetchedAt: Date.now() });
      return { detail: fetched.data, stale: false, ...remoteMeta(fetched.transport) };
    } catch (err) {
      const error = errorText(err);
      if (cachedDetail) {
        return { detail: cachedDetail, source: 'cache', stale: true, error };
      }
      const fallback = bundled.stores && bundled.stores[id];
      if (isValidStoreDetail(fallback, id)) {
        return { detail: fallback, source: 'bundled', stale: true, error };
      }
      return null;
    }
  });
}

function getBundledCatalog() {
  return bundled.catalog;
}

function clearCache() {
  generation++;
  const keys = ['manifest', 'catalog', 'currentCity'];
  for (const key of keys) {
    try {
      wx.removeStorageSync(PREFIX + key);
    } catch (e) {
      // ignore
    }
  }
  try {
    const info = wx.getStorageInfoSync();
    for (const key of (info && info.keys) || []) {
      if (String(key).indexOf(PREFIX) === 0) wx.removeStorageSync(key);
    }
  } catch (e) {
    // ignore
  }
  for (const key of Object.keys(memory)) delete memory[key];
  for (const key of Object.keys(inflight)) delete inflight[key];
}

module.exports = {
  getManifest,
  getCatalog,
  loadCityData,
  getStoreDetail,
  getBundledCatalog,
  clearCache,
  cacheGet,
  cacheSet,
};
