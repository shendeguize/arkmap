const config = require('../config.js');
const bundled = require('../data/bundled.js');

const PREFIX = 'arkmap:';
const memory = {};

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

function request(url, timeout = 8000) {
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: 'GET',
      timeout,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data);
        else reject(new Error('HTTP ' + res.statusCode));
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

async function getManifest() {
  if (!baseUrl()) {
    return { manifest: bundled.manifest, source: 'bundled', stale: false };
  }
  try {
    const remote = await request(baseUrl() + '/manifest.json');
    cacheSet('manifest', { data: remote, fetchedAt: Date.now() });
    return { manifest: remote, source: 'remote', stale: false };
  } catch (err) {
    const cached = cacheGet('manifest');
    if (cached && cached.data) {
      return { manifest: cached.data, source: 'cache', stale: true, error: String(err.message || err) };
    }
    return {
      manifest: bundled.manifest,
      source: 'bundled',
      stale: true,
      error: String(err.message || err),
    };
  }
}

async function getCatalog(manifest) {
  if (!baseUrl()) {
    return { catalog: bundled.catalog, source: 'bundled', stale: false };
  }
  const info = manifest && manifest.catalog;
  const cached = cacheGet('catalog');
  if (cached && info && cached.version === info.sha256) {
    return { catalog: cached.data, source: 'cache', stale: false };
  }
  try {
    const data = await request(baseUrl() + '/' + info.file);
    cacheSet('catalog', { version: info.sha256, data, fetchedAt: Date.now() });
    return { catalog: data, source: 'remote', stale: false };
  } catch (err) {
    if (cached && cached.data) {
      return { catalog: cached.data, source: 'cache', stale: true, error: String(err.message || err) };
    }
    return {
      catalog: bundled.catalog,
      source: 'bundled',
      stale: true,
      error: String(err.message || err),
    };
  }
}

async function loadCityData(city) {
  const cityKey = city || config.defaultCity || 'shanghai';
  const manifestResult = await getManifest();
  const manifest = manifestResult.manifest;
  const cityInfo = manifest.cities && manifest.cities[cityKey];
  if (!cityInfo) throw new Error('城市数据不存在: ' + cityKey);
  const catalogResult = await getCatalog(manifest);

  if (!baseUrl()) {
    const cityPkg = bundled.cities[cityKey];
    if (!cityPkg) throw new Error('内置城市数据不存在: ' + cityKey);
    return {
      city: cityKey,
      cityPkg,
      catalog: catalogResult.catalog,
      manifest,
      source: 'bundled',
      stale: false,
    };
  }

  const cacheKey = 'city:' + cityKey;
  const cached = cacheGet(cacheKey);
  if (cached && cached.version === cityInfo.version && cached.data) {
    return {
      city: cityKey,
      cityPkg: cached.data,
      catalog: catalogResult.catalog,
      manifest,
      source: 'cache',
      stale: manifestResult.stale || catalogResult.stale,
    };
  }
  try {
    const cityPkg = await request(baseUrl() + '/' + cityInfo.file);
    cacheSet(cacheKey, { version: cityInfo.version, data: cityPkg, fetchedAt: Date.now() });
    return {
      city: cityKey,
      cityPkg,
      catalog: catalogResult.catalog,
      manifest,
      source: 'remote',
      stale: catalogResult.stale,
    };
  } catch (err) {
    if (cached && cached.data) {
      return {
        city: cityKey,
        cityPkg: cached.data,
        catalog: catalogResult.catalog,
        manifest,
        source: 'cache',
        stale: true,
        error: String(err.message || err),
      };
    }
    const fallback = bundled.cities[cityKey];
    if (!fallback) throw err;
    return {
      city: cityKey,
      cityPkg: fallback,
      catalog: bundled.catalog,
      manifest: bundled.manifest,
      source: 'bundled',
      stale: true,
      error: String(err.message || err),
    };
  }
}

async function getStoreDetail(id) {
  if (!id) return null;
  if (!baseUrl()) {
    const detail = bundled.stores && bundled.stores[id];
    return detail ? { detail, source: 'bundled', stale: false } : null;
  }
  const cacheKey = 'store:' + id;
  const cached = cacheGet(cacheKey);
  try {
    const detail = await request(baseUrl() + '/stores/' + encodeURIComponent(id) + '.json');
    cacheSet(cacheKey, { data: detail, fetchedAt: Date.now() });
    return { detail, source: 'remote', stale: false };
  } catch (err) {
    if (cached && cached.data) {
      return { detail: cached.data, source: 'cache', stale: true };
    }
    const detail = bundled.stores && bundled.stores[id];
    return detail ? { detail, source: 'bundled', stale: true } : null;
  }
}

function getBundledCatalog() {
  return bundled.catalog;
}

function clearCache() {
  const keys = ['manifest', 'catalog', 'currentCity'];
  for (const key of keys) {
    try {
      wx.removeStorageSync(PREFIX + key);
    } catch (e) {
      // ignore
    }
  }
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
