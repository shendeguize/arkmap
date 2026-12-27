#!/usr/bin/env node
/**
 * 地图数据发布前就绪检查（只读）。
 *
 * 通过真实 HTTP 拉取可配置站点根下的 map-data/（manifest、盒号目录、城市包、
 * 可见门店详情），并用小程序 miniprogram/utils/data.js 的加载与校验逻辑验证：
 * 远程路径必须全部命中（source=remote、stale=false），回退到内置或缓存都算未就绪。
 *
 * 不内置任何默认线上域名：必须显式传入 --base-url / --data-url 或环境变量
 * ARKMAP_CHECK_BASE_URL / ARKMAP_CHECK_DATA_URL。只发 GET 请求，不写任何文件。
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dataBaseUrlFor } from './pages-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MINI_ROOT = path.join(ROOT, 'miniprogram');
const BUNDLED_PATH = path.join(MINI_ROOT, 'data', 'bundled.js');
const SHA256_RE = /^[a-f0-9]{64}$/;

function isLoopbackHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export function normalizeSiteUrl(raw, label = '站点根地址') {
  const text = String(raw || '').trim();
  if (!text) throw new Error(`${label}不能为空`);
  let url;
  try {
    url = new URL(text);
  } catch (err) {
    throw new Error(`${label}不是合法 URL`);
  }
  if (url.username || url.password) throw new Error(`${label}不能包含认证信息`);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new Error(`${label}必须为 HTTPS（仅本地回环地址允许 HTTP）`);
  }
  if (url.search || url.hash) throw new Error(`${label}不能包含查询参数或锚点`);
  return text.replace(/\/+$/, '');
}

export function resolveDataBaseUrl({ baseUrl, dataUrl } = {}) {
  if (baseUrl && dataUrl) throw new Error('--base-url 与 --data-url 只能指定一个');
  if (dataUrl) return normalizeSiteUrl(dataUrl, '数据地址');
  if (baseUrl) return dataBaseUrlFor(normalizeSiteUrl(baseUrl, '站点根地址'));
  throw new Error('必须通过 --base-url / --data-url 或 ARKMAP_CHECK_BASE_URL / ARKMAP_CHECK_DATA_URL 指定地址（不内置默认域名）');
}

/**
 * 生成适配 wx.request 的 GET 处理函数，供小程序 data.js 或测试驱动真实 HTTP。
 */
export function createHttpRequestHandler({
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  isOnline = () => true,
  calls = null,
} = {}) {
  return function request(opts) {
    const fail = (errMsg) => {
      if (opts.fail) opts.fail({ errMsg });
    };
    if (!isOnline()) {
      queueMicrotask(() => fail('request:fail offline'));
      return;
    }
    if (calls) calls.push(opts.url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeout || timeoutMs);
    Promise.resolve()
      .then(() => fetchImpl(opts.url, { method: 'GET', signal: controller.signal }))
      .then(async (res) => {
        const text = await res.text();
        clearTimeout(timer);
        let data = text;
        try {
          data = JSON.parse(text);
        } catch (err) {
          // 保留原始文本，由 data.js 判定为“响应不是有效 JSON”。
        }
        if (opts.success) opts.success({ statusCode: res.status, data });
      })
      .catch((err) => {
        clearTimeout(timer);
        fail('request:fail ' + ((err && err.message) || err));
      });
  };
}

/**
 * 重新加载小程序 config.js 与 utils/data.js；fresh=true 时清空模块内存缓存但保留 bundled.js。
 */
