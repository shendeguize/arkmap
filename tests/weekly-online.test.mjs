import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWLIST,
  FETCH_LIMITS,
  MAINLAND_ANIMATE_BRANCH_PATHS,
  validateRuleShape,
  createBoundedFetcher,
  isManualOnlyHost,
  isPathAllowedByRobots,
  parseRobotsTxt,
  validateAllowlistedUrl,
  validateRobotsUrl,
} from '../scripts/lib/weekly-fetch.mjs';
import {
  extractBranchLinks,
  extractPageTitle,
  findClosureKeywords,
  htmlToText,
} from '../scripts/lib/weekly-html.mjs';
import { runOnlineChecks } from '../scripts/lib/weekly-online.mjs';
import { collectBaseline } from '../scripts/lib/weekly-review.mjs';
import { runWeeklyReview } from '../scripts/weekly-store-review.mjs';
import {
  CLOSURE_KEYWORDS,
  escapeMarkdownCell,
  sanitizeInline,
} from '../scripts/lib/weekly-html.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'https://www.animate.co.jp/zh-sc/shop/';
const ANIMATE_RULES = ALLOWLIST.filter((r) => r.id === 'animate-shop');
const ANIMATE_BRANCH_URLS = MAINLAND_ANIMATE_BRANCH_PATHS.map((p) => `https://www.animate.co.jp${p}`);

function response(status, { body = '', contentType = 'text/html; charset=utf-8', headers = {} } = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v);
  if (contentType && !('content-type' in lower)) lower['content-type'] = contentType;
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  return {
    status,
    headers: {
      get(name) {
        const key = String(name).toLowerCase();
        return key in lower ? lower[key] : null;
      },
    },
    body: {
      getReader() {
        let sent = false;
        return {
          async read() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: new Uint8Array(buf) };
          },
          async cancel() {},
        };
      },
    },
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

function makeFetch(handler) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options, calls.length);
  };
  impl.calls = calls;
  return impl;
}

class FakeTimeoutError extends Error {
  constructor() {
    super('timed out');
    this.name = 'TimeoutError';
  }
}

const ROBOTS_ALLOW_ALL = 'User-agent: *\nDisallow:\n';
const DIRECTORY_HTML = `<html><head><title>ショップ一覧 | アニメイト</title></head><body>
<h1>アニメイト 店舗一覧</h1>
<a href="/shop/akihabara/">秋葉原</a>
<a href="/shop/ikebukuro/">池袋</a>
<a href="/zh-sc/shop/shanghai/">上海</a>
<a href="/zh-sc/shop/wujiaochang/">上海五角场</a>
<a href="/zh-sc/shop/beijing/">北京</a>
<a href="/zh-sc/shop/hongkong/">香港</a>
<a href="/zh-sc/shop/search/">搜索</a>
<a href="/zh-sc/shop/photo.jpg">画像</a>
<a href="https://evil.example/zh-sc/shop/x/">外部</a>
<a href="/zh-sc/shop/../secret/">traversal</a>
<a href="/zh-sc/shop/a/b/">nested</a>
</body></html>`;

test('白名单校验：仅固定 HTTPS 官方目录（Animate 简体中文大陆分店/翻翻三月兽/三丽鸥中国）；拒绝 http/凭据/端口/私网/IP/查询/片段/编码/人工平台/越界路径/境外分店', () => {
  assert.equal(ALLOWLIST.some((r) => r.host === 'www.animate.co.jp' && r.directoryUrl === 'https://www.animate.co.jp/zh-sc/shop/'), true);
  assert.equal(ALLOWLIST.some((r) => r.host === 'www.fanfannet.com' && r.directoryUrl === 'https://www.fanfannet.com/portal/offline_stores/index/id/11.html'), true);
  assert.equal(ALLOWLIST.some((r) => r.host === 'www.sanrio.com.cn' && r.directoryUrl === 'https://www.sanrio.com.cn/store.html'), true);
  for (const rule of ALLOWLIST) assert.equal(validateRuleShape(rule).ok, true, rule.id);
  // 大陆分店固定名单只取官方简体中文大陆分店（不含日本本土/香港）。
  assert.deepEqual(ANIMATE_BRANCH_URLS, [
    'https://www.animate.co.jp/zh-sc/shop/shanghai/',
    'https://www.animate.co.jp/zh-sc/shop/wujiaochang/',
    'https://www.animate.co.jp/zh-sc/shop/beijing/',
    'https://www.animate.co.jp/zh-sc/shop/guangzhou/',
    'https://www.animate.co.jp/zh-sc/shop/guangzhou02/',
    'https://www.animate.co.jp/zh-sc/shop/chengdu/',
    'https://www.animate.co.jp/zh-sc/shop/hangzhou/',
    'https://www.animate.co.jp/zh-sc/shop/xiamen/',
  ]);
  for (const url of ANIMATE_BRANCH_URLS) assert.equal(validateAllowlistedUrl(url).ok, true, url);
  assert.equal(validateAllowlistedUrl('https://www.animate.co.jp/zh-sc/shop/').ok, true);
  assert.equal(validateAllowlistedUrl('https://www.fanfannet.com/portal/offline_stores/index/id/11.html').ok, true);
  assert.equal(validateAllowlistedUrl('https://www.sanrio.com.cn/store.html').ok, true);
  assert.equal(validateAllowlistedUrl('https://www.yuewen.com/ip/surrounding').ok, true);
  assert.equal(ALLOWLIST.some((r) => r.id === 'yuewen-haowu-stores' && r.directoryUrl === 'https://www.yuewen.com/ip/surrounding'), true);
  assert.equal(validateAllowlistedUrl('https://www.yuewen.com/ip/surrounding/').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.yuewen.com/ip/surrounding?x=1').reason, 'query_rejected');
  assert.equal(validateAllowlistedUrl('https://www.yuewen.com/ip/other').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.yuewen.com/zh-sc/shop/x/').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://m.yuewen.com/ip/surrounding').reason, 'host_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.yuewen.com:8443/ip/surrounding').reason, 'nonstandard_port');
  assert.equal(validateAllowlistedUrl('http://www.yuewen.com/ip/surrounding').reason, 'insecure_protocol');
  assert.equal(validateRobotsUrl('https://www.yuewen.com/robots.txt').ok, true);
  assert.equal(validateAllowlistedUrl('https://www.fanfannet.com/portal/offline_stores/index/id/12.html').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.sanrio.com.cn/other.html').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.sanrio.com.cn/store.html?x=1').reason, 'query_rejected');
  assert.equal(validateAllowlistedUrl('https://www.fanfannet.com/portal/offline_stores/index/id/11.html#a').reason, 'fragment_rejected');
  assert.equal(validateRuleShape({ host: '127.0.0.1', directoryUrl: 'https://127.0.0.1/x', robotsUrl: 'https://127.0.0.1/robots.txt', pathPattern: /^\/x$/ }).ok, false);
  assert.equal(validateRuleShape({ host: 'www.xiaohongshu.com', directoryUrl: 'https://www.xiaohongshu.com/x', robotsUrl: 'https://www.xiaohongshu.com/robots.txt', pathPattern: /^\/x$/ }).ok, false);
  assert.equal(validateRuleShape({ host: 'www.animate.co.jp', directoryUrl: 'https://www.animate.co.jp/zh-sc/shop/', robotsUrl: 'https://www.animate.co.jp/robots.txt', pathPattern: /^\/zh-sc\/shop\/$/, branchUrls: ['https://evil.example/zh-sc/shop/x/'] }).ok, false);
  assert.equal(validateAllowlistedUrl('https://www.animate.co.jp/zh-sc/shop/search/').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.animate.co.jp/zh-sc/shop/hongkong/').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.animate.co.jp/zh-sc/shop/umeda/').reason, 'path_not_allowlisted');
  assert.equal(validateAllowlistedUrl('https://www.animate.co.jp/zh-sc/shop/lachic_fukuokatenjin/').reason, 'path_not_allowlisted');

  const rejects = [
    ['http://www.animate.co.jp/zh-sc/shop/shanghai/', 'insecure_protocol'],
    ['https://user:pass@www.animate.co.jp/zh-sc/shop/shanghai/', 'credentials_rejected'],
    ['https://www.animate.co.jp:8443/zh-sc/shop/shanghai/', 'nonstandard_port'],
    ['https://www.animate.co.jp/zh-sc/shop/shanghai/?a=1', 'query_rejected'],
    ['https://www.animate.co.jp/zh-sc/shop/shanghai/#frag', 'fragment_rejected'],
    ['https://www.animate.co.jp/zh-sc/shop/%2e%2e/', 'encoded_path_rejected'],
    ['https://www.animate.co.jp/zh-sc/shop/../../etc/passwd', 'path_traversal_rejected'],
    ['https://www.animate.co.jp/other/', 'path_not_allowlisted'],
    ['https://www.animate.co.jp/zh-sc/shop/photo.jpg', 'binary_path_rejected'],
    ['https://www.animate.co.jp/shop/ikebukuro/', 'path_not_allowlisted'],
    ['https://www.animate.co.jp/zh-sc/news/1272/', 'path_not_allowlisted'],
    ['https://evil.example/zh-sc/shop/shanghai/', 'host_not_allowlisted'],
    ['https://animate.co.jp/zh-sc/shop/shanghai/', 'host_not_allowlisted'],
    ['https://www.animate.co.jp.evil.example/zh-sc/shop/shanghai/', 'host_not_allowlisted'],
    ['https://127.0.0.1/zh-sc/shop/shanghai/', 'ip_literal_rejected'],
    ['https://[::1]/zh-sc/shop/shanghai/', 'ip_literal_rejected'],
    ['https://localhost/zh-sc/shop/shanghai/', 'private_host_rejected'],
    ['https://intranet.local/zh-sc/shop/shanghai/', 'private_host_rejected'],
    ['https://www.xiaohongshu.com/zh-sc/shop/x/', 'manual_only_platform'],
    ['https://mp.weixin.qq.com/zh-sc/shop/x/', 'manual_only_platform'],
    ['javascript:alert(1)', 'insecure_protocol'],
    ['https://www.animate.co.jp/zh-sc/shop/shanghai/\nX-Inject: 1', 'control_chars_rejected'],
    ['', 'invalid_url'],
    ['https://www.animate.co.jp/zh-sc/shop/' + 'a'.repeat(400) + '/', 'url_too_long'],
  ];
  for (const [url, reason] of rejects) {
    const result = validateAllowlistedUrl(url);
    assert.equal(result.ok, false, url);
    assert.equal(result.reason, reason, url);
    assert.equal(result.url, null);
  }
  assert.equal(validateRobotsUrl('https://www.animate.co.jp/robots.txt').ok, true);
  assert.equal(validateRobotsUrl('https://www.animate.co.jp/shop/robots.txt').ok, false);
  assert.equal(validateRobotsUrl('https://evil.example/robots.txt').ok, false);
  for (const host of ['www.xiaohongshu.com', 'xhslink.com', 'mp.weixin.qq.com', 'weixin.qq.com', 'weibo.com', 'weibo.cn', 'bilibili.com']) {
    assert.equal(isManualOnlyHost(host), true, host);
    assert.equal(isManualOnlyHost(host.replace(/^www\./, '')), true, host);
  }
});

