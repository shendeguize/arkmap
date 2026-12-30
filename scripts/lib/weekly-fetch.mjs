/**
 * 每周门店证据复核：在线检查的固定白名单与受限抓取。
 *
 * 边界：
 * - 仅访问审核过的官方 HTTPS 固定 host/path（至少 www.animate.co.jp/shop/ 目录与分店页）；
 * - CLI 不接受任意 URL；只接受固定白名单内的页面与 robots.txt；
 * - 禁止跳转到白名单之外；重定向手工处理且逐跳重新校验；
 * - 拒绝凭据、非标准端口、IP 字面量、查询参数/片段、控制字符等敏感或注入型 URL；
 * - 明确 robots 处理（User-Agent: arkmap-weekly-review / *，最长匹配，5xx/超时保守拒绝）；
 * - 串行限速、超时、响应大小、重定向次数、单次请求总数上限；
 * - 仅文本页面，禁止图片/二进制；失败统一返回待查（不抛出网络原文）。
 */
import crypto from 'node:crypto';

export const DEFAULT_USER_AGENT = 'arkmap-weekly-review/0.1 (+https://github.com/shendeguize/arkmap)';
export const ROBOTS_USER_AGENT = 'arkmap-weekly-review';

// 仅审核过的官方公开站点；新增需代码审查并同步 docs/weekly-store-review.md 与测试。
// 每项都固定 HTTPS、固定 host、固定 path 规则；不接受 CLI/用户传入 URL。
// Animate 仅核对官方简体中文目录与已收录的中国大陆分店页（不含日本本土分店与香港分店）。
// 固定分店名单来源于官方目录 https://www.animate.co.jp/zh-sc/shop/ 及其地区列表页（2026-12-30 核对），
// 只保留本项目城市契约内的大陆分店；不推断未收录门店，不跨到其他域名。
export const MAINLAND_ANIMATE_BRANCH_PATHS = Object.freeze([
  '/zh-sc/shop/shanghai/',
  '/zh-sc/shop/wujiaochang/',
  '/zh-sc/shop/beijing/',
  '/zh-sc/shop/guangzhou/',
  '/zh-sc/shop/guangzhou02/',
  '/zh-sc/shop/chengdu/',
  '/zh-sc/shop/hangzhou/',
  '/zh-sc/shop/xiamen/',
]);

const MAINLAND_ANIMATE_BRANCH_URLS = Object.freeze(
  MAINLAND_ANIMATE_BRANCH_PATHS.map((path) => `https://www.animate.co.jp${path}`),
);

export const ALLOWLIST = Object.freeze([
  Object.freeze({
    id: 'animate-shop',
    description: 'Animate 官方简体中文门店目录与已收录中国大陆分店页（不含日本本土/香港分店）',
    host: 'www.animate.co.jp',
    pathPattern: /^\/zh-sc\/shop\/(?:[A-Za-z0-9][A-Za-z0-9_-]*\/)?$/,
    exactPaths: Object.freeze(['/zh-sc/shop/', ...MAINLAND_ANIMATE_BRANCH_PATHS]),
    pathPrefixes: Object.freeze(['/zh-sc/shop/']),
    directoryUrl: 'https://www.animate.co.jp/zh-sc/shop/',
    branchUrls: MAINLAND_ANIMATE_BRANCH_URLS,
    robotsUrl: 'https://www.animate.co.jp/robots.txt',
    maxBytes: 512 * 1024,
    timeoutMs: 8000,
    kind: 'official_brand_shop_directory',
  }),
  Object.freeze({
    id: 'fanfan-offline-stores',
    description: '翻翻动漫（三月兽）官网线下门店目录页（固定单页）',
    host: 'www.fanfannet.com',
    pathPattern: /^\/portal\/offline_stores\/index\/id\/11\.html$/,
    exactPaths: Object.freeze(['/portal/offline_stores/index/id/11.html']),
    pathPrefixes: Object.freeze([]),
    directoryUrl: 'https://www.fanfannet.com/portal/offline_stores/index/id/11.html',
    robotsUrl: 'https://www.fanfannet.com/robots.txt',
    maxBytes: 512 * 1024,
    timeoutMs: 8000,
    kind: 'official_brand_store_catalog',
  }),
  Object.freeze({
    id: 'sanrio-cn-stores',
    description: '三丽鸥中国官网线下门店目录页（固定单页）',
    host: 'www.sanrio.com.cn',
    pathPattern: /^\/store\.html$/,
    exactPaths: Object.freeze(['/store.html']),
    pathPrefixes: Object.freeze([]),
    directoryUrl: 'https://www.sanrio.com.cn/store.html',
    robotsUrl: 'https://www.sanrio.com.cn/robots.txt',
    maxBytes: 512 * 1024,
    timeoutMs: 8000,
    kind: 'official_brand_store_catalog',
  }),
  Object.freeze({
    id: 'yuewen-haowu-stores',
    description: '阅文好物官网 STORE 线下门店目录页（固定单页）',
    host: 'www.yuewen.com',
    pathPattern: /^\/ip\/surrounding$/,
    exactPaths: Object.freeze(['/ip/surrounding']),
    pathPrefixes: Object.freeze([]),
    directoryUrl: 'https://www.yuewen.com/ip/surrounding',
    robotsUrl: 'https://www.yuewen.com/robots.txt',
    maxBytes: 512 * 1024,
    timeoutMs: 8000,
    kind: 'official_brand_store_catalog',
  }),
]);

