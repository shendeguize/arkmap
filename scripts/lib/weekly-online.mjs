/**
 * 每周门店证据复核：在线检查（仅 --online 且 CI/本地显式开启）。
 *
 * - 仅访问固定白名单（Animate 官方门店目录/分店页；翻翻动漫、三丽鸥中国、阅文好物官网固定门店目录页）；不接受任意 URL 输入；
 * - 抓取失败/超时/跳转越界/robots 拒绝/来源消失 一律标记“待查”并只提示人工复核，绝不自动撤店、改数据或发布；
 * - 单个品牌目录页（kind=official_brand_store_catalog）只核对整页标题与关键词，不抓站内其他商品/外链；
 * - 结果仅作为只读报告内容，不写 data/、不自动改审核、不自动上图、不建 Issue。
 */
import {
  ALLOWLIST,
  FETCH_LIMITS,
  createBoundedFetcher,
  validateAllowlistedUrl,
} from './weekly-fetch.mjs';
import {
  CLOSURE_KEYWORDS,
  escapeMarkdownCell,
  extractBranchLinks,
  extractPageTitle,
  findClosureKeywords,
  sanitizeInline,
} from './weekly-html.mjs';

export const ONLINE_DEFAULTS = Object.freeze({
  maxBranchPages: FETCH_LIMITS.maxBranchPages,
  maxRequests: FETCH_LIMITS.maxRequests,
  timeoutMs: FETCH_LIMITS.timeoutMs,
});

function pendingEntry(url, reason, extra = {}) {
  return {
    url,
    page_role: extra.page_role || 'branch',
    check_status: 'pending',
    http_status: null,
    final_url: null,
    title: null,
    closure_keywords: [],
    reason,
    ...extra,
  };
}

/** 按公开来源 URL 精确匹配已收录门店；只接受白名单内 URL，不推断、不捏造关联。 */
function buildStoreUrlIndex(knownStores, rules) {
  const index = new Map();
  for (const store of Array.isArray(knownStores) ? knownStores : []) {
    if (!store || typeof store.id !== 'string') continue;
    const urls = Array.isArray(store.source_urls) ? store.source_urls : [];
    for (const raw of urls) {
      if (typeof raw !== 'string') continue;
      const checked = validateAllowlistedUrl(raw, rules);
      if (!checked.ok) continue;
      if (!index.has(checked.url)) index.set(checked.url, new Set());
      index.get(checked.url).add(store.id);
    }
  }
  return index;
}

/** 关联门店过多时只展示计数与少量示例，避免说明被截断丢掉“不自动认定闭店”提示；完整 ID 列表仍保留在 linked_store_ids。 */
function formatLinkedStoreIds(ids) {
  const list = Array.isArray(ids) ? ids : [];
  const joined = list.join('、');
  if (list.length <= 3 && joined.length <= 40) return joined;
  return `${list.length} 家（${list.slice(0, 2).join('、')} 等）`;
}

/** 区分批量目录与单店分店页，并仅输出真实 URL 匹配到的已收录门店。 */
function attachAssociations(entry, storeUrlIndex) {
  const linked = storeUrlIndex && entry.url ? storeUrlIndex.get(entry.url) : null;
  const linkedStoreIds = linked ? [...linked].sort() : [];
  entry.linked_store_ids = linkedStoreIds;
  if (linkedStoreIds.length > 0) {
    entry.association_note = `单店关联：与已收录门店 ${formatLinkedStoreIds(linkedStoreIds)} 的公开来源 URL 一致，请人工核查该店信息与公告`;
    return;
  }
  if (entry.page_role === 'branch') {
    entry.association_note = '官方分店页：未与已收录门店来源 URL 匹配，不自动关联；请人工核查是否为候选门店';
  }
}

/** 闭店/搬迁关键词命中只提示人工复核说明，不自动判定闭店/搬迁。 */
export function keywordReviewNote(entry) {
  if (!entry || entry.check_status !== 'ok') return null;
  if (!Array.isArray(entry.closure_keywords) || entry.closure_keywords.length === 0) return null;
  const linked = Array.isArray(entry.linked_store_ids) && entry.linked_store_ids.length > 0
    ? `；单店关联：已收录门店 ${formatLinkedStoreIds(entry.linked_store_ids)}，请优先人工核查该店`
    : '';
  return `命中闭店/搬迁关键词：请人工打开官方页面核对公告原文与适用范围${linked}；不自动认定闭店/搬迁、不自动撤店/下架/发布`;
}

