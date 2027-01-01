import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const national = require('../miniprogram/utils/national.js');
const SEARCH_WXML = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');
const APP_WXSS = fs.readFileSync(path.join(MINI, 'app.wxss'), 'utf8');
const SEARCH_WXSS = fs.readFileSync(path.join(MINI, 'pages/search/search.wxss'), 'utf8');
const SEARCH_JS = fs.readFileSync(path.join(MINI, 'pages/search/search.js'), 'utf8');
const NEARBY_WXML = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.wxml'), 'utf8');
const NEARBY_WXSS = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.wxss'), 'utf8');
const NEARBY_JS = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.js'), 'utf8');

const BASE = 'https://cdn.example.test/arkmap';
const ENTRY_TEXT = '搜索门店、盒号或全国';
const LONG_CITY = '新疆维吾尔自治区';
const VERY_LONG_CITY = '某某省某某蒙古族自治州某某蒙古族自治县某某联合自治旗';
const LONG_QUERY = '超长中文搜索关键词测试明日方舟官方周边谷子店推荐清单';

function px(rpxValue, windowWidth) {
  return (rpxValue * windowWidth) / 750;
}

function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(escaped + '\\s*\\{([^}]*)\\}').exec(css);
  assert.ok(match, '缺少样式规则：' + selector);
  return match[1];
}

function declValue(body, property) {
  const match = new RegExp('(?:^|;)\\s*' + property + '\\s*:\\s*([^;]+)').exec(body);
  return match ? match[1].trim() : '';
}

function previewMock(extra = {}) {
  const mock = createWxMock(extra);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadNearby() {
  const mock = previewMock();
  const loaded = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
  });
  loaded.page.onLoad();
  await flush(3);
  return loaded;
}

async function loadSearch({ city = 'shanghai', storage = {} } = {}) {
  const mock = previewMock({ storage });
  const loaded = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(3);
  return loaded;
}

function spyWrites(wx) {
  const writes = [];
  const originalSet = wx.setStorageSync;
  const originalRemove = wx.removeStorageSync;
  wx.setStorageSync = function setStorageSync(key, value) {
    writes.push({ op: 'set', key });
    return originalSet.call(wx, key, value);
  };
  wx.removeStorageSync = function removeStorageSync(key) {
    writes.push({ op: 'remove', key });
    return originalRemove.call(wx, key);
  };
  return writes;
}