// 明确禁止自动抓取的人工平台（即使被误加入白名单也拒绝）。
export const MANUAL_ONLY_HOSTS = Object.freeze([
  'xiaohongshu.com',
  'xhslink.com',
  'weixin.qq.com',
  'weibo.com',
  'weibo.cn',
  'mp.weixin.qq.com',
  'bilibili.com',
]);

// 从未经确认的规则中移除危险 host（IP 字面量、私网域名、带凭据/端口/非 HTTPS 的 URL）。
export function validateRuleShape(rule) {
  if (!rule || typeof rule !== 'object') return { ok: false, reason: 'invalid_rule' };
  if (typeof rule.host !== 'string' || !/^[a-z0-9.-]+$/.test(rule.host)) return { ok: false, reason: 'invalid_rule_host' };
  if (isIpLiteral(rule.host) || isPrivateLookingHost(rule.host) || isManualOnlyHost(rule.host)) {
    return { ok: false, reason: 'unsafe_rule_host' };
  }
  if (!(rule.pathPattern instanceof RegExp)) return { ok: false, reason: 'invalid_rule_path_pattern' };
  const dir = typeof rule.directoryUrl === 'string' ? rule.directoryUrl : '';
  if (!dir.startsWith(`https://${rule.host}/`)) return { ok: false, reason: 'invalid_rule_directory' };
  const robots = typeof rule.robotsUrl === 'string' ? rule.robotsUrl : '';
  if (robots !== `https://${rule.host}/robots.txt`) return { ok: false, reason: 'invalid_rule_robots' };
  if (Array.isArray(rule.branchUrls)) {
    for (const branch of rule.branchUrls) {
      if (typeof branch !== 'string' || !branch.startsWith(`https://${rule.host}/`)) {
        return { ok: false, reason: 'invalid_rule_branch_url' };
      }
      if (hasControlOrSpace(branch) || branch.includes('?') || branch.includes('#') || branch.includes('%')) {
        return { ok: false, reason: 'invalid_rule_branch_url' };
      }
    }
  }
  return { ok: true, reason: null };
}

export const FETCH_LIMITS = Object.freeze({
  timeoutMs: 8000,
  maxBytes: 512 * 1024,
  minIntervalMs: 1500,
  maxRequests: 16,
  maxRedirects: 2,
  maxBranchPages: 8,
  maxUrlLength: 300,
});

const BINARY_PATH_RE = /\.(?:jpe?g|png|gif|webp|svg|avif|ico|bmp|pdf|zip|gz|tgz|mp4|mp3|css|js|woff2?)$/i;

export function isManualOnlyHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return MANUAL_ONLY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

function isIpLiteral(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (host.startsWith('[')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (/^[0-9a-f:]+$/.test(host) && host.includes(':')) return true;
  return false;
}

function isPrivateLookingHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host.endsWith('.home.arpa')
  );
}

function hasControlOrSpace(value) {
  return /[\s\u0000-\u001f\u007f]/.test(value);
}

