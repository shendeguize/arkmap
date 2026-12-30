import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadBundled, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORE_WXML = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/store/store.wxml'), 'utf8');
const STORE_WXSS = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/store/store.wxss'), 'utf8');

const INTERNAL_TEXT =
  /(^|[\s；;，,、。：:（(【\["“”])S\d+(?:\s*\/\s*S?\d+)*(?=\s|$|[；;，,、。：:）)】\]])|摘要称|摘要也|主干来源|首版门店清单|AI\s*摘要|待补充|未点名|作为目击来源|坐标先定位|百度百科也提及|营业中|方舟相关度待核实/;

// 旧线上数据（GitHub Issue 投稿）携带的审核/追溯术语，不得出现在任何用户可见字段
const REVIEW_TERMS =
  /Issue\s*#\d+|GitHub\s*Issue\s*Form|审核人|payload\s*[0-9a-f]{6,}|@auto-review|@reviewer|自愿确认|不冒充亲访|非实地核实|非本人实访|坐标依据|探访日期字段含义|回查线索|GCJ-02/;

function visibleTexts(page) {
  const d = page.data;
  const out = {
    notesText: d.notesText,
    storeName: d.store && d.store.name,
    storeAddress: d.store && d.store.address,
    levelLabel: d.levelLabel,
    verifyLabel: d.verifyLabel,
    statusLabel: d.statusLabel,
  };
  for (const obs of d.observations) {
    out[obs.id + '.notes'] = obs.notesText;
    out[obs.id + '.title'] = obs.source_title;
    out[obs.id + '.author'] = obs.source_author;
  }
  for (const [i, src] of d.sources.entries()) {
    out['src' + i + '.note'] = src.noteText;
    out['src' + i + '.title'] = src.title;
    out['src' + i + '.author'] = src.author;
  }
  for (const box of d.boxes) {
    out[box.id + '.notes'] = box.notesText;
    out[box.id + '.operators'] = box.operatorsNoteText;
  }
  return out;
}

function assertNoReviewTerms(page, label) {
  for (const [key, value] of Object.entries(visibleTexts(page))) {
    if (typeof value !== 'string') continue;
    assert.doesNotMatch(value, REVIEW_TERMS, `${label} ${key} 泄漏审核/内部术语：${value}`);
  }
}

async function loadDetail(id, dataBaseUrl = '') {
  const { page } = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl },
  });
  page.onLoad({ id });
  await flush(4);
  return page;
}

function renderedTexts(page) {
  const d = page.data;
  const out = {
    notesText: d.notesText,
    levelLabel: d.levelLabel,
    verifyLabel: d.verifyLabel,
    statusLabel: d.statusLabel,
  };
  for (const obs of d.observations) {
    out[obs.id + '.notes'] = obs.notesText;
    out[obs.id + '.title'] = obs.source_title;
    out[obs.id + '.author'] = obs.source_author;
  }
  for (const [i, src] of d.sources.entries()) {
    out['src' + i + '.note'] = src.noteText;
    out['src' + i + '.title'] = src.title;
    out['src' + i + '.author'] = src.author;
  }
  for (const box of d.boxes) {
    out[box.id + '.notes'] = box.notesText;
    out[box.id + '.operators'] = box.operatorsNoteText;
  }
  return out;
}

test('门店详情：store-sh-006 不展示未经整理的采集备注，保留地址楼层与来源', async () => {
  const page = await loadDetail('store-sh-006');
  assert.equal(page.data.loading, false);
  assert.equal(page.data.error, '');
  assert.equal(page.data.store.name, '万代魂（TAMASHII NATIONS）');
  assert.equal(page.data.store.mall, '百联ZX创趣场');
  assert.equal(page.data.store.floor, '1F');
  assert.equal(page.data.store.address, '上海市黄浦区南京东路340-372号百联ZX创趣场');
  assert.equal(page.data.notesText, '', '含“称…/摘要称…”的采集备注不得展示');
  assert.doesNotMatch(JSON.stringify(renderedTexts(page)), /称万代魂海外首家旗舰店|摘要称L1/);
  assert.equal(page.data.sources.length, 5, '原有 2 条与官方 3 条来源均保持可查');
  // 原有 2 条来源保留。
  const sourceUrls = page.data.sources.map((s) => s.url);
  assert.ok(sourceUrls.includes('https://www.jiemian.com/article/11984362.html'));
  assert.ok(sourceUrls.includes('https://post.smzdm.com/zz/p/apwgd9gw/'));
  // 官方 3 条来源完整且去重：2022 公告、2023 开业公告、魂ウェブ现行门店页；同一 URL 只出现一次。
  const officialUrls = [
    'https://www.bandainamcochina.cn/zh-cn/news/tamashii-nations%E6%97%A5%E6%9C%AC%E6%B5%B7%E5%A4%96%E9%A6%96%E5%AE%B6%E5%BA%97%E9%93%BA%E5%8D%B3%E5%B0%86%E4%BA%8E%E4%B8%AD%E5%9B%BD%E4%B8%8A%E6%B5%B7%E5%BC%80%E4%B8%9A%EF%BC%81/',
    'https://www.bandainamcochina.cn/zh-cn/news/%E4%B8%87%E4%BB%A3%E9%AD%82%E6%B5%B7%E5%A4%96%E9%A6%96%E5%AE%B6%E6%97%97%E8%88%B0%E5%BA%97%E3%80%8Etamashii-nations-store-shanghai%E3%80%8F%E5%B0%86%E4%BA%8E1%E6%9C%8815%E6%97%A5%E5%BC%80%E4%B8%9A/',
    'https://tamashiiweb.com/store/shanghai/',
  ];
  for (const url of officialUrls) {
    assert.equal(sourceUrls.filter((u) => u === url).length, 1, '官方来源应完整且去重: ' + url);
  }
  assert.equal(new Set(sourceUrls).size, sourceUrls.length, '来源 URL 不得重复');
  assert.ok(page.data.sources.every((s) => s.url && /^\d{4}-\d{2}-\d{2}$/.test(s.accessedText)));
  assert.ok(page.data.sources.every((s) => !/主干来源|AI\s*摘要|辅助线索/.test(s.noteText || '')));
  assert.equal(page.data.levelLabel, '待核实', '不再重复“方舟相关度”前缀');
  assert.equal(page.data.statusLabel, '上次核对时在营', '不使用“营业中”实时表述');
  assert.doesNotMatch(STORE_WXML, /备注：/, '门店详情不直接展示原始 notes');
  assert.doesNotMatch(STORE_WXML, /\{\{\s*(?:store|detail)\.notes\s*\}\}/);
  assert.match(STORE_WXML, /store\.mall\}\}\{\{store\.floor/, '楼层保持展示');
  assert.match(STORE_WXML, /store\.address/, '地址保持展示');
});

test('门店详情：store-sh-050 保留目击详情且清理内部编号/采集口径', async () => {
  const page = await loadDetail('store-sh-050');
  assert.equal(page.data.store.name, '漫魂（迪美M³店）');
  assert.equal(page.data.store.address, '上海市普陀区金沙江路1685号118广场1楼');
  assert.equal(page.data.notesText, '', '整理备注不直接展示');
  assert.equal(page.data.observations.length, 3);
  assert.ok(page.data.observations.some((o) => o.id === 'obs-sh-017'));
  const obsNotes = page.data.observations.map((o) => o.notesText);
  assert.ok(obsNotes.every((n) => n && !/^称/.test(n)), '目击备注去掉内部“称”前缀');
  assert.ok(obsNotes.every((n) => !/(^|\s)S\d+/.test(n)));
  assert.ok(obsNotes.some((n) => n.includes('限量版通行证发行')));
  assert.ok(obsNotes.some((n) => n.includes('限量周边不到一小时售罄')));
  assert.equal(page.data.sources.length, 5);
  assert.ok(
    page.data.sources.some((s) => s.noteText && !/^提到|^(?:摘要)?称/.test(s.noteText)),
    '保留事实来源摘要'
  );
  assert.ok(page.data.sources.every((s) => !/^提到|^(?:摘要)?称/.test(s.noteText || '')));
  assert.ok(page.data.sources.every((s) => !/(^|\s)S\d+|百度百科也提及/.test(s.noteText || '')));
  assert.ok(page.data.sources.some((s) => s.noteText.includes('限量版通行证发行')));
  assert.ok(page.data.sources.every((s) => s.url && /^\d{4}-\d{2}-\d{2}$/.test(s.accessedText)));
  assert.equal(page.data.levelLabel, '方舟谷较多');
  assert.equal(page.data.statusLabel, '上次核对时在营');
});

test('门店详情：空态不重复展示说明，空盒号卡片隐藏', async () => {
  assert.match(STORE_WXML, /\{\{observationsTitle\}\}/);
  assert.doesNotMatch(STORE_WXML, /近期目击/, '标题不暗示近期，保留历史目击记录');
  assert.match(STORE_WXML, /observations\.length > 0[\s\S]*目击只代表当时见过/);
  assert.match(STORE_WXML, /observations\.length === 0[\s\S]*暂无目击记录/);
  assert.match(STORE_WXML, /wx:if="\{\{boxes\.length > 0\}\}" class="card"[\s\S]*盒号信息/);
  assert.doesNotMatch(STORE_WXML, /暂无盒号信息/);

  const second = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  const data = loadMiniModule('utils/data.js');
  data.getStoreDetail = async () => ({
    detail: {
      id: 'store-empty',
      name: '空状态门店',
      address: '测试地址',
      mall: '测试商场',
      floor: '2F',
      latitude: 31.2,
      longitude: 121.4,
      coordinate_precision: 'store',
      status: 'open',
      arknights_level: 'unknown',
      verification: 'corroborated',
      observations: [],
      boxes: [],
      sources: [],
    },
    source: 'bundled',
    stale: false,
  });
  data.getManifest = async () => ({ manifest: { generated_at: '2026-12-26' } });
  data.getCatalog = async () => ({ catalog: { boxes: [] } });
  second.page.onLoad({ id: 'store-empty' });
  await flush(3);
  assert.equal(second.page.data.error, '');
  assert.equal(second.page.data.observations.length, 0);
  assert.equal(second.page.data.observationsTitle, '相关记录', '空态标题保持中性相关记录');
  assert.equal(second.page.data.observationsMixed, false);
  assert.equal(second.page.data.boxes.length, 0);
  assert.equal(second.page.data.levelLabel, '待核实');
  assert.equal(second.page.data.statusLabel, '上次核对时在营');
});

test('门店详情：信任标签不折行、已有目击与盒号详情正常', async () => {
  assert.match(STORE_WXSS, /\.verify-tag\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(STORE_WXSS, /\.store-title\s*\{[^}]*flex:\s*1/);

  const page = await loadDetail('store-sh-001');
  assert.equal(page.data.observations.length, 2);
  assert.equal(page.data.boxes.length, 0, '001 已解除品牌公告 52.0 分店关联，不再展示 52.0 盒号');
  const page54 = await loadDetail('store-sh-051');
  assert.equal(page54.data.boxes.length, 1);
  assert.equal(page54.data.boxes[0].box_no, '54.0');
  assert.equal(page54.data.boxes[0].statusLabel, '已发售');
  assert.equal(page54.data.boxes[0].operatorsNoteText, '');
  assert.ok(page.data.observations.every((o) => o.notesText && !/(^|\s)S\d+/.test(o.notesText)));
  assert.ok(page.data.observations.every((o) => !/^称/.test(o.notesText)));
  assert.equal(page.data.verifyLabel, '社区反馈（多来源）');
});

test('门店详情：全部内置门店渲染文本不泄漏内部编号与采集口径', async () => {
  const bundled = loadBundled();
  const ids = Object.keys(bundled.stores);
  assert.ok(ids.length >= 30);
  for (const id of ids) {
    const page = await loadDetail(id);
    assert.equal(page.data.loading, false, id);
    assert.equal(page.data.error, '', id);
    assert.ok(page.data.store.name, id);
    assert.ok(page.data.store.address, id);
    const texts = renderedTexts(page);
    for (const [key, value] of Object.entries(texts)) {
      if (typeof value !== 'string') continue;
      assert.doesNotMatch(value, INTERNAL_TEXT, `${id} ${key} 泄漏内部文本：${value}`);
    }
    assert.notEqual(page.data.statusLabel, '营业中', id);
    assert.doesNotMatch(page.data.levelLabel, /方舟相关度/, id);
    assert.ok(page.data.sources.length > 0, id);
    assert.ok(page.data.sources.every((s) => s.url), id);
  }
});

test('门店详情：store-sh-002 历史目击保留客观信息，隐藏宣传评价且不把转述改为事实', async () => {
  const page = await loadDetail('store-sh-002');
  assert.equal(page.data.store.name, '模玩熊（Kuma Toys）');
  assert.equal(page.data.notesText, '');
  assert.equal(page.data.observations.length, 1);
  const obs = page.data.observations[0];
  assert.equal(obs.observedText, '2024-09-12', '保留原始目击日期');
  assert.equal(obs.freshnessLabel, '超过 30 天，历史信息', '保留时间类别');
  assert.equal(obs.sourceTypeLabel, '公开笔记/攻略', '保留来源类型');
  assert.equal(obs.source_title, '🎉上海明日方舟吃谷全攻略🎉', '保留来源标题');
  assert.equal(obs.source_url, 'https://mbd.baidu.com/newspage/data/dtlandingsuper?nid=dt_4877131903020906592');
  assert.equal(obs.notesText, '', '宣传评价“原价谷子、品质有保障”不得展示');
  assert.doesNotMatch(JSON.stringify(renderedTexts(page)), /品质有保障|原价谷子|商家背书/);
  assert.equal(page.data.statusLabel, '上次核对时在营');
  assert.equal(page.data.observationsTitle, '历史相关记录', '公开笔记非玩家目击，使用中性历史相关记录');
  assert.equal(page.data.observationsMixed, false);
  assert.match(STORE_WXML, /\{\{observationsTitle\}\}/);
  assert.doesNotMatch(STORE_WXML, /近期目击/);
});

test('门店详情：转述备注保留来源口吻，不改成事实陈述', async () => {
  const page = await loadDetail('store-sh-001');
  const obs = page.data.observations.find((o) => o.id === 'obs-sh-001');
  assert.ok(obs);
  assert.equal(obs.notesText, '攻略将百联ZX 1F三月兽列为原价谷子/立牌色纸等。', '原有客观转述保留，不强行改写');
  assert.doesNotMatch(obs.notesText, /(^|\s)S\d+/);
  const page2 = await loadDetail('store-sh-010');
  const obs2 = page2.data.observations.find((o) => o.id === 'obs-sh-007');
  assert.ok(obs2);
  assert.match(obs2.notesText, /^来源称：新世界城4F谷子店产品包括明日方舟/, '保留转述口吻而非事实陈述');
  assert.doesNotMatch(obs2.notesText, /(^|\s)S\d+/);
});

test('门店详情：历史、近期、混合目击的标题与逐项日期', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-27T12:00:00Z') });
  const base = {
    id: 'store-copy-test',
    name: '目击标题测试店',
    address: '测试地址',
    mall: '测试商场',
    floor: '1F',
    latitude: 31.2,
    longitude: 121.4,
    coordinate_precision: 'store',
    status: 'open',
    arknights_level: 'some',
    verification: 'corroborated',
    boxes: [],
    sources: [],
  };
  const historical = {
    id: 'obs-hist',
    store_id: 'store-copy-test',
    box_ids: [],
    product_types: ['official_goods'],
    observed_at: '2024-09-12',
    source_type: 'web_note',
    source_title: '历史来源',
    source_url: 'https://example.com/hist',
    notes: '',
  };
  const recent = {
    id: 'obs-new',
    store_id: 'store-copy-test',
    box_ids: [],
    product_types: ['pass'],
    observed_at: '2026-12-26',
    source_type: 'player_report',
    source_title: '近期来源',
    source_url: 'https://example.com/new',
    notes: '',
  };
  async function loadSynthetic(observations) {
    const { page } = loadPage('pages/store/store.js', {
      wxMock: createWxMock({}),
      config: { dataBaseUrl: '' },
    });
    const data = loadMiniModule('utils/data.js');
    data.getStoreDetail = async () => ({
      detail: { ...base, observations },
      source: 'bundled',
      stale: false,
    });
    data.getManifest = async () => ({ manifest: { generated_at: '2026-12-26' } });
    data.getCatalog = async () => ({ catalog: { boxes: [] } });
    page.onLoad({ id: base.id });
    await flush(3);
    return page;
  }

  const historyPage = await loadSynthetic([historical]);
  assert.equal(historyPage.data.observationsTitle, '历史相关记录');
  assert.equal(historyPage.data.observations[0].dateLabel, '记录日期');
  assert.equal(historyPage.data.observationsMixed, false);
  assert.equal(historyPage.data.observations[0].observedText, '2024-09-12');
  assert.equal(historyPage.data.observations[0].freshnessLabel, '超过 30 天，历史信息');

  const recentPage = await loadSynthetic([recent]);
  assert.equal(recentPage.data.observationsTitle, '目击记录');
  assert.equal(recentPage.data.observationsMixed, false);
  assert.equal(recentPage.data.observations[0].observedText, '2026-12-26');
  assert.equal(recentPage.data.observations[0].freshnessLabel, '24 小时内');

  const mixedPage = await loadSynthetic([historical, recent]);
  assert.equal(mixedPage.data.observationsTitle, '相关记录');
  assert.equal(mixedPage.data.observationsMixed, true);
  assert.equal(mixedPage.data.observationsKind, 'neutral');
  const byId = Object.fromEntries(mixedPage.data.observations.map((o) => [o.id, o]));
  assert.equal(byId['obs-hist'].dateLabel, '记录日期');
  assert.equal(byId['obs-new'].dateLabel, '目击日期');
  assert.equal(byId['obs-hist'].observedText, '2024-09-12');
  assert.equal(byId['obs-hist'].freshnessLabel, '超过 30 天，历史信息');
  assert.equal(byId['obs-new'].observedText, '2026-12-26');
  assert.equal(byId['obs-new'].freshnessLabel, '24 小时内');
  assert.match(STORE_WXML, /observationsMixed[\s\S]*逐项查看目击日期/);
  assert.match(STORE_WXML, /目击日期 \{\{item\.observedText\}\}/);
});

test('门店详情：源数据不含品质保证与绝对化宣传备注', () => {
  const banned = /品质有保障|有保障|必去|最多的地方|人少谷多|余留款式|绝对|百分百|100%|全网第一|唯一|首家|稀缺|量多|较多|热门|冷门|立牌多|风格相似|主打/;
  const dir = path.join(ROOT, 'data/observations');
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length > 0);
  for (const file of files) {
    const obs = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    assert.doesNotMatch(obs.notes || '', banned, `${file} 备注含无依据宣传用语`);
  }
  const storeDir = path.join(ROOT, 'data/stores');
  const storeFiles = fs.readdirSync(storeDir).filter((name) => name.endsWith('.json'));
  assert.ok(storeFiles.length > 0);
  for (const file of storeFiles) {
    const store = JSON.parse(fs.readFileSync(path.join(storeDir, file), 'utf8'));
    assert.doesNotMatch(store.notes || '', banned, `${file} 门店备注含无依据宣传用语`);
  }
});