test('窄屏 320/375 几何核算：附近页入口文案完整，长城市名截断而不挤压搜索入口', () => {
  assert.ok(NEARBY_WXML.includes(ENTRY_TEXT), '入口文案应完整保留');
  const citySwitch = ruleBody(NEARBY_WXSS, '.city-switch');
  assert.equal(declValue(citySwitch, 'max-width'), '46%');
  assert.equal(declValue(citySwitch, 'box-sizing'), 'border-box');
  assert.match(NEARBY_WXSS, /@media \(max-width: 340px\)\s*\{[\s\S]*?\.city-switch\s*\{[^}]*padding:\s*12rpx 16rpx/);
  const cityName = ruleBody(NEARBY_WXSS, '.city-name');
  assert.equal(declValue(cityName, 'min-width'), '0');
  assert.equal(declValue(cityName, 'overflow'), 'hidden');
  assert.equal(declValue(cityName, 'white-space'), 'nowrap');
  assert.equal(declValue(cityName, 'text-overflow'), 'ellipsis');
  const cityArrow = ruleBody(NEARBY_WXSS, '.city-arrow');
  assert.equal(declValue(cityArrow, 'flex'), '0 0 auto');
  const searchEntry = ruleBody(NEARBY_WXSS, '.search-entry');
  assert.equal(declValue(searchEntry, 'flex'), '1');
  assert.equal(declValue(searchEntry, 'min-width'), '0');
  assert.equal(declValue(searchEntry, 'overflow'), 'hidden');
  assert.equal(declValue(searchEntry, 'white-space'), 'nowrap');
  assert.equal(declValue(searchEntry, 'text-overflow'), 'ellipsis');

  const cityChars = [...LONG_CITY].length;
  for (const width of [320, 375]) {
    const compact = width <= 340;
    const contentWidth = width - px(48, width);
    const gap = px(8, width);
    const switchMax = contentWidth * 0.46;
    const cityPaddingX = compact ? px(32, width) : px(40, width);
    const cityNatural =
      px(cityChars * 30, width) + px(8, width) + px(44, width) + cityPaddingX + px(2, width);
    assert.ok(cityNatural > switchMax, width + ' 宽下长城市名应被 46% 上限约束');
    const switchUsed = Math.min(cityNatural, switchMax);
    const entryAvail = contentWidth - switchUsed - gap;
    const entryFont = compact ? px(24, width) : px(26, width);
    const entryPaddingX = compact ? px(28, width) : px(40, width);
    const entryTextWidth = [...ENTRY_TEXT].length * entryFont + entryPaddingX + px(2, width);
    assert.ok(
      entryAvail >= entryTextWidth,
      width + ' 宽下入口可用 ' + entryAvail.toFixed(2) + 'px 应容纳完整文案 ' + entryTextWidth.toFixed(2) + 'px'
    );
  }

  // 短城市名（当前 20 城均为 2 字）在 320/375 下仍保持原有尺寸且入口完整
  for (const width of [320, 375]) {
    const compact = width <= 340;
    const contentWidth = width - px(48, width);
    const gap = px(8, width);
    const cityPaddingX = compact ? px(32, width) : px(40, width);
    const shortSwitch = px(60, width) + px(8, width) + px(44, width) + cityPaddingX + px(2, width);
    assert.ok(shortSwitch < contentWidth * 0.46, width + ' 宽下 2 字城市名不会触发截断');
    const entryAvail = contentWidth - shortSwitch - gap;
    const entryFont = compact ? px(24, width) : px(26, width);
    const entryPaddingX = compact ? px(28, width) : px(40, width);
    assert.ok(entryAvail >= [...ENTRY_TEXT].length * entryFont + entryPaddingX + px(2, width));
  }
});

test('窄屏 320/375 几何核算：搜索框、清除按钮与范围按钮控件尺寸可容纳长中文与长城市', () => {
  const searchInput = ruleBody(SEARCH_WXSS, '.search-page .search-input');
  assert.equal(declValue(searchInput, 'flex'), '1 1 0');
  assert.equal(declValue(searchInput, 'width'), 'auto');
  assert.equal(declValue(searchInput, 'min-width'), '0');
  assert.equal(declValue(searchInput, 'margin-top'), '0');
  assert.equal(declValue(searchInput, 'height'), 'auto');
  assert.equal(declValue(searchInput, 'min-height'), '104rpx');
  assert.equal(declValue(searchInput, 'line-height'), '104rpx');
  assert.equal(declValue(searchInput, 'box-sizing'), 'border-box');
  const clearBtn = ruleBody(SEARCH_WXSS, '.search-page button.btn.clear-btn');
  assert.equal(declValue(clearBtn, 'flex'), '0 0 auto');
  assert.equal(declValue(clearBtn, 'min-width'), '104rpx');
  assert.equal(declValue(clearBtn, 'padding'), '8rpx 20rpx');
  assert.equal(declValue(clearBtn, 'min-height'), '104rpx');
  assert.equal(declValue(clearBtn, 'font-size'), '30rpx');
  const scopeButtons = ruleBody(SEARCH_WXSS, '.scope-buttons');
  assert.equal(declValue(scopeButtons, 'flex'), '1 1 auto');
  assert.equal(declValue(scopeButtons, 'min-width'), '0');
  assert.equal(declValue(scopeButtons, 'flex-wrap'), 'wrap');
  const scopeBtn = ruleBody(SEARCH_WXSS, '.search-page button.btn.scope-btn');
  assert.equal(declValue(scopeBtn, 'min-height'), '64rpx');
  assert.equal(declValue(scopeBtn, 'white-space'), 'normal');
  assert.equal(declValue(scopeBtn, 'overflow-wrap'), 'anywhere');
  assert.equal(declValue(scopeBtn, 'word-break'), 'break-word');
  const baseButton = ruleBody(SEARCH_WXSS, '.search-page button.btn');
  assert.equal(declValue(baseButton, 'max-width'), '100%');
  assert.equal(declValue(baseButton, 'flex-shrink'), '0');
  assert.equal(declValue(baseButton, 'box-sizing'), 'border-box');
  assert.match(SEARCH_WXSS, /@media \(max-width: 320px\)/);

  // 全局 .input 固定 76rpx/76rpx；页面用更高优先级 .search-page .search-input 覆盖为最小 104rpx
  assert.match(APP_WXSS, /\.input\s*\{[^}]*height:\s*76rpx;[^}]*line-height:\s*76rpx;/);

  for (const width of [320, 375]) {
    const contentWidth = width - px(48, width);
    const boxGap = px(8, width);
    const clearFont = px(30, width);
    const clearNaturalWidth = [...'清除'].length * clearFont + px(40, width) + px(2, width);
    const clearWidth = Math.max(px(104, width), clearNaturalWidth);
    const clearHeight = px(104, width);
    const inputHeight = px(104, width);
    assert.ok(inputHeight >= 44, width + ' 宽下输入框触控高 ' + inputHeight.toFixed(2) + 'px 应≥44px');
    assert.ok(clearHeight >= 44, width + ' 宽下清除按钮触控高 ' + clearHeight.toFixed(2) + 'px 应≥44px');
    assert.ok(clearWidth >= 44, width + ' 宽下清除按钮触控宽 ' + clearWidth.toFixed(2) + 'px 应≥44px');
    assert.ok(clearFont >= 12, width + ' 宽下清除按钮字号 ' + clearFont.toFixed(2) + 'px 应≥12px');
    assert.ok(clearNaturalWidth < px(104, width), '清除按钮宽度由 min-width 保证，文字不裁切');
    const inputAvail = contentWidth - clearWidth - boxGap;
    assert.ok(
      inputAvail >= 200,
      width + ' 宽下长中文输入可用宽度 ' + inputAvail.toFixed(2) + 'px 应保持充足'
    );
    assert.equal(px(104, width).toFixed(2), width === 320 ? '44.37' : '52.00');
    assert.equal(clearFont.toFixed(2), width === 320 ? '12.80' : '15.00');

    const labelWidth = px(96, width);
    const scopeAvail = contentWidth - labelWidth - boxGap;
    const scopeFont = px(24, width);
    const cityButtonWidth =
      [...'本城（上海）'].length * scopeFont + px(40, width) + px(2, width);
    const nationalButtonWidth =
      [...'全国'].length * scopeFont + px(40, width) + px(2, width);
    const shortButtons = cityButtonWidth + boxGap + nationalButtonWidth;
    assert.ok(scopeAvail >= shortButtons, width + ' 宽下本城/全国按钮应单行完整显示');
    assert.ok(cityButtonWidth <= scopeAvail && nationalButtonWidth <= scopeAvail);
    const longCityBtnNatural =
      [...'本城（）'].length * scopeFont + [...VERY_LONG_CITY].length * scopeFont +
      px(40, width) + px(2, width);
    assert.ok(
      longCityBtnNatural > scopeAvail,
      width + ' 宽下超长城市按钮自然宽度应超过可用空间，依赖换行/断词避免横向溢出'
    );
    assert.ok(
      /white-space:\s*normal/.test(scopeBtn) && /overflow-wrap:\s*anywhere/.test(scopeBtn),
      '超长按钮必须以换行而非 nowrap 溢出容器'
    );
  }

  // 页面契约：保留单一输入框、清除按钮条件与范围按钮绑定
  assert.equal((SEARCH_WXML.match(/<input\b/g) || []).length, 1);
  assert.match(SEARCH_WXML, /wx:if="\{\{query\}\}"[^>]*clear-btn[^>]*bindtap="clearQuery"/);
  assert.match(SEARCH_WXML, /data-scope="city"[\s\S]{0,40}bindtap="switchScope"/);
  assert.match(SEARCH_WXML, /data-scope="national"[\s\S]{0,40}bindtap="switchScope"/);
  assert.match(SEARCH_WXML, />本城（\{\{cityName\}\}）<\/button>/);
  assert.match(SEARCH_WXML, />全国<\/button>/);
  assert.doesNotMatch(SEARCH_JS, /\?\.|\?\?/);
  assert.doesNotMatch(NEARBY_JS, /\?\.|\?\?/);
});

