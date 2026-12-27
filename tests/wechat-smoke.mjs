// 真实微信开发者工具模拟器冒烟（需已登录 IDE 且已开启自动化端口）。
// 用法：
//   1) cli open --project <repo>
//   2) cli auto --project <repo> --auto-port 9420 --trust-project
//   3) ARKmap_AUTOMATOR_DIR=/tmp/arkmap-automator node tests/wechat-smoke.mjs
// 说明：仅做只读浏览与表单本地交互；不触发真实云函数调用/投稿发布。
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const WS_ENDPOINT = process.env.WECHAT_SMOKE_WS || 'ws://127.0.0.1:9420';
const AUTOMATOR_DIR = process.env.ARKMAP_AUTOMATOR_DIR || '/tmp/arkmap-automator';
const require = createRequire(import.meta.url);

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
    // 1. 附近页
    let page = await mp.currentPage();
    if (page.path !== 'pages/nearby/nearby') {
      await mp.switchTab('/pages/nearby/nearby');
      await sleep(800);
      page = await mp.currentPage();
    }
    await sleep(1200);
    assert.equal(page.path, 'pages/nearby/nearby');
    const nearby = await page.data();
    assert.equal(nearby.loading, false);
    assert.equal(nearby.error, '');
    assert.equal(nearby.cityName, '上海');
    assert.ok(nearby.totalCount >= 30, '门店总数应 >= 30');
    assert.equal(nearby.source, 'bundled');
    const heroTitle = await page.$('.hero-title');
    check(
      '附近页',
      `path=${page.path} title=${await heroTitle.text()} 可见=${nearby.visibleCount}/${nearby.totalCount} source=${nearby.source} version=${nearby.version} updatedAt=${nearby.updatedAt}`
    );
    assert.match(nearby.updatedAt, /^\d{4}-\d{2}-\d{2}$/, '更新时间应只展示日期');
    const nearCards = await page.$$('.store-card');
    const nearTexts = await Promise.all(nearCards.map(async (c) => (await c.text()).replace(/\s+/g, ' ')));
    assert.equal(nearTexts.length, nearby.stores.length);
    assert.ok(nearTexts.every((t) => t.includes('核验日期 ')), '每张门店卡片都应展示核验日期');
    assert.ok(!nearTexts.some((t) => /undefined|null|NaN/.test(t)), '卡片不应出现 undefined/null/NaN');
    const card050 = nearTexts.find((t) => t.includes('漫魂（迪美M³店）'));
    assert.ok(card050, '应展示漫魂（迪美M³店）卡片');
    assert.ok(card050.includes('2 条目击（非实时记录，到店前请先确认）'), '8～30 天目击不应被卡片误标为历史');
    check('附近页-卡片时效', `卡片=${nearTexts.length} 050=${card050.slice(-80)}`);

    // 1b. 门店详情：8～30 天目击与来源日期
    page = await mp.navigateTo('/pages/store/store?id=store-sh-050');
    await sleep(1000);
    page = await mp.currentPage();
    assert.equal(page.path, 'pages/store/store');
    const detail050 = await page.data();
    assert.equal(detail050.verifyDateText, '2026-12-26');
    assert.equal(detail050.updatedText, '2026-12-26');
    assert.ok(detail050.observations.length > 0);
    assert.ok(
      detail050.observations.every((o) => o.freshnessLabel !== '超过 30 天，历史信息'),
      '8～30 天目击不应标成历史'
    );
    assert.ok(detail050.observations.every((o) => /^\d{4}-\d{2}-\d{2}$/.test(o.observedText)));
    assert.ok(detail050.sources.some((s) => s.publishedText === '未知'), '缺发布日期来源应标未知');
    assert.ok(detail050.sources.every((s) => s.accessedText === '2026-12-26'));
    const detail050Root = await page.$('.page');
    const detail050Text = (await detail050Root.text()).replace(/\s+/g, ' ');
    assert.ok(!/undefined|null|NaN/.test(detail050Text), '详情渲染不应出现 undefined/null/NaN');
    check(
      '门店详情-时效',
      `id=store-sh-050 核验=${detail050.verifyDateText} 更新=${detail050.updatedText} 目击=${detail050.observations.map((o) => o.observedText + '/' + o.freshnessLabel).join('|')}`
    );
    await mp.navigateBack();
    await sleep(800);
    await mp.switchTab('/pages/nearby/nearby');
    await sleep(800);

    // 2. 搜索页（按门店）——tab 页会保留上次状态，先用页面按钮重置模式与查询词
    await mp.switchTab('/pages/search/search');
    await sleep(800);
    page = await mp.currentPage();
    assert.equal(page.path, 'pages/search/search');
    const resetButtons = await page.$$('.mode-row .btn');
    assert.equal(resetButtons.length, 2);
    await resetButtons[0].tap();
    await sleep(300);
    const clearBtn = await page.$('.clear-btn');
    if (clearBtn) {
      await clearBtn.tap();
      await sleep(300);
    }
    assert.equal(await page.data('mode'), 'store');
    assert.equal(await page.data('query'), '');
    const searchInput = await page.$('.search-input');
    assert.ok(searchInput, '应存在搜索输入框');
    await searchInput.input('三月兽');
    await sleep(400);
    const storeHits = await page.data('stores');
    assert.ok(storeHits.length >= 1, '搜索“三月兽”应命中门店');
    assert.ok(storeHits[0].name.includes('三月兽'));
    check('搜索页-门店', `path=${page.path} 查询=三月兽 命中=${storeHits.length} 首条=${storeHits[0].name}`);

    // 3. 门店详情
    const firstCard = await waitForElement(page, '.card-press');
    assert.ok(firstCard, '应存在门店卡片');
    await firstCard.tap();
    await waitFor(async () => (await mp.currentPage()).path === 'pages/store/store');
    await sleep(800);
    page = await mp.currentPage();
    assert.equal(page.path, 'pages/store/store');
    const store = await page.data();
    assert.equal(store.id, 'store-sh-001');
    assert.equal(store.loading, false);
    assert.equal(store.error, '');
    assert.ok(store.store && store.store.name.includes('三月兽'));
    const storeTitle = await page.$('.hero-title');
    check(
      '门店详情',
      `path=${page.path} id=${store.id} 名称=${await storeTitle.text()} 目击=${store.observations.length} 来源=${store.sources.length} 盒号=${store.boxes.length}`
    );
    assert.equal(store.verifyDateText, '2026-12-26');
    assert.equal(store.updatedText, '2026-12-26');
    assert.ok(store.observations.every((o) => /^\d{4}-\d{2}-\d{2}$/.test(o.observedText)));
    assert.ok(store.observations.some((o) => o.freshnessLabel === '超过 30 天，历史信息'));
    const storeRoot = await page.$('.page');
    const storeText = (await storeRoot.text()).replace(/\s+/g, ' ');
    assert.ok(!/undefined|null|NaN/.test(storeText), '详情渲染不应出现 undefined/null/NaN');

    // 4. 返回搜索页（盒号模式）
    await mp.navigateBack();
    await sleep(900);
    page = await mp.currentPage();
    assert.equal(page.path, 'pages/search/search');
    const modeButtons = await page.$$('.mode-row .btn');
    assert.equal(modeButtons.length, 2);
    await modeButtons[1].tap();
    await sleep(300);
    assert.equal(await page.data('mode'), 'box');
    await (await page.$('.search-input')).input('52.0');
    await sleep(400);
    const boxes = await page.data('boxes');
    assert.ok(boxes.length >= 1, '搜索盒号 52.0 应命中');
    const boxCard = await waitForElement(page, '.card-press');
    await boxCard.tap();
    await waitFor(async () => (await page.data('selectedBox')) != null);
    const selectedBox = await page.data('selectedBox');
    const boxStores = await page.data('boxStores');
    assert.ok(selectedBox && selectedBox.name.includes('52.0'));
    assert.ok(boxStores.length >= 1);
    check('搜索页-盒号', `mode=box 查询=52.0 命中=${boxes.length} 选中=${selectedBox.name} 关联门店=${boxStores.length}`);

    // 5. 投稿页渲染与隐私提示
    page = await mp.navigateTo('/pages/submit/submit');
    await sleep(900);
    page = await mp.currentPage();
    assert.equal(page.path, 'pages/submit/submit');
    const submitData = await page.data();
    assert.equal(submitData.form.type, 'new-store');
    assert.ok(Array.isArray(submitData.publicFields) && submitData.publicFields.length >= 5);
    const sections = await page.$$('.form-section-title');
    const sectionTexts = await Promise.all(sections.map(async (el) => (await el.text()).trim()));
    assert.ok(sectionTexts.includes('将公开的字段'), '应渲染“将公开的字段”区块');
    assert.ok(sectionTexts.includes('来源与隐私'));
    const smalls = await page.$$('.small');
    const smallTexts = await Promise.all(smalls.map(async (el) => (await el.text()).trim()));
    assert.ok(
      smallTexts.some((t) => t.includes('会随投稿公开到公开 Issue')),
      '位置提示应说明所选坐标会随投稿公开'
    );
    assert.ok(
      smallTexts.some((t) => t.includes('• 投稿类型') && smallTexts.some((u) => u.includes('• 门店/商场坐标'))),
      '公开字段清单应逐项渲染'
    );
    const privacyLabel = (await page.$$('label.checkbox-row')).at(-1);
    const privacyText = (await privacyLabel.text()).trim();
    assert.ok(privacyText.includes('我确认以上列出的公开字段'));
    assert.ok(privacyText.includes('会随投稿公开到公开 Issue'));
    const buttons = await page.$$('button');
    const buttonTexts = (await Promise.all(buttons.map(async (b) => (await b.text()).trim()))).filter(Boolean);
    assert.ok(!buttonTexts.some((t) => t.includes('GitHub')), '不应再出现 GitHub 降级按钮');
    assert.ok(buttonTexts.includes('提交线索'));
    check(
      '投稿页渲染',
      `path=${page.path} 区块=${sectionTexts.join('/')} 公开字段=${submitData.publicFields.length} 按钮=${buttonTexts.join('|')} cloudConfigured=${submitData.cloudConfigured}`
    );

    // 6. 表单交互：输入字段、勾选/取消隐私确认
    const inputs = await page.$$('input');
    assert.equal(inputs.length, 9, 'new-store 表单应有 9 个 input');
    await inputs[0].input('冒烟测试门店');
    await sleep(150);
    assert.equal(await page.data('form.name'), '冒烟测试门店');
    await inputs[4].input('31.2385');
    await inputs[5].input('121.484');
    await inputs[8].input('https://example.com/wechat-smoke');
    await sleep(200);
    assert.equal(await page.data('form.latitude'), '31.2385');
    assert.equal(await page.data('form.source_url'), 'https://example.com/wechat-smoke');
    await privacyLabel.tap();
    await sleep(250);
    assert.equal(await page.data('form.privacy_ack'), true, '点击隐私确认应勾选');
    await privacyLabel.tap();
    await sleep(250);
    assert.equal(await page.data('form.privacy_ack'), false, '再次点击隐私确认应取消');
    check('表单交互', '输入门店名/经纬度/来源链接成功，隐私确认可勾选与取消');

    // 7. 校验拦截：未勾选隐私确认时提交只做本地校验，不触发云函数
    await mp.evaluate(() => {
      globalThis.__arkmapSmokeOrigShowModal = wx.showModal;
      globalThis.__arkmapSmokeModals = [];
      wx.showModal = (opts) => {
        globalThis.__arkmapSmokeModals.push(opts);
      };
    });
    const submitBtn = await page.$('.btn-primary');
    await submitBtn.tap();
    await sleep(400);
    const modals = await mp.evaluate(() => globalThis.__arkmapSmokeModals);
    const pageErrors = await page.data('errors');
    assert.ok(modals.some((m) => m.title === '还需要补充'), '缺必填/未勾选隐私应弹本地校验提示');
    assert.ok(pageErrors.includes('请勾选隐私确认'), '校验错误应包含隐私确认');
    assert.ok(pageErrors.includes('请填写地址'), '校验错误应包含地址');
    assert.equal(await page.data('form.name'), '冒烟测试门店', '校验失败应保留已填内容');
    check('投稿校验拦截', `modal=${modals[0].title} 错误=${pageErrors.join('；')}`);
    await mp.evaluate(() => {
      if (globalThis.__arkmapSmokeOrigShowModal) wx.showModal = globalThis.__arkmapSmokeOrigShowModal;
    });

    // 8. 清理：回到附近页，避免停留在投稿页
    await mp.switchTab('/pages/nearby/nearby');
    await sleep(600);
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
