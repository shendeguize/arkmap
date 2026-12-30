// 真实微信开发者工具模拟器冒烟（需已登录 IDE 且已开启自动化端口）。
// 用法：
//   1) cli open --project <repo>
//   2) cli auto --project <repo> --auto-port 9420 --trust-project
//   3) ARKmap_AUTOMATOR_DIR=/tmp/arkmap-automator node tests/wechat-smoke.mjs
// 说明：覆盖附近、城市、搜索、门店详情、来源、关于、投稿 7 页的只读浏览与表单本地交互；
// 不触发真实云函数调用/投稿发布。断言按实际可见数据动态推导，兼容旧版（百联ZX 6 家、
// 52.0 关联 2 家、无 54.0）与新版（含 008/028/051、52.0 关联 3 家、54.0 关联 051）等合法数据版本。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const WS_ENDPOINT = process.env.WECHAT_SMOKE_WS || 'ws://127.0.0.1:9420';
const AUTOMATOR_DIR = process.env.ARKMAP_AUTOMATOR_DIR || '/tmp/arkmap-automator';
const require = createRequire(import.meta.url);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function loadAutomator() {
  for (const base of [AUTOMATOR_DIR, process.cwd()]) {
    try {
      return createRequire(path.join(base, 'noop.js'))('miniprogram-automator');
    } catch (err) {
      // try next location
    }
  }
  throw new Error(
    '未找到 miniprogram-automator：请设置 ARKMAP_AUTOMATOR_DIR 指向独立临时安装目录'
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 4000, interval = 150 } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw lastErr || new Error('waitFor timeout');
}

async function waitForElement(page, selector, timeout) {
  return waitFor(async () => page.$(selector), { timeout });
}

async function waitForPath(mp, expectedPath, timeout = 8000) {
  return waitFor(async () => {
    const current = await mp.currentPage();
    return current.path === expectedPath ? current : null;
  }, { timeout });
}

async function waitForLoaded(page, timeout = 8000) {
  return waitFor(async () => {
    const data = await page.data();
    return data && data.loading === false ? data : null;
  }, { timeout });
}

async function findButtonByText(page, text) {
  const buttons = await page.$$('button');
  for (const button of buttons) {
    if ((await button.text()).trim() === text) return button;
  }
  return null;
}

function normalizeText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