test('robots 解析：精确 UA 组优先于 *，最长匹配优先，同长度 Allow 优先，注释与空 Disallow 处理', () => {
  const robots = parseRobotsTxt([
    '# comment',
    'User-agent: *',
    'Disallow: /shop/',
    'Allow: /shop/ikebukuro/',
    '',
    'User-agent: arkmap-weekly-review',
    'Disallow: /shop/closed/',
    'Allow: /shop/',
    'Disallow: /shop/ikebukuro/private*',
  ].join('\n'));
  assert.equal(isPathAllowedByRobots(robots, 'arkmap-weekly-review', '/shop/ikebukuro/').allowed, true);
  assert.equal(isPathAllowedByRobots(robots, 'arkmap-weekly-review', '/shop/closed/').allowed, false);
  assert.equal(isPathAllowedByRobots(robots, 'arkmap-weekly-review', '/shop/ikebukuro/private-x').allowed, false);
  assert.equal(isPathAllowedByRobots(robots, 'other-bot', '/shop/ikebukuro/').allowed, true);
  assert.equal(isPathAllowedByRobots(robots, 'other-bot', '/shop/shibuya/').allowed, false);

  const longRule = parseRobotsTxt('User-agent: *\nDisallow: /shop/\nAllow: /shop/ikebukuro/\nDisallow: /shop/ikebukuro/\n');
  // 同长度 Allow 优先于 Disallow。
  assert.equal(isPathAllowedByRobots(longRule, 'arkmap-weekly-review', '/shop/ikebukuro/').allowed, true);

  const emptyAllow = parseRobotsTxt('User-agent: *\nDisallow:\n');
  assert.equal(isPathAllowedByRobots(emptyAllow, 'arkmap-weekly-review', '/shop/any/').allowed, true);

  const anchored = parseRobotsTxt('User-agent: *\nDisallow: /shop/$\n');
  assert.equal(isPathAllowedByRobots(anchored, 'arkmap-weekly-review', '/shop/').allowed, false);
  assert.equal(isPathAllowedByRobots(anchored, 'arkmap-weekly-review', '/shop/x/').allowed, true);

  const empty = parseRobotsTxt('');
  assert.equal(isPathAllowedByRobots(empty, 'arkmap-weekly-review', '/shop/x/').allowed, true);
});

test('HTML 提取：简体中文目录只提取 zh-sc 分店链接，过滤导航/境外分店；标题/关键词只返回命中词，不返回正文', () => {
  const links = extractBranchLinks(DIRECTORY_HTML, DIR);
  assert.deepEqual(links, [
    'https://www.animate.co.jp/zh-sc/shop/shanghai/',
    'https://www.animate.co.jp/zh-sc/shop/wujiaochang/',
    'https://www.animate.co.jp/zh-sc/shop/beijing/',
    'https://www.animate.co.jp/zh-sc/shop/hongkong/',
  ]);
  // 全国/日文目录中的日本分店链接不被简体中文范围提取。
  const jpLinks = extractBranchLinks('<a href="/shop/umeda/">梅田</a><a href="/shop/lachic_fukuokatenjin/">福岡</a><a href="/zh-sc/shop/shanghai/">上海</a>', DIR);
  assert.deepEqual(jpLinks, ['https://www.animate.co.jp/zh-sc/shop/shanghai/']);
  assert.equal(extractPageTitle(DIRECTORY_HTML), "アニメイト 店舗一覧");
  assert.equal(extractPageTitle('<html><body><h1>店舗 <span>名前</span></h1></body></html>'), '店舗 名前');
  assert.equal(extractPageTitle('<html><body>no title</body></html>'), null);
  const hits = findClosureKeywords('<html><body><script>閉店</script><p>2026年末 閉店のお知らせ と relocation</p></body></html>');
  assert.ok(hits.includes('閉店'));
  assert.ok(hits.includes('閉店のお知らせ'));
  assert.ok(hits.includes('relocation'));
  assert.ok(!hits.includes('移転'));
  assert.equal(findClosureKeywords('<p>正常营业中</p>').length, 0);
  // 目录导航/功能页（如 /shop/search/）不是分店页，不抓取、不占请求预算。
  const navLinks = extractBranchLinks('<a href="/zh-sc/shop/search/">搜索</a><a href="/zh-sc/shop/">全部</a><a href="/zh-sc/shop/shanghai/">上海</a>', DIR);
  assert.deepEqual(navLinks, ['https://www.animate.co.jp/zh-sc/shop/shanghai/']);
  // 关键词在 <script>/<style> 内不算可见文本。
  assert.equal(findClosureKeywords('<script>var x="閉店";</script><p>hello</p>').length, 0);
  assert.equal(htmlToText('<p>A &amp; B</p>').includes('A & B'), true);
  assert.equal(sanitizeInline('a\u0000b\n\tc', 10), 'a b c');
  assert.equal(escapeMarkdownCell('a|b`c<d>'), 'a\\|b c d');
  assert.ok(CLOSURE_KEYWORDS.length >= 15);
});

