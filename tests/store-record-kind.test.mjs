import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORE_WXML = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/store/store.wxml'), 'utf8');

const base = {
  id: 'store-kind-test',
  name: '记录类型测试店',
  address: '测试地址 1 号',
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

const official = {
  id: 'obs-official',
  store_id: 'store-kind-test',
  box_ids: [],
  product_types: ['pass'],
  observed_at: '2026-12-13',
  source_type: 'official_account',
  source_title: 'Issue #9902: [目击记录] 记录类型测试店',
  source_url: 'https://github.com/example/example/issues/9902',
  source_author: 'fixture-author',
  notes: '店方发布的信息。',
};
const officialPlain = {
  id: 'obs-official-plain',
  store_id: 'store-kind-test',
  box_ids: [],
  product_types: ['pass'],
  observed_at: '2026-11-20',
  source_type: 'official_account',
  source_title: '商场公告：测试店通行证上新',
  source_url: 'https://example.com/notice',
  source_author: '测试商场（公开公告）',
  notes: '',
};
const player = {
  id: 'obs-player',
  store_id: 'store-kind-test',
  box_ids: [],
  product_types: ['pass'],
  observed_at: '2026-12-26',
  source_type: 'player_report',
  source_title: '独立玩家到店笔记',
  source_url: 'https://example.com/player',
  source_author: '',
  notes: '到店看到通行证。',
};
const note = {
  id: 'obs-note',
  store_id: 'store-kind-test',
  box_ids: [],
  product_types: ['official_goods'],
  observed_at: '2024-09-12',
  source_type: 'web_note',
  source_title: '公开攻略',
  source_url: 'https://example.com/note',
  source_author: '攻略作者',
  notes: '',
};

async function loadSynthetic(observations, sources = []) {
  const { page } = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  const data = loadMiniModule('utils/data.js');
  data.getStoreDetail = async () => ({
    detail: { ...base, observations, sources },
    source: 'bundled',
    stale: false,
  });
  data.getManifest = async () => ({ manifest: { generated_at: '2026-12-26' } });
  data.getCatalog = async () => ({ catalog: { boxes: [] } });
  page.onLoad({ id: base.id });
  await flush(3);
  return page;
}

test('门店记录类型：官方账号记录使用“官方信息/来源日期”，不显示“目击记录：…”或“用户投稿”', async () => {
  const page = await loadSynthetic([official]);
  assert.equal(page.data.observationsTitle, '官方信息');
  const obs = page.data.observations[0];
  assert.equal(obs.dateLabel, '来源日期');
  assert.equal(obs.source_title, '官方信息：记录类型测试店');
  assert.equal(obs.source_author, '');
  assert.doesNotMatch(obs.source_title, /目击记录/);
  assert.doesNotMatch(obs.source_author, /用户投稿/);
  assert.match(STORE_WXML, /条记录/);
  assert.match(STORE_WXML, /\{\{item\.dateLabel\}\}/);
  assert.doesNotMatch(STORE_WXML, /\{\{observations\.length\}\} 条目击/);
});

test('门店记录类型：真实玩家目击保留“目击记录/目击日期”与历史状态', async () => {
  const page = await loadSynthetic([player]);
  assert.equal(page.data.observationsTitle, '目击记录');
  assert.equal(page.data.observations[0].dateLabel, '目击日期');
  assert.equal(page.data.observations[0].source_title, '独立玩家到店笔记');
  assert.match(STORE_WXML, /目击只代表当时见过/);
  const hist = await loadSynthetic([{ ...player, observed_at: '2024-09-12' }]);
  assert.equal(hist.data.observationsTitle, '历史目击记录');
  assert.equal(hist.data.observations[0].dateLabel, '目击日期');
});

test('门店记录类型：官方历史信息保留“历史官方信息”与来源日期', async () => {
  const page = await loadSynthetic([{ ...officialPlain, observed_at: '2024-09-12' }]);
  assert.equal(page.data.observationsTitle, '历史官方信息');
  assert.equal(page.data.observations[0].dateLabel, '来源日期');
  assert.equal(page.data.observations[0].source_title, '商场公告：测试店通行证上新');
  assert.equal(page.data.observations[0].source_author, '测试商场（公开公告）');
});

test('门店记录类型：官方与玩家混合使用中性“相关记录/记录日期”，保留各条事实', async () => {
  const page = await loadSynthetic([official, { ...player, observed_at: '2024-09-12' }]);
  assert.equal(page.data.observationsTitle, '相关记录');
  assert.equal(page.data.observationsMixed, true);
  assert.equal(page.data.observationsKind, 'neutral');
  const byId = Object.fromEntries(page.data.observations.map((o) => [o.id, o]));
  assert.equal(byId['obs-official'].dateLabel, '来源日期');
  assert.equal(byId['obs-player'].dateLabel, '目击日期');
  for (const o of page.data.observations) {
    assert.doesNotMatch(o.source_title, /^目击记录：/);
  }
  assert.match(STORE_WXML, /记录反映当时的情况，不代表当前库存。/);
});

test('门店记录类型：官方与玩家同为近期时仍用中性“相关记录/记录日期”', async () => {
  const page = await loadSynthetic([official, player]);
  assert.equal(page.data.observationsTitle, '相关记录');
  assert.equal(page.data.observationsMixed, false);
  assert.equal(page.data.observationsKind, 'neutral');
  const byId = Object.fromEntries(page.data.observations.map((o) => [o.id, o]));
  assert.equal(byId['obs-official'].dateLabel, '来源日期');
  assert.equal(byId['obs-player'].dateLabel, '目击日期');
});

test('门店记录类型：未知/公开笔记类型使用中性“相关记录/记录日期”', async () => {
  const page = await loadSynthetic([note]);
  assert.equal(page.data.observationsTitle, '历史相关记录');
  assert.equal(page.data.observations[0].dateLabel, '记录日期');
  assert.equal(page.data.observations[0].source_title, '公开攻略');
  assert.equal(page.data.observations[0].source_author, '攻略作者');
  const unknown = await loadSynthetic([{ ...note, id: 'obs-unknown', source_type: 'unexpected_type' }]);
  assert.equal(unknown.data.observationsTitle, '历史相关记录');
  assert.equal(unknown.data.observations[0].dateLabel, '记录日期');
});

test('门店记录类型：空记录使用中性“暂无记录”，顶部数量为“条记录”', async () => {
  const page = await loadSynthetic([]);
  assert.equal(page.data.observationsTitle, '相关记录');
  assert.match(STORE_WXML, /observations\.length === 0[\s\S]*暂无记录/);
});

test('门店记录类型：官方来源块不渲染误导的“目击记录：…”与“用户投稿”组合', async () => {
  const sources = [
    {
      type: 'official_account',
      title: 'Issue #9902: [目击记录] 记录类型测试店',
      url: 'https://github.com/example/example/issues/9902',
      author: 'fixture-author',
      published_at: '2026-12-29',
      accessed_at: '2026-12-29',
    },
  ];
  const page = await loadSynthetic([], sources);
  const src = page.data.sources[0];
  assert.equal(src.title, '官方信息：记录类型测试店');
  assert.doesNotMatch(src.title, /目击记录/);
  assert.notEqual(src.author, '用户投稿');
});

test('门店记录类型：未知/公开笔记记录的标准“目击记录：”前缀改为中性，不升级为官方，保留来源作者', async () => {
  const issueUnknown = {
    ...note,
    id: 'obs-unknown-issue',
    source_type: 'web_note',
    source_title: 'Issue #9901: [目击记录] 记录类型测试店',
    source_url: 'https://github.com/example/example/issues/9901',
    source_author: 'fixture-author',
  };
  const page = await loadSynthetic([issueUnknown]);
  assert.equal(page.data.observationsTitle, '历史相关记录');
  const obs = page.data.observations[0];
  assert.equal(obs.dateLabel, '记录日期');
  assert.equal(obs.source_title, '相关记录：记录类型测试店');
  assert.equal(obs.source_author, '用户投稿');
  assert.doesNotMatch(obs.source_title, /目击记录|官方信息/);

  const newsUnknown = {
    ...note,
    id: 'obs-unknown-news',
    source_type: 'news_article',
    source_title: 'Issue #9904: [目击记录] 记录类型测试店',
    source_url: 'https://github.com/example/example/issues/9904',
    source_author: 'fixture-author',
  };
  const news = await loadSynthetic([newsUnknown]);
  assert.equal(news.data.observationsTitle, '历史相关记录');
  assert.equal(news.data.observations[0].source_title, '相关记录：记录类型测试店');
  assert.equal(news.data.observations[0].source_author, '用户投稿');

  // 非标准前缀的原始标题不改写
  const rawTitle = await loadSynthetic([{ ...note, id: 'obs-raw', source_title: '某店目击记录实录' }]);
  assert.equal(rawTitle.data.observations[0].source_title, '某店目击记录实录');
});

test('门店记录类型：玩家投稿标准“目击记录：”前缀保留，不降级为中性', async () => {
  const issuePlayer = {
    ...player,
    id: 'obs-player-issue',
    source_type: 'player_report',
    source_title: 'Issue #9905: [目击记录] 记录类型测试店',
    source_url: 'https://github.com/example/example/issues/9905',
    source_author: 'fixture-author',
  };
  const page = await loadSynthetic([issuePlayer]);
  assert.equal(page.data.observationsTitle, '目击记录');
  assert.equal(page.data.observations[0].dateLabel, '目击日期');
  assert.equal(page.data.observations[0].source_title, '目击记录：记录类型测试店');
  assert.equal(page.data.observations[0].source_author, '用户投稿');
});

test('门店记录类型：来源区同规则处理未知/官方/玩家前缀，不把未知升级为官方', async () => {
  const sources = [
    {
      type: 'web_note',
      title: 'Issue #9901: [目击记录] 记录类型测试店',
      url: 'https://github.com/example/example/issues/9901',
      author: 'fixture-author',
      published_at: '2026-12-29',
      accessed_at: '2026-12-29',
    },
    {
      type: 'player_report',
      title: 'Issue #9905: [目击记录] 记录类型测试店',
      url: 'https://github.com/example/example/issues/9905',
      author: 'fixture-author',
      published_at: '2026-12-29',
      accessed_at: '2026-12-29',
    },
    {
      type: 'news_article',
      title: '原始新闻报道标题',
      url: 'https://example.com/news',
      author: '媒体作者',
      published_at: '2026-12-01',
      accessed_at: '2026-12-29',
    },
  ];
  const page = await loadSynthetic([], sources);
  assert.equal(page.data.sources[0].title, '相关记录：记录类型测试店');
  assert.equal(page.data.sources[0].author, '用户投稿');
  assert.doesNotMatch(page.data.sources[0].title, /官方信息|目击记录/);
  assert.equal(page.data.sources[1].title, '目击记录：记录类型测试店');
  assert.equal(page.data.sources[1].author, '用户投稿');
  assert.equal(page.data.sources[2].title, '原始新闻报道标题');
  assert.equal(page.data.sources[2].author, '媒体作者');
});