test('附近页入口行为：搜索入口切到全国搜索，城市入口进入城市页，文案与结构不变', async () => {
  const { page, calls, storage } = await loadNearby();
  assert.equal(page.data.loading, false);
  assert.equal(page.data.cityName, '上海');
  assert.match(NEARBY_WXML, /class="top-bar"[\s\S]*class="city-switch[^"]*"[^>]*bindtap="goCities"[\s\S]*class="search-entry[^"]*"[^>]*bindtap="goSearch"/);
  assert.match(NEARBY_WXML, /<text>搜索门店、盒号或全国<\/text>/);

  page.goSearch();
  assert.equal(storage.get('arkmap:searchScope'), 'national');
  assert.equal(calls.switchTab.length, 1);
  assert.equal(calls.switchTab[0].url, '/pages/search/search');

  page.goCities();
  assert.equal(calls.navigateTo.length, 1);
  assert.equal(calls.navigateTo[0].url, '/pages/cities/cities');

  // 长城市名下入口结构仍保留，城市名由搜索入口相邻区域承载
  page.setData({ cityName: LONG_CITY });
  assert.equal(page.data.cityName, LONG_CITY);
  assert.ok(NEARBY_WXSS.indexOf('.city-switch') < NEARBY_WXSS.indexOf('.search-entry'));
});