test('模拟网络正常：简体中文目录 + 固定大陆分店名单抓取成功，区分目录/分店与单店关联，关键词命中只提示不判定', async () => {
  const pages = new Map([
    ['https://www.animate.co.jp/robots.txt', [200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' }]],
    ['https://www.animate.co.jp/zh-sc/shop/', [200, { body: DIRECTORY_HTML }]],
    ...ANIMATE_BRANCH_URLS.map((url) => [url, [200, { body: `<h1>${url}</h1>` }]]),
    ['https://www.animate.co.jp/zh-sc/shop/shanghai/', [200, { body: '<h1>animate上海旗舰店</h1><p>2026年12月 閉店のお知らせ</p>' }]],
  ]);
  const fetchImpl = makeFetch((url) => {
    const entry = pages.get(url);
    if (!entry) return response(404, { body: 'not found' });
    return response(entry[0], entry[1]);
  });
  const online = await runOnlineChecks({
    rules: ANIMATE_RULES,
    fetchImpl,
    sleep: async () => {},
    minIntervalMs: 0,
    maxBranchPages: 10,
    maxRequests: 20,
    knownStores: [{ id: 'store-sh-003', source_urls: ['https://www.animate.co.jp/zh-sc/shop/shanghai/'] }],
  });
  assert.equal(online.pending_count, 0);
  assert.equal(online.checked_count, 9);
  assert.equal(online.directory_links, 8);
  assert.equal(online.closure_keyword_hits, 1);
  assert.equal(online.directory_pages, 1);
  assert.equal(online.branch_pages, 8);
  assert.equal(online.linked_store_entries, 1);
  assert.ok(online.stats.requests <= 20);
  assert.ok(fetchImpl.calls.every((c) => c.url === 'https://www.animate.co.jp/robots.txt' || c.url.startsWith('https://www.animate.co.jp/zh-sc/shop/')));
  // robots 只抓一次（缓存）。
  assert.equal(fetchImpl.calls.filter((c) => c.url.endsWith('/robots.txt')).length, 1);
  // 绝不访问日本本土或香港分店。
  assert.equal(fetchImpl.calls.some((c) => /\/shop\/(?:umeda|ikebukuro|akihabara|shibuya|hongkong|search)\//.test(c.url)), false);
  const dir = online.entries.find((e) => e.url === DIR);
  assert.equal(dir.page_role, 'directory');
  assert.equal(dir.linked_store_ids.length, 0);
  assert.equal(dir.association_note, undefined);
  const sh = online.entries.find((e) => e.url === 'https://www.animate.co.jp/zh-sc/shop/shanghai/');
  assert.equal(sh.page_role, 'branch');
  assert.deepEqual(sh.linked_store_ids, ['store-sh-003']);
  assert.ok(sh.association_note.includes('store-sh-003'));
  assert.deepEqual(sh.closure_keywords, ['閉店', '閉店のお知らせ']);
  assert.ok(sh.review_note && sh.review_note.includes('人工'));
  assert.ok(sh.review_note.includes('store-sh-003'));
  assert.ok(!sh.review_note.includes('2026年12月'));
  const normal = online.entries.find((e) => e.url === 'https://www.animate.co.jp/zh-sc/shop/beijing/');
  assert.equal(normal.review_note, undefined);
  assert.deepEqual(normal.linked_store_ids, []);
  assert.ok(normal.association_note.includes('未与已收录门店来源 URL 匹配'));
  assert.ok(!JSON.stringify(online).includes('2026年12月'));
  assert.ok(!JSON.stringify(online).includes('閉店のお知らせ</p>'));
  // 分店数量上限：超出分支标记待查。
  const limited = await runOnlineChecks({
    rules: ANIMATE_RULES,
    fetchImpl: makeFetch((url) => {
      const e = pages.get(url);
      return e ? response(e[0], e[1]) : response(404);
    }),
    sleep: async () => {},
    minIntervalMs: 0,
    maxBranchPages: 2,
    maxRequests: 20,
  });
  assert.equal(limited.checked_count, 3);
  assert.equal(limited.pending_count, 6);
  const limitedPending = limited.entries.filter((e) => e.check_status === 'pending');
  assert.ok(limitedPending.every((e) => e.reason === 'branch_limit_exceeded'));
});

test('模拟网络失效：DNS/连接失败/HTTP 5xx/403/超时/超大小/二进制/非文本全部标记待查，不判定闭店', async () => {
  const scenarios = [
    ['https://www.animate.co.jp/zh-sc/shop/', async () => { throw new Error('getaddrinfo ENOTFOUND www.animate.co.jp'); }],
    ['https://www.animate.co.jp/zh-sc/shop/', async () => { throw new FakeTimeoutError(); }],
    ['https://www.animate.co.jp/zh-sc/shop/', async () => response(503, { body: 'unavailable' })],
    ['https://www.animate.co.jp/zh-sc/shop/', async () => response(403, { body: 'forbidden' })],
    ['https://www.animate.co.jp/zh-sc/shop/', async () => response(200, { body: 'x'.repeat(FETCH_LIMITS.maxBytes + 1) })],
    ['https://www.animate.co.jp/zh-sc/shop/', async () => response(200, { body: '<html></html>', contentType: 'image/png' })],
    ['https://www.animate.co.jp/zh-sc/shop/', async () => response(200, { body: 'a'.repeat(1024), contentType: 'application/octet-stream' })],
  ];
  for (const [target, pageImpl] of scenarios) {
    const fetchImpl = makeFetch(async (url) => {
      if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
      if (url === target) return pageImpl();
      return response(404);
    });
    const online = await runOnlineChecks({ rules: ANIMATE_RULES, fetchImpl, sleep: async () => {}, minIntervalMs: 0, timeoutMs: 50, maxRequests: 10 });
    assert.equal(online.checked_count, 0, `scenario for ${target}`);
    assert.equal(online.pending_count >= 1, true);
    const entry = online.entries[0];
    assert.equal(entry.check_status, 'pending');
    assert.equal(entry.closure_keywords.length, 0);
    assert.ok(typeof entry.reason === 'string' && entry.reason.length > 0);
    assert.ok(!JSON.stringify(online).includes('forbidden'));
    assert.ok(!JSON.stringify(online).includes('unavailable'));
    assert.ok(!JSON.stringify(online).includes('ENOTFOUND'));
  }
  // robots 不可用（500/超时/403）时保守拒绝抓取，页面请求不会发出。
  const robotsDown = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(500, { body: 'err', contentType: 'text/plain' });
    return response(200, { body: DIRECTORY_HTML });
  });
  const online = await runOnlineChecks({ rules: ANIMATE_RULES, fetchImpl: robotsDown, sleep: async () => {}, minIntervalMs: 0, maxRequests: 10 });
  assert.equal(online.checked_count, 0);
  assert.equal(online.pending_count, 1);
  assert.equal(online.entries[0].reason, 'robots_unavailable');
  assert.equal(robotsDown.calls.some((c) => c.url === DIR), false);
  // robots 明确 Disallow 时拒绝且标记待查。
  const robotsDeny = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: 'User-agent: *\nDisallow: /zh-sc/shop/\n', contentType: 'text/plain' });
    return response(200, { body: DIRECTORY_HTML });
  });
  const denied = await runOnlineChecks({ rules: ANIMATE_RULES, fetchImpl: robotsDeny, sleep: async () => {}, minIntervalMs: 0, maxRequests: 10 });
  assert.equal(denied.checked_count, 0);
  assert.equal(denied.entries[0].reason, 'robots_disallowed');
  assert.equal(robotsDeny.calls.some((c) => c.url === DIR), false);
  // robots 404 时允许（Conservativeness：公开站点无 robots 视为无限制，需在文档说明）。
  const robots404 = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(404, { body: 'not found', contentType: 'text/plain' });
    return response(200, { body: '<a href="/zh-sc/shop/shanghai/">x</a>' });
  });
  const allow = await runOnlineChecks({ rules: ANIMATE_RULES, fetchImpl: robots404, sleep: async () => {}, minIntervalMs: 0, maxRequests: 10 });
  assert.equal(allow.checked_count, 9);
  assert.equal(allow.stats.robots_cache_hosts.length, 1);
});