function baseUrlChecks(raw, url) {
  if (hasControlOrSpace(raw)) return 'control_chars_rejected';
  if (url.protocol !== 'https:') return 'insecure_protocol';
  if (url.username || url.password) return 'credentials_rejected';
  if (url.port) return 'nonstandard_port';
  if (url.hash) return 'fragment_rejected';
  if (url.search) return 'query_rejected';
  if (raw.includes('?') || raw.includes('#')) return 'query_or_fragment_rejected';
  if (isIpLiteral(url.hostname)) return 'ip_literal_rejected';
  if (isPrivateLookingHost(url.hostname)) return 'private_host_rejected';
  if (isManualOnlyHost(url.hostname)) return 'manual_only_platform';
  if (raw.length > FETCH_LIMITS.maxUrlLength) return 'url_too_long';
  return null;
}

/**
 * 校验“官方页面” URL 是否处于审核白名单内。
 * 返回 { ok, url, rule, path, reason }；失败时 url 为 null，reason 为安全代码。
 */
export function validateAllowlistedUrl(raw, rules = ALLOWLIST) {
  if (typeof raw !== 'string' || !raw) return { ok: false, url: null, rule: null, path: null, reason: 'invalid_url' };
  if (hasControlOrSpace(raw)) return { ok: false, url: null, rule: null, path: null, reason: 'control_chars_rejected' };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, url: null, rule: null, path: null, reason: 'invalid_url' };
  }
  const baseReason = baseUrlChecks(raw, url);
  if (baseReason) return { ok: false, url: null, rule: null, path: null, reason: baseReason };
  const host = url.hostname.toLowerCase();
  const rule = (rules || []).find((r) => r && r.host === host && validateRuleShape(r).ok);
  if (!rule) return { ok: false, url: null, rule: null, path: null, reason: 'host_not_allowlisted' };
  const path = url.pathname;
  const rawPath = raw.replace(/^[a-z]+:\/\/[^/]*/i, '').replace(/[?#].*$/, '');
  if (path.includes('..') || path.includes('//') || rawPath.includes('..') || rawPath.includes('//')) {
    return { ok: false, url: null, rule: null, path: null, reason: 'path_traversal_rejected' };
  }
  if (path.includes('%') || rawPath.includes('%') || raw.includes('%')) {
    // 白名单路径不接受百分号编码，避免绕过路径前缀校验。
    return { ok: false, url: null, rule: null, path: null, reason: 'encoded_path_rejected' };
  }
  if (rule.pathPrefixes && rule.pathPrefixes.length > 0 && !rule.pathPrefixes.some((prefix) => path.startsWith(prefix))) {
    return { ok: false, url: null, rule: null, path: null, reason: 'path_not_allowlisted' };
  }
  if (BINARY_PATH_RE.test(path)) {
    return { ok: false, url: null, rule: null, path: null, reason: 'binary_path_rejected' };
  }
  if (Array.isArray(rule.exactPaths) && rule.exactPaths.length > 0 && !rule.exactPaths.includes(path)) {
    return { ok: false, url: null, rule: null, path: null, reason: 'path_not_allowlisted' };
  }
  if (rule.pathPattern instanceof RegExp) {
    rule.pathPattern.lastIndex = 0;
    if (!rule.pathPattern.test(path)) {
      return { ok: false, url: null, rule: null, path: null, reason: 'path_not_allowlisted' };
    }
  }
  // 规范化：仅保留协议+主机+路径（无查询/片段/端口/凭据）。
  const normalized = `https://${host}${path}`;
  return { ok: true, url: normalized, rule, path, reason: null };
}

export function validateRobotsUrl(raw, rules = ALLOWLIST) {
  if (typeof raw !== 'string' || !raw) return { ok: false, url: null, rule: null, reason: 'invalid_url' };
  if (hasControlOrSpace(raw)) return { ok: false, url: null, rule: null, reason: 'control_chars_rejected' };
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, url: null, rule: null, reason: 'invalid_url' };
  }
  const baseReason = baseUrlChecks(raw, url);
  if (baseReason) return { ok: false, url: null, rule: null, reason: baseReason };
  const host = url.hostname.toLowerCase();
  const rule = (rules || []).find((r) => r.host === host && r.robotsUrl === `https://${host}/robots.txt`);
  if (!rule) return { ok: false, url: null, rule: null, reason: 'host_not_allowlisted' };
  if (url.pathname !== '/robots.txt') return { ok: false, url: null, rule: null, reason: 'path_not_allowlisted' };
  return { ok: true, url: `https://${host}/robots.txt`, rule, reason: null };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function robotsRuleToRegex(rule) {
  let pattern = rule;
  let anchored = false;
  if (pattern.endsWith('$')) {
    anchored = true;
    pattern = pattern.slice(0, -1);
  }
  const body = pattern
    .split('*')
    .map((part) => escapeRegExp(part))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

/**
 * 解析 robots.txt，返回按 User-Agent 分组的规则。
 * 规则为 { type: 'allow'|'disallow', path }。
 */
export function parseRobotsTxt(text) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  const lines = String(text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (field === 'allow' || field === 'disallow') {
      if (!current) {
        current = { agents: ['*'], rules: [] };
        groups.push(current);
      }
      if (!value) continue;
      current.rules.push({ type: field, path: value });
    }
  }
  return { groups };
}

