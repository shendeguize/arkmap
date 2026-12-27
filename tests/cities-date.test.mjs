import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWxMock,
  flush,
  loadBundled,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CITIES_WXML = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/cities/cities.wxml'), 'utf8');
const BASE = 'https://cdn.example.test/arkmap';

test('城市页：实际日期按 YYYY-MM-DD 展示，不显示原始 ISO 时间', async () => {
  const { page } = loadPage('pages/cities/cities.js', { config: { dataBaseUrl: '' } });
  const expected = loadMiniModule('data/bundled.js').manifest.cities.shanghai.updated_at.slice(0, 10);
  assert.match(expected, /^\d{4}-\d{2}-\d{2}$/);
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.cities.length, 1);
  assert.equal(page.data.cities[0].updatedAt, expected);
  assert.doesNotMatch(page.data.cities[0].updatedAt, /T\d{2}:\d{2}/);
});

test('城市页：缺省日期回退 manifest.generated_at，全部缺失标未知', async () => {
  const first = loadPage('pages/cities/cities.js', { config: { dataBaseUrl: '' } });
  const bundled = loadMiniModule('data/bundled.js');
  const fallbackDate = bundled.manifest.generated_at.slice(0, 10);
  assert.match(fallbackDate, /^\d{4}-\d{2}-\d{2}$/);
  bundled.manifest.cities.shanghai.updated_at = '';
  first.page.onLoad();
  await flush(3);
  assert.equal(first.page.data.cities[0].updatedAt, fallbackDate);

  const second = loadPage('pages/cities/cities.js', { config: { dataBaseUrl: '' } });
  const bundledSecond = loadMiniModule('data/bundled.js');
  assert.equal(bundledSecond.manifest.generated_at.slice(0, 10), fallbackDate);
  bundledSecond.manifest.cities.shanghai.updated_at = '';
  bundledSecond.manifest.generated_at = '';
  second.page.onLoad();
  await flush(3);
  assert.equal(second.page.data.cities[0].updatedAt, '未知');
});

test('城市页：远程 manifest 的新日期同样按日期展示', async () => {
  const manifest = structuredClone(loadBundled().manifest);
  manifest.cities.shanghai.updated_at = '2027-01-05T08:09:10Z';
  const mock = createWxMock({
    request(opts) {
      const data = opts.url.endsWith('/manifest.json') ? manifest : undefined;
      Promise.resolve().then(() => {
        if (data === undefined) {
          if (opts.fail) opts.fail({ errMsg: 'request:fail 404' });
          return;
        }
        if (opts.success) opts.success({ statusCode: 200, data });
      });
    },
  });
  const { page } = loadPage('pages/cities/cities.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: '' },
  });
  page.onLoad();
  await flush(5);
  assert.equal(page.data.cities[0].updatedAt, '2027-01-05');
  assert.equal(page.data.source, undefined);
  assert.equal(page.data.version, undefined);
  assert.equal(page.data.cities[0].version, undefined);
});

test('城市页：选择城市写入存储并回到附近页，不依赖内存定位，清缓存刷新功能保留', async () => {
  const mock = createWxMock({});
  const { page, app, storage, calls } = loadPage('pages/cities/cities.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  page.onLoad();
  await flush(3);
  const initialLocation = app.globalData.lastLocation;
  assert.ok(initialLocation == null, '无定位版不应初始化内存定位');
  page.chooseCity({ currentTarget: { dataset: { city: 'shanghai' } } });
  assert.equal(storage.get('arkmap:currentCity'), 'shanghai');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(app.globalData.lastLocation, initialLocation, '选择城市不应读写内存定位');
  assert.equal(calls.switchTab[0].url, '/pages/nearby/nearby');
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);

  page.clearCache();
  assert.match(String(calls.showToast[0].title), /重新获取/);
  assert.match(String(calls.showToast[0].title), /最新数据/);
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.cities.length, 1);
});

test('城市页：文案精简内部表述，保留覆盖范围与数据局限', () => {
  assert.doesNotMatch(CITIES_WXML, /这不等于项目失败/);
  assert.doesNotMatch(CITIES_WXML, /不需要先建城市负责人或排班/);
  assert.doesNotMatch(CITIES_WXML, /数据版本/);
  assert.doesNotMatch(CITIES_WXML, /\{\{[^}]*version/);
  assert.match(CITIES_WXML, /刷新城市列表/);
  assert.doesNotMatch(CITIES_WXML, /没有你所在的城市/);
  assert.doesNotMatch(CITIES_WXML, /提交门店线索/);
  assert.doesNotMatch(CITIES_WXML, /不会清除定位/);
  assert.doesNotMatch(CITIES_WXML, /refresh-hint/);
});