test('跳转处理：站内白名单跳转允许（robots 需允许目标），跨主机/越界/超次数/无 Location 标记待查', async () => {
  // 允许：目录页 302 到同站 zh-sc 大陆分店（都在白名单），最终 200。
  const allowedFetch = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    if (url === 'https://www.animate.co.jp/zh-sc/shop/') return response(302, { headers: { location: '/zh-sc/shop/shanghai/' } });
    if (url === 'https://www.animate.co.jp/zh-sc/shop/shanghai/') return response(200, { body: '<h1>animate上海旗舰店</h1>' });
    return response(200, { body: '' });
  });
  const online = await runOnlineChecks({ rules: ANIMATE_RULES, fetchImpl: allowedFetch, sleep: async () => {}, minIntervalMs: 0, maxRequests: 20 });
  // 目录页（发生 1 次白名单内跳转）+ 8 个固定大陆分店页。
  assert.equal(online.checked_count, 9);
  const dir = online.entries[0];
  assert.equal(dir.url, 'https://www.animate.co.jp/zh-sc/shop/');
  assert.equal(dir.final_url, 'https://www.animate.co.jp/zh-sc/shop/shanghai/');
  assert.equal(dir.redirects.length, 1);

  const badCases = [
    [response(302, { headers: { location: 'https://evil.example/zh-sc/shop/x/' } }), 'redirect_out_of_scope:host_not_allowlisted'],
    [response(302, { headers: { location: 'https://www.animate.co.jp/zh-sc/shop/other/' } }), 'redirect_out_of_scope:path_not_allowlisted'],
    [response(302, { headers: { location: 'https://www.animate.co.jp/zh-sc/shop/umeda/' } }), 'redirect_out_of_scope:path_not_allowlisted'],
    [response(302, { headers: { location: 'http://www.animate.co.jp/zh-sc/shop/x/' } }), 'redirect_out_of_scope:insecure_protocol'],
    [response(302, { headers: { location: 'javascript:alert(1)' } }), 'redirect_out_of_scope:insecure_protocol'],
    [response(302, { headers: { location: '//evil.example/zh-sc/shop/x/' } }), 'redirect_out_of_scope:host_not_allowlisted'],
    [response(302, { headers: { location: 'https://www.animate.co.jp/zh-sc/shop/x/\nSet-Cookie: a' } }), 'redirect_out_of_scope:control_chars_rejected'],
    [response(302, { headers: {} }), 'redirect_without_location'],
  ];
  for (const [redirectResponse, expectedReason] of badCases) {
    const fetchImpl = makeFetch(async (url) => {
      if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
      return redirectResponse;
    });
    const r = await createBoundedFetcher({ rules: ANIMATE_RULES, fetchImpl, minIntervalMs: 0, maxRequests: 5, sleep: async () => {} }).fetchPage(DIR);
    assert.equal(r.ok, false);
    assert.equal(r.status, 'pending');
    const expectedPrefix = expectedReason.startsWith('redirect_out_of_scope:')
      ? 'redirect_out_of_scope:'
      : expectedReason;
    assert.ok(r.reason.startsWith(expectedPrefix), `${r.reason} vs ${expectedReason}`);
    if (expectedReason === 'redirect_out_of_scope:control_chars_rejected') {
      // fetch 头里的换行会被强制编码，仍应被编码路径规则拒绝。
      assert.ok(
        ['redirect_out_of_scope:control_chars_rejected', 'redirect_out_of_scope:encoded_path_rejected'].includes(r.reason),
        r.reason
      );
    }
    assert.ok(fetchImpl.calls.every((c) => c.url === DIR || c.url.endsWith('/robots.txt')), 'must not request redirect target');
  }
  // 超过最大重定向次数。
  const loopFetch = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    if (url.endsWith('/zh-sc/shop/')) return response(302, { headers: { location: '/zh-sc/shop/shanghai/' } });
    if (url.endsWith('/zh-sc/shop/shanghai/')) return response(302, { headers: { location: '/zh-sc/shop/beijing/' } });
    if (url.endsWith('/zh-sc/shop/beijing/')) return response(302, { headers: { location: '/zh-sc/shop/chengdu/' } });
    return response(200, { body: 'x' });
  });
  const looped = await createBoundedFetcher({ rules: ANIMATE_RULES, fetchImpl: loopFetch, minIntervalMs: 0, maxRequests: 10, maxRedirects: 2, sleep: async () => {} }).fetchPage(DIR);
  assert.equal(looped.ok, false);
  assert.equal(looped.reason, 'redirect_limit_exceeded');
  // 跳转目标被 robots 拒绝。
  const robotsTarget = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: 'User-agent: *\nDisallow: /zh-sc/shop/chengdu/\n', contentType: 'text/plain' });
    if (url === DIR) return response(302, { headers: { location: '/zh-sc/shop/chengdu/' } });
    return response(200, { body: '<p>閉店</p>' });
  });
  const toDenied = await createBoundedFetcher({ rules: ANIMATE_RULES, fetchImpl: robotsTarget, minIntervalMs: 0, maxRequests: 10, sleep: async () => {} }).fetchPage(DIR);
  assert.equal(toDenied.ok, false);
  assert.equal(toDenied.reason, 'redirect_robots_disallowed');
  assert.equal(robotsTarget.calls.some((c) => c.url.endsWith('/zh-sc/shop/chengdu/')), false);
});

test('超时与请求预算上限：AbortSignal 超时返回 timeout；超预算不再发请求并标待查', async () => {
  const hangingFetch = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    return new Promise((_, reject) => {
      // 模拟真实 fetch 的 AbortSignal.timeout：实际等待信号触发，但测试里直接立即 reject。
      reject(new FakeTimeoutError());
    });
  });
  const timedOut = await createBoundedFetcher({ rules: ANIMATE_RULES, fetchImpl: hangingFetch, timeoutMs: 30, minIntervalMs: 0, sleep: async () => {} }).fetchPage(DIR);
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.reason, 'timeout');

  // 超时信号路径：fetchImpl 真实等待 abort。
  const abortFetch = async (url, options) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(response(200, { body: 'late' })), 5000);
      if (options.signal) {
        options.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('aborted');
          err.name = 'TimeoutError';
          reject(err);
        });
      }
    });
  };
  const aborted = await createBoundedFetcher({ rules: ANIMATE_RULES, fetchImpl: abortFetch, timeoutMs: 20, minIntervalMs: 0, sleep: async () => {} }).fetchPage(DIR);
  assert.equal(aborted.ok, false);
  assert.equal(aborted.reason, 'timeout');

  // 完整在线复核路径：页面真实等待 abort，报告标为待查/timeout 并给出人工提示，不判闭店。
  const runTimeout = await runOnlineChecks({ rules: ANIMATE_RULES, fetchImpl: abortFetch, timeoutMs: 20, minIntervalMs: 0, maxRequests: 10 });
  assert.equal(runTimeout.checked_count, 0);
  assert.equal(runTimeout.entries[0].check_status, 'pending');
  assert.equal(runTimeout.entries[0].reason, 'timeout');
  assert.ok(runTimeout.entries[0].manual_review_hint.includes('不自动撤店'));
  assert.equal(runTimeout.entries[0].closure_keywords.length, 0);

  // 请求预算：robots 用 1 次，页面预算 0 → 不发页面请求。
  const budgetFetch = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    return response(200, { body: DIRECTORY_HTML });
  });
  const budgeted = await createBoundedFetcher({ rules: ANIMATE_RULES, fetchImpl: budgetFetch, maxRequests: 1, minIntervalMs: 0, sleep: async () => {} }).fetchPage(DIR);
  assert.equal(budgeted.ok, false);
  assert.equal(budgeted.reason, 'request_budget_exhausted');
  assert.equal(budgetFetch.calls.length, 1);
});

