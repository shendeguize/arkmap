import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  runDiscovery,
  withinInterval,
  DEFAULTS,
} from '../scripts/research/follow.mjs';
import {
  isManualOnlyHost,
  validatePublicSourceUrl,
} from '../scripts/research/source-follow.mjs';
import {
  buildSummaryMarkdown,
  summarizeFile,
} from '../scripts/research/follow-summary.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUMMARY_SCRIPT = path.join(ROOT, 'scripts/research/follow-summary.mjs');

function makeIsolatedRoot(t) {
  // 隔离副本：不写原目录，只复制运行所需的数据与脚本依赖。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-follow-summary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'schemas'), path.join(dir, 'schemas'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'scripts/research'), path.join(dir, 'scripts/research'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts/research/follow-inbox'), { recursive: true });
  return dir;
}

function officialHtml(items) {
  const json = JSON.stringify({ LATEST: { list: items } });
  return `<html><script>self.__next_f.push([1,"e:${json.replace(/"/g, '\\"')}"])</script></html>`;
}

function mockResponse({ status = 200, body = '' }) {
  const buf = Buffer.from(body, 'utf8');
  return {
    status,
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: new Uint8Array(buf) };
          },
          async cancel() {},
        };
      },
    },
  };
}

test('相邻延迟容差：6h 间隔下 5h20m 不跳过，容差最多为间隔一半', () => {
  const last = '2026-12-27T12:30:00.000Z';
  // 默认 6h 无容差：5h20m 内仍跳过
  assert.equal(withinInterval(last, new Date('2026-12-27T17:50:00Z'), 6, 0), true);
  // 60 分钟容差：5h20m（320m）已超过 6h-60m=300m，应抓取
  assert.equal(withinInterval(last, new Date('2026-12-27T17:50:00Z'), 6, 60), false);
  // 4h 前仍在容差内，跳过
  assert.equal(withinInterval(last, new Date('2026-12-27T16:30:00Z'), 6, 60), true);
  // 容差上限为间隔一半（3h）：间隔 2h 时仍跳过
  assert.equal(withinInterval(last, new Date('2026-12-27T14:30:00Z'), 6, 9999), true);
  assert.equal(DEFAULTS.minIntervalToleranceMinutes, 60);
});

test('真实模拟：首次哈希为建档基线不算新消息，旧基线下的变化才计入真正变化', async (t) => {
  const root = makeIsolatedRoot(t);
  const cursorPath = path.join(root, '.follow-cursor/state.json');
  const outputPath = path.join(root, 'out/candidates.json');
  const storeUrls = [];
  const autoUrls = new Set();
  for (const name of fs.readdirSync(path.join(root, 'data/stores'))) {
    const store = JSON.parse(fs.readFileSync(path.join(root, 'data/stores', name), 'utf8'));
    for (const source of store.sources || []) {
      if (!/xiaohongshu|weixin/.test(source.url)) storeUrls.push(source.url);
      let parsed;
      try {
        parsed = new URL(source.url);
      } catch {
        continue;
      }
      if (isManualOnlyHost(parsed.hostname)) continue;
      const check = validatePublicSourceUrl(source.url);
      if (check.ok) autoUrls.add(check.url);
    }
  }
  const maxStoreUrls = autoUrls.size;
  let bodyVersion = 'v1';
  const fetchImpl = async (url) => {
    if (url === 'https://ak.hypergryph.com/news') {
      return mockResponse({
        status: 200,
        body: officialHtml([
          { cid: '9001', title: '通行认证 线下门店', displayTime: 1796184000, brief: '快闪' },
        ]),
      });
    }
    return mockResponse({ status: 200, body: `${bodyVersion}:${url}` });
  };

  const first = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls,
    now: new Date('2026-12-27T12:30:00Z'),
  });
  assert.equal(first.changes.length > 0, true);
  assert.ok(first.changes.every((c) => c.status === 'new' && c.baseline === true));
  const savedFirst = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  assert.equal(savedFirst.manual_channels.auto_fetch, false);
  assert.ok(savedFirst.manual_channels.store_urls_manual_only >= 7);
  assert.equal(savedFirst.config.min_interval_tolerance_minutes, 60);
  const firstSummary = buildSummaryMarkdown(savedFirst);
  assert.match(firstSummary, /首次建档 \d+（不是新消息，不视为变化）\/ 真正变化 0/);
  assert.match(firstSummary, /运行时间：2026-12-27 12:30:00 UTC/);
  assert.match(firstSummary, /人工渠道范围/);
  assert.match(firstSummary, /www\.xiaohongshu\.com、mp\.weixin\.qq\.com/);

  // 5h20m 后（cron 延迟导致不足 6h）：容差内仍抓取，页面内容变化 -> 真正变化
  bodyVersion = 'v2';
  const second = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls,
    minIntervalToleranceMinutes: 60,
    now: new Date('2026-12-27T17:50:00Z'),
  });
  assert.equal(second.skipped.filter((s) => s.reason === 'min_interval_hours').length, 0);
  assert.ok(second.changes.length > 0);
  assert.ok(second.changes.every((c) => c.status === 'changed' && c.baseline === false));
  const secondSummary = buildSummaryMarkdown(second);
  assert.match(secondSummary, /首次建档 0（不是新消息，不视为变化）\/ 真正变化 \d+/);

  // 1h 后再次手动运行：容差内仍跳过，不请求
  const third = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls,
    minIntervalToleranceMinutes: 60,
    now: new Date('2026-12-27T18:50:00Z'),
  });
  assert.equal(third.requests, 0);
  assert.ok(third.skipped.some((s) => s.reason === 'min_interval_hours'));
});

