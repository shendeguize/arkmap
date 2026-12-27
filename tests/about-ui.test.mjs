import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createWxMock, loadPage } from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MINI = path.resolve(HERE, '../miniprogram');
const WXML = fs.readFileSync(path.join(MINI, 'pages/about/about.wxml'), 'utf8');
const WXSS = fs.readFileSync(path.join(MINI, 'pages/about/about.wxss'), 'utf8');
const JS = fs.readFileSync(path.join(MINI, 'pages/about/about.js'), 'utf8');

function findDataModule() {
  const req = createRequire(import.meta.url);
  const key = Object.keys(req.cache).find((k) => k.endsWith(path.join('miniprogram', 'utils', 'data.js')));
  return key ? req.cache[key].exports : null;
}

test('关于页：主次结构、四个入口与无开发信息', async () => {
  assert.match(WXML, /class="lead">\s*arkmap 是玩家整理的《明日方舟》非官方谷店地图，与鹰角网络及《明日方舟》官方无关。\s*<\/view>/);
  const entries = WXML.match(/class="entry"/g) || [];
  assert.equal(entries.length, 4);
  for (const label of ['隐私政策', '用户协议', '纠错、反馈与撤下', '版权与许可']) {
    assert.ok(WXML.includes(label), `缺少入口：${label}`);
  }
  assert.equal((WXML.match(/class="btn btn-small entry-copy"/g) || []).length, 4);
  assert.match(WXSS, /\.entry button\.btn\.entry-copy\s*\{[^}]*margin:\s*0 0 0 auto;/);
  assert.match(WXSS, /\.entry button\.btn\.entry-copy\s*\{[^}]*flex-shrink:\s*0;/);

  for (const forbidden of [
    /\{\{\s*version\b/,
    /数据版本|数据生成时间|版本号/,
    /社区协作台|正式地图/,
    /内置数据|本地缓存|在线数据|数据包/,
    /GCJ-02|gcj02|坐标精度/,
    /runbook|repoUrl|runbookUrl/,
  ]) {
    assert.doesNotMatch(WXML, forbidden, `关于页不应出现开发信息：${forbidden}`);
  }

  const handlers = [...WXML.matchAll(/bindtap="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(handlers)].sort(), ['clearLocalData', 'copyLink', 'toggleMore']);
  for (const handler of new Set(handlers)) {
    assert.match(JS, new RegExp(`\\b${handler}\\s*\\(`), `缺少事件处理函数 ${handler}`);
  }
});

test('关于页：展开说明精简且保留必要披露', () => {
  const start = WXML.indexOf('wx:if="{{showMore}}"');
  assert.ok(start > 0, '缺少展开区域');
  const block = WXML.slice(WXML.indexOf('>', start) + 1);
  const text = block.replace(/<[^>]+>/g, '').replace(/\{\{[^}]+\}\}/g, '').replace(/\s+/g, '');
  assert.ok(text.length > 0);
  assert.ok(text.length <= 350, `展开总字数应不超过 350，实际 ${text.length}`);
  assert.ok((WXML.match(/class="entry"/g) || []).length === 4, '保留四个链接入口');
});

test('关于页：文案与当前实际行为一致，保留必要披露', () => {
  for (const required of [
    /非官方谷店地图，与鹰角网络及《明日方舟》官方无关/,
    /目击不代表实时库存/,
    /到店前请先确认/,
    /我们不读取你的当前位置/,
    /导航由微信提供/,
    /报料会直接公开在 GitHub/,
    /可能包含所选门店的位置/,
    /请勿填写个人信息/,
    /审核通过后才会更新地图/,
    /为防止重复提交和滥用/,
    /经处理的账号标识/,
    /会删除已选城市、搜索记录和地图缓存/,
    /不会删除公开报料/,
    /纠错/,
    /撤下/,
    /MIT/,
    /CC BY 4\.0/,
    /第三方内容不随本项目许可授权/,
  ]) {
    assert.match(WXML, required, `关于页缺少披露：${required}`);
  }
  for (const stale of [
    /使用我的位置|重新定位|取消定位|定位清除|清除定位坐标|getLocation/,
    /地图上选择地点|从地图选择位置|主动点击|拒绝定位/,
    /进入公开页面，审核通过后公开展示/,
    /审核通过后才可能进入公开地图数据/,
    /最多保留 7 天|7 天|TTL|自动清理/,
    /不会清除定位授权设置/,
    /不保存 OpenID|不收集手机号/,
    /加盐哈希|GCJ-02|wx\.|Token|密钥|环境变量|cloudEnv|repoUrl/,
    /不保存原始账号标识|仅短期保留|实际清理情况以当前运行为准/,
    /不会清除已公开的投稿|也不会修改微信授权设置/,
  ]) {
    assert.doesNotMatch(WXML, stale, `关于页不应保留旧文案或技术细节：${stale}`);
  }
  // 非官方关系与到店前确认只各说一次，且不出现“以现场为准”式矛盾措辞
  assert.equal((WXML.match(/非官方/g) || []).length, 1, '非官方关系只出现一次');
  assert.equal((WXML.match(/官方无关/g) || []).length, 1, '与官方无关只出现一次');
  assert.equal((WXML.match(/到店前/g) || []).length, 1, '到店前确认只出现一次');
  assert.equal((WXML.match(/实时库存/g) || []).length, 1, '库存提示只出现一次');
  assert.doesNotMatch(WXML, /以现场为准/, '不应与“到店前请先确认”语义矛盾');
  const moreStart = WXML.indexOf('wx:if="{{showMore}}"');
  const moreBlock = WXML.slice(moreStart);
  assert.doesNotMatch(moreBlock, /非官方|官方无关|到店前|实时库存/, '展开说明不重复首屏关系与时效声明');
  assert.match(moreBlock, /清理本机数据/);
});

test('公开隐私与内部说明：与无定位版 about 同步，无过时承诺与技术细节', () => {
  const privacyHtml = fs.readFileSync(path.resolve(HERE, '../review/privacy.html'), 'utf8');
  const docsPrivacy = fs.readFileSync(path.resolve(HERE, '../docs/privacy.md'), 'utf8');
  const wechat = fs.readFileSync(path.resolve(HERE, '../docs/wechat-registration.md'), 'utf8');

  for (const required of [/不读取你的当前位置/, /地图选点/, /公开的 GitHub Issue/]) {
    assert.match(privacyHtml, required, `公开隐私页缺少说明：${required}`);
  }
  for (const required of [/直接进入.*公开.*GitHub Issue/, /不保证采纳或展示/, /交由微信提供的地图能力打开/, /短期保留/, /实际清理情况以当前运行为准/]) {
    assert.match(privacyHtml, required, `公开隐私页缺少说明：${required}`);
  }
  for (const stale of [/wx\.getLocation/, /wx\.chooseLocation/, /GCJ-02/, /最多保留 7 天/, /并配置过期清理/, /使用我的位置|重新定位|取消定位/, /在地图上选择地点|从地图选择位置/, /Token|密钥|环境变量|云函数/]) {
    assert.doesNotMatch(privacyHtml, stale, `公开隐私页不应出现：${stale}`);
  }

  for (const required of [/不读取、不保存用户当前位置/, /不调用 `wx\.getLocation`/, /也不调用 `wx\.chooseLocation`/, /wx\.openLocation/, /直接进入公开的 GitHub Issue/, /TTL 索引与真实过期清理尚未验证/, /仅要求地址/, /已移除 `requiredPrivateInfos` 与 `scope\.userLocation`/]) {
    assert.match(docsPrivacy, required, `内部隐私文档缺少说明：${required}`);
  }
  for (const required of [/不得承诺“最多保留 7 天”/, /实际清理.*以.*为准/]) {
    assert.match(docsPrivacy, required, `内部隐私文档缺少限制说明：${required}`);
  }
  for (const stale of [/主动点击“使用我的位置”/, /主动点击“在地图上选择地点”/, /按后台要求申请 `getLocation`/, /仍保留 `requiredPrivateInfos/, /仍要求 `new-store`\/`move` 携带数值经纬度/]) {
    assert.doesNotMatch(docsPrivacy, stale, `内部隐私文档不应保留旧文案：${stale}`);
  }

  for (const required of [/不读取当前位置/, /不调用 `wx\.getLocation` 或 `wx\.chooseLocation`/, /直接进入公开的 GitHub Issue/, /地图导航.*微信/, /TTL 索引.*尚未验证/, /仅要求地址/]) {
    assert.match(wechat, required, `微信注册指引缺少说明：${required}`);
  }
  for (const stale of [/`getLocation` 接口申请短文/, /`chooseLocation` 接口申请短文/, /在地图上选择地点/, /最多保留 7 天/, /仍要求新店\/搬迁坐标/, /仍遗留 `requiredPrivateInfos/]) {
    assert.doesNotMatch(wechat, stale, `微信注册指引不应保留旧文案：${stale}`);
  }
});
test('关于页：不加载数据、不发起请求，复制链接处理成功/失败/缺链接', async () => {
  const mock = createWxMock({});
  const { page, calls, config } = loadPage('pages/about/about.js', { wxMock: mock });
  assert.equal(typeof page.onLoad, 'undefined');
  assert.equal(calls.request.length, 0);
  assert.equal(calls.cloud.length, 0);
  assert.equal(page.data.version, undefined);
  assert.equal(page.data.repoUrl, undefined);
  assert.equal(page.data.runbookUrl, undefined);
  assert.equal(page.data.privacyUrl, config.siteUrl + '/privacy.html');
  assert.equal(page.data.termsUrl, config.siteUrl + '/terms.html');
  assert.equal(page.data.issuesUrl, config.repoUrl + '/issues');
  assert.equal(page.data.licenseUrl, config.repoUrl + '/blob/main/docs/license-data.md');

  page.copyLink({ currentTarget: { dataset: { url: page.data.privacyUrl } } });
  page.copyLink({ currentTarget: { dataset: { url: page.data.licenseUrl } } });
  assert.equal(calls.setClipboardData.length, 2);
  assert.equal(calls.setClipboardData[0].data, config.siteUrl + '/privacy.html');
  assert.equal(calls.setClipboardData[1].data, config.repoUrl + '/blob/main/docs/license-data.md');
  assert.equal(calls.showToast.length, 0);

  mock.wx.setClipboardData = (opts) => {
    calls.setClipboardData.push(opts);
    if (opts.fail) opts.fail({ errMsg: 'setClipboardData:fail' });
  };
  page.copyLink({ currentTarget: { dataset: { url: page.data.issuesUrl } } });
  assert.ok(calls.showToast.some((t) => t.title === '复制失败，请稍后重试'));

  const before = calls.setClipboardData.length;
  page.copyLink({ currentTarget: { dataset: {} } });
  assert.equal(calls.setClipboardData.length, before);
  assert.ok(calls.showToast.some((t) => t.title === '暂无可复制的链接'));

  page.toggleMore();
  assert.equal(page.data.showMore, true);
  page.toggleMore();
  assert.equal(page.data.showMore, false);
});

test('关于页：清理本机数据需确认，覆盖取消、成功与失败态', async () => {
  const storage = {
    'arkmap:currentCity': 'shanghai',
    'arkmap:recentSearches': ['三月兽'],
    'arkmap:manifest': { version: 'v1' },
    'keep:other': '1',
  };
  const mock = createWxMock({ storage });
  const { page, app, storage: store, calls } = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  let modal = null;
  mock.wx.showModal = (opts) => {
    calls.showModal.push(opts);
    modal = opts;
  };

  page.clearLocalData();
  assert.ok(modal);
  assert.equal(modal.title, '清理本机数据');
  modal.success({ confirm: false, cancel: true });
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');
  assert.deepEqual(store.get('arkmap:recentSearches'), ['三月兽']);
  assert.equal(calls.showToast.length, 0);

  page.clearLocalData();
  modal.success({ confirm: true });
  assert.equal(store.has('arkmap:currentCity'), false);
  assert.equal(store.has('arkmap:recentSearches'), false);
  assert.equal(store.has('arkmap:manifest'), false);
  assert.equal(store.get('keep:other'), '1');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal('lastLocation' in app.globalData, false, '清理逻辑不应再读写已移除的定位字段');
  assert.ok(calls.showToast.some((t) => t.title === '已清理本机数据'));

  const dataModule = findDataModule();
  assert.ok(dataModule && typeof dataModule.clearCache === 'function');
  const original = dataModule.clearCache;
  dataModule.clearCache = () => {
    throw new Error('storage failure');
  };
  try {
    page.confirmClearLocalData();
    assert.ok(calls.showToast.some((t) => t.title === '清理失败，请稍后重试'));
  } finally {
    dataModule.clearCache = original;
  }

  mock.wx.showModal = (opts) => {
    calls.showModal.push(opts);
    if (opts.fail) opts.fail({ errMsg: 'showModal:fail' });
  };
  page.clearLocalData();
  assert.ok(calls.showToast.some((t) => t.title === '操作失败，请稍后重试'));
});