test('门店详情：重试提示真实发起请求，失败不隐藏且给出明确提示', async () => {
  const bundled = loadBundled();
  const BASE = 'https://cdn.example.test/arkmap';
  let offline = true;
  const urls = [];
  function request(opts) {
    urls.push(opts.url);
    Promise.resolve().then(() => {
      if (offline) {
        if (opts.fail) opts.fail({ errMsg: 'request:fail simulated' });
        return;
      }
      let data;
      if (opts.url.endsWith('/manifest.json')) data = bundled.manifest;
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
    });
  }
  const { page } = loadPage('pages/store/store.js', {
    wxMock: createWxMock({ request }),
    config: { dataBaseUrl: BASE, cloudEnv: '', dataCloudFunction: '' },
  });
  page.onLoad({ id: 'store-sh-002' });
  await flush(5);
  assert.equal(page.data.stale, true);
  assert.equal(page.data.staleNotice, '当前信息可能过期');
  assert.ok(page.data.store.name, '降级仍展示门店内容，不白屏');
  assert.ok(urls.length > 0, '首次加载应发起真实请求');
  const before = urls.length;

  await page.load();
  await flush(5);
  assert.ok(urls.length > before, '点击重试必须重新发起请求');
  assert.equal(page.data.stale, true);
  assert.equal(page.data.staleNotice, '重试未成功，当前仍为可能过期的信息', '重试失败不能隐藏');
  assert.ok(page.data.store.name);

  offline = false;
  const retryStart = urls.length;
  await page.load();
  await flush(5);
  assert.ok(urls.length > retryStart);
  assert.equal(page.data.stale, false, '网络恢复后重试应成功');
  assert.equal(page.data.staleNotice, '');
});