/**
 * 判定路径是否被 robots 允许：
 * - 选择 User-Agent 精确 token 匹配的组，否则回退 `*` 组，再否则默认允许；
 * - 最长匹配优先，同长度 Allow 优先于 Disallow。
 * 返回 { allowed, matched: {type, path}|null, group: 'specific'|'wildcard'|'none' }。
 */
export function isPathAllowedByRobots(robots, userAgent, path) {
  const groups = robots && Array.isArray(robots.groups) ? robots.groups : [];
  const ua = String(userAgent || '').toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && (a === ua || ua.includes(a))));
  const wildcard = groups.filter((g) => g.agents.includes('*'));
  let selected = specific;
  let groupKind = 'specific';
  if (selected.length === 0) {
    selected = wildcard;
    groupKind = 'wildcard';
  }
  if (selected.length === 0) {
    return { allowed: true, matched: null, group: 'none' };
  }
  let best = null;
  for (const group of selected) {
    for (const rule of group.rules) {
      if (!robotsRuleToRegex(rule.path).test(path)) continue;
      const len = rule.path.length;
      if (!best || len > best.length || (len === best.length && rule.type === 'allow' && best.type !== 'allow')) {
        best = { ...rule, length: len };
      }
    }
  }
  if (!best) return { allowed: true, matched: null, group: groupKind };
  return { allowed: best.type === 'allow', matched: { type: best.type, path: best.path }, group: groupKind };
}

export function hashBody(body) {
  return crypto.createHash('sha256').update(body).digest('hex');
}

async function readLimited(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      const err = new Error('too_large');
      err.code = 'too_large';
      throw err;
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      const err = new Error('too_large');
      err.code = 'too_large';
      throw err;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function classifyError(err, timeoutMs) {
  const name = err && err.name ? err.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') return { reason: 'timeout', detail: `timeout_${timeoutMs}ms` };
  if (err && err.code === 'too_large') return { reason: 'too_large', detail: 'response_too_large' };
  return { reason: 'network_error', detail: 'network_request_failed' };
}

function isBinaryContentType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (!ct) return false;
  if (ct.startsWith('image/') || ct.startsWith('video/') || ct.startsWith('audio/')) return true;
  if (ct.includes('application/octet-stream') || ct.includes('application/pdf')) return true;
  return false;
}

function isTextContentType(contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (!ct) return true;
  return ct.startsWith('text/') || ct.includes('application/xhtml') || ct.includes('application/json') || ct.includes('application/xml');
}

/**
 * 创建受限抓取客户端：串行限速、请求总数上限、robots 缓存、无跨白名单重定向。
 * fetchImpl 仅用于测试注入；生产默认 globalThis.fetch。
 */
