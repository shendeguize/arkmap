import test from 'node:test';
import assert from 'node:assert/strict';
import { clearMiniCache, createWxMock, loadMiniModule } from './helpers/miniprogram-harness.mjs';

function loadPreviewMode() {
  clearMiniCache();
  return loadMiniModule('utils/preview-mode.js');
}

function withGlobalWx(wxValue, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'wx');
  const prev = globalThis.wx;
  try {
    if (wxValue === undefined) delete globalThis.wx;
    else globalThis.wx = wxValue;
    return fn();
  } finally {
    if (had) globalThis.wx = prev;
    else delete globalThis.wx;
  }
}

test('预览模式：默认使用全局 wx，getDeviceInfo().platform 为 devtools 时为 true', () => {
  const mod = loadPreviewMode();
  const fakeWx = { getDeviceInfo: () => ({ platform: 'devtools' }) };
  withGlobalWx(fakeWx, () => {
    assert.equal(mod.isLocalPreview(), true);
  });
});

test('预览模式：传模拟对象可自动测试，无需全局 wx', () => {
  const mod = loadPreviewMode();
  withGlobalWx(undefined, () => {
    assert.equal(
      mod.isLocalPreview({ getDeviceInfo: () => ({ platform: 'devtools' }) }),
      true
    );
    assert.equal(
      mod.isLocalPreview({ getDeviceInfo: () => ({ platform: 'ios' }) }),
      false
    );
    assert.equal(
      mod.isLocalPreview({ getDeviceInfo: () => ({ platform: 'android' }) }),
      false
    );
    assert.equal(
      mod.isLocalPreview({ getDeviceInfo: () => ({ platform: 'windows' }) }),
      false
    );
  });
});

test('预览模式：旧 API getSystemInfoSync().platform 为 devtools 兼容为 true', () => {
  const mod = loadPreviewMode();
  assert.equal(
    mod.isLocalPreview({ getSystemInfoSync: () => ({ platform: 'devtools' }) }),
    true
  );
  assert.equal(
    mod.isLocalPreview({ getSystemInfoSync: () => ({ platform: 'ios' }) }),
    false
  );
});

test('预览模式：getAccountInfoSync().miniProgram.envVersion 为 develop 时为 true', () => {
  const mod = loadPreviewMode();
  const make = (envVersion) => ({
    getAccountInfoSync: () => ({ miniProgram: { envVersion } }),
  });
  assert.equal(mod.isLocalPreview(make('develop')), true);
  assert.equal(mod.isLocalPreview(make('trial')), false);
  assert.equal(mod.isLocalPreview(make('release')), false);
});

test('预览模式：不读取 AppID/openid 等标识字段', () => {
  const mod = loadPreviewMode();
  const accountInfo = {
    get miniProgram() {
      return {
        get envVersion() {
          return 'develop';
        },
        get appId() {
          throw new Error('不得读取 appId');
        },
      };
    },
    get appId() {
      throw new Error('不得读取 appId');
    },
    get openid() {
      throw new Error('不得读取 openid');
    },
  };
  assert.equal(mod.isLocalPreview({ getAccountInfoSync: () => accountInfo }), true);
  const info = mod.getEnvironmentInfo({ getAccountInfoSync: () => accountInfo });
  assert.deepEqual(Object.keys(info).sort(), ['envVersion', 'hasWx', 'known', 'platform', 'preview']);
});

test('预览模式：不读取或写入本地存储，也不由入参链接/参数打开', () => {
  const mod = loadPreviewMode();
  const calls = [];
  const wxLike = {
    getStorageSync(key) {
      calls.push(['get', key]);
      return 'devtools';
    },
    setStorageSync(key) {
      calls.push(['set', key]);
    },
    removeStorageSync(key) {
      calls.push(['remove', key]);
    },
    getDeviceInfo: () => ({ platform: 'ios' }),
  };
  assert.equal(mod.isLocalPreview(wxLike), false);
  assert.equal(calls.length, 0);
  // 传入字符串/链接/布尔值等非 wx 对象，不能借此打开预览模式
  for (const bad of ['devtools', 'https://example.com/?preview=1', true, 1, null, undefined]) {
    assert.equal(mod.isLocalPreview(bad), false);
  }
  // 不存在的全局 wx 时安全返回 false
  withGlobalWx(undefined, () => {
    assert.equal(mod.isLocalPreview(), false);
  });
});

test('预览模式：API 缺失或抛出异常时安全兼容返回 false', () => {
  const mod = loadPreviewMode();
  assert.equal(mod.isLocalPreview({}), false);
  assert.equal(
    mod.isLocalPreview({
      getDeviceInfo() {
        throw new Error('getDeviceInfo boom');
      },
    }),
    false
  );
  assert.equal(
    mod.isLocalPreview({
      getSystemInfoSync() {
        throw new Error('getSystemInfoSync boom');
      },
    }),
    false
  );
  assert.equal(
    mod.isLocalPreview({
      getAccountInfoSync() {
        throw new Error('getAccountInfoSync boom');
      },
    }),
    false
  );
  // 新 API 抛错时，旧 API 仍可识别 devtools
  assert.equal(
    mod.isLocalPreview({
      getDeviceInfo() {
        throw new Error('boom');
      },
      getSystemInfoSync: () => ({ platform: 'devtools' }),
    }),
    true
  );
  // 返回非对象/非法类型
  assert.equal(mod.isLocalPreview({ getDeviceInfo: () => null }), false);
  assert.equal(mod.isLocalPreview({ getDeviceInfo: () => ({ platform: 123 }) }), false);
  assert.equal(mod.isLocalPreview({ getAccountInfoSync: () => ({ miniProgram: null }) }), false);
});

test('预览模式：有 wx 但环境不明时返回 false，并标记 known=false 供调用方独立判断', () => {
  const mod = loadPreviewMode();
  const wxWithNoEnv = { request() {}, getStorageSync() { return ''; } };
  assert.equal(mod.isLocalPreview(wxWithNoEnv), false);
  const info = mod.getEnvironmentInfo(wxWithNoEnv);
  assert.equal(info.hasWx, true);
  assert.equal(info.known, false);
  assert.equal(info.preview, false);
  assert.equal(info.platform, '');
  assert.equal(info.envVersion, '');

  // 真机/非开发版环境可明确为非预览
  const iosInfo = mod.getEnvironmentInfo({ getDeviceInfo: () => ({ platform: 'ios' }) });
  assert.equal(iosInfo.hasWx, true);
  assert.equal(iosInfo.known, true);
  assert.equal(iosInfo.preview, false);

  // 无 wx 运行时（Node 旧测试环境）
  const noneInfo = mod.getEnvironmentInfo(null);
  assert.equal(noneInfo.hasWx, false);
  assert.equal(noneInfo.preview, false);
});

test('预览模式：兼容现有 Node 无相关 API 的 mock（旧测试保持 false）', () => {
  const mod = loadPreviewMode();
  const mock = createWxMock({});
  assert.equal(mod.isLocalPreview(mock.wx), false);
  assert.equal(mod.isLocalPreview(), false);
});