test('门店详情：旧线上 Issue 投稿形状（合成脱敏）清洗审核术语并保留真实来源', async () => {
  const oldOnlineDetail = {
    id: 'store-synth-99',
    name: '示例门店（测试商场店）',
    address: '测试地址 1 号',
    mall: '测试商场',
    floor: '2F',
    latitude: 31.2,
    longitude: 121.4,
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    verification: 'reviewed',
    last_verified_at: '2026-12-29',
    notes:
      '按公开资料整理，非实地核实，不冒充亲访，不代表当前库存。\n' +
      '探访日期字段含义：仅填主要公开来源页面显示日期 12-13，非到店日期。\n' +
      '主要来源：页面编辑于 12-13 的笔记称 54.0 通行证到店上新，仅历史公告，非当前现货。\n' +
      '坐标依据：复用同商场公开坐标 31.2,121.4（GCJ-02，mall）。\n' +
      '由 Issue #99 投稿并由 @reviewer 自愿确认；建议后续补充第二独立来源。',
    sources: [
      {
        type: 'official_account',
        title: 'Issue #99: [新增门店] 示例门店（测试商场店）',
        url: 'https://github.com/example/example/issues/99',
        author: 'reviewer',
        published_at: '2026-12-29',
        accessed_at: '2026-12-29',
        note: 'GitHub Issue Form 投稿；审核人 @reviewer；payload deadbeefcafe',
      },
      {
        type: 'official_account',
        title: '测试商场公告：示例门店通行证上新',
        url: 'https://example.com/notice',
        author: '测试商场（公开公告）',
        published_at: '2026-12-14',
        accessed_at: '2026-12-28',
        note: '公开上新记录明确2026-12-14当日有通行证54.0现货，仅指当日，非实地核实，不代表当前库存。',
      },
    ],
    observations: [
      {
        id: 'obs-synth-1',
        store_id: 'store-synth-99',
        box_ids: [],
        product_types: ['pass'],
        observed_at: '2026-12-14',
        source_type: 'official_account',
        source_title: 'Issue #98: [目击记录] 示例门店（测试商场店）',
        source_url: 'https://github.com/example/example/issues/98',
        source_author: 'reviewer',
        notes: '门店于 2026 年 12 月 14 日公布 54.0 到货消息。仅供回顾，出发前请向店家确认。\n由 Issue #98 投稿并由 @auto-review 自愿确认。',
      },
    ],
    boxes: [],
  };
  const { page } = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  const data = loadMiniModule('utils/data.js');
  data.getStoreDetail = async () => ({ detail: oldOnlineDetail, source: 'remote', stale: false });
  data.getManifest = async () => ({ manifest: { generated_at: '2026-12-29' } });
  data.getCatalog = async () => ({ catalog: { boxes: [] } });
  page.onLoad({ id: oldOnlineDetail.id });
  await flush(3);

  assertNoReviewTerms(page, 'synthetic-old-online');
  assert.equal(page.data.error, '');

  // 来源：Issue 标题转为简洁业务标题，作者显示“用户投稿”，审核备注清空
  assert.equal(page.data.sources[0].title, '新增门店：示例门店（测试商场店）');
  assert.equal(page.data.sources[0].author, '用户投稿');
  assert.equal(page.data.sources[0].noteText, '');
  assert.equal(page.data.sources[0].url, 'https://github.com/example/example/issues/99', '来源链接保留');

  // 正常来源保持原样，事实与时效提示保留
  assert.equal(page.data.sources[1].title, '测试商场公告：示例门店通行证上新');
  assert.equal(page.data.sources[1].author, '测试商场（公开公告）');
  assert.match(page.data.sources[1].noteText, /2026-12-14/);
  assert.match(page.data.sources[1].noteText, /不代表当前库存/);
  assert.doesNotMatch(page.data.sources[1].noteText, /非实地核实/);

  // 目击：标题/作者清洗，事实与“仅供回顾”提示保留
  const obs = page.data.observations[0];
  assert.equal(obs.source_title, '官方信息：示例门店（测试商场店）');
  assert.equal(obs.source_author, '', '官方记录不显示“用户投稿”');
  assert.match(obs.notesText, /2026 年 12 月 14 日公布 54\.0 到货消息/);
  assert.match(obs.notesText, /仅供回顾/);
  assert.doesNotMatch(obs.notesText, /Issue|auto-review|自愿确认/);

  // 门店说明：转为自然审慎措辞，保留日期与不暗示库存的提示
  assert.match(page.data.notesText, /未经实地核实/);
  assert.match(page.data.notesText, /不代表当前库存/);
  assert.match(page.data.notesText, /不代表到店日期/);
  assert.match(page.data.notesText, /54\.0/);
  assert.doesNotMatch(page.data.notesText, /不冒充亲访|坐标依据|探访日期字段含义|GCJ-02/);
});