export function createBoundedFetcher(options = {}) {
  const rules = Array.isArray(options.rules) ? options.rules : ALLOWLIST;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const limits = {
    timeoutMs: Number.isFinite(options.timeoutMs) ? options.timeoutMs : FETCH_LIMITS.timeoutMs,
    maxBytes: Number.isFinite(options.maxBytes) ? options.maxBytes : FETCH_LIMITS.maxBytes,
    minIntervalMs: Number.isFinite(options.minIntervalMs) ? options.minIntervalMs : FETCH_LIMITS.minIntervalMs,
    maxRequests: Number.isFinite(options.maxRequests) ? options.maxRequests : FETCH_LIMITS.maxRequests,
    maxRedirects: Number.isFinite(options.maxRedirects) ? options.maxRedirects : FETCH_LIMITS.maxRedirects,
  };
  const state = {
    requests: 0,
    blockedByBudget: 0,
    log: [],
    robotsCache: new Map(),
    lastRequestAt: 0,
  };
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  async function throttledFetch(url, accept) {
    if (state.lastRequestAt && limits.minIntervalMs > 0) {
      const wait = limits.minIntervalMs - (Date.now() - state.lastRequestAt);
      if (wait > 0) await sleep(wait);
    }
    state.lastRequestAt = Date.now();
    state.requests += 1;
    if (typeof fetchImpl !== 'function') {
      return { ok: false, reason: 'fetch_unavailable', detail: 'fetch_unavailable' };
    }
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(limits.timeoutMs),
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: accept,
          'Accept-Encoding': 'identity',
        },
      });
      return { ok: true, res };
    } catch (err) {
      return { ok: false, ...classifyError(err, limits.timeoutMs) };
    }
  }

  async function fetchRobots(rule) {
    const host = rule.host;
    if (state.robotsCache.has(host)) return state.robotsCache.get(host);
    const check = validateRobotsUrl(rule.robotsUrl, rules);
    let result;
    if (!check.ok) {
      result = { status: 'invalid', allowedAll: false, robots: { groups: [] }, reason: check.reason };
    } else if (state.requests + 1 > limits.maxRequests) {
      result = { status: 'budget_exhausted', allowedAll: false, robots: { groups: [] }, reason: 'request_budget_exhausted' };
    } else {
      const fetched = await throttledFetch(check.url, 'text/plain;q=0.9,*/*;q=0.1');
      if (!fetched.ok) {
        result = { status: 'error', allowedAll: false, robots: { groups: [] }, reason: fetched.reason };
      } else {
        const res = fetched.res;
        if (res.status >= 300 && res.status < 400) {
          result = { status: 'redirect_rejected', allowedAll: false, robots: { groups: [] }, reason: `robots_redirect_${res.status}` };
        } else if (res.status === 404 || res.status === 410) {
          result = { status: 'not_found_allow_all', allowedAll: true, robots: { groups: [] }, reason: null };
        } else if (res.status !== 200) {
          result = { status: 'http_error', allowedAll: false, robots: { groups: [] }, reason: `robots_http_${res.status}` };
        } else {
          try {
            const body = await readLimited(res, limits.maxBytes);
            result = { status: 'ok', allowedAll: false, robots: parseRobotsTxt(body.toString('utf8')), reason: null };
          } catch (err) {
            result = { status: 'error', allowedAll: false, robots: { groups: [] }, reason: classifyError(err, limits.timeoutMs).reason };
          }
        }
      }
    }
    state.robotsCache.set(host, result);
    return result;
  }

  /**
   * 抓取白名单官方文本页面。
   * 返回：
   *   成功：{ ok:true, status:'ok', url, final_url, http_status:200, hash, body, content_type, robots, redirects:[] }
   *   失败/待查：{ ok:false, status:'pending', url, reason, robots, redirects:[] }（reason 为安全代码）
   */
  async function fetchPage(rawUrl) {
    const first = validateAllowlistedUrl(rawUrl, rules);
    if (!first.ok) {
      return {
        ok: false,
        status: 'pending',
        url: null,
        final_url: null,
        reason: first.reason,
        robots: null,
        redirects: [],
      };
    }
    const rule = first.rule;
    const robots = await fetchRobots(rule);
    const redirects = [];
    if (robots.allowedAll !== true) {
      if (robots.status !== 'ok') {
        // 保守处理：robots 不可用/受限/异常时一律不抓取，标记待查（绝不绕过）。
        return {
          ok: false,
          status: 'pending',
          url: first.url,
          final_url: null,
          reason: 'robots_unavailable',
          robots: { status: robots.status, reason: robots.reason || null },
          redirects,
        };
      }
      const policy = isPathAllowedByRobots(robots.robots, ROBOTS_USER_AGENT, first.path);
      if (!policy.allowed) {
        return {
          ok: false,
          status: 'pending',
          url: first.url,
          final_url: null,
          reason: 'robots_disallowed',
          robots: { status: robots.status, matched: policy.matched ? { type: policy.matched.type, path: policy.matched.path } : null, group: policy.group },
          redirects,
        };
      }
    }
    let current = first;
    for (let hop = 0; hop <= limits.maxRedirects; hop++) {
      if (state.requests + 1 > limits.maxRequests) {
        state.blockedByBudget += 1;
        return {
          ok: false,
          status: 'pending',
          url: current.url,
          final_url: null,
          reason: 'request_budget_exhausted',
          robots: null,
          redirects,
        };
      }
      const fetched = await throttledFetch(current.url, 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5');
      if (!fetched.ok) {
        return {
          ok: false,
          status: 'pending',
          url: current.url,
          final_url: null,
          reason: fetched.reason,
          robots: null,
          redirects,
        };
      }
      const res = fetched.res;
      if (res.status >= 300 && res.status < 400) {
        if (hop >= limits.maxRedirects) {
          return { ok: false, status: 'pending', url: current.url, final_url: null, reason: 'redirect_limit_exceeded', robots: null, redirects };
        }
        const location = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : null;
        if (!location) {
          return { ok: false, status: 'pending', url: current.url, final_url: null, reason: 'redirect_without_location', robots: null, redirects };
        }
        let nextRaw;
        try {
          nextRaw = new URL(location, current.url).toString();
        } catch {
          return { ok: false, status: 'pending', url: current.url, final_url: null, reason: 'redirect_invalid_target', robots: null, redirects };
        }
        const next = validateAllowlistedUrl(nextRaw, rules);
        if (next.ok && next.rule !== rule) {
          next.ok = false;
          next.reason = 'host_not_allowlisted';
          next.url = null;
          next.rule = null;
          next.path = null;
        }
        if (!next.ok) {
          return {
            ok: false,
            status: 'pending',
            url: current.url,
            final_url: null,
            reason: `redirect_out_of_scope:${next.reason}`,
            robots: null,
            redirects: [...redirects, current.path],
          };
        }
        const nextPolicy = robots.allowedAll === true
          ? { allowed: true, matched: null, group: 'none' }
          : isPathAllowedByRobots(robots.robots, ROBOTS_USER_AGENT, next.path);
        if (!nextPolicy.allowed) {
          return {
            ok: false,
            status: 'pending',
            url: current.url,
            final_url: null,
            reason: 'redirect_robots_disallowed',
            robots: null,
            redirects: [...redirects, next.path],
          };
        }
        redirects.push(next.path);
        current = next;
        continue;
      }
      if (res.status !== 200) {
        return {
          ok: false,
          status: 'pending',
          url: current.url,
          final_url: null,
          reason: /^HTTP 403$/.test(`HTTP ${res.status}`) ? 'http_403_restricted' : `http_${res.status}`,
          robots: null,
          redirects,
        };
      }
      const contentType = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') || '' : '';
      if (isBinaryContentType(contentType)) {
        return { ok: false, status: 'pending', url: current.url, final_url: null, reason: 'binary_content_rejected', robots: null, redirects };
      }
      if (!isTextContentType(contentType)) {
        return { ok: false, status: 'pending', url: current.url, final_url: null, reason: 'content_type_rejected', robots: null, redirects };
      }
      const effectiveMaxBytes = Math.min(limits.maxBytes, rule.maxBytes || limits.maxBytes);
      try {
        const body = await readLimited(res, effectiveMaxBytes);
        if (state.log.length < 200) state.log.push({ url: current.url, status: 200 });
        return {
          ok: true,
          status: 'ok',
          url: first.url,
          final_url: current.url,
          http_status: 200,
          hash: hashBody(body),
          body,
          content_type: contentType || 'unknown',
          robots: { status: robots.status },
          redirects,
        };
      } catch (err) {
        const info = classifyError(err, limits.timeoutMs);
        return { ok: false, status: 'pending', url: current.url, final_url: null, reason: info.reason, robots: null, redirects };
      }
    }
    return { ok: false, status: 'pending', url: current.url, final_url: null, reason: 'redirect_limit_exceeded', robots: null, redirects };
  }

  return {
    fetchPage,
    fetchRobots,
    state,
    limits,
    getStats() {
      return {
        requests: state.requests,
        blocked_by_budget: state.blockedByBudget,
        robots_cache_hosts: [...state.robotsCache.keys()].sort(),
      };
    },
  };
}
