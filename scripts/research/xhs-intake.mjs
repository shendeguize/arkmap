/**
 * 人工取证输入校验、URL 净化、转载去重指纹、来源权威分类与候选新词提取。
 *
 * - 不联网、不抓取、不写文件；
 * - 小红书/微博/公众号等平台只接受人工整理的公开链接，仅做 URL 净化与规范化；
 * - 输出只含规范化 source_key（小红书为 xhs:<24位>, 公众号为 wechat:<ID>, 其他为 url:<hash>）
 *   与内容指纹，不回显完整 URL、查询参数或用户标识。
 */
import crypto from 'node:crypto';

const XHS_NOTE_PATH = /^\/explore\/([0-9a-fA-F]{24})$/;
const WECHAT_PATH = /^\/s\/([A-Za-z0-9_-]{8,128})$/;
const TRACKING_PARAM = /(?:^|[\s?&#])(?:xsec_token|xsec_source|share_id|share_from_user_hidden|share_from_user|share_source|appuid|apptime|author_share|xhsshare|utm_[a-z]+|spm|wfr|vd_source|share_token|share_medium|share_plat|share_session_id|share_tag|unique_k)=/i;
const TRACKING_KEYS = new Set(['xsec_token', 'xsec_source', 'share_id', 'share_from_user_hidden', 'share_from_user', 'share_source', 'appuid', 'apptime', 'author_share', 'xhsshare', 'spm', 'wfr', 'vd_source', 'share_token', 'share_medium', 'share_plat', 'share_session_id', 'share_tag', 'unique_k']);

// 允许人工核验的公开平台（仅URL净化；不抓取）。其他域名需为 https 且无凭据/参数。
const MANUAL_PLATFORM_SUFFIXES = ['xiaohongshu.com', 'weibo.com', 'mp.weixin.qq.com', 'weixin.qq.com'];
const SHORT_LINK_HOSTS = ['xhslink.com', 't.cn', 'url.cn', 'bit.ly', 'dwz.cn'];

const FORBIDDEN_MANUAL_FIELDS = new Set([
  'content', 'full_text', 'fulltext', 'raw', 'raw_text', 'body', 'html', 'article', 'markdown',
  'original', 'original_text', 'images', 'image_urls', 'media', 'attachments',
  'author_id', 'user_id', 'uid', 'account_id', 'openid', 'unionid', 'wxid', 'red_id', 'xhs_id',
  'phone', 'mobile', 'email', 'wechat', 'wechat_id', 'contact', 'real_name', 'id_card', 'id_number',
  'token', 'share_token', 'cookie', 'cookies', 'credentials', 'password', 'secret', 'auth', 'headers', 'session',
]);
const MANUAL_KEYS = new Set([
  'manual', 'manual_entry', 'kind', 'id', 'city', 'store_id', 'store_name', 'store_evidence',
  'source_url', 'note_url', 'url', 'observed_at', 'source_key', 'source_channel', 'source_authority',
  'text', 'notes', 'box_nos', 'box_ids', 'product_types', 'synthetic', 'source_author', 'evidence_id',
]);
const EVIDENCE_KEYS = new Set(['store_id', 'store_name', 'mall', 'branch', 'city', 'address', 'note']);

export function containsTrackingParams(raw) {
  return TRACKING_PARAM.test(String(raw || ''));
}

// URL 净化：返回 { ok, source_key, canonical_available }；不保存/不回显原始 URL。
// - 小红书：仅 https://www.xiaohongshu.com/explore/<24hex>，无参数/片段/凭据；
// - 公众号：仅 https://mp.weixin.qq.com/s/<公开文章ID>，无参数/片段/凭据；
// - 微博：仅 HTTPS weibo.com 公开链接，去除 utm/share 等追踪参数并排序其余参数；
// - 其他：仅 https 且无凭据/非标准端口；短链/带追踪参数拒绝。
export function sanitizeSourceUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, reason: 'missing_source_url' };
  let u;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: 'invalid_source_url' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'non_https_source_url' };
  if (u.username || u.password) return { ok: false, reason: 'credentials_in_url' };
  if (u.port && u.port !== '443') return { ok: false, reason: 'non_standard_port' };
  const host = u.hostname.toLowerCase();
  if (SHORT_LINK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    return { ok: false, reason: 'short_link_not_accepted' };
  }
  const weiboManual = host === 'weibo.com' || host.endsWith('.weibo.com');
  if (!weiboManual && containsTrackingParams(text) && /[?&]/.test(text)) {
    return { ok: false, reason: 'tracking_params_not_accepted' };
  }
  if (host === 'www.xiaohongshu.com') {
    if (u.search || u.hash || text.includes('?') || text.includes('#')) return { ok: false, reason: 'params_or_hash_not_accepted' };
    const m = u.pathname.match(XHS_NOTE_PATH);
    if (!m) return { ok: false, reason: 'xhs_path_not_accepted' };
    return { ok: true, source_key: `xhs:${m[1].toLowerCase()}`, host };
  }
  if (host === 'mp.weixin.qq.com') {
    if (u.search || u.hash || text.includes('?') || text.includes('#')) return { ok: false, reason: 'params_or_hash_not_accepted' };
    const m = u.pathname.match(WECHAT_PATH);
    if (!m) return { ok: false, reason: 'wechat_path_not_accepted' };
    return { ok: true, source_key: `wechat:${m[1]}`, host };
  }
  const manualPlatform = MANUAL_PLATFORM_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  if (host.endsWith('xiaohongshu.com') || host.endsWith('weixin.qq.com')) {
    return { ok: false, reason: 'platform_host_not_accepted' };
  }
  // 微博等人工核验平台：去除追踪参数并排序其余公开参数；其他来源带追踪参数拒绝。
  if (!manualPlatform && containsTrackingParams(text)) return { ok: false, reason: 'tracking_params_not_accepted' };
  for (const key of [...u.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (TRACKING_KEYS.has(lower) || lower.startsWith('utm_') || lower.startsWith('spm')) u.searchParams.delete(key);
  }
  u.searchParams.sort();
  u.hash = '';
  const cleaned = u.href;
  const hash = crypto.createHash('sha256').update(cleaned).digest('hex').slice(0, 16);
  return { ok: true, source_key: `url:${hash}`, host, manual_platform: manualPlatform };
}

