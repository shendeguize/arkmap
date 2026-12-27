/**
 * getMapData：只读转发 ArkMap 已发布公开数据。
 * 仅接受精确白名单路径，固定 HTTPS 源，拒绝重定向，不读取/记录任何用户数据。
 */
const https = require('https');

const BASE_ORIGIN = 'https://shendeguize.github.io';
const BASE_PATH = '/arkmap/map-data/';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_CACHE_TTL_MS = 60 * 1000;
const DEFAULT_CACHE_MAX_ENTRIES = 64;

const STORE_PATH_RE = /^stores\/store-sh-(\d{3})\.json$/;
const FIXED_PATHS = new Set([
  'manifest.json',
  'catalog/boxes.json',
  'cities/shanghai.json',
]);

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

function normalizePath(input) {
  if (!isNonEmptyString(input)) return null;
  if (input.length > 64) return null;
  if (FIXED_PATHS.has(input)) return input;
  if (STORE_PATH_RE.test(input)) return input;
  return null;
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

function isValidCatalog(catalog) {
  if (!isPlainObject(catalog)) return false;
  if (!isNonEmptyString(catalog.version) || !Array.isArray(catalog.boxes)) return false;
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

function isValidCityPackage(pkg) {
  if (!isPlainObject(pkg)) return false;
  if (pkg.city !== 'shanghai') return false;
  if (!isNonEmptyString(pkg.version)) return false;
  if (!Array.isArray(pkg.stores) || !Array.isArray(pkg.observations)) return false;
  if (isCount(pkg.store_count) && pkg.stores.length !== pkg.store_count) return false;
  if (isCount(pkg.observation_count) && pkg.observations.length !== pkg.observation_count) return false;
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

function validateData(path, data) {
  if (path === 'manifest.json') return isValidManifest(data);
  if (path === 'catalog/boxes.json') return isValidCatalog(data);
  if (path === 'cities/shanghai.json') return isValidCityPackage(data);
  const match = STORE_PATH_RE.exec(path);
  if (!match) return false;
  return isValidStoreDetail(data, 'store-sh-' + match[1]);
}

class FetchError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function httpsGetJson(url, { timeoutMs, maxBytes }, httpsModule = https) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const req = httpsModule.request(
      {
        protocol: 'https:',
        hostname: url.hostname,
        port: 443,
        path: url.pathname,
        method: 'GET',
        headers: {
          accept: 'application/json',
          'user-agent': 'arkmap-getMapData',
        },
      },
      (res) => {
        const status = res.statusCode;
        if (status >= 300 && status < 400) {
          res.resume();
          req.destroy();
          finish(reject, new FetchError('UPSTREAM_REDIRECT'));
          return;
        }
        if (status !== 200) {
          res.resume();
          req.destroy();
          finish(reject, new FetchError('UPSTREAM_HTTP'));
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (isFinite(declared) && declared > maxBytes) {
          res.resume();
          req.destroy();
          finish(reject, new FetchError('RESPONSE_TOO_LARGE'));
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            req.destroy();
            finish(reject, new FetchError('RESPONSE_TOO_LARGE'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish(resolve, Buffer.concat(chunks).toString('utf8'));
        });
        res.on('error', () => {
          finish(reject, new FetchError('UPSTREAM_ERROR'));
        });
      }
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(reject, new FetchError('UPSTREAM_TIMEOUT'));
    }, timeoutMs);
    req.on('timeout', () => {
      req.destroy();
      finish(reject, new FetchError('UPSTREAM_TIMEOUT'));
    });
    req.on('error', () => {
      finish(reject, new FetchError('UPSTREAM_ERROR'));
    });
    req.end();
  });
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createHandler(deps = {}) {
  const {
    request = httpsGetJson,
    now = () => Date.now(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_BYTES,
    cacheTtlMs = DEFAULT_CACHE_TTL_MS,
    cacheMaxEntries = DEFAULT_CACHE_MAX_ENTRIES,
  } = deps;

  const cache = new Map();
  const pathGen = new Map();
  const inflight = new Map();
  // manifest 是版本基准：version 为最近确认的实际版本，epoch 在换版时推进。
  const state = { manifestVersion: null, epoch: 0 };

  function genOf(path) {
    return pathGen.get(path) || 0;
  }

  function bumpGen(path) {
    pathGen.set(path, genOf(path) + 1);
  }

  // 换版时失效所有非 manifest 缓存，并推进 epoch 阻止并发旧请求回填。
  function invalidateResources() {
    for (const key of Array.from(cache.keys())) {
      if (key !== 'manifest.json') cache.delete(key);
    }
    state.epoch += 1;
  }

  function manifestFresh() {
    const entry = cache.get('manifest.json');
    return Boolean(
      entry &&
        state.manifestVersion &&
        entry.version === state.manifestVersion &&
        now() < entry.expiresAt
    );
  }

  function cacheGet(path, expectedVersion) {
    const entry = cache.get(path);
    if (!entry) return null;
    if (now() >= entry.expiresAt) {
      cache.delete(path);
      return null;
    }
    if (path === 'manifest.json') {
      if (state.manifestVersion && entry.version !== state.manifestVersion) {
        cache.delete(path);
        return null;
      }
      if (expectedVersion && entry.version !== expectedVersion) {
        // 期望版本不符只跳过缓存，不删除仍可能对旧客户端有效的条目。
        return null;
      }
      return entry.data;
    }
    if (state.manifestVersion && entry.version !== state.manifestVersion) {
      cache.delete(path);
      return null;
    }
    if (expectedVersion) {
      if (entry.version !== expectedVersion) return null;
      return entry.data;
    }
    // manifest 版本未知时，不把显式版本请求写入的条目返回给无版本旧客户端。
    if (entry.version !== null) return null;
    return entry.data;
  }

  function cacheSet(path, data, version) {
    if (cache.has(path)) cache.delete(path);
    while (cache.size >= cacheMaxEntries) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(path, { data, version: version || null, expiresAt: now() + cacheTtlMs });
    bumpGen(path);
  }

  function applyManifest(data, token) {
    // 已有更新的 manifest 先完成时，旧请求不得回填缓存或回退版本。
    if (token.gen !== genOf('manifest.json')) return false;
    const version = data.version;
    if (
      state.manifestVersion !== null &&
      token.epoch !== state.epoch &&
      version !== state.manifestVersion
    ) {
      return false;
    }
    if (state.manifestVersion !== version) {
      invalidateResources();
      state.manifestVersion = version;
    }
    cacheSet('manifest.json', data, version);
    return true;
  }

  // 依据实际资源版本契约（manifest/catalog/city 内嵌 version；门店详情无内嵌 version，绑定 manifest 版本）
  // 协调版本与缓存，版本不符时抛出 VERSION_MISMATCH，不把不符结果写入缓存。
  function reconcileVersion(actual, explicitVersion, startEpoch) {
    const current = state.manifestVersion;
    if (actual) {
      if (explicitVersion) {
        if (actual !== explicitVersion) throw new FetchError('VERSION_MISMATCH');
        // 显式版本只用于校验，绝不回退或建立全局 manifest 版本，避免任意版本污染缓存。
        if (current && actual !== current) throw new FetchError('VERSION_MISMATCH');
        return;
      }
      // 资源内嵌版本必须与当前 manifest 实际版本一致，否则视为混版本拒绝。
      if (current && actual !== current) throw new FetchError('VERSION_MISMATCH');
      if (current === null) {
        invalidateResources();
        state.manifestVersion = actual;
      }
      return;
    }
    // 无内嵌版本的资源只能绑定 manifest 实际版本。
    if (explicitVersion) {
      if (current !== explicitVersion) throw new FetchError('VERSION_MISMATCH');
      if (startEpoch !== state.epoch) throw new FetchError('VERSION_MISMATCH');
    }
  }

  async function fetchPath(path) {
    const url = new URL(BASE_PATH + path, BASE_ORIGIN);
    // 纵深防御：最终请求地址必须仍在固定源与固定前缀下；版本只做校验，绝不参与 URL 构造。
    if (url.origin !== BASE_ORIGIN || !url.pathname.startsWith(BASE_PATH)) {
      throw new FetchError('INVALID_PATH');
    }
    let text;
    try {
      text = await request(url, { timeoutMs, maxBytes });
    } catch (err) {
      if (err instanceof FetchError) throw err;
      const code = err && err.code === 'UPSTREAM_TIMEOUT' ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR';
      throw new FetchError(code);
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new FetchError('INVALID_JSON');
    }
    if (!validateData(path, data)) throw new FetchError('INVALID_DATA');
    return data;
  }

  async function loadManifest(expectedVersion) {
    const cached = cacheGet('manifest.json', expectedVersion);
    if (cached) return cached;
    const key = 'manifest.json';
    let pending = inflight.get(key);
    if (!pending) {
      const token = { gen: genOf('manifest.json'), epoch: state.epoch };
      pending = (async () => {
        const data = await fetchPath('manifest.json');
        if (!applyManifest(data, token)) {
          const current = cache.get('manifest.json');
          if (current && now() < current.expiresAt) return current.data;
          throw new FetchError('VERSION_MISMATCH');
        }
        return data;
      })();
      inflight.set(key, pending);
      const clear = () => {
        if (inflight.get(key) === pending) inflight.delete(key);
      };
      pending.then(clear, clear);
    }
    const data = await pending;
    if (expectedVersion && data.version !== expectedVersion) {
      throw new FetchError('VERSION_MISMATCH');
    }
    return data;
  }

  async function getResource(path, explicitVersion) {
    const isStore = path.indexOf('stores/') === 0;
    let pendingManifest = null;
    if (
      isStore &&
      explicitVersion &&
      (state.manifestVersion !== explicitVersion || !manifestFresh())
    ) {
      if (state.manifestVersion && explicitVersion !== state.manifestVersion) {
        // 已知版本不符时先确认 manifest（不符会直接拒绝），不额外拉取门店详情。
        await loadManifest(explicitVersion);
      } else {
        // 冷启动或同版本刷新：门店详情与 manifest 并行获取，确认版本后再校验/回填。
        pendingManifest = loadManifest(explicitVersion);
        pendingManifest.catch(() => {});
      }
    }
    if (
      isStore &&
      explicitVersion &&
      state.manifestVersion &&
      explicitVersion !== state.manifestVersion
    ) {
      throw new FetchError('VERSION_MISMATCH');
    }
    if (isStore && !explicitVersion && state.manifestVersion && !manifestFresh()) {
      // 无版本门店详情依赖 manifest 版本；manifest 过期时先刷新，避免旧版本持续报错或错标。
      await loadManifest();
    }
    const expectedVersion = explicitVersion || state.manifestVersion || null;
    const cached = cacheGet(path, expectedVersion);
    if (cached) {
      if (pendingManifest) {
        await pendingManifest;
        const refreshed = cacheGet(path, explicitVersion || state.manifestVersion || null);
        if (refreshed) return refreshed;
      } else {
        return cached;
      }
    }
    const key = explicitVersion
      ? path + '\u0000' + explicitVersion
      : path + '\u0000' + (expectedVersion || '') + '\u0000' + state.epoch;
    let pending = inflight.get(key);
    if (!pending) {
      const token = { gen: genOf(path), epoch: state.epoch };
      pending = (async () => {
        let data;
        if (pendingManifest) {
          let manifestEpoch = null;
          const manifestReady = pendingManifest.then(() => {
            manifestEpoch = state.epoch;
          });
          const [storeData] = await Promise.all([fetchPath(path), manifestReady]);
          data = storeData;
          if (manifestEpoch !== null) token.epoch = manifestEpoch;
        } else {
          data = await fetchPath(path);
        }
        const actual = isNonEmptyString(data.version) ? data.version : null;
        if (actual && !explicitVersion && state.manifestVersion && actual !== state.manifestVersion) {
          // manifest 过期期间上游换版：刷新 manifest 确认；确认新版本后接受该资源。
          await loadManifest();
          if (state.manifestVersion !== actual) throw new FetchError('VERSION_MISMATCH');
        }
        reconcileVersion(actual, explicitVersion, token.epoch);
        if (isStore && !actual && token.epoch !== state.epoch) {
          // 并发换版后返回的无版本门店详情无法确认归属版本，禁止回填。
          throw new FetchError('VERSION_MISMATCH');
        }
        if (isStore && !actual && explicitVersion && state.manifestVersion !== explicitVersion) {
          throw new FetchError('VERSION_MISMATCH');
        }
        const entryVersion = actual || state.manifestVersion || explicitVersion || null;
        if (token.gen === genOf(path)) {
          cacheSet(path, data, entryVersion);
        }
        return data;
      })();
      inflight.set(key, pending);
      const clear = () => {
        if (inflight.get(key) === pending) inflight.delete(key);
      };
      pending.then(clear, clear);
    }
    return pending;
  }

  async function main(event) {
    const ev = isPlainObject(event) ? event : {};
    const path = normalizePath(ev.path);
    if (!path) return { ok: false, code: 'INVALID_PATH' };
    let explicitVersion = null;
    if (ev.version !== undefined && ev.version !== null) {
      if (!isNonEmptyString(ev.version) || ev.version.length > 128) {
        return { ok: false, code: 'INVALID_VERSION' };
      }
      explicitVersion = ev.version;
    }
    try {
      const data =
        path === 'manifest.json'
          ? await loadManifest(explicitVersion)
          : await getResource(path, explicitVersion);
      return { ok: true, data: clone(data) };
    } catch (err) {
      const code = err instanceof FetchError ? err.code : 'UPSTREAM_ERROR';
      return { ok: false, code };
    }
  }

  return { main, _cache: cache };
}

module.exports = {
  createHandler,
  httpsGetJson,
  normalizePath,
  validateData,
  FetchError,
  BASE_ORIGIN,
  BASE_PATH,
};