/** 无权访问/来源消失只给人工提示，不触发任何自动撤店、下架或发布动作。 */
export function manualHintForRelease(reason) {
  const code = String(reason || '');
  if (code === 'http_401' || code === 'http_403' || code === 'http_404' || code === 'http_410' || code === 'http_403_restricted') {
    return '来源无权访问或页面消失：请人工核对官方渠道，不自动撤店/下架/发布';
  }
  if (code === 'robots_unavailable' || code === 'robots_disallowed' || code.startsWith('redirect_robots')) {
    return 'robots 拒绝或不可用：请人工核对官方页面，不自动撤店/下架/发布';
  }
  return '在线核对未完成：请人工核对，不自动撤店/下架/发布';
}

/**
 * 对白名单规则执行只读检查：先抓目录页，再对目录中白名单内的分店页逐一检查。
 * 返回 { checked, entries, directory, stats }；entries 中每项都带 check_status
 * ('ok' | 'pending')，网络/白名单失败一律 pending（待查）。
 */
export async function runOnlineChecks(options = {}) {
  const rules = Array.isArray(options.rules) && options.rules.length > 0 ? options.rules : ALLOWLIST;
  const limits = {
    timeoutMs: options.timeoutMs === undefined ? ONLINE_DEFAULTS.timeoutMs : Number(options.timeoutMs),
    minIntervalMs: options.minIntervalMs === undefined ? FETCH_LIMITS.minIntervalMs : Number(options.minIntervalMs),
    maxRequests: options.maxRequests === undefined ? ONLINE_DEFAULTS.maxRequests : Number(options.maxRequests),
    maxRedirects: options.maxRedirects === undefined ? FETCH_LIMITS.maxRedirects : Number(options.maxRedirects),
    maxBranchPages: options.maxBranchPages === undefined ? ONLINE_DEFAULTS.maxBranchPages : Number(options.maxBranchPages),
    maxBytes: FETCH_LIMITS.maxBytes,
  };
  // 对输入做防注入校验：只接受数字且必须为有限非负数；上限由代码硬限。
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`invalid_online_limit:${key}`);
  }
  const fetcher = createBoundedFetcher({
    rules,
    fetchImpl: options.fetchImpl,
    timeoutMs: Math.min(limits.timeoutMs, FETCH_LIMITS.timeoutMs * 4),
    maxBytes: limits.maxBytes,
    minIntervalMs: limits.minIntervalMs,
    maxRequests: Math.min(Math.trunc(limits.maxRequests), 64),
    maxRedirects: Math.min(Math.trunc(limits.maxRedirects), 4),
    sleep: options.sleep,
  });

  const entries = [];
  const directories = [];
  const storeUrlIndex = buildStoreUrlIndex(options.knownStores, rules);

  for (const rule of rules) {
    const directoryUrl = rule.directoryUrl;
    const dirResult = await fetcher.fetchPage(directoryUrl);
    let dirEntry;
    if (!dirResult.ok) {
      // 无权访问/来源消失/网络失败：仅标记待查，提示人工核对；不撤店、不发布、不推断闭店。
      dirEntry = pendingEntry(directoryUrl, dirResult.reason, {
        page_role: 'directory',
        kind: rule.kind || 'directory',
        manual_review_hint: manualHintForRelease(dirResult.reason),
      });
    } else {
      const html = dirResult.body.toString('utf8');
      // 品牌目录页为单页固定地址：不提取站内分店链接，避免误抓商品/外链页面。
      const isCatalogPage = rule.kind === 'official_brand_store_catalog';
      // 带有固定分店名单的规则（Animate）只核对已确认的大陆分店 URL，不从目录页动态扩散。
      const fixedBranches = Array.isArray(rule.branchUrls) && rule.branchUrls.length > 0;
      const found = isCatalogPage || fixedBranches ? [] : extractBranchLinks(html, directoryUrl);
      const links = [];
      for (const link of found) {
        const checked = validateAllowlistedUrl(link, rules);
        if (checked.ok && checked.rule && checked.rule.host === rule.host) links.push(checked.url);
      }
      if (fixedBranches) {
        for (const branch of rule.branchUrls) {
          const checked = validateAllowlistedUrl(branch, rules);
          if (checked.ok && checked.rule === rule) links.push(checked.url);
        }
      }
      const title = extractPageTitle(html);
      const closureKeywords = findClosureKeywords(html);
      dirEntry = {
        url: directoryUrl,
        page_role: 'directory',
        check_status: 'ok',
        http_status: 200,
        final_url: dirResult.final_url,
        title,
        closure_keywords: closureKeywords,
        reason: null,
        kind: rule.kind || 'directory',
        redirects: dirResult.redirects,
        content_hash: dirResult.hash.slice(0, 12),
        ...(isCatalogPage ? { catalog_only: true } : { branch_links: links }),
      };
    }
    directories.push(dirEntry);
    entries.push(dirEntry);

    const branchLimit = Math.max(0, Math.min(Math.trunc(limits.maxBranchPages), 50));
    const branches = dirEntry.branch_links || [];
    for (let i = 0; i < branches.length && i < branchLimit; i++) {
      const branchUrl = branches[i];
      const result = await fetcher.fetchPage(branchUrl);
      if (!result.ok) {
        entries.push(pendingEntry(branchUrl, result.reason, {
          page_role: 'branch',
          kind: rule.kind || 'branch',
          manual_review_hint: manualHintForRelease(result.reason),
        }));
        continue;
      }
      const html = result.body.toString('utf8');
      entries.push({
        url: branchUrl,
        page_role: 'branch',
        check_status: 'ok',
        http_status: 200,
        final_url: result.final_url,
        title: extractPageTitle(html),
        closure_keywords: findClosureKeywords(html),
        reason: null,
        kind: rule.kind || 'branch',
        redirects: result.redirects,
        content_hash: result.hash.slice(0, 12),
      });
    }
    if (branches.length > branchLimit) {
      for (let i = branchLimit; i < branches.length; i++) {
        entries.push(pendingEntry(branches[i], 'branch_limit_exceeded', {
          page_role: 'branch',
          kind: rule.kind || 'branch',
          manual_review_hint: '超出单次分店核对上限，请人工核对或下次运行再看',
        }));
      }
    }

    // robots 主机级不可用时不再请求同主机种子页，避免重复失败项。
    if (typeof dirEntry.reason === 'string' && dirEntry.reason.startsWith('robots_')) continue;
    // 固定种子页（如 animate 简体中文北京分店页）同样只读核对，仅允许白名单内同规则页面。
    for (const seed of Array.isArray(rule.seedPages) ? rule.seedPages : []) {
      const checked = validateAllowlistedUrl(seed, rules);
      if (!checked.ok || checked.rule !== rule) continue;
      if (entries.some((e) => e.url === checked.url)) continue;
      const result = await fetcher.fetchPage(checked.url);
      if (!result.ok) {
        entries.push(pendingEntry(checked.url, result.reason, {
          page_role: 'branch',
          kind: rule.kind || 'branch',
          manual_review_hint: manualHintForRelease(result.reason),
        }));
        continue;
      }
      const html = result.body.toString('utf8');
      entries.push({
        url: checked.url,
        page_role: 'branch',
        check_status: 'ok',
        http_status: 200,
        final_url: result.final_url,
        title: extractPageTitle(html),
        closure_keywords: findClosureKeywords(html),
        reason: null,
        kind: rule.kind || 'branch',
        redirects: result.redirects,
        content_hash: result.hash.slice(0, 12),
      });
    }
  }

  for (const entry of entries) {
    attachAssociations(entry, storeUrlIndex);
    const note = keywordReviewNote(entry);
    if (note) entry.review_note = note;
  }

  const checked = entries.filter((e) => e.check_status === 'ok');
  const pending = entries.filter((e) => e.check_status !== 'ok');
  return {
    entries,
    checked_count: checked.length,
    pending_count: pending.length,
    closure_keyword_hits: entries.filter((e) => (e.closure_keywords || []).length > 0).length,
    directory_links: directories.reduce((sum, d) => sum + ((d.branch_links || []).length), 0),
    branch_pages: entries.filter((e) => e.page_role === 'branch').length,
    directory_pages: entries.filter((e) => e.page_role === 'directory').length,
    linked_store_entries: entries.filter((e) => Array.isArray(e.linked_store_ids) && e.linked_store_ids.length > 0).length,
    stats: fetcher.getStats(),
    limits,
    keywords: [...CLOSURE_KEYWORDS],
  };
}