test('模拟 artifact：受限 403、空跑与失败均正确统计且不泄露外部文本/令牌', async (t) => {
  const root = makeIsolatedRoot(t);
  const cursorPath = path.join(root, '.follow-cursor/state.json');
  const outputPath = path.join(root, 'out/candidates.json');
  const evilTitle = '<script>alert(1)</script> 隐藏令牌 sk-live-SECRET-12345';
  const fetchImpl = async (url) => {
    if (url === 'https://ak.hypergryph.com/news') {
      return mockResponse({
        status: 200,
        body: officialHtml([{ cid: '9002', title: `通行认证 ${evilTitle}`, displayTime: 1796184000, brief: evilTitle }]),
      });
    }
    if (url.includes('baike.baidu.com')) return mockResponse({ status: 403, body: 'forbidden' });
    return mockResponse({ status: 200, body: `ok:${url}` });
  };
  const first = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    fetchImpl,
    minIntervalMs: 0,
    maxStoreUrls: 20,
    now: new Date('2026-12-27T12:30:00Z'),
  });
  assert.equal(first.restricted.length, 1);
  const saved = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
  const md = buildSummaryMarkdown(saved);
  assert.match(md, /受限（HTTP 403 等，需人工渠道）：1/);
  assert.match(md, /有效候选：1/);
  assert.doesNotMatch(md, /script|sk-live|SECRET|隐藏令牌|baike\.baidu\.com|https?:\/\//i);
  assert.doesNotMatch(md, /forbidden/);

  // 空跑：无候选无变化，仍输出覆盖与人工渠道范围
  const empty = buildSummaryMarkdown({
    generated_at: '2026-12-28T00:00:00Z',
    requests: 0,
    candidates: [],
    changes: [],
    skipped: [{ source: 'store:https://evil.example/<img src=x>', reason: 'min_interval_hours' }],
    errors: [{ source: 'x', reason: 'HTTP 500 <script>' }],
    restricted: [],
    coverage: {
      store_urls_total: 15,
      store_urls_fetched: 0,
      store_urls_restricted: 1,
      store_urls_remaining: 14,
      store_urls_never_checked: 0,
      official_endpoints_total: 1,
      official_endpoints_ok: 0,
      official_endpoints_error: 0,
      official_endpoints_skipped: 1,
      manifest_sources_total: 1,
      manifest_verified: 1,
      manifest_unverified: 0,
      manifest_restricted: 0,
    },
    manual_channels: { platforms: ['www.xiaohongshu.com', 'mp.weixin.qq.com'], auto_fetch: false, store_urls_manual_only: 7, manifest_manual_only_skipped: 0 },
    config: { min_interval_hours: 6, min_interval_tolerance_minutes: 60 },
  });
  assert.match(empty, /有效候选：0/);
  assert.match(empty, /跳过：1/);
  assert.match(empty, /原因：min_interval_hours=1/);
  assert.match(empty, /失败：1/);
  assert.match(empty, /门店来源 URL \| 15 \| 0 \| 1 \| 剩余 14/);
  assert.doesNotMatch(empty, /<img|<script|evil\.example|HTTP 500/);

  // CLI：缺失报告安全占位，不输出外部内容
  const missing = summarizeFile(path.join(root, 'no-such-report.json'));
  assert.match(missing, /候选报告缺失或格式无效/);
  const outFile = path.join(root, 'summary.md');
  execFileSync(process.execPath, [SUMMARY_SCRIPT, '--input', outputPath, '--output', outFile], {
    encoding: 'utf8',
  });
  const cliText = fs.readFileSync(outFile, 'utf8');
  assert.match(cliText, /## Source follow 运行摘要/);
  assert.doesNotMatch(cliText, /script|sk-live|SECRET/);
});
