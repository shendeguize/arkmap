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
const MINI = path.resolve(HERE, '../miniprogram');
const PAGES = ['nearby/nearby', 'cities/cities', 'search/search', 'store/store', 'sources/sources', 'about/about'];

function readWxml(page) {
  return fs.readFileSync(path.join(MINI, `pages/${page}.wxml`), 'utf8');
}

test('用户界面：六个页面不再展示版本、数据来源、生成时间、坐标系或原始字段', () => {
  const forbidden = [
    /\{\{\s*version\b/,
    /数据版本/,
    /\{\{\s*source\b/,
    /内置数据|本地缓存|在线数据|数据包/,
    /数据生成时间|\{\{\s*generatedAt\b/,
    /GCJ-02|gcj02/,
    /坐标精度/,
    /社区协作台|正式地图/,
    /\{\{\s*item\.notes\s*\}\}/,
    /\{\{\s*item\.operators_note\s*\}\}/,
    /\{\{\s*item\.note\s*\}\}/,
    /\{\{\s*item\.version\b/,
  ];
  for (const page of PAGES) {
    const wxml = readWxml(page);
    for (const pattern of forbidden) {
      assert.doesNotMatch(wxml, pattern, `${page}.wxml 不应展示技术字段：${pattern}`);
    }
  }
});

test('用户界面：附近页无定位/距离提示，保留商圈手选与时效免责声明，核验日期仅在详情展示', async () => {
  const wxml = readWxml('nearby/nearby');
  assert.doesNotMatch(
    wxml,
    /仅用于在本机|显示位置|计算距离|不上传|locate-hint|locate-row|radius|距离|使用我的位置|重新定位|取消定位/
  );
  assert.match(wxml, /非实时库存/);
  assert.match(wxml, /到店前请先确认/);
  assert.match(wxml, /已核实/);
  assert.match(wxml, /mallFilters/);
  assert.match(wxml, /bindtap="setMallFilter"/);
  assert.doesNotMatch(wxml, /核验日期|verifyDateText/, '附近列表不再展示核验日期');
  const nearbyJs = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.js'), 'utf8');
  assert.doesNotMatch(
    nearbyJs,
    /wx\.getLocation|wx\.chooseLocation|lastLocation|locationState|hasLocation|radiusFilter|setRadiusFilter/
  );
  const storeWxml = readWxml('store/store');
  assert.match(storeWxml, /最近核对 \{\{verifyDateText\}\}/, '核验日期移至门店详情');
  assert.match(storeWxml, /核验日期 \{\{item\.accessedText\}\}/, '来源核验日期保留在门店详情');

  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  assert.equal(typeof page.locate, 'undefined');
  assert.equal(typeof page.setRadiusFilter, 'undefined');
  page.onLoad();
  await flush(3);
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);
  assert.equal(page.data.mallFilter, 'all');
  assert.ok(page.data.mallFilters.length > 1, '应提供手选商圈筛选');
  assert.ok(page.data.stores.every((s) => s.verifyDateText));
  assert.ok(page.data.stores.every((s) => s.trusted === ['reviewed', 'published', 'corroborated'].includes(s.verification)));
});

test('用户界面：城市页仅保留切换与刷新提示且不暴露内部字段', async () => {
  const wxml = readWxml('cities/cities');
  assert.match(wxml, /更新于/);
  assert.match(wxml, /刷新城市列表/);
  assert.match(wxml, /bindtap="clearCache"/);
  assert.doesNotMatch(wxml, /没有你所在的城市|提交门店线索|不会清除定位/);
  assert.doesNotMatch(wxml, /数据版本|\{\{[^}]*version/);

  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/cities/cities.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.cities[0].updatedAt, loadBundled().cities.shanghai.updated_at.slice(0, 10));
  assert.equal(page.data.version, undefined);
  assert.equal(page.data.source, undefined);
  page.clearCache();
  assert.match(String(calls.showToast[0].title), /重新获取/);
  assert.match(String(calls.showToast[0].title), /最新数据/);
});

test('用户界面：搜索与门店详情展示清洗后的说明，不暴露原始备注字段', async () => {
  const search = loadPage('pages/search/search.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  search.page.onLoad();
  await flush(4);
  const boxes = Object.fromEntries(search.page.data.allBoxes.map((b) => [b.id, b]));
  assert.equal(boxes['box-pass-24'].notesText, '2026-11-05 视频提到24.0再贩。');
  assert.equal(boxes['box-pass-44'].operatorsNoteText, '视频标题提及三位干员，完整7位干员名单以官方为准。');
  for (const box of search.page.data.allBoxes) {
    assert.doesNotMatch(String(box.notesText || ''), /(^|\s)S\d+/);
    assert.doesNotMatch(String(box.operatorsNoteText || ''), /(^|\s)S\d+/);
    assert.doesNotMatch(String(box.notesText || ''), /；/);
    assert.doesNotMatch(String(box.operatorsNoteText || ''), /；/);
  }
  const searchWxml = readWxml('search/search');
  assert.match(searchWxml, /\{\{item\.notesText\}\}/);
  assert.match(searchWxml, /\{\{selectedBox\.operatorsNoteText\}\}/);
  assert.doesNotMatch(searchWxml, /核验日期|verifyDateText/, '搜索列表不再展示核验日期');
  assert.match(searchWxml, /搜门店/);
  assert.match(searchWxml, /搜盒号/);

  const store = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  store.page.onLoad({ id: 'store-sh-001' });
  await flush(4);
  for (const obs of store.page.data.observations) {
    assert.doesNotMatch(String(obs.notesText || ''), /(^|\s)S\d+/);
  }
  for (const src of store.page.data.sources) {
    assert.doesNotMatch(String(src.noteText || ''), /(^|\s)S\d+/);
    assert.doesNotMatch(String(src.noteText || ''), /；/);
  }
  for (const box of store.page.data.boxes) {
    assert.doesNotMatch(String(box.notesText || ''), /(^|\s)S\d+/);
    assert.doesNotMatch(String(box.operatorsNoteText || ''), /；/);
  }
  const storeWxml = readWxml('store/store');
  assert.match(storeWxml, /\{\{item\.notesText\}\}/);
  assert.match(storeWxml, /\{\{item\.operatorsNoteText\}\}/);
  assert.match(storeWxml, /\{\{item\.noteText\}\}/);
  assert.match(storeWxml, /最近核对 \{\{verifyDateText\}\}/);
  assert.doesNotMatch(storeWxml, /GCJ-02|坐标精度|\{\{store\.latitude\}\}/);
});

test('用户界面：门店详情保留位置精度提示、目击免责声明与来源折叠', async () => {
  const wxml = readWxml('store/store');
  assert.match(wxml, /到店以现场为准/);
  assert.match(wxml, /不代表现在有货/);
  assert.match(wxml, /最近核对 \{\{verifyDateText\}\}/);
  assert.match(wxml, /查看全部/);
  assert.match(wxml, /纠错/);
  assert.match(wxml, /补充目击/);
  const aboutWxml = readWxml('about/about');
  assert.match(aboutWxml, /非官方谷店地图，与鹰角网络及《明日方舟》官方无关/, '非官方说明移至关于页');

  const { page } = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad({ id: 'store-sh-050' });
  await flush(4);
  assert.equal(page.data.isAreaLocation, true);
  assert.ok(page.data.sources.length > 2);
  assert.equal(page.data.showAllSources, false);
  page.toggleSources();
  assert.equal(page.data.showAllSources, true);
  page.toggleSources();
  assert.equal(page.data.showAllSources, false);
});

test('用户界面：来源与关于页保留必要披露且不加载数据版本', async () => {
  const sourcesWxml = readWxml('sources/sources');
  assert.match(sourcesWxml, /如何判断可信度/);
  assert.match(sourcesWxml, /已核实/);
  assert.match(sourcesWxml, /社区反馈（多来源）/);
  assert.match(sourcesWxml, /单来源/);
  assert.match(sourcesWxml, /不等于现在有现货/);
  assert.match(sourcesWxml, /到店前请先确认/);
  assert.match(sourcesWxml, /复制隐私政策链接/);
  assert.match(sourcesWxml, /复制用户协议链接/);
  assert.match(sourcesWxml, /复制数据许可链接/);

  const aboutWxml = readWxml('about/about');
  assert.match(aboutWxml, /arkmap 是玩家整理的《明日方舟》非官方谷店地图，与鹰角网络及《明日方舟》官方无关。/);
  assert.match(aboutWxml, /class="lead">\s*arkmap 是玩家整理的《明日方舟》非官方谷店地图，与鹰角网络及《明日方舟》官方无关。\s*<\/view>/);
  assert.equal((aboutWxml.match(/非官方/g) || []).length, 1, '非官方关系只说明一次');
  assert.equal((aboutWxml.match(/到店前/g) || []).length, 1, '到店前确认只说明一次');
  assert.doesNotMatch(aboutWxml, /以现场为准/, '不使用与到店前确认矛盾的措辞');
  const aboutWxss = fs.readFileSync(path.join(MINI, 'pages/about/about.wxss'), 'utf8');
  assert.match(aboutWxss, /\.entry button\.btn\.entry-copy\s*\{[^}]*margin:\s*0 0 0 auto;/);
  assert.match(aboutWxss, /\.entry button\.btn\.entry-copy\s*\{[^}]*flex-shrink:\s*0;/);
  assert.match(aboutWxml, /非官方谷店地图/);
  assert.match(aboutWxml, /与鹰角网络及《明日方舟》官方无关/);
  assert.match(aboutWxml, /目击不代表实时库存/);
  assert.match(aboutWxml, /到店前请先确认/);
  assert.match(aboutWxml, /我们不读取你的当前位置/);
  assert.match(aboutWxml, /导航由微信提供/);
  assert.match(aboutWxml, /报料会直接公开在 GitHub/);
  assert.match(aboutWxml, /可能包含所选门店的位置/);
  assert.match(aboutWxml, /请勿填写个人信息/);
  assert.match(aboutWxml, /审核通过后才会更新地图/);
  assert.match(aboutWxml, /经处理的账号标识/);
  assert.match(aboutWxml, /清理本机数据/);
  assert.match(aboutWxml, /会删除已选城市、搜索记录和地图缓存/);
  assert.match(aboutWxml, /不会删除公开报料/);
  assert.match(aboutWxml, /隐私政策/);
  assert.match(aboutWxml, /用户协议/);
  assert.match(aboutWxml, /纠错、反馈与撤下/);
  for (const stale of [
    /主动点击/,
    /拒绝定位/,
    /会清除定位/,
    /地图上选择地点/,
    /使用我的位置|重新定位|取消定位/,
    /getLocation|chooseLocation/,
    /不保存原始账号标识|仅短期保留|实际清理情况以当前运行为准/,
    /不会清除已公开的投稿|也不会修改微信授权设置/,
    /以现场为准/,
    /这是非官方玩家工具/,
  ]) {
    assert.doesNotMatch(aboutWxml, stale, `关于页不应保留旧定位文案：${stale}`);
  }

  const about = loadPage('pages/about/about.js', { wxMock: createWxMock({}) });
  assert.equal(typeof about.page.onLoad, 'undefined');
  assert.equal(about.page.data.version, undefined);
  assert.equal(about.page.data.repoUrl, undefined);
  assert.equal(about.page.data.runbookUrl, undefined);
  assert.equal(about.page.data.showMore, false);
  about.page.toggleMore();
  assert.equal(about.page.data.showMore, true);
});

test('用户界面：数据加载失败时展示简洁提示，不泄露内部错误', async () => {
  const cases = [
    { page: 'pages/nearby/nearby.js', method: 'loadCityData' },
    { page: 'pages/cities/cities.js', method: 'getManifest' },
    { page: 'pages/search/search.js', method: 'loadCityData' },
    { page: 'pages/store/store.js', method: 'getStoreDetail', options: { id: 'store-sh-001' } },
    { page: 'pages/sources/sources.js', method: 'loadCityData' },
  ];
  for (const item of cases) {
    const loaded = loadPage(item.page, {
      wxMock: createWxMock({}),
      config: { dataBaseUrl: '' },
    });
    const data = loadMiniModule('utils/data.js');
    data[item.method] = async () => {
      throw new Error('RAW_INTERNAL_ERROR');
    };
    loaded.page.onLoad(item.options);
    await flush(3);
    assert.equal(loaded.page.data.loading, false, item.page);
    assert.ok(loaded.page.data.error, item.page);
    assert.doesNotMatch(loaded.page.data.error, /RAW_INTERNAL_ERROR/, item.page);
    assert.ok(loaded.page.data.error.length <= 30, `${item.page} 错误提示应简洁`);
  }
});

test('用户界面：说明清洗仅移除独立内部编号，保留 iOS16、S3/S4 等商品名', async () => {
  const boxNote = 'S3 补充说明；S4/S5 另附；iOS16 兼容商品与 PS5 版本保留，S10 结束';
  const search = loadPage('pages/search/search.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  const searchData = loadMiniModule('utils/data.js');
  searchData.loadCityData = async () => ({
    cityPkg: { stores: [], updated_at: '2026-12-26' },
    catalog: {
      boxes: [{ id: 'box-x', box_no: '99.0', status: 'on_sale', operators_note: 'S1 iOS16 与 Switch 2 周边', notes: boxNote }],
    },
    manifest: { version: 'test', generated_at: '2026-12-26' },
    source: 'bundled',
    stale: false,
  });
  search.page.onLoad();
  await flush(3);
  const box = search.page.data.allBoxes[0];
  assert.equal(box.notesText, '补充说明，另附，iOS16 兼容商品与 PS5 版本保留，结束');
  assert.equal(box.operatorsNoteText, 'iOS16 与 Switch 2 周边');

  const store = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  const storeData = loadMiniModule('utils/data.js');
  storeData.getManifest = async () => ({ manifest: { version: 'test', generated_at: '2026-12-26' } });
  storeData.getCatalog = async () => ({ catalog: { boxes: [] } });
  storeData.getStoreDetail = async () => ({
    detail: {
      id: 'store-x',
      name: '测试店',
      notes: 'S3 iOS16 商品名保留；S4/S5 编号移除',
      observations: [{ id: 'obs-x', notes: 'S1 iOS16 到货；S2 说明', observed_at: '2026-12-26' }],
      sources: [{ id: 'src-x', note: 'S1 摘要：Switch 2 与 iOS16', accessed_at: '2026-12-26' }],
      boxes: [{ id: 'box-x', box_no: '99.0', status: 'on_sale', notes: 'S3 保留 PS5', operators_note: 'S4 保留 iOS16' }],
    },
    source: 'bundled',
    stale: false,
  });
  store.page.onLoad({ id: 'store-x' });
  await flush(3);
  assert.equal(store.page.data.notesText, 'iOS16 商品名保留，编号移除');
  assert.equal(store.page.data.observations[0].notesText, 'iOS16 到货，说明');
  assert.equal(store.page.data.sources[0].noteText, '摘要：Switch 2 与 iOS16');
  assert.equal(store.page.data.boxes[0].notesText, '保留 PS5');
  assert.equal(store.page.data.boxes[0].operatorsNoteText, '保留 iOS16');
});