export function loadMiniDataModule(dataBaseUrl, { fresh = true } = {}) {
  const requireFromRoot = createRequire(import.meta.url);
  if (fresh) {
    for (const key of Object.keys(requireFromRoot.cache)) {
      if (key === BUNDLED_PATH) continue;
      if (key === MINI_ROOT || key.startsWith(MINI_ROOT + path.sep)) delete requireFromRoot.cache[key];
    }
  }
  const config = requireFromRoot(path.join(MINI_ROOT, 'config.js'));
  config.dataBaseUrl = dataBaseUrl;
  const data = requireFromRoot(path.join(MINI_ROOT, 'utils/data.js'));
  return { config, data };
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function fetchBytes(fetchImpl, url, timeoutMs) {
  const res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return buf;
}

/**
 * 只读检查一个 map-data 数据根是否就绪。
 */
export async function checkMapEndpoint({
  baseUrl,
  dataUrl,
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const dataBaseUrl = resolveDataBaseUrl({ baseUrl, dataUrl });
  const errors = [];
  const checks = [];
  const calls = [];
  const report = {
    ok: false,
    dataBaseUrl,
    version: null,
    counts: null,
    cities: [],
    catalog: null,
    details: { checked: 0, failed: 0 },
    checks,
    errors,
    requestCount: 0,
  };
  const addCheck = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(detail);
  };

  const wx = {
    request: createHttpRequestHandler({ fetchImpl, timeoutMs, calls }),
    getStorageSync() {
      return '';
    },
    setStorageSync() {},
    removeStorageSync() {},
    getStorageInfoSync() {
      return { keys: [] };
    },
  };
  const previousWx = globalThis.wx;
  globalThis.wx = wx;
  try {
    const { data } = loadMiniDataModule(dataBaseUrl, { fresh: true });

    const manifestResult = await data.getManifest();
    if (manifestResult.source !== 'remote' || manifestResult.stale) {
      addCheck(
        'manifest',
        false,
        `manifest 未就绪：source=${manifestResult.source} stale=${Boolean(manifestResult.stale)} ${manifestResult.error || ''}`.trim()
      );
      return report;
    }
    const manifest = manifestResult.manifest;
    report.version = manifest.version;
    report.counts = manifest.counts;
    addCheck('manifest', true, `manifest remote version=${manifest.version}`);

    const catalogResult = await data.getCatalog(manifest);
    const catalog = catalogResult.catalog;
    const catalogRemote = catalogResult.source === 'remote' && !catalogResult.stale;
    addCheck(
      'catalog',
      catalogRemote,
      catalogRemote
        ? `catalog remote version=${catalog.version} boxes=${catalog.boxes.length}`
        : `盒号目录未就绪：source=${catalogResult.source} stale=${Boolean(catalogResult.stale)} ${catalogResult.error || ''}`.trim()
    );
    report.catalog = {
      source: catalogResult.source,
      stale: Boolean(catalogResult.stale),
      version: catalog ? catalog.version : null,
      boxes: catalog && Array.isArray(catalog.boxes) ? catalog.boxes.length : 0,
    };
    const catalogInfo = manifest.catalog || {};
    if (typeof catalogInfo.file === 'string' && SHA256_RE.test(catalogInfo.sha256 || '')) {
      try {
        const raw = await fetchBytes(fetchImpl, `${dataBaseUrl}/${catalogInfo.file}`, timeoutMs);
        const matched = sha256(raw) === catalogInfo.sha256;
        addCheck('catalog-sha256', matched, matched ? `${catalogInfo.file} sha256 匹配` : `${catalogInfo.file} sha256 与 manifest 不一致`);
      } catch (err) {
        addCheck('catalog-sha256', false, `盒号目录读取失败：${(err && err.message) || err}`);
      }
    } else {
      addCheck('catalog-sha256', false, 'manifest.catalog 缺少合法的 file/sha256');
    }

    const cityKeys = Object.keys(manifest.cities || {}).sort();
    for (const city of cityKeys) {
      const info = manifest.cities[city] || {};
      let checksumOk = false;
      if (typeof info.file === 'string' && SHA256_RE.test(info.sha256 || '')) {
        try {
          const raw = await fetchBytes(fetchImpl, `${dataBaseUrl}/${info.file}`, timeoutMs);
          const sizeOk = !Number.isInteger(info.size) || info.size === raw.length;
          checksumOk = sha256(raw) === info.sha256 && sizeOk;
          addCheck(
            `city-checksum:${city}`,
            checksumOk,
            checksumOk ? `${info.file} sha256/size 匹配` : `${info.file} sha256 或 size 与 manifest 不一致`
          );
        } catch (err) {
          addCheck(`city-checksum:${city}`, false, `城市包读取失败：${(err && err.message) || err}`);
        }
      } else {
        addCheck(`city-checksum:${city}`, false, `manifest.cities.${city} 缺少合法的 file/sha256`);
      }

      const cityResult = await data.loadCityData(city);
      const cityRemote =
        cityResult.source === 'remote' &&
        !cityResult.stale &&
        cityResult.cityPkg &&
        cityResult.cityPkg.version === manifest.version &&
        cityResult.catalog &&
        cityResult.catalog.version === manifest.version;
      addCheck(
        `city:${city}`,
        cityRemote && checksumOk,
        cityRemote
          ? `城市 ${city} remote version=${cityResult.cityPkg.version} stores=${cityResult.cityPkg.stores.length} observations=${cityResult.cityPkg.observations.length}`
          : `城市 ${city} 未就绪：source=${cityResult.source} stale=${Boolean(cityResult.stale)} ${cityResult.error || ''}`.trim()
      );
      report.cities.push({
        city,
        source: cityResult.source,
        stale: Boolean(cityResult.stale),
        version: cityResult.cityPkg ? cityResult.cityPkg.version : null,
        stores: cityResult.cityPkg && Array.isArray(cityResult.cityPkg.stores) ? cityResult.cityPkg.stores.length : 0,
        observations:
          cityResult.cityPkg && Array.isArray(cityResult.cityPkg.observations)
            ? cityResult.cityPkg.observations.length
            : 0,
      });

      if (!cityRemote) continue;
      for (const store of cityResult.cityPkg.stores) {
        report.details.checked += 1;
        const detailResult = await data.getStoreDetail(store.id);
        const detailRemote =
          detailResult &&
          detailResult.source === 'remote' &&
          !detailResult.stale &&
          detailResult.detail &&
          detailResult.detail.id === store.id;
        if (!detailRemote) {
          report.details.failed += 1;
          const source = detailResult ? detailResult.source : 'null';
          addCheck(`detail:${store.id}`, false, `门店详情 ${store.id} 未就绪：source=${source}`);
        }
      }
      if (report.details.failed === 0) {
        addCheck(`details:${city}`, true, `门店详情 ${city} 全部 remote（${cityResult.cityPkg.stores.length} 家）`);
      }
    }

    const outside = calls.filter((url) => !url.startsWith(`${dataBaseUrl}/`));
    addCheck(
      'requests',
      outside.length === 0,
      outside.length === 0 ? `全部 ${calls.length} 次请求均指向 ${dataBaseUrl}/` : `存在越界请求：${outside.join(', ')}`
    );
  } catch (err) {
    addCheck('check', false, `检查异常：${(err && err.message) || err}`);
  } finally {
    if (previousWx === undefined) delete globalThis.wx;
    else globalThis.wx = previousWx;
    report.requestCount = calls.length;
  }
  report.ok = errors.length === 0;
  return report;
}

function parseArgs(argv) {
  const args = { baseUrl: '', dataUrl: '', timeoutMs: 8000, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--base-url') args.baseUrl = argv[++i] || '';
    else if (arg === '--data-url') args.dataUrl = argv[++i] || '';
    else if (arg === '--timeout') args.timeoutMs = Number(argv[++i]);
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!args.help) {
    if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0) throw new Error('--timeout 必须是正数（毫秒）');
    if (!args.baseUrl) args.baseUrl = process.env.ARKMAP_CHECK_BASE_URL || '';
    if (!args.dataUrl) args.dataUrl = process.env.ARKMAP_CHECK_DATA_URL || '';
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node scripts/check-map-endpoint.mjs --base-url <站点根> [--timeout 8000] [--json]');
      console.log('       node scripts/check-map-endpoint.mjs --data-url <map-data 根> [--timeout 8000] [--json]');
      console.log('或设置 ARKMAP_CHECK_BASE_URL / ARKMAP_CHECK_DATA_URL；脚本不内置默认域名。');
      return;
    }
    const report = await checkMapEndpoint(args);
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      const cityText = report.cities
        .map((c) => `${c.city}(source=${c.source},stores=${c.stores},observations=${c.observations},version=${c.version})`)
        .join(',');
      const catalog = report.catalog;
      console.log(
        `ready=${report.ok} dataBaseUrl=${report.dataBaseUrl} version=${report.version || '-'} cities=${cityText || '-'} ` +
          `catalog=${catalog ? `${catalog.source}/${catalog.boxes}` : '-'} details=${report.details.checked - report.details.failed}/${report.details.checked} requests=${report.requestCount}`
      );
      for (const check of report.checks.filter((c) => !c.ok)) console.log(`FAIL ${check.detail}`);
      if (!report.ok) console.log('map endpoint not ready');
    }
    if (!report.ok) process.exitCode = 1;
  } catch (err) {
    console.error('error:', (err && err.message) || err);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
