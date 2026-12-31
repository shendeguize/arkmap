import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const HUB_HTML = read('review/hub.html');
const APP_JS = read('review/app.js');
const STYLE_CSS = read('review/style.css');
const CITIES = JSON.parse(read('data/cities.json'));
const TEMPLATES = {
  'new-store': read('.github/ISSUE_TEMPLATE/new-store.yml'),
  'update-store': read('.github/ISSUE_TEMPLATE/update-store.yml'),
  observation: read('.github/ISSUE_TEMPLATE/observation.yml'),
  'closure-move': read('.github/ISSUE_TEMPLATE/closure-move.yml'),
};

// 隔离加载 review/app.js：无 document 时不自动 main()，仅使用对外暴露的纯函数钩子。
function loadHub() {
  const window = {};
  const run = new Function('window', APP_JS);
  run(window);
  assert.ok(window.ArkHub, 'app.js 应暴露 ArkHub 纯函数钩子');
  return window.ArkHub;
}
const ArkHub = loadHub();

function cityFixture() {
  return CITIES.map((c, i) => ({ ...c, ...(i === 0 ? {} : {}) }));
}

function indexFixture(version = '2026.12.30-abcdef12') {
  return {
    version,
    cities: CITIES.map((c) => ({
      id: c.id,
      name: c.name,
      prefix: c.prefix,
      bounds: [...c.bounds],
      target: c.target,
      count: c.id === 'shanghai' ? 38 : 0,
    })),
  };
}

function coverageFixture() {
  return {
    cities: CITIES.map((c) => ({
      id: c.id,
      name: c.name,
      target: c.target,
      visible: c.id === 'shanghai' ? 38 : 0,
      eligible: c.id === 'shanghai' ? 25 : 0,
      pending: c.id === 'shanghai' ? 31 : 0,
      stale: c.id === 'shanghai' ? 2 : 0,
      duplicates: c.id === 'shanghai' ? 1 : 0,
      arknights: c.id === 'shanghai' ? 25 : 0,
    })),
    totalEligible: 25,
    totalTarget: 540,
  };
}

function weeklyFixture(overrides = {}) {
  return {
    report_version: 1,
    generator: 'arkmap-weekly-store-review',
    generated_at: '2026-12-29T01:00:00.000Z',
    mode: 'offline',
    read_only: true,
    rules: { stale_days: 90, stale_warn_days: 60 },
    totals: {
      stores_total: 56,
      stores_in_contract: 56,
      unknown_city_stores: 0,
      invalid_files: 0,
      stale_stores: 4,
      stale_warn_stores: 6,
      evidence_gap_stores: 7,
      manual_check_stores: 9,
      closure_keyword_stores: 1,
      actions_total: 20,
      city_target_total: 540,
      target_gap_total: 515,
    },
    cities: [
      {
        city_id: 'shanghai',
        city_name: '上海',
        prefix: 'sh',
        target: 100,
        total: 56,
        target_gap: 44,
        meets_target: false,
        stale: 4,
        stale_warn: 6,
        evidence_gap: 7,
        manual_check: 9,
        closure_keyword_hits: 1,
        actions_total: 20,
        actions: [],
      },
      {
        city_id: 'beijing',
        city_name: '北京',
        prefix: 'bj',
        target: 50,
        total: 0,
        target_gap: 50,
        meets_target: false,
        stale: 0,
        stale_warn: 0,
        evidence_gap: 0,
        manual_check: 0,
        closure_keyword_hits: 0,
        actions_total: 0,
        actions: [],
      },
    ],
    ...overrides,
  };
}

function modelFixture({ index = indexFixture(), coverage = coverageFixture(), weekly = weeklyFixture() } = {}) {
  return ArkHub.buildCityModel({
    index: ArkHub.parseCityIndex(index),
    coverage: ArkHub.parseCoverage(coverage),
    contract: ArkHub.parseCityContract(CITIES),
    weekly: ArkHub.parseWeekly(weekly),
    overview: { version: '2026.12.30-abcdef12' },
  });
}

