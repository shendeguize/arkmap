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

  function cacheGet(path) {
    const entry = cache.get(path);
    if (!entry) return null;
    if (now() >= entry.expiresAt) {
      cache.delete(path);
      return null;
    }
    return entry.data;
  }

  function cacheSet(path, data) {
    if (cache.has(path)) cache.delete(path);
    while (cache.size >= cacheMaxEntries) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(path, { data, expiresAt: now() + cacheTtlMs });
  }

  async function fetchPath(path) {
    const url = new URL(BASE_PATH + path, BASE_ORIGIN);
    // 纵深防御：最终请求地址必须仍在固定源与固定前缀下。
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

  async function main(event) {
    const path = normalizePath(isPlainObject(event) ? event.path : undefined);
    if (!path) return { ok: false, code: 'INVALID_PATH' };
    const cached = cacheGet(path);
    if (cached) return { ok: true, data: clone(cached) };
    try {
      const data = await fetchPath(path);
      cacheSet(path, data);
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