export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

// 人工录入字段校验：source URL、日期、同分店证据（store_evidence）。
// 仅在显式 manual/manual_entry、或携带 source_url/note_url/url、或存在 store_evidence 时启用，
// 保持旧调用（仅 text/kind/observed_at/source_key）完全兼容。
export function validateManualLead(lead, options = {}) {
  const reasons = [];
  const hasUrl = Boolean(lead?.source_url || lead?.url);
  const isManual = Boolean(lead?.manual || lead?.manual_entry || hasUrl || lead?.store_evidence);
  if (!isManual) return { manual: false, reasons, source_key: null, evidence: null, urlRisk: null };
  if (!lead || typeof lead !== 'object' || Array.isArray(lead)) {
    return { manual: true, reasons: ['manual_lead_not_object'], source_key: null, evidence: null, urlRisk: null };
  }
  for (const key of Object.keys(lead)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_MANUAL_FIELDS.has(lower)) reasons.push('manual_forbidden_field');
    else if (!MANUAL_KEYS.has(key)) reasons.push('manual_unknown_field');
  }
  let sourceKey = null;
  const rawUrl = lead.source_url || lead.url || lead.note_url || null;
  if (!rawUrl) {
    reasons.push('manual_missing_source_url');
  } else {
    const url = sanitizeSourceUrl(rawUrl);
    if (!url.ok) reasons.push(`manual_${url.reason}`);
    else sourceKey = url.source_key;
  }
  const date = lead.observed_at;
  if (date === undefined || date === null || date === '') {
    reasons.push('manual_missing_observed_at');
  } else if (!isValidIsoDate(date)) {
    reasons.push('manual_invalid_observed_at');
  } else if (options.today && date > options.today) {
    reasons.push('future_observed_at');
  }
  let evidence = null;
  if (lead.store_evidence !== undefined) {
    const ev = lead.store_evidence;
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
      reasons.push('store_evidence_invalid');
    } else {
      const bad = Object.keys(ev).filter((k) => !EVIDENCE_KEYS.has(k));
      if (bad.length > 0) reasons.push('store_evidence_unknown_field');
      else {
        evidence = {};
        for (const k of EVIDENCE_KEYS) {
          if (ev[k] === undefined || ev[k] === null) continue;
          if (typeof ev[k] !== 'string' || !ev[k].trim() || ev[k].length > 200) {
            reasons.push('store_evidence_invalid');
            break;
          }
          evidence[k] = ev[k].trim();
        }
        if (evidence && !evidence.store_id && !evidence.store_name) reasons.push('store_evidence_missing_store');
      }
    }
  }
  return {
    manual: true,
    reasons: [...new Set(reasons)],
    source_key: sourceKey,
    evidence,
    urlRisk: rawUrl && containsTrackingParams(rawUrl) ? 'tracking_params_not_accepted' : null,
  };
}