test('协作台静态约束：纯原生 defer、相对路径、无外部资源/框架/Token、保留只读与 GitHub 降级入口', () => {
  assert.match(HUB_HTML, /<script src="\.\/config\.js" defer><\/script>/);
  assert.match(HUB_HTML, /<script src="\.\/app\.js" defer><\/script>/);
  assert.match(HUB_HTML, /href="\.\/style\.css"/);
  assert.match(HUB_HTML, /href="\.\/index\.html"/);
  assert.match(HUB_HTML, /href="privacy\.html"/);
  assert.match(HUB_HTML, /href="terms\.html"/);
  assert.match(HUB_HTML, /https:\/\/github\.com\/shendeguize\/arkmap\/issues\/new\/choose/);
  assert.match(HUB_HTML, /本页为只读协作台/);
  assert.match(HUB_HTML, /不存放任何凭据/);
  assert.match(HUB_HTML, /不提供网页登录、投稿或评论/);
  assert.match(HUB_HTML, /需登录 GitHub 账号/);
  assert.match(HUB_HTML, /公开可见、不匿名/);
  assert.doesNotMatch(HUB_HTML, /支持匿名|匿名提交|匿名投稿|无需登录|无需登录/);
  // 禁止外部 CSS/JS/字体/CDN 与框架
  assert.doesNotMatch(HUB_HTML, /<(?:script|link)[^>]+(?:src|href)="https?:\/\//i);
  assert.doesNotMatch(HUB_HTML, /@import|fonts\.googleapis|cdn\.|unpkg|jsdelivr/i);
  assert.doesNotMatch(APP_JS, /^\s*import\s/m);
  assert.doesNotMatch(APP_JS, /\brequire\s*\(/);
  assert.doesNotMatch(APP_JS, /https?:\/\/(?!github\.com|api\.github\.com)/);
  // 只使用相对路径读取同站数据
  assert.match(APP_JS, /fetchJson\("data\/overview\.json"\)/);
  assert.match(APP_JS, /fetchOptional\("data\/coverage\.json"\)/);
  assert.match(APP_JS, /fetchOptional\("web-map-data\/index\.json"\)/);
  assert.match(APP_JS, /fetchOptional\("data\/cities\.json"\)/);
  assert.match(APP_JS, /web-map-data\/cities\/\$\{cityId\}\.json/);
  // 无令牌/凭据，GitHub API 仅匿名 GET（忽略注释中的“无 Token”说明）
  const APP_CODE = APP_JS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(APP_CODE, /Authorization|Bearer\s|ghp_|github_pat_|token|secret|password/i);
  assert.match(APP_JS, /api\.github\.com\/repos\/\$\{encodeURIComponent/);
  // 无 emoji（常见代理对范围）
  const htmlNoEmoji = HUB_HTML.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, (m) => `EMOJI:${m}`);
  assert.equal(htmlNoEmoji.match(/EMOJI:/g), null, 'hub.html 不应包含 emoji');
  for (const icon of [...HUB_HTML.matchAll(/<use href="#([a-z-]+)"/g)].map((m) => m[1])) {
    assert.ok(HUB_HTML.includes(`<symbol id="${icon}"`), `SVG 图标 ${icon} 应有本地定义`);
  }
});

test('页面结构：城市选择、公开/核实营业/目标分开、每周复核、投稿入口、筛选与强调色', () => {
  for (const id of [
    'city-select',
    'city-progress',
    'weekly-body',
    'submit-links',
    'quick-filters',
    'quick-type-filters',
    'published-filters',
    'stat-visible',
    'stat-eligible',
    'stat-target',
    'stat-pending',
    'error-banner',
    'notice-banner',
  ]) {
    assert.match(HUB_HTML, new RegExp(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(HUB_HTML, /地图公开/);
  assert.match(HUB_HTML, /核实营业/);
  assert.match(HUB_HTML, /城市目标/);
  assert.match(HUB_HTML, /多城真实进度/);
  assert.match(HUB_HTML, /每周复核周报/);
  assert.match(HUB_HTML, /网页投稿入口/);
  // 颜色契约
  assert.match(STYLE_CSS, /#f7f6f0/i);
  assert.match(STYLE_CSS, /#ffffff/i);
  assert.match(STYLE_CSS, /#172a30/i);
  assert.match(STYLE_CSS, /#f66232/i);
  assert.match(STYLE_CSS, /#106c68/i);
  // 320px 无横溢与响应式
  assert.match(STYLE_CSS, /overflow-x:\s*hidden/);
  assert.match(STYLE_CSS, /@media\s*\(max-width:\s*760px\)/);
  assert.match(STYLE_CSS, /@media\s*\(max-width:\s*360px\)/);
  assert.match(STYLE_CSS, /min-width:\s*0/);
  assert.match(STYLE_CSS, /overflow-wrap:\s*anywhere/);
  // 键盘焦点与读屏
  assert.match(STYLE_CSS, /:focus-visible/);
  assert.match(HUB_HTML, /class="skip-link"/);
  assert.match(HUB_HTML, /aria-live="polite"/);
  assert.match(HUB_HTML, /role="status"/);
  assert.match(HUB_HTML, /role="alert"/);
  assert.match(HUB_HTML, /aria-pressed="true"/);
  assert.match(APP_JS, /aria-pressed/);
  assert.match(APP_JS, /data-focus-key/);
  assert.match(APP_JS, /function restoreFocus/);
  assert.match(APP_JS, /preventScroll/);
});

test('多城模型：20 城顺序来自 index，count=0 保留，版本沿用全国 manifest，可见/达标/目标分离', () => {
  const model = modelFixture();
  assert.equal(model.version, '2026.12.30-abcdef12');
  assert.deepEqual(model.cities.map((c) => c.id), CITIES.map((c) => c.id));
  assert.equal(model.cities.length, 20);
  const sh = model.byId.get('shanghai');
  assert.equal(sh.name, '上海');
  assert.equal(sh.visible, 38);
  assert.equal(sh.eligible, 25);
  assert.equal(sh.target, 100);
  assert.equal(sh.pending, 31);
  assert.equal(sh.stale, 2);
  assert.equal(sh.duplicates, 1);
  assert.equal(sh.evidenceGap, 7);
  assert.equal(sh.arknights, 25);
  assert.notEqual(sh.visible, sh.eligible);
  // 北京 count=0 保留，不丢城市
  const bj = model.byId.get('beijing');
  assert.ok(bj);
  assert.equal(bj.visible, 0);
  assert.equal(bj.eligible, 0);
  assert.equal(bj.target, 50);
  assert.equal(bj.alerts.find((a) => a.key === 'evidence').label, '缺证 0');
  // 汇总数
  assert.equal(model.totalVisible, 38);
  assert.equal(model.totalEligible, 25);
  assert.equal(model.totalTarget, 540);

  const html = ArkHub.renderCityGrid(model, 'shanghai');
  assert.match(html, /北京/);
  assert.match(html, /地图公开/);
  assert.match(html, /核实营业/);
  assert.match(html, /目标/);
  assert.match(html, /data-select-city="shanghai"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /待核 31/);
  assert.match(html, /缺证 7/);
  assert.match(html, /过期 2/);
  assert.match(html, /近名提示（含已核实分店） 1/);
  assert.doesNotMatch(html, /class="tag danger">近名提示/);
  assert.match(html, /闭店\/搬迁词 1/);
  assert.match(html, /contribute\.html\?city=shanghai&amp;type=new-store/);
  assert.doesNotMatch(html, /完成率|排名|逾期/);
});

test('缺数据优雅降级：缺 weekly 时缺证为 —，缺 coverage/index 时用契约回退，非法形状返回 null', () => {
  const noWeekly = ArkHub.buildCityModel({
    index: ArkHub.parseCityIndex(indexFixture()),
    coverage: ArkHub.parseCoverage(coverageFixture()),
    contract: ArkHub.parseCityContract(CITIES),
    weekly: null,
  });
  const sh = noWeekly.byId.get('shanghai');
  assert.equal(sh.evidenceGap, null);
  assert.equal(sh.alerts.find((a) => a.key === 'evidence').label, '缺证 —');
  assert.match(ArkHub.renderCityAlerts(sh), /缺证 —/);

  const contractOnly = ArkHub.buildCityModel({ contract: ArkHub.parseCityContract(CITIES) });
  assert.equal(contractOnly.cities.length, 20);
  assert.equal(contractOnly.byId.get('shanghai').target, 100);
  assert.equal(contractOnly.byId.get('shanghai').visible, null);
  assert.equal(contractOnly.totalEligible, null);
  assert.equal(contractOnly.totalTarget, 540);

  const empty = ArkHub.buildCityModel({});
  assert.deepEqual(empty.cities, []);
  assert.match(ArkHub.renderCityGrid(empty), /暂未读取到/);
  assert.match(ArkHub.renderWeeklyBody(null, empty), /尚未读取到/);

  assert.equal(ArkHub.parseCityIndex({ cities: [{ id: '坏 ID', name: 'x' }] }), null);
  assert.equal(ArkHub.parseCityIndex({ nope: true }), null);
  assert.equal(ArkHub.parseCoverage({ cities: 'x' }), null);
  assert.equal(ArkHub.parseWeekly({ foo: 1 }), null);
  assert.equal(ArkHub.parseWeekly('x'), null);
  const contract = ArkHub.parseCityContract([
    { id: 'Bad Id', name: 'x', target: 1 },
    { id: 'shanghai', name: '上海', prefix: 'sh', target: 100 },
    { id: 'shanghai', name: '重复', prefix: 'sh', target: 100 },
    { id: 'beijing', name: '北京', prefix: 'bj', target: '50' },
  ]);
  assert.equal(contract.length, 2);
  assert.equal(contract[1].target, 50);
});

test('每周复核周报：展示汇总与各城待核/缺证/过期/重名提示，仅提示不改数据，缺报时回退汇总', () => {
  const model = modelFixture();
  const weekly = ArkHub.parseWeekly(weeklyFixture());
  assert.ok(weekly);
  const html = ArkHub.renderWeeklyBody(weekly, model, 'shanghai');
  assert.match(html, /生成 2026-12-29/);
  assert.match(html, /离线/);
  assert.match(html, /只读报告/);
  assert.match(html, /契约内门店/);
  assert.match(html, /过期门店/);
  assert.match(html, /证据缺失/);
  assert.match(html, /需人工核实/);
  assert.match(html, /闭店\/搬迁关键词/);
  assert.match(html, /现有 56 \/ 目标 100/);
  assert.match(html, /过期 4/);
  assert.match(html, /缺证 7/);
  assert.match(html, /需人工 9/);
  assert.match(html, /闭店\/搬迁词 1/);
  assert.match(html, /目标缺口 44/);
  assert.match(html, /不自动认定闭店/);
  assert.match(html, /不自动改数据/);
  assert.doesNotMatch(html, /完成率|排名|逾期/);

  const onlySh = ArkHub.renderWeeklyBody(weekly, model, 'shanghai');
  assert.doesNotMatch(onlySh, /北京（bj）/);
  const withOnline = ArkHub.renderWeeklyBody(
    ArkHub.parseWeekly(weeklyFixture({ mode: 'online', read_only: true })),
    model,
    'all'
  );
  assert.match(withOnline, /在线（固定白名单）/);
  assert.match(withOnline, /北京（bj）/);

  const fallback = ArkHub.renderWeeklyBody(null, model, 'all');
  assert.match(fallback, /尚未读取到已发布的每周复核周报/);
  assert.match(fallback, /待核 31/);
  assert.match(fallback, /缺证 —/);
  // 周报候选路径全部为相对路径
  for (const rel of ['data/weekly-review.json', 'data/weekly-report.json', 'data/weekly-store-review.json']) {
    assert.ok(APP_JS.includes(`"${rel}"`), `应尝试读取相对路径 ${rel}`);
  }
  // 周报字段注入防护
  const injected = ArkHub.parseWeekly(
    weeklyFixture({
      cities: [
        {
          city_id: 'shanghai',
          city_name: '<img src=x onerror=alert(1)>',
          prefix: 'sh',
          target: 100,
          total: 1,
          target_gap: 99,
          stale: 0,
          evidence_gap: 0,
          manual_check: 0,
          closure_keyword_hits: 0,
        },
      ],
    })
  );
  const safeHtml = ArkHub.renderWeeklyBody(injected, model, 'shanghai');
  assert.doesNotMatch(safeHtml, /<img/);
  assert.match(safeHtml, /&lt;img/);
});

test('投稿入口契约：Issue Form 模板/城市/门店参数与 contribute.html 相对链接，隐私勾选永不自动选', () => {
  const link = ArkHub.issueFormLink('update-store.yml', '[信息修正] 三月兽', {
    cityName: '上海',
    storeId: 'store-sh-001',
  });
  assert.match(
    link,
    /^https:\/\/github\.com\/shendeguize\/arkmap\/issues\/new\?template=update-store\.yml&title=.*&city=%E4%B8%8A%E6%B5%B7&store-id=store-sh-001$/
  );
  assert.equal(
    ArkHub.issueFormLink('new-store.yml', '', { cityName: '北京' }),
    'https://github.com/shendeguize/arkmap/issues/new?template=new-store.yml&city=%E5%8C%97%E4%BA%AC'
  );
  // 非法模板/门店 ID 一律拒绝
  assert.equal(ArkHub.issueFormLink('../evil.yml', 'x'), 'https://github.com/shendeguize/arkmap/issues/new/choose');
  const unsafe = ArkHub.issueFormLink('observation.yml', 'x', { storeId: 'javascript:alert(1)', cityName: '<b>上海</b>' });
  assert.doesNotMatch(unsafe, /javascript:/);
  assert.match(unsafe, /city=%3Cb%3E/);
  assert.doesNotMatch(unsafe, /store-id=/);

  assert.equal(
    ArkHub.contributeUrl({ city: 'shanghai', type: 'new-store', store: 'store-sh-001' }),
    './contribute.html?city=shanghai&type=new-store&store=store-sh-001'
  );
  assert.equal(ArkHub.contributeUrl({ type: 'observation' }), './contribute.html?type=observation');
  assert.equal(ArkHub.contributeUrl({ city: 'Not A City', type: 'evil', store: 'javascript:alert(1)' }), './contribute.html?type=new-store');
  // 四类模板与字段 ID 对齐
  for (const type of ArkHub.TYPE_ORDER) {
    const tpl = ArkHub.TEMPLATE_BY_TYPE[type];
    assert.ok(TEMPLATES[type].includes('id: city'), `${tpl} 应有 city 字段`);
    assert.ok(TEMPLATES[type].includes('id: privacy'), `${tpl} 应有 privacy 字段`);
    const url = ArkHub.issueFormLink(tpl, '标题', { cityName: '上海' });
    assert.ok(url.includes(`template=${tpl}`));
  }
  // 隐私确认永不自动选：页面与脚本不存在 checked/自动勾选逻辑
  assert.doesNotMatch(HUB_HTML, /\bchecked\b/i);
  assert.doesNotMatch(APP_JS, /\bchecked\s*=|privacy=1|autoCheck|自动勾选隐私/);
  assert.match(HUB_HTML, /隐私确认.*须由你本人在 GitHub 表单中手动勾选/);
  // 保留原 GitHub 外链与本地降级
  assert.match(APP_JS, /Promise\.allSettled/);
  assert.match(APP_JS, /无法读取协作台基础数据文件/);
  assert.match(APP_JS, /本地待核实门店/);
});

test('投稿筛选与类型识别：按 help/risk 标签与投稿类型筛选，计数独立，本地门店仅全部类型时展示', () => {
  const issues = [
    {
      number: 1,
      title: '[新增门店] 测试',
      html_url: 'https://github.com/shendeguize/arkmap/issues/1',
      labels: [{ name: 'type/new-store' }, { name: 'help/need-source' }, { name: 'status/community-reported' }],
    },
    {
      number: 2,
      title: '[目击记录] 店',
      html_url: 'https://github.com/shendeguize/arkmap/issues/2',
      labels: [{ name: 'type/observation' }, { name: 'status/ready' }],
    },
    {
      number: 3,
      title: '[信息修正] 店',
      html_url: 'https://github.com/shendeguize/arkmap/issues/3',
      labels: [{ name: 'type/update' }, { name: 'risk/duplicate' }, { name: 'help/duplicate-check' }],
    },
    {
      number: 4,
      title: '[闭店/搬迁] 店',
      html_url: 'https://github.com/shendeguize/arkmap/issues/4',
      labels: [{ name: 'type/closure' }, { name: 'help/freshness-check' }],
    },
    { number: 5, title: '无关 PR', html_url: 'https://github.com/shendeguize/arkmap/issues/5', labels: [] },
  ];
  const stores = [{ id: 'store-sh-007', name: '待核门店', city: 'shanghai', city_name: '上海' }];

  const all = ArkHub.selectQuickItems({ issues, stores });
  assert.equal(all.items.length, 5);
  assert.equal(all.counts.all, 5);
  // 本地待核实门店按原有口径归入 need-source，与 Issue 计数合并展示
  assert.equal(all.counts['need-source'], 2);
  assert.equal(all.counts['need-confirmation'], 1);
  assert.equal(all.counts.freshness, 1);
  assert.equal(all.counts.duplicate, 1);
  assert.equal(all.typeCounts['new-store'], 1);
  assert.equal(all.typeCounts['update-store'], 1);
  assert.equal(all.typeCounts.observation, 1);
  assert.equal(all.typeCounts['closure-move'], 1);

  const onlyObs = ArkHub.selectQuickItems({ issues, stores, typeFilter: 'observation' });
  assert.equal(onlyObs.items.length, 1);
  assert.equal(onlyObs.items[0].issue.number, 2);
  assert.equal(onlyObs.typeCounts.all, 5);

  const combined = ArkHub.selectQuickItems({ issues, stores, filter: 'freshness', typeFilter: 'closure-move' });
  assert.equal(combined.items.length, 1);
  assert.equal(combined.items[0].issue.number, 4);

  assert.equal(ArkHub.issueTypeFromLabels({ labels: [{ name: 'type/move' }] }), 'closure-move');
  assert.equal(ArkHub.issueTypeFromLabels({ title: '[信息修正] x', labels: [] }), 'update-store');
  assert.equal(ArkHub.issueTypeFromLabels({ title: '其他', labels: [] }), '');

  // 城市筛选只影响本地待核实门店
  const noIssue = ArkHub.selectQuickItems({ issues: [], stores });
  assert.equal(noIssue.items.length, 1);
});

test('DOM 安全：不可信字段全部转义，非法 URL 不外链，卡片保留网页入口与 GitHub 入口', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const pendingHtml = ArkHub.pendingStoreCard({
    id: 'store-sh-001',
    name: evil,
    city: 'shanghai',
    city_name: '上海',
    mall: '"<b>mall</b>',
    floor: '<i>1F</i>',
    address: 'a&b',
    verification: 'community-reported',
    arknights_level: 'some',
    product_types: ['pass'],
    last_verified_at: '2026-12-20',
    sources: [{ url: 'https://example.test/s' }, { url: 'javascript:alert(1)' }],
    notes: '<script>alert(1)</script>',
  });
  assert.doesNotMatch(pendingHtml, /<img|<script|<b>|<i>/);
  assert.doesNotMatch(pendingHtml, /href="javascript:/);
  assert.match(pendingHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(pendingHtml, /href="https:\/\/example\.test\/s"/);
  // 仅有非法 scheme 来源时不渲染外链
  const badSource = ArkHub.pendingStoreCard({
    id: 'store-sh-001',
    name: '测试',
    city: 'shanghai',
    sources: [{ url: 'javascript:alert(1)' }],
  });
  assert.doesNotMatch(badSource, /查看来源|javascript:/);
  assert.match(pendingHtml, /contribute\.html\?city=shanghai&amp;type=update-store&amp;store=store-sh-001/);
  assert.match(pendingHtml, /contribute\.html\?city=shanghai&amp;type=observation&amp;store=store-sh-001/);
  assert.match(pendingHtml, /contribute\.html\?city=shanghai&amp;type=closure-move&amp;store=store-sh-001/);
  assert.match(pendingHtml, /issues\/new\?template=update-store\.yml/);
  assert.match(pendingHtml, /issues\/new\?template=observation\.yml/);
  assert.match(pendingHtml, /issues\/new\?template=closure-move\.yml/);

  const issueHtml = ArkHub.issueCard({
    number: '9"><script>',
    title: evil,
    html_url: 'javascript:alert(1)',
    labels: [{ name: 'type/new-store' }, { name: 'help/need-source' }],
    created_at: 'not-a-date',
  });
  assert.doesNotMatch(issueHtml, /<script/);
  assert.doesNotMatch(issueHtml, /href="javascript:/);
  assert.match(issueHtml, /&lt;img/);
  assert.match(issueHtml, /投稿类型：新增门店/);

  const pubHtml = ArkHub.publishedCard({
    id: 'store-sh-002',
    name: evil,
    city: 'shanghai',
    city_name: '上海',
    mall: 'mall',
    address: 'addr',
    arknights_level: 'some',
    verification: 'corroborated',
    status: 'open',
    source_count: 2,
    observation_count: 1,
    last_verified_at: '2026-12-20',
  });
  assert.doesNotMatch(pubHtml, /<img/);
  assert.match(pubHtml, /contribute\.html\?city=shanghai&amp;type=update-store&amp;store=store-sh-002/);
  assert.match(pubHtml, /data\/stores\/store-sh-002\.json/);

  // 浏览器端不使用 eval/document.write/内联事件
  assert.doesNotMatch(APP_JS, /\beval\s*\(|document\.write\s*\(/);
  assert.doesNotMatch(APP_JS, /\son(?:error|click|load)\s*=/);
});

// ---- 运行时集成（合成 DOM + fetch fixture，不联网、不改工作树） ----

function makeFakeDom(ids) {
  const elements = new Map();
  const makeEl = (id, tag = 'div') => {
    const listeners = new Map();
    const el = {
      id,
      tagName: tag.toUpperCase(),
      innerHTML: '',
      textContent: '',
      hidden: false,
      value: 'all',
      href: '',
      dataset: {},
      attrs: {},
      focused: 0,
      classList: {
        _set: new Set(),
        toggle(name, force) {
          if (force === undefined ? !this._set.has(name) : force) this._set.add(name);
          else this._set.delete(name);
        },
        add(name) {
          this._set.add(name);
        },
        remove(name) {
          this._set.delete(name);
        },
        contains(name) {
          return this._set.has(name);
        },
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      getAttribute(k) {
        return k in this.attrs ? this.attrs[k] : null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of listeners.get(type) || []) fn(event);
      },
      querySelectorAll() {
        return [];
      },
      focus() {
        this.focused += 1;
      },
    };
    return el;
  };
  for (const id of ids) elements.set(id, makeEl(id));
  const document = {
    activeElement: null,
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelectorAll() {
      return [];
    },
  };
  return { document, elements, makeEl };
}

async function runHub({ routes = {}, ids = null } = {}) {
  const needed = ids || [
    'error-banner',
    'notice-banner',
    'loading-note',
    'freshness-bar',
    'stat-version',
    'stat-visible',
    'stat-eligible',
    'stat-target',
    'stat-pending',
    'stat-issues',
    'repo-link',
    'footer-repo',
    'hero-contribute',
    'quick-filters',
    'quick-type-filters',
    'quick-list',
    'quick-empty',
    'quick-note',
    'source-list',
    'source-empty',
    'duplicate-list',
    'duplicate-empty',
    'published-filters',
    'published-list',
    'published-empty',
    'published-note',
    'weekly-body',
    'submit-links',
    'city-select',
    'city-progress',
    'city-status',
  ];
  const { document, elements } = makeFakeDom(needed);
  // 与 hub.html 的初始 hidden 状态保持一致
  for (const id of ['error-banner', 'notice-banner', 'quick-empty', 'source-empty', 'duplicate-empty', 'published-empty', 'published-note']) {
    if (elements.has(id)) elements.get(id).hidden = true;
  }
  const fetchCalls = [];
  const fetchImpl = async (url) => {
    fetchCalls.push(String(url));
    const key = String(url);
    if (!(key in routes)) {
      return { ok: false, status: 404, async json() { return {}; } };
    }
    const value = routes[key];
    if (value && value.__status) {
      return { ok: false, status: value.__status, async json() { return {}; } };
    }
    return { ok: true, status: 200, async json() { return JSON.parse(JSON.stringify(value)); } };
  };
  const sessionStorage = { getItem: () => null, setItem() {} };
  const window = { ARKMAP_CONFIG: { repo: 'shendeguize/arkmap', repoUrl: 'https://github.com/shendeguize/arkmap' } };
  const fn = new Function(
    'window',
    'document',
    'fetch',
    'sessionStorage',
    APP_JS + '\n;return window.ArkHub;'
  );
  fn(window, document, fetchImpl, sessionStorage);
  // 等待 main 内异步链完成（loading-note 在读取结束后隐藏）
  const loading = elements.get('loading-note');
  for (let i = 0; i < 200 && loading && !loading.hidden; i++) {
    await new Promise((r) => setTimeout(r, 1));
  }
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 1));
  return { window, document, elements, fetchCalls };
}

test('运行时：无 coverage/web-map-data/index/weekly 时降级展示，保留本地数据与 GitHub 入口', async () => {
  const routes = {
    'data/overview.json': {
      version: '2026.12.29-42724663',
      counts: { visible_stores: 38 },
      visible_stores: [
        {
          id: 'store-sh-001',
          name: '三月兽',
          city: 'shanghai',
          city_name: '上海',
          mall: '百联ZX',
          address: '南京东路',
          arknights_level: 'some',
          verification: 'corroborated',
          status: 'open',
          source_count: 2,
          observation_count: 2,
          last_verified_at: '2026-12-26',
        },
      ],
      pending_store_count: 18,
      freshness: { recent: 0, recent_intel: 0, confirm_before_visit: 4, historical: 16 },
    },
    'data/pending.json': {
      stores: [
        {
          id: 'store-sh-007',
          name: '墟弥Goods',
          city: 'shanghai',
          city_name: '上海',
          mall: '百联ZX',
          address: '南京东路',
          verification: 'community-reported',
          arknights_level: 'some',
          product_types: ['official_goods'],
          last_verified_at: '2026-12-26',
          sources: [{ url: 'https://example.test/src' }],
        },
      ],
    },
    'data/cities.json': CITIES,
    'https://api.github.com/repos/shendeguize/arkmap/issues?state=open&per_page=100&sort=updated&direction=desc': {
      __status: 403,
    },
  };
  const { elements, fetchCalls, document } = await runHub({ routes });
  assert.equal(elements.get('loading-note').hidden, true);
  assert.equal(elements.get('error-banner').hidden, true);
  // GitHub 403 → 降级提示但仍展示本地内容
  assert.equal(elements.get('notice-banner').hidden, false);
  assert.match(elements.get('notice-banner').textContent, /GitHub Issues 暂时读取失败/);
  assert.match(elements.get('notice-banner').textContent, /本地待核实门店/);
  assert.match(elements.get('quick-list').innerHTML, /墟弥Goods/);
  assert.match(elements.get('source-list').innerHTML, /墟弥Goods/);
  assert.match(elements.get('published-list').innerHTML, /三月兽/);
  assert.equal(elements.get('stat-visible').textContent, '38');
  assert.equal(elements.get('stat-pending').textContent, '18');
  assert.match(elements.get('city-progress').innerHTML, /上海/);
  assert.match(elements.get('city-progress').innerHTML, /暂未|缺证 —/);
  assert.match(elements.get('weekly-body').innerHTML, /尚未读取到已发布的每周复核周报/);
  assert.match(elements.get('submit-links').innerHTML, /contribute\.html\?type=new-store/);
  assert.equal(elements.get('city-select').value, 'all');
  // 所有同站读取均为相对路径
  for (const url of fetchCalls) {
    if (url.startsWith('https://api.github.com/')) continue;
    assert.ok(!/^https?:\/\//.test(url), `同站读取必须使用相对路径: ${url}`);
  }
  assert.ok(fetchCalls.includes('data/overview.json'));
  assert.ok(fetchCalls.includes('data/pending.json'));
  assert.ok(fetchCalls.includes('data/coverage.json'));
  assert.ok(fetchCalls.includes('web-map-data/index.json'));
  assert.ok(fetchCalls.includes('data/cities.json'));
  void document;
});

test('运行时：加载合成 coverage/index/weekly 后展示多城进度与周报，切换城市读取公开城市包并保持焦点', async () => {
  const routes = {
    'data/overview.json': {
      version: '2026.12.29-42724663',
      counts: { visible_stores: 38 },
      visible_stores: [],
      pending_store_count: 0,
      freshness: {},
    },
    'data/pending.json': { stores: [] },
    'data/coverage.json': coverageFixture(),
    'web-map-data/index.json': indexFixture('2026.12.30-abcdef12'),
    'data/cities.json': CITIES,
    'data/weekly-review.json': weeklyFixture(),
    'web-map-data/cities/shanghai.json': {
      city: 'shanghai',
      stores: [
        {
          id: 'store-sh-001',
          name: '三月兽',
          city: 'shanghai',
          city_name: '上海',
          mall: '百联ZX',
          address: '南京东路',
          arknights_level: 'some',
          verification: 'corroborated',
          status: 'open',
          source_count: 2,
          observation_count: 2,
          last_verified_at: '2026-12-26',
        },
      ],
    },
    'https://api.github.com/repos/shendeguize/arkmap/issues?state=open&per_page=100&sort=updated&direction=desc': [
      {
        number: 12,
        title: '[新增门店] 新店',
        html_url: 'https://github.com/shendeguize/arkmap/issues/12',
        labels: [{ name: 'type/new-store' }, { name: 'help/need-source' }, { name: 'status/community-reported' }],
        created_at: '2026-12-29T00:00:00Z',
      },
    ],
  };
  const { elements, fetchCalls, document } = await runHub({ routes });
  assert.equal(elements.get('notice-banner').hidden, true);
  assert.equal(elements.get('stat-version').textContent, '2026.12.30');
  assert.equal(elements.get('stat-visible').textContent, '38');
  assert.equal(elements.get('stat-eligible').textContent, '25');
  assert.equal(elements.get('stat-target').textContent, '540');
  assert.equal(elements.get('stat-issues').textContent, '1');
  assert.match(elements.get('city-progress').innerHTML, /待核 31/);
  assert.match(elements.get('city-progress').innerHTML, /缺证 7/);
  assert.match(elements.get('city-progress').innerHTML, /近名提示（含已核实分店） 1/);
  assert.equal(elements.get('city-select').value, 'all');
  assert.match(elements.get('city-select').innerHTML, /<option value="beijing">北京<\/option>/);
  assert.match(elements.get('weekly-body').innerHTML, /证据缺失/);
  assert.match(elements.get('weekly-body').innerHTML, /过期 4/);
  assert.match(elements.get('quick-list').innerHTML, /新店/);
  assert.match(elements.get('quick-list').innerHTML, /投稿类型：新增门店/);

  // 切换城市：读取公开城市包、更新焦点保持与成绩
  const select = elements.get('city-select');
  select.value = 'shanghai';
  select.dispatch('change');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.ok(fetchCalls.includes('web-map-data/cities/shanghai.json'));
  assert.equal(elements.get('stat-visible').textContent, '38');
  assert.equal(elements.get('stat-eligible').textContent, '25');
  assert.equal(elements.get('stat-target').textContent, '100');
  assert.equal(elements.get('stat-pending').textContent, '31');
  assert.match(elements.get('published-list').innerHTML, /三月兽/);
  assert.match(elements.get('hero-contribute').href, /contribute\.html\?city=shanghai&type=new-store/);
  assert.match(elements.get('submit-links').innerHTML, /contribute\.html\?city=shanghai&amp;type=new-store/);
  assert.match(elements.get('submit-links').innerHTML, /issues\/new\?template=observation\.yml&amp;title=%E7%9B%AE%E5%87%BB%E8%AE%B0%E5%BD%95&amp;city=%E4%B8%8A%E6%B5%B7/);
  assert.match(elements.get('weekly-body').innerHTML, /上海/);
  assert.doesNotMatch(elements.get('weekly-body').innerHTML, /北京（bj）/);
  assert.equal(document.activeElement, null);
  // 切换到无公开包的城市不报错
  select.value = 'beijing';
  select.dispatch('change');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(elements.get('published-list').innerHTML, '');
  assert.equal(elements.get('published-empty').hidden, false);
  assert.match(elements.get('published-note').textContent, /城市公开数据包暂时读取失败|正在读取/);
  assert.match(elements.get('published-note').textContent, /该城市公开数据包暂时读取失败/);
});

test('近名提示文案：不再承诺不会触发投稿限制，明确新投稿仍单独查重、必要时转人工核对', () => {
  for (const source of [APP_JS, HUB_HTML]) {
    assert.doesNotMatch(source, /不会触发投稿限制|不会影响用户投稿|仍可正常投稿|不影响用户投稿/);
    assert.match(source, /新投稿仍会单独查重，必要时转人工核对/);
  }
  // 协作台静态页保留原口径，协作台运行时脚本改为去重、无分号的两段说明
  assert.match(HUB_HTML, /近名提示包含已核实的不同分店，仅供统计/);
  assert.match(APP_JS, /"近名提示包含已核实的不同分店，不代表待处理重复。新投稿仍会单独查重，必要时转人工核对。"/);
  assert.match(APP_JS, /"以下投稿存在重复风险，仍需人工确认。近名汇总仅供统计，不在此重复列出。"/);
  assert.doesNotMatch(APP_JS, /原始近名计数|两类分开看待|以下为投稿中被自动标记为重复风险的条目/);
  // 其余说明仍保留近名提示仅作提示、非待处理的原始口径
  assert.match(HUB_HTML, /近名提示保留原始计数（含已复核为不同分店的门店），仅作提示，不代表待处理重复/);
  assert.match(APP_JS, /近名提示包含已核实的不同分店，不代表待处理重复/);
  assert.match(APP_JS, /以下投稿存在重复风险，仍需人工确认/);
});

test('近名提示：原始计数 1 含已核实分店，标为非待办且不标红，普通待处理项仍保留', () => {
  // 覆盖字段仍为 9 字段结构，duplicates 保留原始计数（不因已复核而改写为 0）
  const cov = ArkHub.parseCoverage(coverageFixture());
  const row = cov.byId.get('shanghai');
  assert.deepEqual(
    Object.keys(row).sort(),
    ['arknights', 'duplicates', 'eligible', 'id', 'name', 'pending', 'stale', 'target', 'visible']
  );
  assert.equal(row.duplicates, 1);

  // 原始近名提示 1 但没有重复风险 Issue：仅展示“近名提示（含已核实分店）”，不当作待处理
  const noIssue = ArkHub.renderDuplicatePanel({ issues: [], totalDuplicates: 1 });
  assert.equal(noIssue.hasHint, true);
  assert.equal(noIssue.hasItems, true);
  assert.equal(noIssue.issueCount, 0);
  assert.match(noIssue.html, /近名提示（含已核实分店）：原始 1 对/);
  assert.match(noIssue.html, /非待办/);
  assert.match(noIssue.html, /近名提示包含已核实的不同分店，不代表待处理重复/);
  assert.match(noIssue.html, /新投稿仍会单独查重，必要时转人工核对/);
  assert.match(noIssue.html, /近名提示包含已核实的不同分店，不代表待处理重复。新投稿仍会单独查重，必要时转人工核对。/);
  assert.doesNotMatch(noIssue.html, /原始近名计数|仅供统计。|；/);
  assert.doesNotMatch(noIssue.html, /不会触发投稿限制|不会影响用户投稿|仍可正常投稿|不影响用户投稿/);
  assert.doesNotMatch(noIssue.html, /class="tag danger"/);
  assert.doesNotMatch(noIssue.html, /去 GitHub 查看\/确认/);

  // 普通待处理（重复风险 Issue）仍展示并提示人工确认，与原始近名提示区分
  const dupIssue = {
    number: 21,
    title: '[新增门店] 待确认是否重复',
    html_url: 'https://github.com/shendeguize/arkmap/issues/21',
    labels: [{ name: 'type/new-store' }, { name: 'risk/duplicate' }],
    created_at: '2026-12-29T00:00:00Z',
  };
  const withIssue = ArkHub.renderDuplicatePanel({ issues: [dupIssue], totalDuplicates: 1 });
  assert.equal(withIssue.issueCount, 1);
  assert.equal(withIssue.hasHint, true);
  assert.match(withIssue.html, /待确认是否重复/);
  assert.match(withIssue.html, /需要人工确认是否重复/);
  assert.match(withIssue.html, /仍需人工确认/);
  assert.match(withIssue.html, /以下投稿存在重复风险，仍需人工确认。近名汇总仅供统计，不在此重复列出。/);
  assert.match(withIssue.html, /近名提示（含已核实分店）：原始 1 对/);
  assert.ok(withIssue.html.indexOf('待确认是否重复') < withIssue.html.indexOf('近名提示（含已核实分店）'));

  // 原始计数为 0 且无 Issue 时才是空态
  const none = ArkHub.renderDuplicatePanel({ issues: [], totalDuplicates: 0 });
  assert.equal(none.hasItems, false);
  assert.equal(none.html, '');
});

test('运行时：原始近名提示 1 但无重复 Issue 时展示非待办提示，普通待处理消息仍出现在微任务', async () => {
  const routes = {
    'data/overview.json': {
      version: '2026.12.30-abcdef12',
      counts: { visible_stores: 0 },
      visible_stores: [],
      pending_store_count: 0,
      freshness: {},
    },
    'data/pending.json': { stores: [] },
    'data/coverage.json': coverageFixture(),
    'web-map-data/index.json': indexFixture('2026.12.30-abcdef12'),
    'data/cities.json': CITIES,
    'https://api.github.com/repos/shendeguize/arkmap/issues?state=open&per_page=100&sort=updated&direction=desc': [
      {
        number: 31,
        title: '[信息修正] 普通待处理',
        html_url: 'https://github.com/shendeguize/arkmap/issues/31',
        labels: [{ name: 'type/update' }, { name: 'help/need-source' }],
        created_at: '2026-12-29T00:00:00Z',
      },
    ],
  };
  const { elements } = await runHub({ routes });
  assert.equal(elements.get('duplicate-empty').hidden, true);
  const dupHtml = elements.get('duplicate-list').innerHTML;
  assert.match(dupHtml, /近名提示（含已核实分店）：原始 1 对/);
  assert.match(dupHtml, /非待办/);
  assert.match(dupHtml, /近名提示包含已核实的不同分店，不代表待处理重复/);
  assert.match(dupHtml, /新投稿仍会单独查重，必要时转人工核对/);
  assert.doesNotMatch(dupHtml, /原始近名计数|仅供统计。|；/);
  assert.doesNotMatch(dupHtml, /不会触发投稿限制|不会影响用户投稿|仍可正常投稿|不影响用户投稿/);
  assert.doesNotMatch(dupHtml, /class="tag danger"/);
  // 普通待处理仍在微任务里提示
  assert.match(elements.get('quick-list').innerHTML, /普通待处理/);
  assert.match(elements.get('quick-list').innerHTML, /需要补充一条公开来源/);
  // 城市卡片提示使用近名提示含义且不标红
  assert.match(elements.get('city-progress').innerHTML, /近名提示（含已核实分店） 1/);
  assert.doesNotMatch(elements.get('city-progress').innerHTML, /class="tag danger">近名提示/);
});

test('运行时：重复风险 Issue 与原始近名提示同时存在时分别展示，普通 Issue 仍提示', async () => {
  const routes = {
    'data/overview.json': {
      version: '2026.12.30-abcdef12',
      counts: { visible_stores: 0 },
      visible_stores: [],
      pending_store_count: 0,
      freshness: {},
    },
    'data/pending.json': { stores: [] },
    'data/coverage.json': coverageFixture(),
    'web-map-data/index.json': indexFixture('2026.12.30-abcdef12'),
    'data/cities.json': CITIES,
    'https://api.github.com/repos/shendeguize/arkmap/issues?state=open&per_page=100&sort=updated&direction=desc': [
      {
        number: 41,
        title: '[新增门店] 重复风险投稿',
        html_url: 'https://github.com/shendeguize/arkmap/issues/41',
        labels: [{ name: 'type/new-store' }, { name: 'risk/duplicate' }],
        created_at: '2026-12-29T00:00:00Z',
      },
      {
        number: 42,
        title: '[目击记录] 普通目击待确认',
        html_url: 'https://github.com/shendeguize/arkmap/issues/42',
        labels: [{ name: 'type/observation' }, { name: 'help/need-confirmation' }],
        created_at: '2026-12-29T00:00:00Z',
      },
    ],
  };
  const { elements } = await runHub({ routes });
  const dupHtml = elements.get('duplicate-list').innerHTML;
  assert.equal(elements.get('duplicate-empty').hidden, true);
  assert.match(dupHtml, /重复风险投稿/);
  assert.match(dupHtml, /近名提示（含已核实分店）：原始 1 对/);
  assert.match(dupHtml, /仍需人工确认/);
  assert.match(dupHtml, /以下投稿存在重复风险，仍需人工确认。近名汇总仅供统计，不在此重复列出。/);
  assert.doesNotMatch(dupHtml, /原始近名计数|两类分开看待/);
  assert.match(elements.get('quick-list').innerHTML, /普通目击待确认/);
  assert.match(elements.get('quick-list').innerHTML, /等待有人顺手确认/);
  // 不在 UI 中硬编码具体城市或复核数量
  assert.doesNotMatch(APP_JS, /广州|guangzhou/);
  assert.doesNotMatch(HUB_HTML, /广州|guangzhou/);
});
