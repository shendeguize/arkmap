#!/usr/bin/env node
/**
 * 公开来源增量跟进：本地可运行的候选导入与去重（默认 dry-run，不联网）。
 *
 * 目标：
 * - 从本地 JSON 候选批次读取公开来源线索；
 * - 只接受受信公开来源白名单中的 https 链接，拒绝隐私内容与非法字段；
 * - 与现有 data/ 及批内候选按规范化 URL、门店/日期/商品组合去重；
 * - 仅在显式 --apply 时追加 community-reported 目击记录（不修改门店/盒号，
 *   不提升核验等级，不提交、不推送、不自动发布）。
 *
 * 运行：
 *   node scripts/research/source-follow.mjs --input scripts/research/follow-inbox --dry-run
 *   node scripts/research/source-follow.mjs --input batch.json --apply
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { CITY_PREFIX } from '../lib/constants.mjs';
import {
  loadData,
  writeJson,
  scanObjectForPrivacy,
  parseDateOnly,
  daysBetween,
} from '../lib/io.mjs';
import { exactNameKey } from '../lib/validate.mjs';

const require = createRequire(import.meta.url);
// 复用云函数既有的上海自然日 todayString，保持日期口径一致。
const { todayString } = require('../../cloudfunctions/submitStoreIssue/lib.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');
const DEFAULT_INPUT = path.join(HERE, 'follow-inbox');

// 只允许已收录数据中出现过的公开平台/媒体域名，新增来源需经代码审查。
const TRUSTED_HOSTS = new Set([
  'www.jiemian.com',
  'www.thepaper.cn',
  'mbd.baidu.com',
  'baijiahao.baidu.com',
  'baike.baidu.com',
  'post.smzdm.com',
  'yrd.huanqiu.com',
  'sghexport.shobserver.com',
  'www.jingan.gov.cn',
  'www.sina.cn',
  'weibo.com',
  'www.bilibili.com',
  'mall.bilibili.com',
  'detail.youzan.com',
  'ak.hypergryph.com',
  // 仅支持人工核验后离线导入，禁止自动抓取（follow.mjs 显式排除）。
  'www.xiaohongshu.com',
  'mp.weixin.qq.com',
]);
const TRUSTED_HOST_SUFFIXES = ['bilibili.com', 'weibo.com'];

// 人工核验平台：任何子域/短链（含 xhslink.com）均不得自动抓取，也不得作为自动来源导入。
const MANUAL_ONLY_HOSTS = new Set(['www.xiaohongshu.com', 'mp.weixin.qq.com']);
const MANUAL_ONLY_HOST_SUFFIXES = ['xiaohongshu.com', 'xhslink.com', 'weixin.qq.com'];

const XHS_NOTE_ID = /^[0-9a-fA-F]{24}$/;
const WECHAT_ARTICLE_ID = /^[A-Za-z0-9_-]{8,128}$/;

// 拒绝原文/图片/私人身份/凭据类字段，防止落库。
const FORBIDDEN_FIELDS = new Set([
  'content',
  'full_text',
  'fulltext',
  'raw',
  'raw_text',
  'body',
  'html',
  'text',
  'article',
  'markdown',
  'original',
  'original_text',
  'images',
  'image_urls',
  'media',
  'attachments',
  'author_id',
  'user_id',
  'uid',
  'account_id',
  'openid',
  'unionid',
  'wxid',
  'red_id',
  'xhs_id',
  'phone',
  'mobile',
  'email',
  'wechat',
  'wechat_id',
  'contact',
  'real_name',
  'id_card',
  'id_number',
  'token',
  'share_token',
  'cookie',
  'cookies',
  'credentials',
  'password',
  'secret',
  'auth',
  'headers',
  'session',
]);
const CANDIDATE_KEYS = new Set([
  'store_id',
  'store_name',
  'city',
  'box_ids',
  'box_nos',
  'product_types',
  'observed_at',
  'source',
  'notes',
]);
const SOURCE_KEYS = new Set(['type', 'title', 'url', 'author', 'published_at', 'note']);

const SOURCE_TYPES = new Set([
  'news_article',
  'web_note',
  'official_account',
  'official_site',
  'map',
  'player_report',
  'maintainer',
  'other',
]);
const PRODUCT_TYPES = new Set([
  'pass',
  'official_goods',
  'blind_box',
  'second_hand',
  'other',
]);
const TRACKING_PARAMS = new Set([
  'spm',
  'wfr',
  'vd_source',
  'share_token',
  'share_source',
  'share_medium',
  'share_plat',
  'share_session_id',
  'share_tag',
  'unique_k',
]);

export function isManualOnlyHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (MANUAL_ONLY_HOSTS.has(host)) return true;
  return MANUAL_ONLY_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix));
}

export function isTrustedHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (TRUSTED_HOSTS.has(host)) return true;
  return TRUSTED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix));
}

function validateManualOnlyUrl(url, raw) {
  if (url.username || url.password) return { ok: false, reason: '来源链接不得包含凭据' };
  if (/[?#]/.test(raw) || url.search || url.hash) {
    return { ok: false, reason: '该平台来源链接不得包含参数、片段或跳转' };
  }
  if (url.hostname.toLowerCase() === 'www.xiaohongshu.com') {
    const match = url.pathname.match(/^\/explore\/([0-9a-fA-F]{24})$/);
    if (!match) {
      return { ok: false, reason: '小红书仅允许 https://www.xiaohongshu.com/explore/24位十六进制链接' };
    }
    return {
      ok: true,
      url: `https://www.xiaohongshu.com/explore/${match[1].toLowerCase()}`,
    };
  }
  if (url.hostname.toLowerCase() === 'mp.weixin.qq.com') {
    const match = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{8,128})$/);
    if (!match) {
      return { ok: false, reason: '微信公众号仅允许 https://mp.weixin.qq.com/s/公开文章ID 链接' };
    }
    return { ok: true, url: `https://mp.weixin.qq.com/s/${match[1]}` };
  }
  return { ok: false, reason: '人工核验平台仅允许 www.xiaohongshu.com 与 mp.weixin.qq.com' };
}

export function canonicalizeUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (isManualOnlyHost(url.hostname)) {
    const strict = validateManualOnlyUrl(url, String(raw).trim());
    return strict.ok ? strict.url : null;
  }
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_PARAMS.has(lower) || lower.startsWith('utm_') || lower.startsWith('spm')) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
  return url.href;
}

export function validatePublicSourceUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, reason: '来源链接为空' };
  }
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: '来源链接不是合法 URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: '来源链接必须使用 https' };
  if (url.username || url.password) return { ok: false, reason: '来源链接不得包含凭据' };
  if (url.port && url.port !== '443') return { ok: false, reason: '来源链接不得使用非标准端口' };
  const host = url.hostname.toLowerCase();
  if (isManualOnlyHost(host)) {
    if (host !== 'www.xiaohongshu.com' && host !== 'mp.weixin.qq.com') {
      return { ok: false, reason: `来源域名不在受信公开来源白名单: ${host}` };
    }
    if (raw.trim().length > 500) return { ok: false, reason: '来源链接超过 500 字符' };
    return validateManualOnlyUrl(url, raw.trim());
  }
  if (!isTrustedHost(host)) {
    return { ok: false, reason: `来源域名不在受信公开来源白名单: ${host}` };
  }
  if (raw.trim().length > 500) return { ok: false, reason: '来源链接超过 500 字符' };
  if (host === 'ak.hypergryph.com' && !/^\/news(?:\/\d+)?\/?$/.test(url.pathname)) {
    return { ok: false, reason: '官方情报中心仅允许 /news 公开链接' };
  }
  const canonical = canonicalizeUrl(url.href);
  if (!canonical || canonical.length > 500) {
    return { ok: false, reason: '来源链接规范化后非法或超过 500 字符' };
  }
  return { ok: true, url: canonical };
}

function isValidDate(value) {
  const date = parseDateOnly(value);
  if (!date) return false;
  return date.toISOString().slice(0, 10) === value;
}

function freshnessFor(observedAt, today) {
  const days = daysBetween(observedAt, today);
  if (days === null || days < 0) return null;
  if (days <= 1) return 'recent';
  if (days <= 7) return 'recent-intel';
  if (days <= 30) return 'confirm-before-visit';
  return 'historical';
}

function collectExistingUrls(data) {
  const urls = new Set();
  const add = (raw) => {
    if (!raw) return;
    const canonical = canonicalizeUrl(raw);
    if (canonical) urls.add(canonical);
  };
  for (const store of data.stores) for (const s of store.sources || []) add(s.url);
  for (const box of data.boxes) for (const s of box.sources || []) add(s.url);
  for (const obs of data.observations) add(obs.source_url);
  return urls;
}

function nextObservationId(prefix, ids) {
  let max = 0;
  const re = new RegExp('^obs-' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-(\\d+)$');
  for (const id of ids) {
    const m = String(id).match(re);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `obs-${prefix}-${String(max + 1).padStart(3, '0')}`;
}

function resolveStore(candidate, data) {
  if (candidate.store_id) {
    const store = data.stores.find((s) => s.id === candidate.store_id);
    return store ? { store } : { reason: `门店不存在: ${candidate.store_id}` };
  }
  if (typeof candidate.store_name !== 'string' || !candidate.store_name.trim()) {
    return { reason: '缺少 store_id 或 store_name' };
  }
  // 复用精确唯一规则：仅格式差异（空白、全半角、大小写）允许绑定，不做模糊/包含匹配。
  const key = exactNameKey(candidate.store_name);
  if (!key) return { reason: '缺少 store_id 或 store_name' };
  const matches = data.stores.filter((s) => {
    if (candidate.city && s.city !== candidate.city) return false;
    return exactNameKey(s.name) === key;
  });
  if (matches.length === 1) return { store: matches[0] };
  if (matches.length === 0) return { reason: `找不到匹配门店: ${candidate.store_name}` };
  return { reason: `门店名称匹配到多家，请填写 store_id: ${candidate.store_name}` };
}

function resolveBoxes(candidate, data) {
  const boxIds = new Set();
  for (const id of candidate.box_ids || []) {
    if (typeof id !== 'string' || !data.boxes.some((b) => b.id === id)) {
      return { reason: `未知盒号 ID: ${id}` };
    }
    boxIds.add(id);
  }
  for (const no of candidate.box_nos || []) {
    const value = String(no);
    const box = data.boxes.find((b) => b.box_no === value || b.box_no === `${value}.0`);
    if (!box) return { reason: `未知盒号: ${value}` };
    boxIds.add(box.id);
  }
  return { boxIds: [...boxIds].sort() };
}

function tupleKey(storeId, observedAt, boxIds, productTypes) {
  return [
    storeId,
    observedAt,
    [...boxIds].sort().join(','),
    [...productTypes].sort().join(','),
  ].join('|');
}

// 拒绝候选/来源中的原文、私人身份、凭据类字段（含未知字段与嵌套结构）。
function findForbiddenField(obj, prefix) {
  if (!obj || typeof obj !== 'object') return null;
  for (const [key, value] of Object.entries(obj)) {
    const lower = key.toLowerCase();
    const full = prefix ? `${prefix}.${key}` : key;
    if (FORBIDDEN_FIELDS.has(lower)) return full;
    if (prefix === '' && !CANDIDATE_KEYS.has(key)) return full;
    if (prefix === 'source' && !SOURCE_KEYS.has(key)) return full;
    if (value && typeof value === 'object') {
      const nested = findForbiddenField(value, full);
      if (nested) return nested;
    }
  }
  return null;
}

// 隐私收件箱文件：以 .private.json 结尾的候选文件会被忽略，避免把私人内容误导入公开数据。
function isPrivateInboxFile(name) {
  return name.toLowerCase().endsWith('.private.json');
}

function readCandidates(inputPath) {
  const stat = fs.statSync(inputPath);
  const files = [];
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(inputPath).sort()) {
      if (name.endsWith('.json') && !isPrivateInboxFile(name)) files.push(path.join(inputPath, name));
    }
  } else if (!isPrivateInboxFile(path.basename(inputPath))) {
    files.push(inputPath);
  }
  const entries = [];
  for (const file of files) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && Array.isArray(parsed.candidates)
        ? parsed.candidates
        : [parsed];
    for (let i = 0; i < list.length; i++) {
      entries.push({ input: `${path.relative(process.cwd(), file) || file}#${i + 1}`, candidate: list[i] });
    }
  }
  return entries;
}

export function runSourceFollow(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const inputPath = path.resolve(options.input || path.join(root, 'scripts/research/follow-inbox'));
  const apply = Boolean(options.apply);
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const today = todayString(now);
  const data = loadData(root);
  const entries = readCandidates(inputPath);
  const existingUrls = collectExistingUrls(data);
  const existingTuples = new Set(
    data.observations.map((o) =>
      tupleKey(o.store_id, o.observed_at, o.box_ids || [], o.product_types || [])
    )
  );
  const batchUrls = new Map();
  const batchTuples = new Map();
  const ids = data.observations.map((o) => o.id);
  const report = {
    generated_at: now.toISOString(),
    mode: apply ? 'apply' : 'dry-run',
    input: path.relative(root, inputPath) || inputPath,
    scanned: entries.length,
    accepted: 0,
    applied: 0,
    planned: [],
    duplicates: [],
    rejected: [],
  };
  const pending = [];

  for (const { input, candidate } of entries) {
    const reject = (reason) => report.rejected.push({ input, reason });
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      reject('候选不是 JSON 对象');
      continue;
    }
    const forbidden = findForbiddenField(candidate, '');
    if (forbidden) {
      reject(`候选包含禁止字段（疑似原文/私人身份/凭据）: ${forbidden}`);
      continue;
    }
    const { store, reason: storeReason } = resolveStore(candidate, data);
    if (!store) {
      reject(storeReason);
      continue;
    }
    const { boxIds, reason: boxReason } = resolveBoxes(candidate, data);
    if (!boxIds) {
      reject(boxReason);
      continue;
    }
    if (!Array.isArray(candidate.product_types) || candidate.product_types.length === 0) {
      reject('product_types 必须是非空数组');
      continue;
    }
    const productTypes = [...new Set(candidate.product_types)];
    if (productTypes.some((t) => !PRODUCT_TYPES.has(t))) {
      reject('product_types 含非法类型');
      continue;
    }
    if (!isValidDate(candidate.observed_at)) {
      reject('observed_at 不是合法日期');
      continue;
    }
    if (candidate.observed_at > today) {
      reject('observed_at 不能晚于今天');
      continue;
    }
    const freshness = freshnessFor(candidate.observed_at, today);
    if (!freshness) {
      reject('无法计算时效');
      continue;
    }
    const source = candidate.source;
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      reject('缺少 source 对象');
      continue;
    }
    const forbiddenSource = findForbiddenField(source, 'source');
    if (forbiddenSource) {
      reject(`source 包含禁止字段（疑似原文/私人身份/凭据）: ${forbiddenSource}`);
      continue;
    }
    if (!SOURCE_TYPES.has(source.type)) {
      reject('source.type 非法');
      continue;
    }
    if (typeof source.title !== 'string' || !source.title.trim() || source.title.length > 200) {
      reject('source.title 必须为 1-200 字符');
      continue;
    }
    if (source.author !== undefined && (typeof source.author !== 'string' || source.author.length > 120)) {
      reject('source.author 非法或超过 120 字符');
      continue;
    }
    if (source.published_at !== undefined) {
      if (!isValidDate(source.published_at) || source.published_at > today) {
        reject('source.published_at 不是合法日期或晚于今天');
        continue;
      }
    }
    if (source.note !== undefined && (typeof source.note !== 'string' || source.note.length > 500)) {
      reject('source.note 非法或超过 500 字符');
      continue;
    }
    if (candidate.notes !== undefined && (typeof candidate.notes !== 'string' || candidate.notes.length > 1000)) {
      reject('notes 非法或超过 1000 字符');
      continue;
    }
    const urlCheck = validatePublicSourceUrl(source.url);
    if (!urlCheck.ok) {
      reject(urlCheck.reason);
      continue;
    }
    if (new URL(urlCheck.url).hostname === 'ak.hypergryph.com') {
      if (!source.published_at) {
        reject('官网候选需人工补充 published_at');
        continue;
      }
      const evidence = typeof candidate.notes === 'string' && candidate.notes.trim()
        ? candidate.notes
        : typeof source.note === 'string' && source.note.trim()
          ? source.note
          : '';
      if (!evidence) {
        reject('官网候选需人工补充证据说明（notes 或 source.note）');
        continue;
      }
    }
    const privacy = scanObjectForPrivacy({
      store_name: candidate.store_name,
      notes: candidate.notes,
      url: source.url,
      source: { title: source.title, author: source.author, note: source.note },
    });
    if (privacy.length > 0) {
      reject(`疑似隐私内容（${privacy[0].type}）`);
      continue;
    }
    if (existingUrls.has(urlCheck.url)) {
      report.duplicates.push({ input, reason: '来源链接已存在于现有数据', source_url: urlCheck.url });
      continue;
    }
    if (batchUrls.has(urlCheck.url)) {
      report.duplicates.push({
        input,
        reason: `批内重复来源链接（同 ${batchUrls.get(urlCheck.url)}）`,
        source_url: urlCheck.url,
      });
      continue;
    }
    const key = tupleKey(store.id, candidate.observed_at, boxIds, productTypes);
    if (existingTuples.has(key)) {
      report.duplicates.push({
        input,
        reason: '同门店/日期/商品组合已存在目击记录',
        store_id: store.id,
      });
      continue;
    }
    if (batchTuples.has(key)) {
      report.duplicates.push({
        input,
        reason: `批内重复目击组合（同 ${batchTuples.get(key)}）`,
        store_id: store.id,
      });
      continue;
    }
    const prefix = CITY_PREFIX[store.city] || store.city.replace(/[^a-z]/g, '').slice(0, 2) || 'xx';
    const id = nextObservationId(prefix, ids);
    ids.push(id);
    batchUrls.set(urlCheck.url, input);
    batchTuples.set(key, input);
    const notes = candidate.notes || source.note;
    const observation = {
      id,
      store_id: store.id,
      box_ids: boxIds,
      product_types: productTypes,
      observed_at: candidate.observed_at,
      source_type: source.type,
      source_title: source.title.trim(),
      source_url: urlCheck.url,
      ...(source.author ? { source_author: source.author } : {}),
      verification: 'community-reported',
      freshness,
      updated_at: now.toISOString(),
      ...(notes ? { notes } : {}),
    };
    report.accepted += 1;
    report.planned.push({
      input,
      id,
      store_id: store.id,
      observed_at: observation.observed_at,
      source_url: observation.source_url,
    });
    pending.push({ input, observation });
  }

  if (apply) {
    for (const { observation } of pending) {
      writeJson(path.join(root, 'data/observations', `${observation.id}.json`), observation);
      report.applied += 1;
    }
  }

  return report;
}

function parseArgs(argv) {
  const args = { input: null, root: DEFAULT_ROOT, apply: false, report: null, now: null };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input') args.input = argv[++i];
    else if (arg === '--root') args.root = argv[++i];
    else if (arg === '--apply') args.apply = true;
    else if (arg === '--dry-run') args.apply = false;
    else if (arg === '--report') args.report = argv[++i];
    else if (arg === '--now') args.now = argv[++i];
    else throw new Error(`未知参数: ${arg}`);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv);
  const root = path.resolve(args.root);
  const input = args.input ? path.resolve(args.input) : path.join(root, 'scripts/research/follow-inbox');
  const report = runSourceFollow({
    root,
    input,
    apply: args.apply,
    now: args.now ? new Date(args.now) : new Date(),
  });
  if (args.report) {
    writeJson(path.resolve(args.report), report);
  }
  console.log(JSON.stringify(report, null, 2));
  console.error(
    `source-follow ${report.mode}: scanned=${report.scanned} accepted=${report.accepted} applied=${report.applied} duplicates=${report.duplicates.length} rejected=${report.rejected.length}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(String(err && err.message ? err.message : err));
    process.exit(1);
  }
}
