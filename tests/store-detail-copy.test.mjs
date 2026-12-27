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
  assert.equal(page.data.sources.length, 2, '来源保持可查');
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
  assert.equal(second.page.data.observationsTitle, '目击记录', '空态标题保持普通目击记录');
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
  assert.equal(page.data.boxes.length, 1);
  assert.equal(page.data.boxes[0].box_no, '52.0');
  assert.equal(page.data.boxes[0].statusLabel, '已发售');
  assert.equal(page.data.boxes[0].operatorsNoteText, '');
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
  assert.equal(page.data.observationsTitle, '历史目击记录', '全为历史目击时标题标明历史');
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
  assert.equal(historyPage.data.observationsTitle, '历史目击记录');
  assert.equal(historyPage.data.observationsMixed, false);
  assert.equal(historyPage.data.observations[0].observedText, '2024-09-12');
  assert.equal(historyPage.data.observations[0].freshnessLabel, '超过 30 天，历史信息');

  const recentPage = await loadSynthetic([recent]);
  assert.equal(recentPage.data.observationsTitle, '目击记录');
  assert.equal(recentPage.data.observationsMixed, false);
  assert.equal(recentPage.data.observations[0].observedText, '2026-12-26');
  assert.equal(recentPage.data.observations[0].freshnessLabel, '24 小时内');

  const mixedPage = await loadSynthetic([historical, recent]);
  assert.equal(mixedPage.data.observationsTitle, '目击记录');
  assert.equal(mixedPage.data.observationsMixed, true);
  const byId = Object.fromEntries(mixedPage.data.observations.map((o) => [o.id, o]));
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
