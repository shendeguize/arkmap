const config = require('../config.js');
const bundled = require('../data/bundled.js');

// 本地预览（微信开发者工具/develop）完全走随包全国快照，不初始化云函数、
// 不发起 wx.request，也不读取历史远程缓存；非预览保持原上海兼容链路与 bundled 兜底。
// 预览模块缺失（例如仅拷贝 data.js 的独立夹具）时安全降级为非预览。
function isLocalPreview() {
  try {
    return require('./preview-mode.js').isLocalPreview() === true;
  } catch (e) {
    return false;
  }
}

function nationalModule() {
  try {
    return require('./national.js');
  } catch (e) {
    return null;
  }
}

function previewManifest() {
  return {
    manifest: nationalModule().manifest(),
    source: 'bundled',
    stale: false,
  };
}

function previewCatalog() {
  return { catalog: nationalModule().catalog(), source: 'bundled', stale: false };
}

function previewCity(cityKey) {
  const national = nationalModule();
  const cityId = cityKey || national.defaultCity();
  return national.city(cityId);
}

function previewDetail(id) {
  const national = nationalModule();
  return national ? national.detail(id) : null;
}

const PREFIX = 'arkmap:';
const memory = {};
const inflight = {};
const MEMORY_TTL = 5 * 60 * 1000;
let generation = 0;
let manifestEpoch = 0;
let adoptedVersion = null;

function currentToken() {
  return generation + ':' + manifestEpoch;
}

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