test('搜索页切城/全国操作可用：长城市名下范围切换不串城、不改全局城市', async () => {
  const { page, calls } = await loadSearch({ city: 'shanghai' });
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.cityName, '上海');
  page.setData({ cityName: LONG_CITY });
  assert.equal(page.data.cityName, LONG_CITY);

  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  assert.equal(page.data.scope, 'national');
  assert.equal(page.data.stores.length, national.allStores().length);
  assert.equal(page.data.cityName, LONG_CITY, '切换范围不改当前城市名');

  page.switchScope({ currentTarget: { dataset: { scope: 'city' } } });
  assert.equal(page.data.scope, 'city');
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.cityName, LONG_CITY);
  assert.ok(page.data.allStores.length > 0);
  assert.equal(page.data.stores.length, page.data.allStores.length);

  page.goCities();
  assert.equal(calls.navigateTo[calls.navigateTo.length - 1].url, '/pages/cities/cities');
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.cloud.length, 0);
});

test('搜索页非空长中文可清空：完整保留输入、显示清除并重置盒号/城市筛选且不改最近搜索', async () => {
  const { page, wx, storage, calls } = await loadSearch({ city: 'shanghai' });
  assert.equal(page.data.loading, false);
  const writes = spyWrites(wx);
  const totalCityStores = page.data.stores.length;
  const recentKey = 'arkmap:recentSearches';

  // 本城模式：长中文查询完整保留，清除恢复全部本城门店
  page.onInput({ detail: { value: LONG_QUERY } });
  assert.equal(page.data.query, LONG_QUERY, '长中文查询不得被页面截断');
  assert.equal(page.data.query.length, [...LONG_QUERY].length);
  assert.equal(page.data.selectedBox, null);
  page.clearQuery();
  assert.equal(page.data.query, '');
  assert.equal(page.data.stores.length, totalCityStores, '清除后恢复本城全部门店');
  assert.equal(calls.request.length, 0);
  assert.equal(calls.cloud.length, 0);

  // 全国模式带城市筛选：长中文查询后清除会重置结果城市筛选
  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  page.onInput({ detail: { value: '三月兽' } });
  if (page.data.storeCityShow && page.data.storeCityOptions.length > 1) {
    page.onCityChange({ detail: { value: 1 } });
    assert.ok(page.data.storeCityId, '应已选中某个结果城市');
  }
  page.onInput({ detail: { value: LONG_QUERY } });
  assert.equal(page.data.query, LONG_QUERY);
  assert.equal(page.data.storeCityId, '', '变更关键词会清理结果城市筛选');
  page.clearQuery();
  assert.equal(page.data.query, '');
  assert.equal(page.data.storeCityId, '');
  assert.equal(page.data.storeCityIndex, 0);
  assert.equal(
    page.data.storeCityLabel,
    '全部城市（' + page.data.stores.length + '）',
    '清除后城市筛选恢复全部城市'
  );
  assert.equal(page.data.storeCityShow, true, '全国全量结果跨城时可继续选择结果城市');
  assert.equal(page.data.stores.length, national.allStores().length);

  // 盒号模式：长中文查询 + 选中盒号后清除，重置展开并恢复全部盒号
  page.switchScope({ currentTarget: { dataset: { scope: 'city' } } });
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '54.0' } });
  const box54 = page.data.boxes.find((b) => b.box_no === '54.0');
  if (box54) {
    page.selectBox({ currentTarget: { dataset: { id: box54.id } } });
    assert.equal(page.data.selectedBox && page.data.selectedBox.id, box54.id);
  }
  page.onInput({ detail: { value: LONG_QUERY } });
  assert.equal(page.data.query, LONG_QUERY);
  assert.equal(page.data.selectedBox, null);
  assert.equal(page.data.boxStores.length, 0);
  const recentSetsBeforeClear = writes.filter((w) => w.key === recentKey && w.op === 'set').length;
  const recentBeforeClear = JSON.stringify(storage.get(recentKey));
  page.clearQuery();
  assert.equal(page.data.query, '');
  assert.equal(page.data.boxes.length, page.data.allBoxes.length);
  assert.equal(page.data.selectedBox, null);
  assert.equal(page.data.boxStores.length, 0);
  assert.equal(page.data.selectedBoxEmptyNote, '');
  assert.equal(
    writes.filter((w) => w.key === recentKey && w.op === 'set').length,
    recentSetsBeforeClear,
    '清除搜索词不改写最近搜索'
  );
  assert.equal(writes.some((w) => w.key === recentKey && w.op === 'remove'), false);
  assert.equal(JSON.stringify(storage.get(recentKey)), recentBeforeClear);
  assert.deepEqual(
    writes.filter((w) => w.key !== recentKey),
    [],
    '输入与清除不改其他本机存储'
  );
  assert.equal(calls.request.length, 0);
  assert.equal(calls.cloud.length, 0);
});