test('禁抓站点与任意来源防护：输入非白名单 URL 不发请求；CLI 无法传 URL；--online 失败项并入报告且不写数据', async () => {
  const fetchImpl = makeFetch(async () => response(200, { body: DIRECTORY_HTML }));
  const fetcher = createBoundedFetcher({ rules: ANIMATE_RULES, fetchImpl, minIntervalMs: 0, sleep: async () => {} });
  for (const url of [
    'https://www.xiaohongshu.com/explore/aaaaaaaaaaaaaaaaaaaaaaaa',
    'https://mp.weixin.qq.com/s/abcdefgh',
    'https://weibo.com/u/1',
    'https://evil.example/shop/x/',
    'file:///etc/passwd',
    'https://www.animate.co.jp.attacker.example/shop/',
  ]) {
    const res = await fetcher.fetchPage(url);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'pending');
  }
  assert.equal(fetchImpl.calls.length, 0);

  // 用编码/参数注入尝试影响目录 URL：--online 只访问硬编码目录与固定大陆分店名单，不接受 URL。
  const failing = makeFetch(async (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    if (url === DIR) {
      return response(200, {
        body: '<a href="/zh-sc/shop/shanghai/">上海</a><a href="/shop/umeda/">梅田</a><a href="/zh-sc/shop/hongkong/">香港</a>',
      });
    }
    if (url === 'https://www.animate.co.jp/zh-sc/shop/shanghai/') return response(200, { body: '<h1>animate上海旗舰店</h1>' });
    // 其余大陆分店页网络失败。
    throw new FakeTimeoutError();
  });
  const before = fs.readFileSync(path.join(ROOT, 'data/stores/store-sh-001.json'), 'utf8');
  const result = await runWeeklyReview({
    root: ROOT,
    online: true,
    now: '2026-12-30T01:00:00Z',
    today: '2026-12-30',
    fetchImpl: failing,
    minIntervalMs: 0,
    timeoutMs: 50,
    maxRequests: 10,
    maxBranchPages: 5,
  });
  assert.equal(result.report.mode, 'online');
  // 目录页 + 上海（成功）+ 其余 4 个大陆分店在预算内待查；超出分店上限的 3 个大陆分店也标待查；另 2 个品牌目录网络失败。
  // 新增阅文规则后：目录页 Animate+上海（成功 2）+ 其余 4 个大陆分店在预算内待查 + 超出分店上限的 3 个大陆分店待查 + 另 3 个品牌目录（翻翻/三丽鸥/阅文）网络失败。
  assert.equal(result.report.online.checked_count, 2);
  assert.equal(result.report.online.pending_count, 10);
  const shanghai = result.report.online.entries.find((e) => e.url === 'https://www.animate.co.jp/zh-sc/shop/shanghai/');
  assert.equal(shanghai.check_status, 'ok');
  // 真实仓库中与 animate 上海分店页来源 URL 精确匹配的门店集合（随数据增减自洽，不写死数量）。
  const expectedLinked = [];
  for (const name of fs.readdirSync(path.join(ROOT, 'data/stores'))) {
    if (!name.endsWith('.json')) continue;
    const store = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/stores', name), 'utf8'));
    for (const source of store.sources || []) {
      if (source && source.url === 'https://www.animate.co.jp/zh-sc/shop/shanghai/') {
        expectedLinked.push(store.id);
        break;
      }
    }
  }
  assert.deepEqual(shanghai.linked_store_ids, [...new Set(expectedLinked)].sort());
  if (expectedLinked.length === 0) {
    assert.ok(shanghai.association_note.includes('未与已收录门店来源 URL 匹配'));
  }
  const beijing = result.report.online.entries.find((e) => e.url === 'https://www.animate.co.jp/zh-sc/shop/beijing/');
  assert.equal(beijing.check_status, 'pending');
  assert.equal(beijing.reason, 'timeout');
  assert.deepEqual(result.report.online.allowed_hosts, ['www.animate.co.jp', 'www.fanfannet.com', 'www.sanrio.com.cn', 'www.yuewen.com']);
  assert.ok(result.markdown.includes('待查'));
  assert.ok(result.markdown.includes('animate上海旗舰店'));
  assert.ok(!result.markdown.includes('正文不应输出'));
  assert.ok(!JSON.stringify(result.report.online).includes('正文不应输出'));
  assert.ok(!result.markdown.includes('池袋'));
  assert.equal(result.report.online.entries.some((e) => /\/shop\/(?:umeda|ikebukuro|hongkong)\//.test(e.url)), false);
  assert.equal(failing.calls.some((c) => /\/shop\/(?:umeda|ikebukuro|hongkong)\//.test(c.url)), false);
  assert.equal(fs.readFileSync(path.join(ROOT, 'data/stores/store-sh-001.json'), 'utf8'), before);
  assert.ok(failing.calls.every((c) => /^https:\/\/(www\.animate\.co\.jp|www\.fanfannet\.com|www\.sanrio\.com\.cn|www\.yuewen\.com)\//.test(c.url)));
  // 混合入口（日文日本分店 + 中文大陆分店链接）只访问白名单内大陆分店。
  const called = failing.calls.map((c) => c.url);
  assert.equal(called.includes('https://www.animate.co.jp/zh-sc/shop/shanghai/'), true);
  assert.equal(called.includes('https://www.animate.co.jp/zh-sc/shop/hongkong/'), false);
  assert.equal(called.includes('https://www.animate.co.jp/shop/umeda/'), false);
});

test('新增官方公开目录：翻翻动漫（三月兽）与三丽鸥中国固定单页只核对整页，不提取站内链接；无权/来源消失只提示人工', async () => {
  const pages = new Map([
    ['https://www.fanfannet.com/robots.txt', [200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' }]],
    ['https://www.fanfannet.com/portal/offline_stores/index/id/11.html', [200, { body: '<title>线下门店_翻翻动漫</title><h1>线下门店</h1><p>三月兽上海美罗城店</p><a href="/portal/offline_stores/index/id/12.html">online</a><p>暂停营业</p>' }]],
    ['https://www.sanrio.com.cn/robots.txt', [404, { body: 'not found', contentType: 'text/plain' }]],
    ['https://www.sanrio.com.cn/store.html', [200, { body: '<title>线下门店 | 三丽鸥官网</title><h1>线下门店</h1><p>上海美罗城店</p>' }]],
    ['https://www.animate.co.jp/robots.txt', [200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' }]],
    ['https://www.animate.co.jp/zh-sc/shop/', [200, { body: DIRECTORY_HTML }]],
    ...ANIMATE_BRANCH_URLS.map((url) => [url, [200, { body: '<h1>animate 大陆分店</h1>' }]]),
    ['https://www.yuewen.com/robots.txt', [404, { body: 'not found', contentType: 'text/plain' }]],
    ['https://www.yuewen.com/ip/surrounding', [200, { body: '<title>阅文集团_周边</title><h1>STORE 线下门店</h1>' }]],
  ]);
  const fetchImpl = makeFetch((url) => {
    const entry = pages.get(url);
    return entry ? response(entry[0], entry[1]) : response(404);
  });
  const online = await runOnlineChecks({ fetchImpl, sleep: async () => {}, minIntervalMs: 0, maxBranchPages: 10, maxRequests: 20 });
  assert.equal(online.pending_count, 0);
  // 目录 4 页 + Animate 8 个固定大陆分店。
  assert.equal(online.checked_count, 12);
  const fanfan = online.entries.find((e) => e.url === 'https://www.fanfannet.com/portal/offline_stores/index/id/11.html');
  assert.equal(fanfan.check_status, 'ok');
  assert.equal(fanfan.catalog_only, true);
  assert.equal(fanfan.page_role, 'directory');
  assert.deepEqual(fanfan.closure_keywords, ['暂停营业']);
  assert.equal(fanfan.branch_links, undefined);
  const sanrio = online.entries.find((e) => e.url === 'https://www.sanrio.com.cn/store.html');
  assert.equal(sanrio.check_status, 'ok');
  assert.equal(sanrio.title, '线下门店');
  // 单页目录不请求站内其他页面。
  assert.equal(fetchImpl.calls.some((c) => c.url === 'https://www.fanfannet.com/portal/offline_stores/index/id/12.html'), false);
  assert.ok(fetchImpl.calls.every((c) =>
    c.url.startsWith('https://www.animate.co.jp/zh-sc/shop/') ||
    c.url === 'https://www.animate.co.jp/robots.txt' ||
    c.url === 'https://www.fanfannet.com/portal/offline_stores/index/id/11.html' ||
    c.url === 'https://www.fanfannet.com/robots.txt' ||
    c.url === 'https://www.sanrio.com.cn/store.html' ||
    c.url === 'https://www.sanrio.com.cn/robots.txt' ||
    c.url === 'https://www.yuewen.com/ip/surrounding' ||
    c.url === 'https://www.yuewen.com/robots.txt'));
  assert.ok(!JSON.stringify(online).includes('三月兽上海美罗城店'));

  // 无权/来源消失：只标待查并给出人工复核提示，不推断闭店、不撤店/发布。
  const deniedFetch = makeFetch((url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    if (url.startsWith('https://www.fanfannet.com/')) return response(403, { body: 'forbidden' });
    if (url.startsWith('https://www.sanrio.com.cn/')) return response(410, { body: 'gone' });
    return response(200, { body: '<a href="/zh-sc/shop/shanghai/">x</a>' });
  });
  const denied = await runOnlineChecks({
    rules: ALLOWLIST.filter((r) => ['fanfan-offline-stores', 'sanrio-cn-stores'].includes(r.id)),
    fetchImpl: deniedFetch,
    sleep: async () => {},
    minIntervalMs: 0,
    maxRequests: 10,
  });
  assert.equal(denied.checked_count, 0);
  assert.equal(denied.pending_count, 2);
  for (const entry of denied.entries) {
    assert.equal(entry.check_status, 'pending');
    assert.equal(entry.closure_keywords.length, 0);
    assert.ok(entry.manual_review_hint.includes('不自动撤店'));
  }
  const fanfanEntry = denied.entries.find((e) => e.url.startsWith('https://www.fanfannet.com/'));
  assert.equal(fanfanEntry.reason, 'http_403_restricted');
  const sanrioEntry = denied.entries.find((e) => e.url.startsWith('https://www.sanrio.com.cn/'));
  assert.equal(sanrioEntry.reason, 'http_410');

  // 报告脱敏与闭店/搬迁信号复核说明：Markdown 输出关键词与人工核对说明，不输出页面正文。
  const hitApi = (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    if (url === 'https://www.sanrio.com.cn/store.html') return response(200, { body: '<h1>线下门店</h1><p>上海店 闭店公告：本店已搬迁至新址，旧地址停止营业。</p>' });
    return response(404);
  };
  const hitOnline = await runOnlineChecks({
    rules: ALLOWLIST.filter((r) => r.id === 'sanrio-cn-stores'),
    fetchImpl: makeFetch(hitApi),
    sleep: async () => {},
    minIntervalMs: 0,
    maxRequests: 10,
  });
  assert.equal(hitOnline.entries[0].check_status, 'ok');
  assert.ok(hitOnline.entries[0].closure_keywords.includes('闭店'));
  assert.ok(hitOnline.entries[0].closure_keywords.includes('搬迁'));
  assert.ok(hitOnline.entries[0].review_note.includes('不自动认定闭店'));
  assert.ok(hitOnline.entries[0].review_note.includes('不自动撤店'));
  const hitResult = await runWeeklyReview({
    root: ROOT,
    online: true,
    now: '2026-12-30T01:00:00Z',
    today: '2026-12-30',
    fetchImpl: makeFetch(hitApi),
    sleep: async () => {},
    minIntervalMs: 0,
    maxRequests: 16,
  });
  const hitReport = hitResult.report.online;
  const sanrioHit = hitReport.entries.find((e) => e.url === 'https://www.sanrio.com.cn/store.html');
  assert.equal(sanrioHit.check_status, 'ok');
  assert.ok(sanrioHit.closure_keywords.includes('闭店'));
  assert.ok(sanrioHit.review_note && sanrioHit.review_note.includes('不自动认定闭店'));
  assert.ok(hitResult.markdown.includes('闭店/搬迁关键词命中复核说明'));
  assert.ok(hitResult.markdown.includes('https://www.sanrio.com.cn/store.html'));
  assert.ok(!hitResult.markdown.includes('旧地址停止营业'));
  assert.ok(!JSON.stringify(hitReport).includes('旧地址停止营业'));
});

test('多分店同官方来源：关联门店较多时说明不截断“不自动认定闭店”，保留完整 linked_store_ids 与结构字段', async () => {
  const hitApi = (url) => {
    if (url.endsWith('/robots.txt')) return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    if (url === 'https://www.sanrio.com.cn/store.html') return response(200, { body: '<h1>线下门店</h1><p>上海店 闭店公告：本店已搬迁至新址，旧地址停止营业。</p>' });
    return response(404);
  };
  const linkedIds = Array.from({ length: 6 }, (_, i) => `store-sh-${String(58 + i).padStart(3, '0')}`).sort();
  const knownStores = linkedIds.map((id) => ({ id, source_urls: ['https://www.sanrio.com.cn/store.html'] }));
  const online = await runOnlineChecks({
    rules: ALLOWLIST.filter((r) => r.id === 'sanrio-cn-stores'),
    fetchImpl: makeFetch(hitApi),
    sleep: async () => {},
    minIntervalMs: 0,
    maxRequests: 10,
    knownStores,
  });
  const entry = online.entries[0];
  assert.equal(entry.check_status, 'ok');
  assert.deepEqual(entry.linked_store_ids, linkedIds);
  assert.equal(entry.linked_store_ids.length, 6);
  // 说明不再被截断掉“不自动认定闭店/不自动撤店”提示。
  assert.ok(entry.review_note.includes('不自动认定闭店/搬迁'));
  assert.ok(entry.review_note.includes('不自动撤店/下架/发布'));
  assert.ok(entry.review_note.includes('6 家'));
  assert.ok(entry.review_note.includes(linkedIds[0]) && entry.review_note.includes(linkedIds[1]));
  assert.ok(entry.review_note.length <= 140, 'review_note 应不超过报告截断上限');
  assert.ok(entry.association_note.includes('6 家'));
  assert.ok(entry.association_note.includes(linkedIds[0]) && entry.association_note.includes(linkedIds[1]));
  assert.ok(entry.association_note.length <= 140);
  // 报告 JSON 与 Markdown 均保留完整 ID 列表与提示，不输出页面正文。
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-weekly-multi-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'data/stores'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(tmpRoot, 'data/cities.json'));
    for (const id of linkedIds) {
      fs.writeFileSync(path.join(tmpRoot, 'data/stores', `${id}.json`), JSON.stringify({
        id,
        name: `测试门店${id}`,
        city: 'shanghai',
        city_name: '上海',
        mall: '测试商场',
        address: '上海市测试路 1 号',
        latitude: 31.23,
        longitude: 121.47,
        coordinate_system: 'GCJ-02',
        coordinate_precision: 'mall',
        status: 'open',
        arknights_level: 'some',
        product_types: ['official_goods'],
        verification: 'corroborated',
        last_verified_at: '2026-12-20',
        updated_at: '2026-12-20T00:00:00Z',
        sources: [{ type: 'official_site', title: '官方门店页', url: 'https://www.sanrio.com.cn/store.html', published_at: '2026-12-01' }],
      }, null, 2));
    }
    const result = await runWeeklyReview({
      root: tmpRoot,
      online: true,
      now: '2026-12-30T01:00:00Z',
      today: '2026-12-30',
      fetchImpl: makeFetch(hitApi),
      sleep: async () => {},
      minIntervalMs: 0,
      maxRequests: 16,
    });
    const reportEntry = result.report.online.entries.find((e) => e.url === 'https://www.sanrio.com.cn/store.html');
    assert.equal(reportEntry.check_status, 'ok');
    assert.ok(reportEntry.review_note.includes('不自动认定闭店'));
    assert.ok(reportEntry.review_note.includes('不自动撤店'));
    assert.ok(reportEntry.review_note.length <= 140);
    assert.ok(reportEntry.association_note.includes('6 家'));
    assert.deepEqual(reportEntry.linked_store_ids, linkedIds);
    assert.ok(result.markdown.includes('不自动认定闭店'));
    assert.ok(result.markdown.includes('闭店/搬迁关键词命中复核说明'));
    assert.ok(!result.markdown.includes('旧地址停止营业'));
    assert.ok(!JSON.stringify(result.report).includes('旧地址停止营业'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('新增官方目录：阅文好物固定单页只核对整页，精确关联来源 URL 一致的全部已收录门店（去重、不写死数量）；拒绝失效/越界 URL；robots 不可用时人工提示', async () => {
  const yuewenRule = ALLOWLIST.filter((r) => r.id === 'yuewen-haowu-stores');
  assert.equal(yuewenRule.length, 1);
  const yuewenUrl = 'https://www.yuewen.com/ip/surrounding';
  // 固定小样本强断言：同一官方目录 URL 可被多家分店共享；按门店 ID 去重，只认精确 URL（带斜杠/其他路径不匹配）。
  const fixtureStores = [
    { id: 'store-fixture-001', source_urls: [yuewenUrl] },
    { id: 'store-fixture-002', source_urls: [yuewenUrl, 'https://www.openstreetmap.org/way/1'] },
    { id: 'store-fixture-003', source_urls: [yuewenUrl, yuewenUrl] },
    { id: 'store-fixture-004', source_urls: [`${yuewenUrl}/`, 'https://www.yuewen.com/ip/other'] },
    { id: 'store-fixture-005', source_urls: ['https://www.sanrio.com.cn/store.html'] },
  ];
  const fixtureFetch = makeFetch((url) => {
    if (url === 'https://www.yuewen.com/robots.txt') return response(404, { body: 'not found', contentType: 'text/plain' });
    if (url === yuewenUrl) return response(200, { body: '<title>阅文集团_周边</title><h1>STORE 线下门店</h1>' });
    return response(404);
  });
  const fixtureOnline = await runOnlineChecks({
    rules: yuewenRule,
    fetchImpl: fixtureFetch,
    sleep: async () => {},
    minIntervalMs: 0,
    maxRequests: 16,
    knownStores: fixtureStores,
  });
  assert.deepEqual(fixtureOnline.entries[0].linked_store_ids, ['store-fixture-001', 'store-fixture-002', 'store-fixture-003']);
  assert.equal(fixtureOnline.entries[0].linked_store_ids.length, 3);
  assert.ok(fixtureOnline.entries[0].association_note.includes('store-fixture-001'));
  assert.ok(!fixtureOnline.entries[0].association_note.includes('store-fixture-004'));
  assert.ok(!fixtureOnline.entries[0].association_note.includes('store-fixture-005'));

  // 真实数据动态对照：所有来源 URL 与该固定页完全一致的门店（按 ID 去重、排序）均应精确关联；
  // 不写死数量，扩店/共享来源增加时自动跟随，但原有 4 家基线门店必须仍在其中。
  const expectedIds = [];
  for (const name of fs.readdirSync(path.join(ROOT, 'data/stores'))) {
    if (!name.endsWith('.json')) continue;
    const store = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/stores', name), 'utf8'));
    for (const source of store.sources || []) {
      if (source && source.url === yuewenUrl) {
        expectedIds.push(store.id);
        break;
      }
    }
  }
  const uniqueExpectedIds = [...new Set(expectedIds)].sort();
  for (const baselineId of ['store-bj-009', 'store-bj-010', 'store-sh-063', 'store-sz-007']) {
    assert.ok(uniqueExpectedIds.includes(baselineId), `基线门店 ${baselineId} 应保留`);
  }
  const knownStores = uniqueExpectedIds.map((id) => ({ id, source_urls: [yuewenUrl] }));
  const fetchImpl = makeFetch((url) => {
    if (url === 'https://www.yuewen.com/robots.txt') return response(404, { body: 'not found', contentType: 'text/plain' });
    if (url === yuewenUrl) return response(200, { body: '<title>阅文集团_周边 | 阅文好物 | 正版周边| 衍生品</title><h1>STORE 线下门店</h1><p>华威大厦3楼 荟聚2楼</p><a href="/ip/other">其他</a>' });
    return response(404);
  });
  const online = await runOnlineChecks({
    rules: yuewenRule,
    fetchImpl,
    sleep: async () => {},
    minIntervalMs: 0,
    maxRequests: 16,
    knownStores,
  });
  assert.equal(online.checked_count, 1);
  assert.equal(online.pending_count, 0);
  const entry = online.entries[0];
  assert.equal(entry.url, yuewenUrl);
  assert.equal(entry.page_role, 'directory');
  assert.equal(entry.kind, 'official_brand_store_catalog');
  assert.equal(entry.catalog_only, true);
  assert.equal(entry.branch_links, undefined);
  assert.deepEqual(entry.linked_store_ids, uniqueExpectedIds);
  assert.equal(entry.linked_store_ids.length, uniqueExpectedIds.length);
  assert.equal(new Set(entry.linked_store_ids).size, entry.linked_store_ids.length);
  // association_note 遵循既有格式化规则：<=3 家且总长 <=40 时列全 ID，否则显示“N 家（前两家 等）”。
  const joined = uniqueExpectedIds.join('、');
  if (uniqueExpectedIds.length <= 3 && joined.length <= 40) {
    assert.ok(entry.association_note.includes(joined));
  } else {
    assert.ok(entry.association_note.includes(`${uniqueExpectedIds.length} 家`));
    assert.ok(entry.association_note.includes(uniqueExpectedIds[0]));
    assert.ok(entry.association_note.includes(uniqueExpectedIds[1]));
  }
  // 单页不扩散站内链接；仅 robots + 固定单页 2 次请求。
  assert.equal(online.stats.requests, 2);
  assert.ok(fetchImpl.calls.every((c) => c.url === yuewenUrl || c.url === 'https://www.yuewen.com/robots.txt'));

  // 拒绝越界/失效 URL：不发起请求。
  const noCalls = makeFetch(async () => response(200, { body: '' }));
  for (const bad of [
    'https://www.yuewen.com/ip/surrounding/',
    'https://www.yuewen.com/ip/other',
    'https://www.yuewen.com/ip/surrounding?x=1',
    'https://m.yuewen.com/ip/surrounding',
    'https://www.yuewen.com.evil.example/ip/surrounding',
    'https://www.yuewen.com:8443/ip/surrounding',
    'http://www.yuewen.com/ip/surrounding',
  ]) {
    assert.equal(validateAllowlistedUrl(bad).ok, false, bad);
    const r = await createBoundedFetcher({ rules: yuewenRule, fetchImpl: noCalls, minIntervalMs: 0, sleep: async () => {} }).fetchPage(bad);
    assert.equal(r.ok, false, bad);
  }
  assert.equal(noCalls.calls.length, 0);

  // robots 不可用（500）时保守不抓取，页面请求不发出，标记待查并给出人工提示。
  const robotsDown = makeFetch((url) => {
    if (url === 'https://www.yuewen.com/robots.txt') return response(500, { body: 'err', contentType: 'text/plain' });
    return response(200, { body: '<h1>STORE 线下门店</h1>' });
  });
  const down = await runOnlineChecks({ rules: yuewenRule, fetchImpl: robotsDown, sleep: async () => {}, minIntervalMs: 0, maxRequests: 16, knownStores });
  assert.equal(down.checked_count, 0);
  assert.equal(down.pending_count, 1);
  assert.equal(down.entries[0].reason, 'robots_unavailable');
  assert.ok(down.entries[0].manual_review_hint.includes('robots 拒绝或不可用'));
  assert.ok(down.entries[0].manual_review_hint.includes('不自动撤店'));
  assert.equal(robotsDown.calls.some((c) => c.url === yuewenUrl), false);

  // robots 明确 Disallow 时拒绝，不访问页面。
  const robotsDeny = makeFetch((url) => {
    if (url === 'https://www.yuewen.com/robots.txt') return response(200, { body: 'User-agent: *\nDisallow: /ip/surrounding\n', contentType: 'text/plain' });
    return response(200, { body: '<h1>STORE 线下门店</h1>' });
  });
  const denied = await runOnlineChecks({ rules: yuewenRule, fetchImpl: robotsDeny, sleep: async () => {}, minIntervalMs: 0, maxRequests: 16, knownStores });
  assert.equal(denied.checked_count, 0);
  assert.equal(denied.entries[0].reason, 'robots_disallowed');
  assert.equal(robotsDeny.calls.some((c) => c.url === yuewenUrl), false);

  // 业务基线 collectBaseline 与测试逐文件扫描结果一致：真实源动态对照，不写死数量。
  const baseline = collectBaseline(ROOT, { today: '2026-12-30' });
  const baselineLinkedIds = baseline.stores
    .filter((s) => Array.isArray(s.source_urls) && s.source_urls.includes(yuewenUrl))
    .map((s) => s.id)
    .sort();
  assert.deepEqual(baselineLinkedIds, uniqueExpectedIds);
  // 官方目录页关键词命中只提示人工复核，不向共享来源的多家门店传播闭店/搬迁状态，也不改写门店数据。
  const linkedFiles = uniqueExpectedIds.map((id) => path.join(ROOT, 'data/stores', `${id}.json`));
  const beforeHashes = linkedFiles.map((file) => fs.readFileSync(file, 'utf8'));
  const hitFetch = makeFetch((url) => {
    if (url === 'https://www.yuewen.com/robots.txt') return response(404, { body: 'not found', contentType: 'text/plain' });
    if (url === yuewenUrl) return response(200, { body: '<title>阅文集团_周边</title><h1>STORE 线下门店</h1><p>本店已闭店，搬迁至新址</p>' });
    return response(404);
  });
  const hitOnline = await runOnlineChecks({ rules: yuewenRule, fetchImpl: hitFetch, sleep: async () => {}, minIntervalMs: 0, maxRequests: 16, knownStores });
  const hitEntry = hitOnline.entries[0];
  assert.equal(hitEntry.check_status, 'ok');
  assert.ok(hitEntry.closure_keywords.length > 0);
  assert.deepEqual(hitEntry.linked_store_ids, uniqueExpectedIds);
  assert.ok(hitEntry.review_note.includes('不自动认定闭店'));
  assert.ok(hitEntry.review_note.includes('不自动撤店'));
  if (uniqueExpectedIds.length > 3 || joined.length > 40) {
    assert.ok(hitEntry.review_note.includes(`${uniqueExpectedIds.length} 家`));
    assert.ok(hitEntry.review_note.includes(uniqueExpectedIds[0]) && hitEntry.review_note.includes(uniqueExpectedIds[1]));
  }
  const afterHashes = linkedFiles.map((file) => fs.readFileSync(file, 'utf8'));
  assert.deepEqual(afterHashes, beforeHashes, '在线检查不得改写共享来源门店数据或传播闭店状态');
  const afterHit = collectBaseline(ROOT, { today: '2026-12-30' });
  assert.deepEqual(
    afterHit.stores.filter((s) => uniqueExpectedIds.includes(s.id)).map((s) => [s.id, s.status]),
    baseline.stores.filter((s) => uniqueExpectedIds.includes(s.id)).map((s) => [s.id, s.status]),
    '在线检查不得自动改写共享来源门店的营业状态'
  );
  assert.ok(afterHit.stores.filter((s) => uniqueExpectedIds.includes(s.id)).every((s) => s.status === 'open'));
  // 完整白名单（4 规则）仍不超过 16 次请求预算；原 3 规则与 8 分店全部保留。
  const fullPages = new Map([
    ['https://www.animate.co.jp/robots.txt', [200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' }]],
    ['https://www.animate.co.jp/zh-sc/shop/', [200, { body: DIRECTORY_HTML }]],
    ...ANIMATE_BRANCH_URLS.map((url) => [url, [200, { body: '<h1>animate 大陆分店</h1>' }]]),
    ['https://www.fanfannet.com/robots.txt', [200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' }]],
    ['https://www.fanfannet.com/portal/offline_stores/index/id/11.html', [200, { body: '<h1>线下门店</h1>' }]],
    ['https://www.sanrio.com.cn/robots.txt', [404, { body: 'not found', contentType: 'text/plain' }]],
    ['https://www.sanrio.com.cn/store.html', [200, { body: '<h1>线下门店</h1>' }]],
    ['https://www.yuewen.com/robots.txt', [404, { body: 'not found', contentType: 'text/plain' }]],
    [yuewenUrl, [200, { body: '<title>阅文集团_周边</title><h1>STORE 线下门店</h1>' }]],
  ]);
  const fullFetch = makeFetch((url) => {
    const entry = fullPages.get(url);
    return entry ? response(entry[0], entry[1]) : response(404);
  });
  const full = await runOnlineChecks({
    fetchImpl: fullFetch,
    sleep: async () => {},
    minIntervalMs: 0,
    maxBranchPages: 8,
    maxRequests: FETCH_LIMITS.maxRequests,
    knownStores: uniqueExpectedIds.map((id) => ({ id, source_urls: [yuewenUrl] })),
  });
  assert.equal(ALLOWLIST.length, 4);
  assert.equal(ALLOWLIST.map((r) => r.id).join(','), 'animate-shop,fanfan-offline-stores,sanrio-cn-stores,yuewen-haowu-stores');
  assert.equal(full.checked_count, 12);
  assert.equal(full.pending_count, 0);
  assert.equal(full.branch_pages, 8);
  assert.equal(full.directory_pages, 4);
  assert.equal(full.linked_store_entries, 1);
  const yuewenEntry = full.entries.find((e) => e.url === yuewenUrl);
  assert.deepEqual(yuewenEntry.linked_store_ids, uniqueExpectedIds);
  assert.ok(full.stats.requests <= FETCH_LIMITS.maxRequests);
  assert.equal(full.stats.requests, 16);
  const hosts = [...new Set(full.entries.map((e) => new URL(e.url).hostname))].sort();
  assert.deepEqual(hosts, ['www.animate.co.jp', 'www.fanfannet.com', 'www.sanrio.com.cn', 'www.yuewen.com']);
});

test('跨规则跳转/跨主机跳转一律拒绝（不得从一个白名单站点跳到另一个白名单站点）', async () => {
  const fetchImpl = makeFetch(async (url) => {
    if (url === 'https://www.fanfannet.com/robots.txt') return response(200, { body: ROBOTS_ALLOW_ALL, contentType: 'text/plain' });
    if (url === 'https://www.fanfannet.com/portal/offline_stores/index/id/11.html') {
      return response(302, { headers: { location: 'https://www.sanrio.com.cn/store.html' } });
    }
    return response(200, { body: '<title>x</title>' });
  });
  const r = await createBoundedFetcher({ fetchImpl, minIntervalMs: 0, maxRequests: 5, sleep: async () => {} })
    .fetchPage('https://www.fanfannet.com/portal/offline_stores/index/id/11.html');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'redirect_out_of_scope:host_not_allowlisted');
  assert.equal(fetchImpl.calls.some((c) => c.url.startsWith('https://www.sanrio.com.cn/')), false);
});