/** 生成在线检查的 Markdown 段（只输出安全字段与关键词计数，不输出页面正文）。 */
export function renderOnlineSection(online) {
  const lines = [];
  lines.push('## 在线核对（仅官方固定白名单：Animate、翻翻动漫三月兽、三丽鸥中国、阅文好物官网分店目录）');
  lines.push('');
  if (!online || typeof online !== 'object') {
    lines.push('- 状态：未执行在线核对（默认离线）。');
    lines.push('');
    return lines;
  }
  const entries = Array.isArray(online.entries) ? online.entries : [];
  lines.push(`- 执行模式：--online（白名单固定 HTTPS host/path；跳转逐跳校验且不得跨规则；禁止查询串/图片/二进制；遵守 robots 与串行限频；失败标为待查）`);
  lines.push(`- 请求数：${Number.isFinite(online.stats && online.stats.requests) ? online.stats.requests : 0} / 预算 ${online.limits ? online.limits.maxRequests : 0}`);
  lines.push(`- 结果：已核对 ${online.checked_count || 0} / 待查 ${online.pending_count || 0} / 闭店或搬迁关键词命中 ${online.closure_keyword_hits || 0}`);
  if (Number.isFinite(online.branch_pages) || Number.isFinite(online.directory_pages)) {
    lines.push(`- 页面区分：目录/批量页 ${Number.isFinite(online.directory_pages) ? online.directory_pages : 0} / 单店分店页 ${Number.isFinite(online.branch_pages) ? online.branch_pages : 0} / 已收录门店 URL 精确关联 ${Number.isFinite(online.linked_store_entries) ? online.linked_store_entries : 0}`);
  }
  lines.push('');
  if (entries.length === 0) {
    lines.push('- 无在线检查条目。');
    lines.push('');
    return lines;
  }
  lines.push('| 页面 | 类型 | 状态 | 标题/简称 | 闭店/搬迁关键词 | 说明 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  const rows = entries.slice(0, 100);
  for (const e of rows) {
    const role = e.page_role === 'directory' ? '目录/批量' : '单店分店';
    const title = e.title ? escapeMarkdownCell(e.title, 60) : '-';
    const kws = (e.closure_keywords || []).length > 0
      ? escapeMarkdownCell((e.closure_keywords || []).join('、'), 80)
      : '-';
    const status = e.check_status === 'ok' ? '已核对' : '待查';
    const detail = e.reason
      ? `${sanitizeInline(String(e.reason), 60)}${e.manual_review_hint ? `；${sanitizeInline(e.manual_review_hint, 80)}` : ''}`
      : [
          e.review_note ? sanitizeInline(e.review_note, 140) : null,
          e.association_note ? sanitizeInline(e.association_note, 140) : null,
          (e.redirects && e.redirects.length) ? `跳转 ${e.redirects.length} 次（仍在白名单内）` : null,
        ].filter(Boolean).join('；') || '-';
    lines.push(`| ${escapeMarkdownCell(e.url, 90)} | ${role} | ${status} | ${title} | ${kws} | ${detail} |`);
  }
  if (entries.length > rows.length) {
    lines.push(`| ... | 其余 ${entries.length - rows.length} 条见 JSON 报告 | - | - | - |`);
  }
  lines.push('');
  lines.push('> 在线结果仅作公开页面提示，不自动认定闭店/搬迁，不自动撤店/下架/发布，不改门店数据、审核状态或上线图片；无权访问或来源消失只提示人工复核。');
  lines.push('');
  return lines;
}