// 内容指纹：用于识别跨 URL 的重复转载；不输出正文。
export function contentFingerprint(text) {
  const normalized = String(text || '')
    .replace(/https?:\/\/[^\s<>"'）)】]+/gi, ' ')
    .replace(/@[A-Za-z0-9_一-鿿-]{2,}/g, ' ')
    .replace(/[#＃]/g, '')
    .replace(/[\s，。；;！!？?、,.：:（）()【】\[\]「」『』《》<>~～\-—_/\\|"'“”‘’]/g, '')
    .toLowerCase();
  if (!normalized) return null;
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

const REPOST_WORDING = /转载|转发|搬运|转自|侵删|搬运自|cr[:：]|credit[:：]|素材来源|原帖来自/i;
const COPIED_OFFICIAL = /(?:转载|转发|搬运|转自|cr[:：]|原帖来自)[^。；;\n]{0,20}(?:官方|公告|店方)/i;

export function analyzeRepostWording(text) {
  const copy = COPIED_OFFICIAL.test(text);
  const repost = REPOST_WORDING.test(text);
  return { repost, copied_official: copy };
}

export function classifySourceAuthority(lead, meta = {}) {
  // 明示“转载/转发官方/店方”的内容不算独立官方来源，优先降为社区来源。
  if (meta.repostWording?.copied_official) return 'community';
  const explicit = lead?.source_authority || lead?.source?.authority;
  if (explicit === 'official' || explicit === 'community') return explicit;
  if (lead?.source_channel === 'official') return 'official';
  if (lead?.source_channel === 'community') return 'community';
  if (lead?.kind === 'announcement') return 'official';
  if (lead?.kind === 'player' || lead?.kind === 'community') return 'community';
  return 'community';
}

// 候选新词提取（仅供人工复核，不自动写入词库）：
// - 目录外盒号/届次：如 61.0 / 61期 / 61盒；
// - 未知门店/品牌形态：如「XX谷」「XX模玩」「XX潮玩」；
// - 未知商场/地点形态：如「XX广场」「XX购物中心」；
// - #话题# 词。
export function extractCandidateTerms(leads, known = {}) {
  const knownTerms = new Set((known.terms || []).map((t) => String(t).toLowerCase()));
  const knownBoxes = new Set(known.boxes || []);
  const knownPlaces = new Set((known.places || []).map((p) => String(p).toLowerCase()));
  const knownStores = (known.stores || []).map((s) => String(s).toLowerCase());
  const stopStore = new Set(['谷店', '谷子店', '谷子', '吃谷', '谷圈', '通行证', '通行认证', '明日方舟', '方舟', '亚克力', '盲盒', '官方周边', '周边', '手办', '潮玩', '模玩', '线下', '线上', '上海', '北京', '深圳']);
  const map = new Map();
  const add = (term, type, index) => {
    const key = `${type}:${term}`;
    if (!map.has(key)) map.set(key, { term, type, count: 0, lead_indexes: [], needs_human_review: true });
    const item = map.get(key);
    item.count += 1;
    if (!item.lead_indexes.includes(index)) item.lead_indexes.push(index);
  };
  (leads || []).forEach((lead, index) => {
    const text = String(lead?.text || '');
    if (!text) return;
    // 目录外盒号/届次
    for (const m of text.matchAll(/(?:^|[^\d.])(\d{1,3})(?:\.0|(?=\s*(?:期|弹|盒)))/g)) {
      const no = `${m[1]}.0`;
      if (!knownBoxes.has(no) && !knownBoxes.has(String(m[0]).trim())) {
        const raw = String(m[0]).trim();
        add(raw.includes('.') ? raw : no, 'uncataloged_box', index);
      }
    }
    for (const m of text.matchAll(/(?:^|[^\d.])(\d{1,3})\s*(?:期|弹|盒)/g)) {
      const no = `${m[1]}.0`;
      if (!knownBoxes.has(no)) add(`${m[1]}期`, 'uncataloged_box', index);
    }
    // 话题词
    for (const m of text.matchAll(/#([一-龥A-Za-z0-9]{2,16})#/g)) {
      const term = m[1];
      if (!knownTerms.has(term.toLowerCase())) add(term, 'hashtag', index);
    }
    // 门店/品牌形态
    for (const m of text.matchAll(/([一-龥A-Za-z][一-龥A-Za-z0-9]{1,10}(?:谷|模玩|潮玩|手办|书屋|书店|谷子店|谷屋|事务所|旗舰店|周边店))/g)) {
      const term = m[1];
      if (stopStore.has(term) || knownTerms.has(term.toLowerCase())) continue;
      if (knownStores.some((name) => name.includes(term.toLowerCase()))) continue;
      add(term, 'store_or_brand_like', index);
    }
    // 商场/地点形态
    for (const m of text.matchAll(/([一-龥A-Za-z][一-龥A-Za-z0-9]{1,9}(?:广场|购物中心|商业街|大厦|创意园|天地))/g)) {
      const term = m[1];
      if (knownPlaces.has(term.toLowerCase()) || knownTerms.has(term.toLowerCase())) continue;
      if (knownStores.some((name) => name.includes(term.toLowerCase()))) continue;
      add(term, 'place_or_mall_like', index);
    }
  });
  return [...map.values()].sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
}
