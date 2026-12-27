// 真实微信开发者工具模拟器冒烟（需已登录 IDE 且已开启自动化端口）。
// 用法：
//   1) cli open --project <repo>
//   2) cli auto --project <repo> --auto-port 9420 --trust-project
//   3) ARKmap_AUTOMATOR_DIR=/tmp/arkmap-automator node tests/wechat-smoke.mjs
// 说明：覆盖附近、城市、搜索、门店详情、来源、关于、投稿 7 页的只读浏览与表单本地交互；
// 不触发真实云函数调用/投稿发布。
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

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
    assert.ok(normalizeText(await riskNote.text()).includes('目击记录非实时库存，到店前请先确认'));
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
    const card050 = nearTexts.find((t) => t.includes('漫魂（迪美M³店）'));
    assert.ok(card050, '应展示漫魂（迪美M³店）卡片');
    assert.ok(card050.includes('2 条目击'), '附近卡片应展示目击数量');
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
      searchCardTexts.every((t) => /条目击|暂无目击/.test(t)),
      '搜索门店卡片应展示目击数量'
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

    // 5. 返回搜索页（盒号模式）
    await mp.navigateBack();
    page = await waitForPath(mp, 'pages/search/search');
    await waitForLoaded(page);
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
    const boxCard = await waitForElement(page, '.card-press');
    assert.ok(boxCard, '应存在盒号卡片');
    assert.ok(!normalizeText(await boxCard.text()).includes('核验日期'));
    await boxCard.tap();
    await waitFor(async () => (await page.data('selectedBox')) != null, { timeout: 3000 });
    const selectedBox = await page.data('selectedBox');
    const boxStores = await page.data('boxStores');
    assert.ok(selectedBox && selectedBox.name.includes('52.0'));
    assert.ok(boxStores.length >= 1);
    const selectedBoxEl = await waitForElement(page, '.selected-box');
    assert.ok(selectedBoxEl, '应展示盒号关联门店区块');
    assert.ok(
      !normalizeText(await selectedBoxEl.text()).includes('核验日期'),
      '盒号关联门店不展示核验日期'
    );
    check(
      '搜索页-盒号',
      `mode=box 查询=52.0 命中=${boxes.length} 选中=${selectedBox.name} 关联门店=${boxStores.length} 核验日期=不展示`
    );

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
    const statsText = `${sourcesData.storeCount} 家门店 · ${sourcesData.observationCount} 条目击`;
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
    assert.ok(sourcesExpandedText.includes('目击时效分级'));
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
    assert.ok(aboutText.includes('arkmap 是玩家整理的《明日方舟》非官方谷店地图。'));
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
    assert.ok(!aboutText.includes('与鹰角网络及《明日方舟》官方无关'), '折叠时隐藏更多说明');
    await (await page.$('.more-head')).tap();
    await waitFor(async () => (await page.data('showMore')) === true, { timeout: 3000 });
    aboutText = normalizeText(await (await page.$('.page')).text());
    assert.ok(aboutText.includes('这是非官方玩家工具，与鹰角网络及《明日方舟》官方无关'));
    assert.ok(aboutText.includes('报料会直接公开在 GitHub'));
    assert.ok(aboutText.includes('可能包含所选门店的位置'));
    assert.ok(aboutText.includes('请勿填写个人信息'));
    assert.ok(aboutText.includes('审核通过后才会更新地图'));
    assert.ok(aboutText.includes('经处理的账号标识'));
    assert.ok(aboutText.includes('清理本机数据会删除已选城市、搜索记录和地图缓存'));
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
    assert.equal(
      (submitText.match(/GitHub Issue/g) || []).length,
      1,
      'GitHub Issue 应只披露一次'
    );
    assert.ok(!submitText.includes('公开 Issue'), '不应再出现多处“公开 Issue”');
    assert.ok(submitText.includes('投稿将公开，请勿填写个人信息。'), '顶部提示应保留');
    assert.ok(
      submitText.includes('会随投稿公开到 GitHub Issue（不含 OpenID 或用户身份）'),
      '公开字段说明应明确公开到 GitHub Issue'
    );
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
    assert.ok(privacyText.includes('会随投稿公开'));
    const buttons = await page.$$('button');
    const buttonTexts = (
      await Promise.all(buttons.map(async (b) => normalizeText(await b.text())))
    ).filter(Boolean);
    assert.ok(!buttonTexts.some((t) => t.includes('GitHub')), '不应再出现 GitHub 降级按钮');
    assert.ok(!buttonTexts.includes('提交线索'), '旧“提交线索”按钮应移除');
    assert.ok(buttonTexts.includes('提交投稿'), '投稿按钮应为“提交投稿”');
    const submitButton = await page.$('.sticky-bar .btn-primary');
    assert.ok(submitButton);
    assert.equal(normalizeText(await submitButton.text()), '提交投稿');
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
      assert.ok(submitBtn, '应存在提交投稿按钮');
      assert.equal(normalizeText(await submitBtn.text()), '提交投稿');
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

main().catch((err) => {
  console.error('[smoke] FAIL :: ' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