test('门店详情：store-sh-051 非实地核实/坐标口径转为自然措辞且保留事实', async () => {
  const page = await loadDetail('store-sh-051');
  assertNoReviewTerms(page, 'store-sh-051');
  assert.match(page.data.notesText, /未经实地核实/);
  assert.match(page.data.notesText, /2026-12-14/);
  assert.match(page.data.notesText, /不代表当前库存/);
  assert.ok(page.data.sources.some((s) => /百联ZX创趣场公告/.test(s.title)));
  assert.ok(page.data.sources.some((s) => s.author === '百联ZX创趣场（公开公告）'));
  assert.ok(page.data.sources.every((s) => s.url && /^\d{4}-\d{2}-\d{2}$/.test(s.accessedText)));
  assert.equal(page.data.observations.length, 2);
  assert.ok(page.data.observations.every((o) => /2026-12/.test(o.observedText)));
  assert.ok(page.data.observations.every((o) => /不代表当前库存/.test(o.notesText)));
});

test('门店详情：store-sh-052 至 056 的 Issue 投稿来源与 054 目击不展示审核术语', async () => {
  const expectations = {
    'store-sh-052': { title: '新增门店：莉糖屋（华盛小亭店）' },
    'store-sh-053': { title: '新增门店：萌购（百联ZX造趣场店）' },
    'store-sh-054': { title: '新增门店：树枝谷岛（华盛小亭店）' },
    'store-sh-055': { title: '新增门店：玉见星间模玩谷铺（华盛街店）' },
    'store-sh-056': { title: '新增门店：AKIBA GO（百联ZX造趣场店）' },
  };
  for (const [id, expected] of Object.entries(expectations)) {
    const page = await loadDetail(id);
    assertNoReviewTerms(page, id);
    const issueSource = page.data.sources[0];
    assert.equal(issueSource.title, expected.title, id);
    assert.equal(issueSource.author, '用户投稿', id);
    assert.equal(issueSource.noteText, '', id);
    assert.ok(issueSource.url, `${id} 保留来源链接`);
    assert.ok(page.data.sources.every((s) => s.url && /^\d{4}-\d{2}-\d{2}$/.test(s.accessedText)), id);
  }

  const page054 = await loadDetail('store-sh-054');
  assert.equal(page054.data.observations.length, 1);
  const obs = page054.data.observations[0];
  assert.equal(obs.source_title, '官方信息：树枝谷岛（华盛小亭店）');
  assert.equal(obs.source_author, '', '官方记录不显示“用户投稿”');
  assert.equal(obs.dateLabel, '来源日期', '官方页面日期不称为目击日期');
  assert.match(obs.notesText, /2026 年 11 月 8 日公布华盛小亭 BE-85 的 54\.0 到货消息/);
  assert.match(obs.notesText, /出发前请向店家确认/);
  assert.doesNotMatch(obs.notesText, /Issue #7|@auto-review|自愿确认/);

  // 门店级 notes 当前未在 store.wxml 渲染（仅目击/盒号 notesText 与来源 noteText 有绑定）；
  // 对 056 校验清洗后的公开说明与来源事实，同时断言模板不渲染门店级 notesText。
  assert.doesNotMatch(STORE_WXML, /\{\{\s*notesText\s*\}\}/, '门店级 notesText 不得直接绑定渲染');
  const page056 = await loadDetail('store-sh-056');
  assert.equal(page056.data.notesText, '', '含“提到/未核实”等采集口径的门店备注不在详情渲染');
  assert.equal(page056.data.verifyLabel, '已核实');
  assert.equal(page056.data.store.address, '上海市杨浦区四平路2500号百联ZX造趣场L2');
  assert.ok(page056.data.sources[0].url);
  assert.ok(page056.data.sources[0].publishedText);
  assert.ok(page056.data.sources[0].accessedText);
  assert.equal(page056.data.sources[0].author, '用户投稿');
});

test('门店详情：全部内置门店渲染文本不泄漏审核/投稿追溯术语', async () => {
  const bundled = loadBundled();
  const ids = Object.keys(bundled.stores);
  assert.ok(ids.length >= 38);
  for (const id of ids) {
    const page = await loadDetail(id);
    assert.equal(page.data.loading, false, id);
    assert.equal(page.data.error, '', id);
    assertNoReviewTerms(page, id);
  }
});