function withMemory(key, loader, options = {}) {
  if (!options.force) {
    const cached = memGet(key);
    if (cached) return Promise.resolve(cached);
    if (inflight[key]) return inflight[key];
  }
  let token = currentToken();
  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      if (token === currentToken()) {
        if (options.onFresh) {
          options.onFresh(value);
          token = currentToken();
        }
        if (token === currentToken() && isCacheable(value)) memSet(key, value);
      }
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

// manifest 切版后清空数据内存缓存与在途请求，旧请求凭 token 校验不得回填。
function adoptManifestVersion(version) {
  if (!version || adoptedVersion === version) return;
  adoptedVersion = version;
  manifestEpoch++;
  for (const key of Object.keys(memory)) delete memory[key];
  for (const key of Object.keys(inflight)) {
    if (key.indexOf('manifest:') !== 0) delete inflight[key];
  }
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
  if (isLocalPreview()) return false;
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

function isVersionMismatch(err) {
  return Boolean(err && err.code === 'VERSION_MISMATCH');
}

const RETRY_CODE = 'RETRY_NEW_VERSION';

function retrySignal(manifestResult) {
  const err = new Error('版本不一致，需刷新 manifest 后重试');
  err.code = RETRY_CODE;
  err.manifestResult = manifestResult;
  return err;
}

async function refreshManifestForVersion(currentVersion) {
  const refreshed = await getManifest({ force: true });
  const version = refreshed && refreshed.manifest && refreshed.manifest.version;
  if (
    refreshed &&
    refreshed.source === 'remote' &&
    !refreshed.stale &&
    version &&
    version !== currentVersion
  ) {
    return refreshed;
  }
  return null;
}

function cloudRequest(path, timeout = 8000, version) {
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
      const event = { path };
      if (version && path !== 'manifest.json') event.version = version;
      pending = wx.cloud.callFunction({
        name: config.dataCloudFunction,
        data: event,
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
          const code = result.code || 'FAILED';
          const err = new Error('云函数返回 ' + code);
          err.code = code;
          done(reject, err);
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
async function fetchValidated(path, validate, invalidMessage, options = {}) {
  if (isLocalPreview()) throw new Error('本地预览禁用网络数据请求');
  const version = options.version;
  if (!cloudUsable()) {
    if (!baseUrl()) throw new Error('数据地址未配置');
    const data = await request(baseUrl() + '/' + path);
    if (!validate(data)) throw new Error(invalidMessage);
    return { data, transport: 'http' };
  }
  const failures = [];
  let lastCode = null;
  try {
    const data = await cloudRequest(path, 8000, version);
    if (!validate(data)) throw new Error(invalidMessage);
    return { data, transport: 'cloud' };
  } catch (err) {
    // 版本冲突交由上层受控刷新 manifest 后重试，不直接回退 HTTP 导致旧版本混用。
    if (isVersionMismatch(err)) throw err;
    if (err && err.code) lastCode = err.code;
    failures.push('云端 ' + errorText(err));
  }
  if (baseUrl()) {
    try {
      const data = await request(baseUrl() + '/' + path);
      if (!validate(data)) throw new Error(invalidMessage);
      return { data, transport: 'http' };
    } catch (err) {
      if (err && err.code) lastCode = err.code;
      failures.push('HTTP ' + errorText(err));
    }
  }
  const error = new Error(failures.join('；'));
  if (lastCode) error.code = lastCode;
  throw error;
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

async function getManifest(options = {}) {
  if (isLocalPreview()) return previewManifest();
  return withMemory(
    'manifest:' + sourceKey(),
    async () => {
      if (bundledMode()) {
        return { manifest: bundled.manifest, source: 'bundled', stale: false };
      }
      // manifest 是远程数据入口：确认可用云函数后，后续目录/城市/详情都优先走云端。
      if (cloudAvailable()) cloudReady = true;
      const token = generation;
      try {
        const fetched = await fetchValidated('manifest.json', isValidManifest, '无效的 manifest 响应');
        if (token === generation) {
          cacheSet('manifest', { data: fetched.data, fetchedAt: Date.now() });
        }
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
    },
    {
      force: Boolean(options.force),
      onFresh: (value) => {
        if (value && value.manifest) adoptManifestVersion(value.manifest.version);
      },
    }
  );
}

async function getCatalog(manifest, options = {}) {
  if (isLocalPreview()) return previewCatalog();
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
  try {
    return await withMemory('catalog:' + versionKey, async () => {
      const token = currentToken();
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
          '无效的盒号目录响应',
          { version: manifest.version }
        );
        if (token === currentToken()) {
          cacheSet('catalog', { version: versionKey, data: fetched.data, fetchedAt: Date.now() });
        }
        return { catalog: fetched.data, stale: false, ...remoteMeta(fetched.transport) };
      } catch (err) {
        if (isVersionMismatch(err) && options.propagateMismatch) throw err;
        if (isVersionMismatch(err) && !options.retried) {
          const refreshed = await refreshManifestForVersion(manifest.version);
          if (refreshed) return getCatalog(refreshed.manifest, { retried: true });
        }
        return {
          catalog: bundled.catalog,
          source: 'bundled',
          stale: true,
          error: errorText(err),
        };
      }
    });
  } catch (err) {
    if (isVersionMismatch(err) && !options.retried && !options.propagateMismatch) {
      const refreshed = await refreshManifestForVersion(manifest.version);
      if (refreshed) return getCatalog(refreshed.manifest, { retried: true });
    }
    if (isVersionMismatch(err) && options.propagateMismatch) throw err;
    return {
      catalog: bundled.catalog,
      source: 'bundled',
      stale: true,
      error: errorText(err),
    };
  }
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

async function loadCityData(city, options = {}) {
  const requested = city || config.defaultCity || 'shanghai';
  if (isLocalPreview()) return previewCity(requested);
  // 非上海城市只读取本地全国公开快照，不向旧上海白名单通道发起请求。
  if (requested !== 'shanghai') {
    return previewCity(requested);
  }
  const cityKey = requested;
  const manifestResult = await getManifest();
  const manifest = manifestResult.manifest;
  const cityInfo = manifest.cities && manifest.cities[cityKey];
  if (!cityInfo) throw new Error('城市数据不存在: ' + cityKey);
  const cityVersion = cityInfo.version || manifest.version || 'bundled';
  let result;
  try {
    result = await withMemory(
      'city:' + cityKey + ':' + sourceKey() + ':' + manifest.version + ':' + cityVersion,
      async () => {
        const token = currentToken();
        const catalogResult = await getCatalog(manifest, { propagateMismatch: true });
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
            '无效的城市数据响应: ' + cityKey,
            { version: manifest.version }
          );
          if (token === currentToken()) {
            cacheSet(cacheKey, {
              version: cityInfo.version,
              data: fetched.data,
              fetchedAt: Date.now(),
            });
          }
          return {
            city: cityKey,
            cityPkg: fetched.data,
            catalog: catalogResult.catalog,
            manifest,
            stale: Boolean(catalogResult.stale),
            ...remoteMeta(fetched.transport),
          };
        } catch (err) {
          if (isVersionMismatch(err)) throw err;
          return bundledCityResult(cityKey, errorText(err));
        }
      }
    );
  } catch (err) {
    if (isVersionMismatch(err) && !options.retried) {
      const refreshed = await refreshManifestForVersion(manifest.version);
      if (refreshed) return loadCityData(cityKey, { retried: true });
    }
    if (isVersionMismatch(err)) return bundledCityResult(cityKey, errorText(err));
    throw err;
  }
  return result;
}

async function getStoreDetail(id, options = {}) {
  if (!id) return null;
  if (isLocalPreview()) {
    const result = previewDetail(id);
    if (!result) return null;
    return { detail: result.detail, source: result.source, stale: result.stale };
  }
  // 任何非上海城市（含空城）或非上海可见门店详情只读取本地校验的全国公开包，
  // 不请求旧上海白名单以外的路径；未知门店仍按原逻辑降级/返回 null。
  let nationalCity = null;
  let nationalMeta = nationalModule();
  try {
    nationalCity = nationalMeta ? nationalMeta.cityOf(id) : null;
  } catch (e) {
    // 非法 ID 继续由原校验/降级逻辑处理，不新增请求路径
  }
  if (nationalCity && nationalCity !== 'shanghai') {
    const result = previewDetail(id);
    return result ? { detail: result.detail, source: result.source, stale: result.stale } : null;
  }
  // 非上海前缀的未知/不可见门店不向旧上海白名单通道发起请求。
  if (!nationalCity && nationalMeta && typeof id === 'string') {
    const match = /^store-([a-z]+)-\d{3}$/.exec(id);
    if (match) {
      let nonShanghaiPrefix = false;
      try {
        nonShanghaiPrefix = nationalMeta.listCities().some(
          (city) => city.id !== 'shanghai' && city.prefix === match[1]
        );
      } catch (e) {
        nonShanghaiPrefix = false;
      }
      if (nonShanghaiPrefix) return null;
    }
  }
  if (bundledMode()) {
    const detail = bundled.stores && bundled.stores[id];
    return isValidStoreDetail(detail, id) ? { detail, source: 'bundled', stale: false } : null;
  }
  const manifestResult = await getManifest();
  const manifest = manifestResult.manifest;
  const manifestVersion = (manifest && manifest.version) || '';
  let result;
  try {
    result = await withMemory(
      'store:' + id + ':' + sourceKey() + ':' + manifestVersion,
      async () => {
        const token = currentToken();
        const cacheKey = 'store:' + id;
        const cached = cacheGet(cacheKey);
        const cachedDetail =
          cached &&
          cached.version === manifestVersion &&
          manifestVersion &&
          isValidStoreDetail(cached.data, id)
            ? cached.data
            : null;
        if (cached && !cachedDetail) cacheRemove(cacheKey);
        try {
          const fetched = await fetchValidated(
            'stores/' + encodeURIComponent(id) + '.json',
            (data) => isValidStoreDetail(data, id),
            '无效的门店详情响应: ' + id,
            { version: manifestVersion }
          );
          if (token === currentToken()) {
            cacheSet(cacheKey, {
              version: manifestVersion,
              data: fetched.data,
              fetchedAt: Date.now(),
            });
          }
          return { detail: fetched.data, stale: false, ...remoteMeta(fetched.transport) };
        } catch (err) {
          if (isVersionMismatch(err)) throw err;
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
      }
    );
  } catch (err) {
    if (isVersionMismatch(err) && !options.retried) {
      const refreshed = await refreshManifestForVersion(manifestVersion);
      if (refreshed) return getStoreDetail(id, { retried: true });
    }
    if (isVersionMismatch(err)) {
      const fallback = bundled.stores && bundled.stores[id];
      if (isValidStoreDetail(fallback, id)) {
        return { detail: fallback, source: 'bundled', stale: true, error: errorText(err) };
      }
      return null;
    }
    throw err;
  }
  return result;
}

function getBundledCatalog() {
  if (isLocalPreview()) return nationalModule().catalog();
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
