import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const MINI_ROOT = path.join(ROOT, 'miniprogram');
const req = createRequire(import.meta.url);

export function clearMiniCache() {
  for (const key of Object.keys(req.cache)) {
    if (key.startsWith(MINI_ROOT + path.sep)) delete req.cache[key];
  }
}

export function loadMiniModule(relativePath) {
  return req(path.join(MINI_ROOT, relativePath));
}

export function loadBundled() {
  clearMiniCache();
  return loadMiniModule('data/bundled.js');
}

export function createWxMock(options = {}) {
  const storage = new Map(Object.entries(options.storage || {}));
  const calls = {
    request: [],
    getLocation: [],
    chooseLocation: [],
    openLocation: [],
    setClipboardData: [],
    showToast: [],
    showModal: [],
    navigateTo: [],
    switchTab: [],
    navigateBack: [],
    cloud: [],
  };
  const wx = {
    getStorageSync(key) {
      return storage.has(key) ? storage.get(key) : '';
    },
    setStorageSync(key, value) {
      storage.set(key, value);
    },
    removeStorageSync(key) {
      storage.delete(key);
    },
    getStorageInfoSync() {
      return { keys: [...storage.keys()] };
    },
    request(opts) {
      calls.request.push(opts);
      if (options.request) return options.request(opts);
      return opts.fail && opts.fail({ errMsg: 'request:fail mock not configured' });
    },
    getLocation(opts) {
      calls.getLocation.push(opts);
      if (options.location) return opts.success && opts.success(options.location);
      return opts.fail && opts.fail({ errMsg: 'getLocation:fail auth deny' });
    },
    chooseLocation(opts) {
      calls.chooseLocation.push(opts);
      if (options.chooseLocation) return opts.success && opts.success(options.chooseLocation);
      return opts.fail && opts.fail({ errMsg: 'chooseLocation:fail cancel' });
    },
    openLocation(opts) {
      calls.openLocation.push(opts);
      if (opts.success) opts.success();
    },
    setClipboardData(opts) {
      calls.setClipboardData.push(opts);
      if (opts.success) opts.success();
    },
    showToast(opts) {
      calls.showToast.push(opts);
    },
    showModal(opts) {
      calls.showModal.push(opts);
      if (options.modalHandler) options.modalHandler(opts);
    },
    navigateTo(opts) {
      calls.navigateTo.push(opts);
      if (opts.success) opts.success();
    },
    switchTab(opts) {
      calls.switchTab.push(opts);
      if (opts.success) opts.success();
    },
    navigateBack(opts) {
      calls.navigateBack.push(opts);
      if (opts && opts.success) opts.success();
    },
    stopPullDownRefresh() {
      calls.stopPullDownRefresh = (calls.stopPullDownRefresh || 0) + 1;
    },
    getSystemInfoSync() {
      return { platform: 'ios', windowWidth: 375, windowHeight: 667, pixelRatio: 2 };
    },
    getDeviceInfo() {
      return { platform: 'ios' };
    },
    getAccountInfoSync() {
      return { miniProgram: { envVersion: 'release' } };
    },
    cloud: {
      init(opts) {
        calls.cloud.push({ type: 'init', opts });
      },
      callFunction(opts) {
        calls.cloud.push({ type: 'callFunction', opts });
        if (options.cloudHandler) return options.cloudHandler(opts);
        return Promise.resolve({
          result: options.cloudResult || { ok: true, issue_number: 42, message: 'ok' },
        });
      },
    },
  };
  return { wx, storage, calls };
}

export function makeBundledRequest(options = {}) {
  const bundled = loadBundled();
  const urls = [];
  function requestHandler(opts) {
    urls.push(opts.url);
    const respond = () => {
      if (options.fail) {
        if (opts.fail) opts.fail({ errMsg: 'request:fail simulated' });
        return;
      }
      let data;
      if (opts.url.endsWith('/manifest.json')) data = bundled.manifest;
      else if (opts.url.endsWith('/cities/shanghai.json')) data = bundled.cities.shanghai;
      else if (opts.url.endsWith('/catalog/boxes.json')) data = bundled.catalog;
      else if (opts.url.includes('/stores/')) {
        const id = decodeURIComponent(opts.url.split('/stores/')[1].replace('.json', ''));
        data = bundled.stores[id];
      }
      if (data === undefined) {
        if (opts.fail) opts.fail({ errMsg: 'request:fail 404' });
        return;
      }
      if (opts.success) opts.success({ statusCode: 200, data });
    };
    if (options.delay) setTimeout(respond, options.delay);
    else Promise.resolve().then(respond);
  }
  requestHandler.urls = urls;
  return requestHandler;
}

function applyPatch(data, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (!key.includes('.')) {
      data[key] = value;
      continue;
    }
    const parts = key.split('.');
    let target = data;
    for (let i = 0; i < parts.length - 1; i++) {
      if (target[parts[i]] === undefined || target[parts[i]] === null) target[parts[i]] = {};
      target = target[parts[i]];
    }
    target[parts[parts.length - 1]] = value;
  }
}

export async function flush(times = 2) {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export function loadPage(pagePath, options = {}) {
  clearMiniCache();
  const config = loadMiniModule('config.js');
  if (options.config) Object.assign(config, options.config);
  const mock = options.wxMock || createWxMock(options.wxOptions || {});
  globalThis.wx = mock.wx;
  const app = {
    globalData: { city: 'shanghai', ...(options.appData || {}) },
  };
  globalThis.getApp = () => app;
  let captured = null;
  globalThis.Page = (definition) => {
    captured = definition;
  };
  loadMiniModule(pagePath);
  if (!captured) throw new Error(`Page() was not called by ${pagePath}`);
  const page = Object.create(captured);
  page.data = structuredClone(captured.data || {});
  page.setData = function setData(patch, callback) {
    applyPatch(this.data, patch);
    if (typeof callback === 'function') callback();
  };
  return { page, app, wx: mock.wx, storage: mock.storage, calls: mock.calls, config };
}