export function buildSmokeExpectations({ stores = [], boxes = [] } = {}) {
  const storeList = Array.isArray(stores) ? stores : [];
  const boxList = Array.isArray(boxes) ? boxes : [];
  const storeIds = new Set(storeList.map((s) => s && s.id).filter(Boolean));
  const zxStoreIds = storeList
    .filter((s) => s && s.mall === '百联ZX创趣场')
    .map((s) => s.id)
    .sort();
  const boxStoreIds = (boxId) =>
    storeList
      .filter((s) => s && Array.isArray(s.box_ids) && s.box_ids.includes(boxId))
      .map((s) => s.id)
      .sort();
  const box54StoreIds = boxStoreIds('box-pass-54');
  return {
    hasExpanded: ['store-sh-008', 'store-sh-028', 'store-sh-051'].some((id) => storeIds.has(id)),
    hasStore008: storeIds.has('store-sh-008'),
    hasStore051: storeIds.has('store-sh-051'),
    store028Visible: storeIds.has('store-sh-028'),
    zxStoreIds,
    zxCount: zxStoreIds.length,
    box52StoreIds: boxStoreIds('box-pass-52'),
    box54StoreIds,
    hasBox54:
      boxList.some((b) => b && (b.box_no === '54.0' || b.id === 'box-pass-54')) ||
      box54StoreIds.length > 0,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch (err) {
    return false;
  }
}

async function main() {
  const automator = loadAutomator();
  const mp = await automator.connect({ wsEndpoint: WS_ENDPOINT });
  const logs = [];
  const errors = [];
  mp.on('console', (entry) => logs.push(entry));
  mp.on('exception', (entry) => errors.push(entry));
  const results = [];
  const check = (name, detail) => {
    results.push({ name, detail });
    console.log('[smoke] ok - ' + name + (detail ? ' :: ' + detail : ''));
  };

  try {
    // 1. 附近页：卡片不展示核验日期，保留目击数量与时效提示
    let page = await mp.currentPage();
    if (page.path !== 'pages/nearby/nearby') {
      await mp.switchTab('/pages/nearby/nearby');
    }
    page = await waitForPath(mp, 'pages/nearby/nearby');
    const nearby = await waitForLoaded(page);
    assert.equal(nearby.error, '');
    assert.equal(nearby.cityName, '上海');
    assert.ok(nearby.totalCount >= 30, '门店总数应 >= 30');
    assert.ok(['remote', 'cache', 'bundled'].includes(nearby.source), '数据来源应为已知值');
    assert.match(nearby.updatedAt, DATE_RE, '更新时间应只展示日期');
    assert.equal(nearby.visibleCount, nearby.stores.length);
    const cityName = await page.$('.city-name');
    assert.ok(cityName, '附近页应展示城市切换入口');
    assert.equal(normalizeText(await cityName.text()), '上海');
    assert.ok(await page.$('.search-entry'), '附近页应展示搜索入口');
    assert.equal(await page.$('.locate-hint'), null, '无定位版不应展示定位用途提示');
    assert.equal(await page.$('.locate-row'), null, '无定位版不应展示定位按钮');
    const nearbyRoot = await page.$('.page');
    const nearbyText = normalizeText(await nearbyRoot.text());
    assert.ok(
      !/使用我的位置|重新定位|取消定位|定位中|仅用于在本机|计算距离/.test(nearbyText),
      '附近页不应出现定位/距离文案'
    );
    assert.ok(!nearbyText.includes('距离'), '附近页不应展示距离筛选或距离文案');
    const mallChips = await page.$$('.filter-bar .chip');
    assert.ok(mallChips.length >= 2, '附近页应提供等级/商圈/已核实筛选');
    const chipTexts = await Promise.all(mallChips.map(async (c) => normalizeText(await c.text())));
    assert.ok(chipTexts.includes('全部商圈'), '应提供“全部商圈”手选筛选项');
    assert.ok(chipTexts.includes('多来源或已核实'), '应保留已核实筛选');
    const riskNote = await page.$('.risk-note');
    assert.ok(riskNote, '附近页应展示时效提示');
    assert.ok(normalizeText(await riskNote.text()).includes('以上记录非实时库存，到店前请先确认'));
    const nearRoot = await page.$('.page');
    const nearPageText = normalizeText(await nearRoot.text());
    assert.ok(!nearPageText.includes('核验日期'), '附近页不展示核验日期');
    assert.ok(!nearPageText.includes('数据版本'), '附近页不展示数据版本');
    const nearCards = await page.$$('.store-card');
    const nearTexts = await Promise.all(
      nearCards.map(async (c) => normalizeText(await c.text()))
    );
    assert.equal(nearTexts.length, nearby.stores.length);
    assert.ok(
      nearTexts.every((t) => !t.includes('核验日期')),
      '每张附近门店卡片都不应展示核验日期'
    );
    assert.ok(
      nearTexts.every((t) => !/undefined|null|NaN/.test(t)),
      '卡片不应出现 undefined/null/NaN'
    );
    const nearStore050 = nearby.stores.find((s) => s.id === 'store-sh-050');
    assert.ok(nearStore050, '附近数据应包含 store-sh-050');
    assert.ok(nearStore050.observation_count >= 2, '漫魂应至少有 2 条记录');
    const card050 = nearTexts.find((t) => t.includes('漫魂（迪美M³店）'));
    assert.ok(card050, '应展示漫魂（迪美M³店）卡片');
    assert.ok(
      card050.includes(`${nearStore050.observation_count} 条记录`),
      '附近卡片应展示记录数量'
    );
    check(
      '附近页',
      `path=${page.path} city=${normalizeText(await cityName.text())} 可见=${nearby.visibleCount}/${nearby.totalCount} source=${nearby.source} version=${nearby.version} updatedAt=${nearby.updatedAt} 定位入口=无 商圈筛选=${chipTexts.filter((t) => t !== '全部商圈').length}`
    );
    check('附近页-卡片时效', `卡片=${nearTexts.length} 050=${card050.slice(-80)} 核验日期=不展示`);

    // 1b. 门店详情：核验日期与来源日期仅在详情展示，来源可折叠
    page = await mp.navigateTo('/pages/store/store?id=store-sh-050');
    page = await waitForPath(mp, 'pages/store/store');
    const detail050 = await waitForLoaded(page);
    assert.equal(detail050.error, '');
    assert.match(detail050.verifyDateText, DATE_RE, '详情应展示核验日期');
    assert.notEqual(detail050.verifyDateText, '未知');
    assert.match(detail050.updatedText, DATE_RE);
    assert.ok(detail050.observations.length > 0);
    assert.equal(
      detail050.observations.length,
      nearStore050.observation_count,
      '详情目击数应与附近列表一致'
    );
    assert.ok(
      detail050.observations.every((o) => o.freshnessLabel !== '超过 30 天，历史信息'),
      '8～30 天目击不应标成历史'
    );
    assert.ok(detail050.observations.every((o) => DATE_RE.test(o.observedText)));
    assert.ok(detail050.sources.length > 0);
    assert.ok(detail050.sources.some((s) => s.publishedText === '未知'), '缺发布日期来源应标未知');
    assert.ok(detail050.sources.every((s) => DATE_RE.test(s.accessedText)));
    const detail050Root = await page.$('.page');
    const detail050Text = normalizeText(await detail050Root.text());
    assert.ok(
      detail050Text.includes(`最近核对 ${detail050.verifyDateText}`),
      '详情应展示最近核对日期'
    );
    assert.ok(
      detail050Text.includes(`核验日期 ${detail050.sources[0].accessedText}`),
      '详情来源应展示核验日期'
    );
    assert.ok(!/undefined|null|NaN/.test(detail050Text), '详情渲染不应出现 undefined/null/NaN');
    if (detail050.sources.length > 2) {
      assert.equal(detail050.showAllSources, false, '来源默认折叠');
      await waitFor(async () => (await page.$$('.source-item')).length === 2, { timeout: 3000 });
      const foldLink = await waitForElement(page, '.fold-link');
      const foldText = normalizeText(await foldLink.text());
      assert.ok(
        foldText.includes(`查看全部 ${detail050.sources.length} 条来源`),
        '折叠入口应显示来源总数'
      );
      await foldLink.tap();
      await waitFor(async () => (await page.data('showAllSources')) === true, { timeout: 3000 });
      await waitFor(
        async () => (await page.$$('.source-item')).length === detail050.sources.length,
        { timeout: 3000 }
      );
      await (await page.$('.fold-link')).tap();
      await waitFor(async () => (await page.data('showAllSources')) === false, { timeout: 3000 });
    }
    check(
      '门店详情-时效',
      `id=store-sh-050 核验=${detail050.verifyDateText} 更新=${detail050.updatedText} 目击=${detail050.observations.map((o) => o.observedText + '/' + o.freshnessLabel).join('|')} 来源=${detail050.sources.length}`
    );
    await mp.navigateBack();
    page = await waitForPath(mp, 'pages/nearby/nearby');
    await waitForLoaded(page);

    // 1c. 附近页同址聚合：百联ZX 聚合同址门店（旧版 6 家；新版含 008/051 为 8 家），
    // 真实 markertap 展开门店选择、点选进详情、筛选联动、回页恢复、单店标记直达
    {
      const nearData = await page.data();
      const expectations = buildSmokeExpectations({ stores: nearData.stores });
      assert.equal(nearData.markerGroups.length, nearData.markers.length, '标记与聚合组一一对应');
      assert.ok(nearData.markerGroups.length < nearData.stores.length, '同址门店应聚合为更少标记');
      const zxGroup = nearData.markerGroups.find(
        (g) => g.title === '百联ZX创趣场' && g.count === expectations.zxCount
      );
      assert.ok(
        zxGroup,
        `百联ZX ${expectations.zxCount} 家应聚合同一位置`
      );
      assert.deepEqual(
        zxGroup.stores.map((s) => s.id).sort(),
        expectations.zxStoreIds,
        '聚合组应包含当前可见的百联ZX 门店'
      );
      // 新版数据：008 摩多摩多、051 AKIBA GO 可见且同址聚合；旧版允许不含
      if (expectations.hasStore008) {
        assert.ok(expectations.zxStoreIds.includes('store-sh-008'), '新版百联ZX 应包含 store-sh-008');
      }
      if (expectations.hasStore051) {
        assert.ok(expectations.zxStoreIds.includes('store-sh-051'), '新版百联ZX 应包含 store-sh-051');
      }
      // 静安 028 可见（旧版可能缺失）
      if (expectations.store028Visible) {
        assert.ok(
          nearData.stores.some((s) => s.id === 'store-sh-028'),
          '新版附近数据应包含静安大悦城 store-sh-028'
        );
        assert.ok(
          nearData.mallFilters.some((f) => f.value === '静安大悦城（南座）'),
          '新版应提供静安大悦城南座商圈筛选项'
        );
      }
      const zxCount = expectations.zxCount;
      const zxMarker = nearData.markers.find((m) => m.id === zxGroup.id);
      assert.ok(zxMarker, '应存在对应聚合标记');
      assert.equal(zxMarker.label && zxMarker.label.content, String(zxCount), '聚合标记应展示门店数量');
      assert.ok(
        zxMarker.callout && zxMarker.callout.content.includes(`${zxCount}家门店`),
        '聚合气泡应提示门店数'
      );
      const mapEl = await waitForElement(page, 'map');
      assert.ok(mapEl, '附近页应渲染地图组件');
      // 真实 markertap 事件（detail.markerId）：展开门店选择，不直接跳转
      await mapEl.trigger('markertap', { markerId: zxGroup.id });
      const opened = await waitFor(async () => {
        const d = await page.data();
        return d.groupPanelOpen && d.selectedGroup ? d : null;
      }, { timeout: 3000 });
      assert.equal((await mp.currentPage()).path, 'pages/nearby/nearby', '多店标记不应直接进入门店详情');
      assert.equal(opened.selectedGroup.count, zxCount, `门店选择应展示 ${zxCount} 家`);
      assert.equal(opened.selectedGroup.title, '百联ZX创趣场');
      const panel = await waitForElement(page, '.group-panel');
      const panelText = normalizeText(await panel.text());
      assert.ok(
        panelText.includes(`百联ZX创趣场 · ${zxCount} 家门店`),
        '面板标题应展示商圈与门店数'
      );
      assert.ok(panelText.includes('收起'), '面板应可收起');
      const groupItems = await page.$$('.group-item');
      assert.equal(groupItems.length, zxCount, `门店选择应逐家列出 ${zxCount} 家门店`);
      const groupItemTexts = await Promise.all(
        groupItems.map(async (el) => normalizeText(await el.text()))
      );
      assert.ok(
        groupItemTexts.every((t) => /[0-9]+F|B[0-9]+|待确认/.test(t)),
        '门店选择应展示楼层信息'
      );
      // 点选聚合内门店 -> 进入单店详情
      const firstStore = zxGroup.stores[0];
      await groupItems[0].tap();
      const detailFromGroup = await waitForPath(mp, 'pages/store/store');
      const groupDetail = await waitForLoaded(detailFromGroup);
      assert.equal(groupDetail.error, '');
      assert.equal(groupDetail.id, firstStore.id, '点选聚合门店应进入对应门店详情');
      assert.ok(groupDetail.store && groupDetail.store.name === firstStore.name);
      const groupDetailTitle = await waitForElement(detailFromGroup, '.store-title');
      assert.equal(normalizeText(await groupDetailTitle.text()), firstStore.name);
      assert.match(groupDetail.verifyDateText, DATE_RE, '聚合点选详情应展示核验日期');
      // 返回附近页：重新加载后关闭旧门店选择，筛选与聚合仍正确
      await mp.navigateBack();
      page = await waitForPath(mp, 'pages/nearby/nearby');
      const backData = await waitForLoaded(page);
      assert.equal(backData.groupPanelOpen, false, '返回附近页后应关闭旧门店选择');
      assert.equal(
        backData.markerGroups.find((g) => g.title === '百联ZX创趣场').count,
        zxCount
      );
      // 商圈筛选：百联ZX 只剩 1 个聚合标记（当前可见全部门店）
      const mallChipsAgain = await page.$$('.filter-bar .chip');
      let zxChip = null;
      for (const chip of mallChipsAgain) {
        if (normalizeText(await chip.text()) === '百联ZX创趣场') {
          zxChip = chip;
          break;
        }
      }
      assert.ok(zxChip, '应存在百联ZX创趣场商圈筛选项');
      await zxChip.tap();
      const filtered = await waitFor(async () => {
        const d = await page.data();
        return d.mallFilter === '百联ZX创趣场' && d.loading === false ? d : null;
      }, { timeout: 3000 });
      assert.equal(filtered.visibleCount, zxCount, `百联ZX 筛选后应显示 ${zxCount} 家`);
      assert.equal(filtered.markerGroups.length, 1, '百联ZX 筛选后应只有 1 个聚合标记');
      assert.equal(filtered.markerGroups[0].count, zxCount);
      // 筛选后点聚合标记展开，再切换筛选应关闭门店选择
      const mapEl2 = await waitForElement(page, 'map');
      await mapEl2.trigger('markertap', { markerId: filtered.markerGroups[0].id });
      await waitFor(async () => (await page.data('groupPanelOpen')) === true, { timeout: 3000 });
      const clearLink = await waitForElement(page, '.filter-bar .link');
      await clearLink.tap();
      const cleared = await waitFor(async () => {
        const d = await page.data();
        return d.mallFilter === 'all' && d.loading === false ? d : null;
      }, { timeout: 3000 });
      assert.equal(cleared.groupPanelOpen, false, '切换筛选应关闭门店选择');
      assert.equal(cleared.visibleCount, cleared.totalCount, '清除筛选后应恢复全部门店');
      // 单店标记：真实 markertap 直达门店详情
      const singleGroup = cleared.markerGroups.find((g) => g.count === 1);
      assert.ok(singleGroup, '应存在单店标记');
      const mapEl3 = await waitForElement(page, 'map');
      await mapEl3.trigger('markertap', { markerId: singleGroup.id });
      const singleDetailPage = await waitForPath(mp, 'pages/store/store');
      const singleDetail = await waitForLoaded(singleDetailPage);
      assert.equal(singleDetail.error, '');
      assert.equal(singleDetail.id, singleGroup.stores[0].id, '单店标记应直达对应门店详情');
      assert.ok(singleDetail.store && singleDetail.store.name === singleGroup.title);
      await mp.navigateBack();
      page = await waitForPath(mp, 'pages/nearby/nearby');
      await waitForLoaded(page);
      check(
        '附近页-同址聚合',
        `聚合组=${nearData.markerGroups.length}/${nearData.markers.length} 百联ZX=${zxGroup.count}家 门店选择=${groupItems.length}项 点选详情=${firstStore.id} 筛选后聚合=1/${zxCount} 单店直达=${singleGroup.stores[0].id}`
      );
    }

    // 2. 城市页：仅保留切换与刷新，不展示版本/数据来源
    const citySwitch = await page.$('.city-switch');
    assert.ok(citySwitch, '附近页应可进入城市页');
    await citySwitch.tap();
    const citiesPage = await waitForPath(mp, 'pages/cities/cities');
    const citiesData = await waitForLoaded(citiesPage);
    assert.equal(citiesData.error, '');
    assert.ok(citiesData.cities.length >= 1);
    assert.ok(citiesData.cities.some((c) => c.name === '上海' && c.isCurrent));
    assert.equal(citiesData.version, undefined, '城市页不再展示版本');
    assert.equal(citiesData.source, undefined, '城市页不再展示数据来源');
    const cityCards = await citiesPage.$$('.city-card');
    assert.ok(cityCards.length >= 1);
    const cityTexts = await Promise.all(
      cityCards.map(async (c) => normalizeText(await c.text()))
    );
    assert.ok(
      cityTexts.some((t) => t.includes('上海') && /家门店/.test(t) && /更新于 \d{4}-\d{2}-\d{2}/.test(t)),
      '城市卡应展示门店数与更新日期'
    );
    const citiesText = normalizeText(await (await citiesPage.$('.page')).text());
    assert.ok(!citiesText.includes('数据版本'), '城市页不展示数据版本');
    const citiesButtons = (
      await Promise.all((await citiesPage.$$('button')).map(async (b) => normalizeText(await b.text())))
    ).filter(Boolean);
    assert.ok(citiesButtons.includes('刷新城市列表'));
    check(
      '城市页',
      `path=${citiesPage.path} 城市=${citiesData.cities.map((c) => c.name + '/' + c.storeCount + '/' + c.updatedAt).join('|')}`
    );
    await mp.navigateBack();
    page = await waitForPath(mp, 'pages/nearby/nearby');
    await waitForLoaded(page);

    // 3. 搜索页（按门店）——tab 页会保留上次状态，先用页面按钮重置模式与查询词
    await mp.switchTab('/pages/search/search');
    page = await waitForPath(mp, 'pages/search/search');
    const searchInitial = await waitForLoaded(page);
    assert.equal(searchInitial.error, '');
    const resetButtons = await page.$$('.mode-row .btn');
    assert.equal(resetButtons.length, 2);
    await resetButtons[0].tap();
    await waitFor(async () => (await page.data('mode')) === 'store', { timeout: 3000 });
    const clearBtn = await page.$('.clear-btn');
    if (clearBtn) {
      await clearBtn.tap();
      await waitFor(async () => (await page.data('query')) === '', { timeout: 3000 });
    }
    assert.equal(await page.data('mode'), 'store');
    assert.equal(await page.data('query'), '');
    const searchInput = await page.$('.search-input');
    assert.ok(searchInput, '应存在搜索输入框');
    await searchInput.input('三月兽');
    await waitFor(async () => (await page.data('query')) === '三月兽', { timeout: 3000 });
    const storeHits = await page.data('stores');
    assert.ok(storeHits.length >= 1, '搜索“三月兽”应命中门店');
    assert.ok(storeHits[0].name.includes('三月兽'));
    const searchText = normalizeText(await (await page.$('.page')).text());
    assert.ok(!searchText.includes('核验日期'), '搜索页不展示核验日期');
    const searchCards = await page.$$('.store-card');
    assert.equal(searchCards.length, storeHits.length);
    const searchCardTexts = await Promise.all(
      searchCards.map(async (c) => normalizeText(await c.text()))
    );
    assert.ok(
      searchCardTexts.every((t) => !t.includes('核验日期') && !/undefined|null|NaN/.test(t)),
      '搜索门店卡片不应展示核验日期'
    );
    assert.ok(
      searchCardTexts.every((t) => /条记录|暂无记录/.test(t)),
      '搜索门店卡片应展示记录数量'
    );
    check(
      '搜索页-门店',
      `path=${page.path} 查询=三月兽 命中=${storeHits.length} 首条=${storeHits[0].name} 核验日期=不展示`
    );

    // 4. 门店详情（核验日期仅在详情展示）
    const firstCard = await waitForElement(page, '.card-press');
    assert.ok(firstCard, '应存在门店卡片');
    await firstCard.tap();
    page = await waitForPath(mp, 'pages/store/store');
    const store = await waitForLoaded(page);
    assert.equal(store.error, '');
    assert.equal(store.id, 'store-sh-001');
    assert.ok(store.store && store.store.name.includes('三月兽'));
    const storeTitle = await page.$('.store-title');
    assert.ok(storeTitle, '详情页应使用 .store-title');
    assert.equal(normalizeText(await storeTitle.text()), store.store.name);
    assert.match(store.verifyDateText, DATE_RE, '详情应展示核验日期');
    assert.match(store.updatedText, DATE_RE);
    assert.ok(store.observations.every((o) => DATE_RE.test(o.observedText)));
    assert.ok(store.observations.some((o) => o.freshnessLabel === '超过 30 天，历史信息'));
    assert.ok(store.sources.every((s) => DATE_RE.test(s.accessedText)));
    const storeText = normalizeText(await (await page.$('.page')).text());
    assert.ok(storeText.includes(`最近核对 ${store.verifyDateText}`), '详情展示最近核对日期');
    assert.ok(
      store.sources.every((s) => storeText.includes(`核验日期 ${s.accessedText}`)),
      '详情来源展示核验日期'
    );
    assert.ok(!/undefined|null|NaN/.test(storeText), '详情渲染不应出现 undefined/null/NaN');
    check(
      '门店详情',
      `path=${page.path} id=${store.id} 名称=${normalizeText(await storeTitle.text())} 目击=${store.observations.length} 来源=${store.sources.length} 盒号=${store.boxes.length} 核验=${store.verifyDateText}`
    );

    // 4b. 门店详情：模玩熊（store-sh-002）历史目击保留客观信息，不展示品质背书
    await mp.navigateBack();
    page = await waitForPath(mp, 'pages/search/search');
    await waitForLoaded(page);
    page = await mp.navigateTo('/pages/store/store?id=store-sh-002');
    page = await waitForPath(mp, 'pages/store/store');
    const detail002 = await waitForLoaded(page);
    assert.equal(detail002.error, '');
    assert.equal(detail002.id, 'store-sh-002');
    assert.ok(detail002.store && detail002.store.name === '模玩熊（Kuma Toys）');
    const store002Title = await page.$('.store-title');
    assert.ok(store002Title, '模玩熊详情页应使用 .store-title');
    assert.equal(normalizeText(await store002Title.text()), '模玩熊（Kuma Toys）');
    assert.equal(detail002.notesText, '', '采集/整理备注不得展示');
    assert.equal(detail002.statusLabel, '上次核对时在营', '状态应限定为上次核对时');
    assert.equal(detail002.observations.length, 1, '应保留 1 条历史目击');
    const obs002 = detail002.observations[0];
    assert.equal(obs002.observedText, '2024-09-12', '应保留原始目击日期');
    assert.equal(obs002.freshnessLabel, '超过 30 天，历史信息', '历史目击应标注历史信息');
    assert.equal(obs002.sourceTypeLabel, '公开笔记/攻略');
    assert.equal(obs002.source_title, '🎉上海明日方舟吃谷全攻略🎉');
    assert.equal(obs002.notesText, '', '宣传评价不得展示');
    const detail002Root = await page.$('.page');
    const detail002Text = normalizeText(await detail002Root.text());
    assert.ok(detail002Text.includes('目击记录'), '应使用“目击记录”标题');
    assert.ok(!detail002Text.includes('近期目击'), '历史目击不应标为近期目击');
    assert.ok(detail002Text.includes('目击日期 2024-09-12'), '详情应展示目击日期');
    assert.ok(detail002Text.includes('超过 30 天，历史信息'), '详情应展示历史时效标签');
    assert.ok(detail002Text.includes('上次核对时在营'), '详情应展示限定后的门店状态');
    assert.ok(detail002Text.includes('状态非实时，到店前请先确认'), '详情应保留到店前确认提示');
    assert.ok(
      !/品质有保障|原价谷子|商家背书|品质背书/.test(detail002Text),
      '详情不得展示品质/宣传背书'
    );
    assert.ok(!/undefined|null|NaN/.test(detail002Text), '模玩熊详情渲染不应出现 undefined/null/NaN');
    check(
      '门店详情-模玩熊历史',
      `id=${detail002.id} 名称=${normalizeText(await store002Title.text())} 目击=${obs002.observedText}/${obs002.freshnessLabel} 状态=${detail002.statusLabel} 品质背书=不展示`
    );
    await mp.navigateBack();
    page = await waitForPath(mp, 'pages/search/search');
    await waitForLoaded(page);

    // 5. 返回搜索页（盒号模式）
    const modeButtons = await page.$$('.mode-row .btn');
    assert.equal(modeButtons.length, 2);
    await modeButtons[1].tap();
    await waitFor(async () => (await page.data('mode')) === 'box', { timeout: 3000 });
    assert.equal(await page.data('mode'), 'box');
    const clearBoxBtn = await page.$('.clear-btn');
    if (clearBoxBtn) {
      await clearBoxBtn.tap();
      await waitFor(async () => (await page.data('query')) === '', { timeout: 3000 });
    }
    await (await page.$('.search-input')).input('52.0');
    await waitFor(async () => (await page.data('query')) === '52.0', { timeout: 3000 });
    const boxes = await page.data('boxes');
    assert.ok(boxes.length >= 1, '搜索盒号 52.0 应命中');
    const boxCards52Before = await page.$$('.box-card');
    assert.equal(
      boxCards52Before.length,
      boxes.length,
      '52.0 盒号卡片渲染数应与命中数一致，每个盒号只展示一张卡'
    );
    const boxCard = await waitForElement(page, '.card-press');
    assert.ok(boxCard, '应存在盒号卡片');
    assert.ok(!normalizeText(await boxCard.text()).includes('核验日期'));
    await boxCard.tap();
    await waitFor(async () => (await page.data('selectedBox')) != null, { timeout: 3000 });
    const selectedBox = await page.data('selectedBox');
    const boxStores = await page.data('boxStores');
    assert.ok(selectedBox && selectedBox.name.includes('52.0'));
    assert.ok(boxStores.length >= 1);
    const boxStoresData = await page.data();
    const allStores = boxStoresData.allStores || [];
    const allBoxes = boxStoresData.allBoxes || [];
    const boxExpectations = buildSmokeExpectations({ stores: allStores, boxes: allBoxes });
    assert.ok(boxExpectations.box52StoreIds.length >= 1, '52.0 应至少关联 1 家可见门店');
    assert.deepEqual(
      boxStores.map((s) => s.id).sort(),
      boxExpectations.box52StoreIds,
      '52.0 关联门店应与可见门店数据一致'
    );
    if (boxExpectations.store028Visible) {
      assert.ok(
        boxStores.some((s) => s.id === 'store-sh-028'),
        '新版 52.0 关联门店应包含静安大悦城 store-sh-028'
      );
    }
    const boxCards52 = await page.$$('.box-card');
    assert.equal(boxCards52.length, boxes.length, '52.0 展开后卡片数不变');
    const selectedCard52 = await page.$$('.box-card.selected-box');
    assert.equal(selectedCard52.length, 1, '52.0 展开态应复用原盒号卡片，避免出现重复卡片');
    const selectedBoxEl = await waitForElement(page, '.selected-box');
    assert.ok(selectedBoxEl, '应展示盒号关联门店区块');
    const box52CardText = normalizeText(await (await page.$('.box-card')).text());
    assert.equal((box52CardText.match(/盒号 52\.0/g) || []).length, 1, '52.0 盒号标题只展示一次');
    assert.equal((box52CardText.match(/已发售/g) || []).length, 1, '52.0 状态只展示一次');
    assert.equal((box52CardText.match(/收起/g) || []).length, 1, '52.0 收起动作只展示一次');
    assert.ok(!box52CardText.includes('查看相关门店 →'), '52.0 展开后应隐藏门店入口动作');
    const box52StoreEls = await page.$$('.box-store');
    assert.equal(box52StoreEls.length, boxStores.length, '52.0 关联门店渲染数应与数据一致');
    assert.ok(
      !normalizeText(await selectedBoxEl.text()).includes('核验日期'),
      '盒号关联门店不展示核验日期'
    );
    const collapse52Btn = await findButtonByText(page, '收起');
    assert.ok(collapse52Btn, '52.0 展开卡片应存在收起按钮');
    await collapse52Btn.tap();
    await waitFor(async () => (await page.data('selectedBox')) == null, { timeout: 3000 });
    assert.equal((await page.$$('.selected-box')).length, 0, '52.0 收起后不应保留选中卡');
    assert.equal((await page.$$('.box-store')).length, 0, '52.0 收起后不应展示关联门店');
    assert.equal((await page.$$('.box-card')).length, boxes.length, '52.0 收起后卡片数不变');
    const box52Link = await page.$('.box-card .box-link');
    assert.ok(box52Link, '52.0 收起后应恢复门店入口动作');
    await (await page.$('.box-card')).tap();
    await waitFor(async () => (await page.data('selectedBox')) != null, { timeout: 3000 });
    assert.equal((await page.$$('.box-card.selected-box')).length, 1, '52.0 重新展开仍复用原卡');
    check(
      '搜索页-盒号',
      `mode=box 查询=52.0 命中=${boxes.length} 选中=${selectedBox.name} 关联门店=${boxStores.length}(${boxStores.map((s) => s.id).join('/')}) 卡片=${boxCards52.length} 展开收起=正常 核验日期=不展示`
    );

    // 5b. 盒号 54.0：新版目录存在时，应关联 store-sh-051（AKIBA GO B1）；旧版无 54.0 时明确跳过
    if (boxExpectations.hasBox54) {
      const clear54Btn = await page.$('.clear-btn');
      if (clear54Btn) {
        await clear54Btn.tap();
        await waitFor(async () => (await page.data('query')) === '', { timeout: 3000 });
      }
      assert.equal((await page.$$('.box-card')).length, allBoxes.length, '清空搜索词后应展示全部盒号卡片');
      await (await page.$('.search-input')).input('54.0');
      await waitFor(async () => (await page.data('query')) === '54.0', { timeout: 3000 });
      const boxes54 = await page.data('boxes');
      assert.ok(boxes54.length >= 1, '搜索盒号 54.0 应命中');
      assert.equal((await page.$$('.box-card')).length, boxes54.length, '54.0 命中几个盒号只渲染几张卡');
      const box54Card = await waitForElement(page, '.card-press');
      assert.ok(box54Card, '应存在 54.0 盒号卡片');
      await box54Card.tap();
      await waitFor(async () => (await page.data('selectedBox')) != null, { timeout: 3000 });
      const selectedBox54 = await page.data('selectedBox');
      const box54Stores = await page.data('boxStores');
      assert.ok(selectedBox54 && selectedBox54.name.includes('54.0'));
      assert.ok(box54Stores.length >= 1, '54.0 应至少关联 1 家门店');
      assert.deepEqual(
        box54Stores.map((s) => s.id).sort(),
        boxExpectations.box54StoreIds,
        '54.0 关联门店应与可见门店数据一致'
      );
      assert.ok(
        box54Stores.some((s) => s.id === 'store-sh-051'),
        '54.0 关联门店应包含 store-sh-051（AKIBA GO B1）'
      );
      assert.equal((await page.$$('.box-card')).length, boxes54.length, '54.0 展开后只保留原卡片');
      assert.equal((await page.$$('.box-card.selected-box')).length, 1, '54.0 选中卡应为原卡原位展开');
      const search54Text = normalizeText(await (await page.$('.page')).text());
      assert.equal((search54Text.match(/盒号 54\.0/g) || []).length, 1, '54.0 标题只应出现一次');
      assert.equal((search54Text.match(/已发售/g) || []).length, 1, '54.0 状态只应出现一次');
      assert.equal((search54Text.match(/收起/g) || []).length, 1, '54.0 收起动作只应出现一次');
      assert.ok(!search54Text.includes('查看相关门店 →'), '54.0 展开后应隐藏门店入口动作');
      assert.equal((await page.$$('.box-store')).length, box54Stores.length, '54.0 关联门店应逐家展示');
      assert.equal(
        (await page.$$('.selected-box .box-store')).length,
        box54Stores.length,
        '54.0 关联门店应位于展开的原卡内'
      );
      const collapse54Btn = await findButtonByText(page, '收起');
      assert.ok(collapse54Btn, '54.0 展开卡片应存在收起按钮');
      await collapse54Btn.tap();
      await waitFor(async () => (await page.data('selectedBox')) == null, { timeout: 3000 });
      assert.equal((await page.$$('.box-card')).length, boxes54.length, '54.0 收起后卡片数不变');
      assert.equal((await page.$$('.selected-box')).length, 0, '54.0 收起后不保留选中卡');
      assert.equal((await page.$$('.box-store')).length, 0, '54.0 收起后不展示关联门店');
      assert.ok(await page.$('.box-card .box-link'), '54.0 收起后恢复门店入口动作');
      const clear54AfterBtn = await page.$('.clear-btn');
      assert.ok(clear54AfterBtn, '54.0 搜索词下应存在清除按钮');
      await clear54AfterBtn.tap();
      await waitFor(async () => (await page.data('query')) === '', { timeout: 3000 });
      const cleared54 = await page.data();
      assert.equal(cleared54.boxes.length, allBoxes.length, '清空后恢复全部盒号');
      assert.equal(cleared54.selectedBox, null, '清空后重置展开状态');
      assert.equal((await page.$$('.box-card')).length, allBoxes.length, '清空后卡片列表与全部盒号一致');
      check(
        '搜索页-盒号54.0',
        `mode=box 查询=54.0 命中=${boxes54.length} 选中=${selectedBox54.name} 关联门店=${box54Stores.length}(${box54Stores.map((s) => s.id).join('/')}) 卡片=1 展开收起=正常 清空=正常`
      );
    } else {
      console.log('[smoke] skip - 搜索页-盒号54.0 :: 当前数据版本无 54.0 目录条目');
    }

    // 6. 来源页：统计与分级说明在“更多说明”中折叠
    await mp.switchTab('/pages/sources/sources');
    page = await waitForPath(mp, 'pages/sources/sources');
    let sourcesData = await waitForLoaded(page);
    assert.equal(sourcesData.error, '');
    assert.ok(sourcesData.storeCount >= 30);
    assert.ok(sourcesData.observationCount >= 1);
    assert.match(sourcesData.updatedAt, DATE_RE);
    assert.equal(sourcesData.version, undefined, '来源页不再展示版本');
    assert.equal(sourcesData.source, undefined, '来源页不再展示数据来源');
    const sourcesMore = await waitForElement(page, '.more-head');
    if (sourcesData.showMore) {
      await sourcesMore.tap();
      await waitFor(async () => (await page.data('showMore')) === false, { timeout: 3000 });
      sourcesData = await page.data();
    }
    assert.equal(sourcesData.showMore, false, '来源页统计默认折叠');
    const sourcesCollapsedText = normalizeText(await (await page.$('.page')).text());
    const statsText = `${sourcesData.storeCount} 家门店 · ${sourcesData.observationCount} 条记录`;
    assert.ok(!sourcesCollapsedText.includes(statsText), '折叠时不应展示来源统计');
    assert.ok(sourcesCollapsedText.includes('如何判断可信度'));
    assert.ok(sourcesCollapsedText.includes('已核实'));
    assert.ok(sourcesCollapsedText.includes('社区反馈（多来源）'));
    assert.ok(sourcesCollapsedText.includes('单来源'));
    assert.ok(sourcesCollapsedText.includes('不等于现在有现货'));
    assert.ok(sourcesCollapsedText.includes('到店前请先确认'));
    assert.ok(sourcesCollapsedText.includes(`更新于 ${sourcesData.updatedAt}`));
    assert.ok(!sourcesCollapsedText.includes('数据版本'), '来源页不展示数据版本');
    await (await page.$('.more-head')).tap();
    await waitFor(async () => (await page.data('showMore')) === true, { timeout: 3000 });
    const sourcesExpandedText = normalizeText(await (await page.$('.page')).text());
    assert.ok(sourcesExpandedText.includes(statsText), '展开后应展示来源统计');
    assert.ok(sourcesExpandedText.includes('记录时效分级'));
    assert.ok(sourcesExpandedText.includes('复制隐私政策链接'));
    assert.ok(sourcesExpandedText.includes('复制用户协议链接'));
    assert.ok(sourcesExpandedText.includes('复制数据许可链接'));
    await (await page.$('.more-head')).tap();
    await waitFor(async () => (await page.data('showMore')) === false, { timeout: 3000 });
    check(
      '来源页',
      `path=${page.path} 门店=${sourcesData.storeCount} 目击=${sourcesData.observationCount} 更新=${sourcesData.updatedAt} 统计默认折叠=是`
    );

    // 7. 关于页：入口与说明折叠，不展示版本
    await mp.switchTab('/pages/about/about');
    page = await waitForPath(mp, 'pages/about/about');
    await waitForElement(page, '.lead');
    let aboutData = await page.data();
    assert.equal(aboutData.version, undefined, '关于页不再展示版本');
    assert.equal(aboutData.generatedAt, undefined, '关于页不再展示生成时间');
    assert.equal(aboutData.source, undefined, '关于页不再展示数据来源');
    let aboutText = normalizeText(await (await page.$('.page')).text());
    assert.ok(aboutText.includes('arkmap 是玩家整理的《明日方舟》非官方谷店地图，与鹰角网络及《明日方舟》官方无关。'));
    assert.ok(aboutText.includes('目击不代表实时库存，到店前请先确认'), '首屏应保留库存与到店提示');
    assert.ok(!aboutText.includes('数据版本'), '关于页不展示数据版本');
    assert.ok(!/\d{4}\.\d{2}\.\d{2}-[0-9a-f]{8}/.test(aboutText), '关于页不展示数据版本号');
    const entries = await page.$$('.entry');
    assert.equal(entries.length, 4, '关于页应有 4 个入口');
    const entryTexts = await Promise.all(
      entries.map(async (e) => normalizeText(await e.text()))
    );
    for (const label of ['隐私政策', '用户协议', '纠错、反馈与撤下', '版权与许可']) {
      assert.ok(entryTexts.some((t) => t.includes(label)), `关于页应包含入口：${label}`);
    }
    const entryCopies = await page.$$('.entry-copy');
    assert.equal(entryCopies.length, 4, '每个入口应有复制链接按钮');
    const aboutMore = await waitForElement(page, '.more-head');
    if (aboutData.showMore) {
      await aboutMore.tap();
      await waitFor(async () => (await page.data('showMore')) === false, { timeout: 3000 });
      aboutData = await page.data();
    }
    assert.equal(aboutData.showMore, false, '关于页更多说明默认折叠');
    aboutText = normalizeText(await (await page.$('.page')).text());
    assert.ok(aboutText.includes('与鹰角网络及《明日方舟》官方无关'), '首屏应展示非官方关系');
    assert.ok(aboutText.includes('目击不代表实时库存'), '首屏应展示库存提示');
    assert.ok(!aboutText.includes('报料会直接公开在 GitHub'), '折叠时隐藏更多说明');
    await (await page.$('.more-head')).tap();
    await waitFor(async () => (await page.data('showMore')) === true, { timeout: 3000 });
    aboutText = normalizeText(await (await page.$('.page')).text());
    assert.ok(aboutText.includes('报料会直接公开在 GitHub'));
    assert.ok(aboutText.includes('可能包含所选门店的位置'));
    assert.ok(aboutText.includes('请勿填写个人信息'));
    assert.ok(aboutText.includes('审核通过后才会更新地图'));
    assert.ok(aboutText.includes('经处理的账号标识'));
    assert.ok(aboutText.includes('清理本机数据'));
    assert.ok(aboutText.includes('会删除已选城市、搜索记录和地图缓存'));
    assert.ok(aboutText.includes('不会删除公开报料'));
    assert.ok(aboutText.includes('MIT'));
    assert.ok(aboutText.includes('CC BY 4.0'));
    await (await page.$('.more-head')).tap();
    await waitFor(async () => (await page.data('showMore')) === false, { timeout: 3000 });
    check('关于页', `path=${page.path} 入口=${entries.length} 版本=不展示 更多说明=可展开/收起`);

    // 8. 投稿页渲染：公开字段、单次 GitHub Issue 披露、提交投稿按钮
    page = await mp.navigateTo('/pages/submit/submit');
    page = await waitForPath(mp, 'pages/submit/submit');
    await waitForElement(page, '.sticky-bar .btn-primary');
    const submitData = await page.data();
    assert.equal(submitData.form.type, 'new-store');
    assert.ok(Array.isArray(submitData.publicFields) && submitData.publicFields.length >= 5);
    assert.ok(
      submitData.publicFields.some((f) => f.includes('地址') && f.includes('无需填写坐标')),
      '新店公开字段应说明仅填地址、无需填写坐标'
    );
    const sections = await page.$$('.form-section-title');
    const sectionTexts = await Promise.all(sections.map(async (el) => normalizeText(await el.text())));
    assert.ok(sectionTexts.includes('将公开的字段'), '应渲染“将公开的字段”区块');
    assert.ok(sectionTexts.includes('来源与说明'), '应渲染“来源与说明”区块');
    assert.ok(sectionTexts.includes('隐私确认'), '应渲染“隐私确认”区块');
    assert.ok(!sectionTexts.includes('来源与隐私'), '不应保留旧“来源与隐私”标题');
    const submitText = normalizeText(await (await page.$('.page')).text());
    const localOnlyEnv = submitData.localOnly === true;
    assert.equal(
      (submitText.match(/GitHub Issue/g) || []).length,
      localOnlyEnv ? 0 : 1,
      '正式版 GitHub Issue 应只披露一次；本地校验环境不出现公开到 GitHub Issue 的说明'
    );
    assert.ok(!submitText.includes('公开 Issue'), '不应再出现多处“公开 Issue”');
    if (localOnlyEnv) {
      assert.ok(
        !submitText.includes('投稿将公开，请勿填写个人信息。'),
        '本地校验环境不应出现“投稿将公开”提示'
      );
      assert.ok(
        submitText.includes('本次仅本地校验，不会上传或公开'),
        '本地校验环境公开字段说明应明确仅本地校验'
      );
    } else {
      assert.ok(submitText.includes('投稿将公开，请勿填写个人信息。'), '顶部提示应保留');
      assert.ok(
        submitText.includes('会随投稿公开到 GitHub Issue（不含 OpenID 或用户身份）'),
        '公开字段说明应明确公开到 GitHub Issue'
      );
    }
    const smalls = await page.$$('.small');
    const smallTexts = await Promise.all(smalls.map(async (el) => normalizeText(await el.text())));
    assert.ok(
      submitData.publicFields.every((f) => smallTexts.some((t) => t.includes('• ' + f))),
      '公开字段清单应逐项渲染'
    );
    const labels = await page.$$('label.checkbox-row');
    assert.ok(labels.length >= 2);
    const privacyLabel = labels.at(-1);
    const privacyText = normalizeText(await privacyLabel.text());
    assert.ok(privacyText.includes('我确认以上列出的公开字段'));
    assert.ok(privacyText.includes('含门店或商场定位坐标'));
    if (localOnlyEnv) {
      assert.ok(privacyText.includes('正式版投稿时会公开'), '本地校验环境隐私说明不应承诺本次会公开');
      assert.ok(privacyText.includes('本次为本地校验，不会上传或公开'));
      assert.ok(!privacyText.includes('会随投稿公开'), '本地校验环境隐私说明不得矛盾');
    } else {
      assert.ok(privacyText.includes('会随投稿公开'));
    }
    const buttons = await page.$$('button');
    const buttonTexts = (
      await Promise.all(buttons.map(async (b) => normalizeText(await b.text())))
    ).filter(Boolean);
    assert.ok(!buttonTexts.some((t) => t.includes('GitHub')), '不应再出现 GitHub 降级按钮');
    assert.ok(!buttonTexts.includes('提交线索'), '旧“提交线索”按钮应移除');
    const expectedSubmitLabel = localOnlyEnv ? '本地校验' : '提交投稿';
    assert.ok(buttonTexts.includes(expectedSubmitLabel), `投稿按钮应为“${expectedSubmitLabel}”`);
    const submitButton = await page.$('.sticky-bar .btn-primary');
    assert.ok(submitButton);
    assert.equal(normalizeText(await submitButton.text()), expectedSubmitLabel);
    check(
      '投稿页渲染',
      `path=${page.path} 区块=${sectionTexts.join('/')} 公开字段=${submitData.publicFields.length} GitHub Issue 披露=1 按钮=${buttonTexts.join('|')} cloudConfigured=${submitData.cloudConfigured}`
    );

    // 9. 表单交互：仅填地址与门店信息（无选点/手填坐标入口），勾选/取消隐私确认
    const inputs = await page.$$('input');
    assert.equal(inputs.length, 6, 'new-store 表单应有 6 个 input（名称/商场/楼层/地址/盒号/来源链接）');
    assert.equal(await page.data('showManualCoords'), undefined, '无定位版不应有手填坐标折叠状态');
    assert.equal(await page.data('form.latitude'), '', '无定位版初始纬度应为空');
    assert.equal(await page.data('form.longitude'), '', '无定位版初始经度应为空');
    assert.equal(await findButtonByText(page, '手动填写坐标'), null, '不应存在“手动填写坐标”按钮');
    assert.equal(await findButtonByText(page, '在地图上选择地点'), null, '不应存在地图选点按钮');
    const setInput = async (input, field, value) => {
      await input.input(value);
      await waitFor(async () => (await page.data('form.' + field)) === value, { timeout: 3000 });
    };
    await setInput(inputs[0], 'name', '冒烟测试门店');
    await setInput(inputs[1], 'mall', '冒烟测试商场');
    await setInput(inputs[2], 'floor', '1F');
    await setInput(inputs[4], 'box_nos', '52.0');
    await setInput(inputs[5], 'source_url', 'https://example.com/wechat-smoke');
    assert.equal(await page.data('form.address'), '', '地址保持为空以触发本地校验');
    assert.equal(await page.data('form.latitude'), '', '不应填写纬度');
    assert.equal(await page.data('form.longitude'), '', '不应填写经度');
    const getPrivacyLabel = async () => (await page.$$('label.checkbox-row')).at(-1);
    let privacy = await getPrivacyLabel();
    await privacy.tap();
    await waitFor(async () => (await page.data('form.privacy_ack')) === true, { timeout: 3000 });
    privacy = await getPrivacyLabel();
    await privacy.tap();
    await waitFor(async () => (await page.data('form.privacy_ack')) === false, { timeout: 3000 });
    check(
      '表单交互',
      '无选点/坐标输入，输入门店名/商场/楼层/盒号/来源链接成功，隐私确认可勾选与取消'
    );

    // 10. 校验拦截：未填地址/未勾选隐私时仅本地校验，不触发云函数
    await mp.evaluate(() => {
      globalThis.__arkmapSmokeOrigShowModal = wx.showModal;
      globalThis.__arkmapSmokeOrigCallFunction = wx.cloud && wx.cloud.callFunction;
      globalThis.__arkmapSmokeModals = [];
      globalThis.__arkmapSmokeCloudCalls = 0;
      wx.showModal = (opts) => {
        globalThis.__arkmapSmokeModals.push(opts);
      };
      if (wx.cloud) {
        try {
          wx.cloud.callFunction = () => {
            globalThis.__arkmapSmokeCloudCalls += 1;
            return Promise.reject(new Error('smoke blocked cloud call'));
          };
        } catch (err) {
          globalThis.__arkmapSmokeCloudHookFailed = true;
        }
      }
    });
    try {
      const submitBtn = await page.$('.sticky-bar .btn-primary');
      assert.ok(submitBtn, '应存在提交按钮');
      assert.equal(normalizeText(await submitBtn.text()), localOnlyEnv ? '本地校验' : '提交投稿');
      await submitBtn.tap();
      await waitFor(
        async () => (await mp.evaluate(() => globalThis.__arkmapSmokeModals.length)) > 0,
        { timeout: 3000 }
      );
      const modals = await mp.evaluate(() => globalThis.__arkmapSmokeModals);
      const cloudCalls = await mp.evaluate(() => globalThis.__arkmapSmokeCloudCalls);
      const cloudHookFailed = await mp.evaluate(
        () => Boolean(globalThis.__arkmapSmokeCloudHookFailed)
      );
      const pageErrors = await waitFor(async () => {
        const current = await page.data('errors');
        return current && current.length > 0 ? current : null;
      }, { timeout: 3000 });
      const validationModal = modals.find((m) => m.title === '还需要补充');
      assert.ok(validationModal, '缺必填/未勾选隐私应弹本地校验提示');
      assert.ok(pageErrors.includes('请勾选隐私确认'), '校验错误应包含隐私确认');
      assert.ok(pageErrors.includes('请填写地址'), '校验错误应包含地址');
      assert.equal(cloudCalls, 0, '校验拦截时不应调用云函数');
      assert.equal(await page.data('form.name'), '冒烟测试门店', '校验失败应保留已填内容');
      assert.equal(await page.data('form.latitude'), '', '校验拦截时不应补填纬度');
      assert.equal(await page.data('form.longitude'), '', '校验拦截时不应补填经度');
      check(
        '投稿校验拦截',
        `modal=${validationModal.title} 错误=${pageErrors.join('；')} 云函数调用=${cloudCalls}${cloudHookFailed ? '（云函数拦截桩未挂载）' : ''}`
      );
    } finally {
      await mp.evaluate(() => {
        if (globalThis.__arkmapSmokeOrigShowModal) wx.showModal = globalThis.__arkmapSmokeOrigShowModal;
        if (wx.cloud && globalThis.__arkmapSmokeOrigCallFunction) {
          wx.cloud.callFunction = globalThis.__arkmapSmokeOrigCallFunction;
        }
      });
    }

    // 11. 清理：回到附近页，避免停留在投稿页
    await mp.switchTab('/pages/nearby/nearby');
    page = await waitForPath(mp, 'pages/nearby/nearby');
    await waitForLoaded(page);
    check('收尾', '已回到附近页 pages/nearby/nearby');
  } finally {
    console.log(
      '[smoke] runtime :: console=' +
        logs.length +
        ' exception=' +
        errors.length +
        (errors.length ? ' ' + JSON.stringify(errors.slice(0, 3)) : '')
    );
    if (logs.length) {
      console.log('[smoke] console-sample :: ' + JSON.stringify(logs.slice(0, 5)).slice(0, 600));
    }
    await mp.disconnect();
  }
  assert.equal(errors.length, 0, '模拟器不应有未捕获异常');
  console.log('[smoke] PASS ' + results.length + ' checks');
}

if (isMainModule()) {
  main().catch((err) => {
    console.error('[smoke] FAIL :: ' + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  });
}
