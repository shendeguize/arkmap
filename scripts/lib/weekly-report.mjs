/**
 * 每周门店证据复核报告：JSON 报告与 Markdown 摘要渲染（只读、安全输出）。
 *
 * 报告只包含结构化计数、门店 ID、安全代码与白名单内 URL；不输出页面正文、
 * 来源原文截图、带参数/敏感参数的链接或任何个人身份信息。
 */
import fs from 'node:fs';
import path from 'node:path';
import { CLOSURE_KEYWORDS } from './weekly-html.mjs';
import { renderOnlineSection } from './weekly-online.mjs';

export const REPORT_VERSION = 1;
const SAFE_CODE_RE = /^[A-Za-z0-9_:.-]{1,80}$/;
const SAFE_KEYWORD_RE = /^[A-Za-z0-9 \u4e00-\u9fff_-]{1,40}$/;

function safeCode(value, fallback = 'OTHER') {
  return typeof value === 'string' && SAFE_CODE_RE.test(value) ? value : fallback;
}

function safeKeyword(value) {
  return typeof value === 'string' && SAFE_KEYWORD_RE.test(value) ? value : 'keyword';
}

function plainCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

function sortedCounts(obj) {
  const out = {};
  for (const key of Object.keys(obj || {}).sort()) out[safeCode(key, 'UNKNOWN')] = plainCount(obj[key]);
  return out;
}

/**
 * 构建最终报告对象（纯数据，不写文件）。
 * baseline 为 collectBaseline 结果，online 为 runOnlineChecks 结果或 null。
 */
export function buildReport(baseline, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const mode = options.online ? 'online' : 'offline';
  const online = options.onlineResult || null;

  const cities = baseline.by_city.map((bucket) => ({
    city_id: safeCode(bucket.city_id, 'unknown'),
    city_name: String(bucket.city_name || ''),
    prefix: safeCode(bucket.prefix, 'xx'),
    target: plainCount(bucket.target),
    bounds: Array.isArray(bucket.bounds) ? bucket.bounds.map((n) => Number(n)) : [],
    total: plainCount(bucket.total),
    visible: plainCount(bucket.visible),
    eligible: plainCount(bucket.eligible),
    pending: plainCount(bucket.pending),
    target_gap: plainCount(bucket.target_gap),
    meets_target: Boolean(bucket.meets_target),
    stale: plainCount(bucket.stale),
    stale_warn: plainCount(bucket.stale_warn),
    evidence_gap: plainCount(bucket.evidence_gap),
    manual_check: plainCount(bucket.manual_check),
    status_counts: sortedCounts(bucket.status_counts),
    verification_counts: sortedCounts(bucket.verification_counts),
    arknights_counts: sortedCounts(bucket.arknights_counts),
    closure_keyword_hits: plainCount(bucket.closure_keyword_hits),
    closure_store_ids: (bucket.closure_store_ids || []).map((id) => String(id)),
    actions_total: plainCount(bucket.actions_total),
    actions: (bucket.actions || []).map((a) => ({
      store_id: String(a.store_id),
      code: safeCode(a.code),
      message: String(a.message || ''),
    })),
  }));

  const totals = {
    stores_total: plainCount(baseline.totals.stores_total),
    stores_in_contract: plainCount(baseline.totals.stores_in_contract),
    unknown_city_stores: plainCount(baseline.totals.unknown_city_stores),
    invalid_files: plainCount(baseline.totals.invalid_files),
    stale_stores: plainCount(baseline.totals.stale_stores),
    stale_warn_stores: plainCount(baseline.totals.stale_warn_stores),
    evidence_gap_stores: plainCount(baseline.totals.evidence_gap_stores),
    manual_check_stores: plainCount(baseline.totals.manual_check_stores),
    closure_keyword_stores: plainCount(baseline.totals.closure_keyword_stores),
    closure_keyword_hits: plainCount(baseline.totals.closure_keyword_hits),
    status_counts: sortedCounts(baseline.totals.status_counts),
    actions_total: plainCount(baseline.totals.actions_total),
    city_target_total: plainCount(baseline.totals.city_target_total),
    coverage_source: baseline.totals.coverage_source === 'store-coverage' ? 'store-coverage' : 'unavailable',
    visible_stores: plainCount(baseline.totals.visible_stores),
    eligible_stores: plainCount(baseline.totals.eligible_stores),
    pending_stores: plainCount(baseline.totals.pending_stores),
    target_gap_total: plainCount(baseline.totals.target_gap_total),
  };

  const storeRows = baseline.stores.map((s) => ({
    id: String(s.id),
    city_id: s.city_id || null,
    status: safeCode(s.status, 'unknown'),
    verification: safeCode(s.verification, 'unknown'),
    arknights_level: safeCode(s.arknights_level, 'unknown'),
    last_verified_at: s.last_verified_at || null,
    age_days: s.age_days == null ? null : Number(s.age_days),
    stale: Boolean(s.stale),
    stale_warn: Boolean(s.stale_warn),
    gaps: (s.gaps || []).map((c) => safeCode(c)),
    manual_checks: (s.manual_checks || []).map((c) => safeCode(c)),
    closure_hits: (s.closure_hits || []).map((c) => safeKeyword(c)),
    evidence: {
      sources_total: plainCount(s.evidence.sources_total),
      official_sources: plainCount(s.evidence.official_sources),
      manual_only_sources: plainCount(s.evidence.manual_only_sources),
      missing_url: plainCount(s.evidence.missing_url),
      missing_date: plainCount(s.evidence.missing_date),
      single_source: Boolean(s.evidence.single_source),
      url_with_params: plainCount(s.evidence.url_with_params),
    },
  }));

  return {
    report_version: REPORT_VERSION,
    generator: 'arkmap-weekly-store-review',
    generated_at: now.toISOString(),
    mode,
    read_only: true,
    online_requested: Boolean(options.online),
    city_contract: {
      source: baseline.city_contract.source === 'data/cities.json'
        ? 'data/cities.json'
        : (baseline.city_contract.source === 'invalid' ? 'invalid' : 'missing'),
      path: baseline.city_contract.path ? 'data/cities.json' : null,
      errors: (baseline.city_contract.errors || []).map((e) => String(e).slice(0, 140)),
      warnings: baseline.city_contract.warnings || [],
      cities_total: plainCount(baseline.city_contract.cities_total),
    },
    rules: {
      stale_days: plainCount(baseline.context.staleDays),
      stale_warn_days: plainCount(baseline.context.staleWarnDays),
      review_date: baseline.context.today,
      closure_keywords: [...CLOSURE_KEYWORDS],
    },
    totals,
    cities,
    stores: storeRows,
    unknown_city_stores: baseline.unknown_city_stores.map(String),
    invalid_files: baseline.invalid_files.map((f) => ({ file: safeCode(f.file, 'unknown'), error: safeCode(f.error) })),
    online: online
      ? {
          allowed_hosts: [...new Set((online.entries || []).map((e) => {
            try {
              return new URL(e.url).hostname.toLowerCase();
            } catch {
              return '';
            }
          }).filter(Boolean))].sort(),
          requests: plainCount(online.stats && online.stats.requests),
          blocked_by_budget: plainCount(online.stats && online.stats.blocked_by_budget),
          checked_count: plainCount(online.checked_count),
          pending_count: plainCount(online.pending_count),
          closure_keyword_hits: plainCount(online.closure_keyword_hits),
          directory_links: plainCount(online.directory_links),
          branch_pages: plainCount(online.branch_pages),
          directory_pages: plainCount(online.directory_pages),
          linked_store_entries: plainCount(online.linked_store_entries),
          entries: (online.entries || []).map((e) => ({
            url: String(e.url || ''),
            page_role: e.page_role === 'directory' ? 'directory' : 'branch',
            check_status: e.check_status === 'ok' ? 'ok' : 'pending',
            http_status: e.http_status == null ? null : plainCount(e.http_status),
            final_url: e.final_url ? String(e.final_url) : null,
            title: e.title ? String(e.title).slice(0, 120) : null,
            closure_keywords: (e.closure_keywords || []).map((k) => safeKeyword(k)),
            reason: e.reason ? safeCode(e.reason) : null,
            manual_review_hint: e.manual_review_hint ? String(e.manual_review_hint).slice(0, 120) : null,
            review_note: e.review_note ? String(e.review_note).slice(0, 140) : null,
            linked_store_ids: (e.linked_store_ids || []).map((id) => String(id)),
            association_note: e.association_note ? String(e.association_note).slice(0, 140) : null,
            redirects: plainCount(e.redirects && e.redirects.length),
          })),
          limits_max_requests: plainCount(online.limits && online.limits.maxRequests),
          limits_timeout_ms: plainCount(online.limits && online.limits.timeoutMs),
          limits_max_branch_pages: plainCount(online.limits && online.limits.maxBranchPages),
        }
      : null,
  };
}

function mdCell(value, maxLength = 80) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f|]/g, ' ')
    .replace(/`/g, "'")
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .trim()
    .slice(0, maxLength);
}

function statusSummary(counts) {
  const entries = Object.entries(counts || {});
  if (entries.length === 0) return '-';
  return entries.map(([k, v]) => `${mdCell(k, 20)}=${plainCount(v)}`).join('，');
}

function actionSummaryByCode(actions) {
  const map = new Map();
  for (const action of actions || []) {
    const code = safeCode(action.code);
    if (!map.has(code)) map.set(code, { code, message: action.message, stores: [] });
    const entry = map.get(code);
    if (entry.stores.length < 30) entry.stores.push(String(action.store_id));
  }
  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * 渲染 Markdown 摘要（用于 GitHub Step Summary 与 --summary 输出）。
 * 只包含计数、城市表、过期/证据缺失/需人工清单、状态、闭店/搬迁关键词与在线核对段。
 */
export function renderMarkdown(report, options = {}) {
  const maxRows = Number.isFinite(options.maxRows) ? options.maxRows : 30;
  const lines = [];
  lines.push('# 门店证据复核周报（只读）');
  lines.push('');
  lines.push(`- 生成时间：${mdCell(report.generated_at, 40)}（UTC）`);
  lines.push(`- 模式：${report.mode === 'online' ? '在线（仅官方固定白名单）' : '离线（默认）'}；只读：不写数据、不建 Issue、不自动改审核、不自动上图`);
  lines.push(`- 城市契约：唯一来源 data/cities.json（${mdCell(report.city_contract.source, 30)}；${report.city_contract.cities_total} 城；目标合计 ${report.totals.city_target_total}；源库 ${report.totals.stores_in_contract} 家，可见 ${report.totals.visible_stores} 家，合格 ${report.totals.eligible_stores} 家，待核 ${report.totals.pending_stores} 家，目标缺口 ${report.totals.target_gap_total}（仅按合格门店核算））`);
  if (report.city_contract.errors.length > 0) {
    lines.push(`- 城市契约告警：${report.city_contract.errors.map((e) => mdCell(e, 60)).join('；')}`);
  }
  lines.push(`- 复核口径：超过 ${report.rules.stale_days} 天未核对计为“过期”，超过 ${report.rules.stale_warn_days} 天为“临近过期”；复核基准日 ${mdCell(report.rules.review_date, 20)}`);
  lines.push('');

  lines.push('## 总览');
  lines.push('');
  lines.push('| 指标 | 数量 |');
  lines.push('| --- | ---: |');
  lines.push(`| 源库门店总数（城市契约内，含待核/闭店等） | ${report.totals.stores_in_contract} |`);
  lines.push(`| 可见门店（地图可见口径） | ${report.totals.visible_stores} |`);
  lines.push(`| 合格门店（达标口径，计入目标） | ${report.totals.eligible_stores} |`);
  lines.push(`| 待核门店（questionable，不计数入目标） | ${report.totals.pending_stores} |`);
  lines.push(`| 目标合计 / 目标缺口（按合格门店核算） | ${report.totals.city_target_total} / ${report.totals.target_gap_total} |`);
  lines.push(`| 过期门店 | ${report.totals.stale_stores} |`);
  lines.push(`| 临近过期（>${report.rules.stale_warn_days} 天） | ${report.totals.stale_warn_stores} |`);
  lines.push(`| 证据缺失（缺链接/日期/来源） | ${report.totals.evidence_gap_stores} |`);
  lines.push(`| 需人工核实（单来源/无官方来源/方舟未知等） | ${report.totals.manual_check_stores} |`);
  lines.push(`| 闭店/搬迁关键词命中（门店文本） | ${report.totals.closure_keyword_stores} |`);
  lines.push(`| 可操作核实项合计 | ${report.totals.actions_total} |`);
  lines.push(`| 城市契约外门店 | ${report.totals.unknown_city_stores} |`);
  lines.push(`| 无效文件 | ${report.totals.invalid_files} |`);
  lines.push(`| 营业状态分布 | ${mdCell(statusSummary(report.totals.status_counts), 100)} |`);
  lines.push('');

  lines.push('## 按城市分类');
  lines.push('');
  lines.push('| 城市 | 前缀 | 源库 | 可见 | 合格 | 目标 | 缺口（按合格） | 过期 | 证据缺失 | 需人工 | 关键词命中 | 状态 |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const city of report.cities) {
    lines.push(
      `| ${mdCell(city.city_name, 20)} | ${mdCell(city.prefix, 8)} | ${city.total} | ${city.visible} | ${city.eligible} | ${city.target} | ${city.target_gap} | ${city.stale} | ${city.evidence_gap} | ${city.manual_check} | ${city.closure_keyword_hits} | ${mdCell(statusSummary(city.status_counts), 60)} |`
    );
  }
  lines.push('');

  const staleStores = report.stores
    .filter((s) => s.stale)
    .sort((a, b) => (b.age_days == null ? 9999 : b.age_days) - (a.age_days == null ? 9999 : a.age_days));
  lines.push('## 过期门店（按最久未核对排序）');
  lines.push('');
  if (staleStores.length === 0) {
    lines.push('- 无过期门店。');
  } else {
    lines.push('| 门店 ID | 城市 | 最近核对 | 已过天数 | 状态 | 核验 | 方舟相关度 | 需处理项 |');
    lines.push('| --- | --- | --- | ---: | --- | --- | --- | --- |');
    for (const s of staleStores.slice(0, maxRows)) {
      const cityName = (report.cities.find((c) => c.city_id === s.city_id) || {}).city_name || s.city_id || '-';
      const codes = [...s.gaps, ...s.manual_checks].slice(0, 6).join('、') || '-';
      lines.push(
        `| ${mdCell(s.id, 30)} | ${mdCell(cityName, 10)} | ${mdCell(s.last_verified_at || '缺失', 12)} | ${s.age_days == null ? '未知' : s.age_days} | ${mdCell(s.status, 12)} | ${mdCell(s.verification, 20)} | ${mdCell(s.arknights_level, 16)} | ${mdCell(codes, 70)} |`
      );
    }
    if (staleStores.length > maxRows) lines.push(`| ... 其余 ${staleStores.length - maxRows} 家见 JSON 报告 | - | - | - | - | - | - | - |`);
  }
  lines.push('');

  const closureStores = report.stores.filter((s) => s.closure_hits.length > 0);
  lines.push('## 疑似闭店/搬迁关键词');
  lines.push('');
  lines.push(`- 关键词表：${report.rules.closure_keywords.map((k) => mdCell(k, 24)).join('、')}`);
  if (closureStores.length === 0) {
    lines.push('- 门店现有公开文本中未命中闭店/搬迁关键词；这不代表门店一定营业中，仍需到店/官方核实。');
  } else {
    lines.push('| 门店 ID | 城市 | 命中关键词 | 说明 |');
    lines.push('| --- | --- | --- | --- |');
    for (const s of closureStores.slice(0, maxRows)) {
      const cityName = (report.cities.find((c) => c.city_id === s.city_id) || {}).city_name || s.city_id || '-';
      lines.push(`| ${mdCell(s.id, 30)} | ${mdCell(cityName, 10)} | ${mdCell(s.closure_hits.join('、'), 60)} | 需人工确认是否撤店/迁址，不自动判定 |`);
    }
    if (closureStores.length > maxRows) lines.push(`| ... 其余 ${closureStores.length - maxRows} 家见 JSON 报告 | - | - | - |`);
  }
  lines.push('');

  lines.push('## 证据缺失 / 需人工核实（可操作核实项）');
  lines.push('');
  for (const city of report.cities) {
    const grouped = actionSummaryByCode(city.actions);
    if (grouped.length === 0 && city.total === 0) continue;
    lines.push(`### ${mdCell(city.city_name, 20)}（${city.prefix}，源库 ${city.total} / 可见 ${city.visible} / 合格 ${city.eligible} / 目标 ${city.target}）`);
    lines.push('');
    if (grouped.length === 0) {
      lines.push('- 无待处理核实项。');
    } else {
      for (const group of grouped) {
        lines.push(`- ${mdCell(group.code, 40)}（${city.actions.filter((a) => a.code === group.code).length} 项）：${mdCell(group.message, 60)}；门店示例：${group.stores.map((id) => mdCell(id, 30)).join('、')}`);
      }
    }
    if (city.eligible < city.target) {
      lines.push(`- TARGET_GAP（缺口 ${city.target_gap}，按合格 ${city.eligible}/${city.target} 核算）：继续按合规公开资料补充常设动漫/游戏 IP 周边门店，候选需人工核实`);
    }
    lines.push('');
  }

  if (report.online) {
    lines.push(...renderOnlineSection({
      entries: report.online.entries,
      checked_count: report.online.checked_count,
      pending_count: report.online.pending_count,
      closure_keyword_hits: report.online.closure_keyword_hits,
      branch_pages: report.online.branch_pages,
      directory_pages: report.online.directory_pages,
      linked_store_entries: report.online.linked_store_entries,
      stats: { requests: report.online.requests },
      limits: { maxRequests: report.online.limits_max_requests || '-' },
    }));
    lines.push('### 闭店/搬迁关键词命中复核说明');
    lines.push('');
    const hitEntries = (report.online.entries || []).filter((e) => (e.closure_keywords || []).length > 0);
    if (hitEntries.length === 0) {
      lines.push('- 无关键词命中。');
    } else {
      for (const e of hitEntries) {
        const linkedIds = Array.isArray(e.linked_store_ids) ? e.linked_store_ids : [];
        let linked = '';
        if (linkedIds.length > 0) {
          const compact = linkedIds.length > 3 || linkedIds.join('、').length > 40
            ? `${linkedIds.length} 家（${linkedIds.slice(0, 2).join('、')} 等）`
            : linkedIds.join('、');
          linked = `；单店关联：已收录门店 ${mdCell(compact, 60)}`;
        }
        lines.push(`- ${mdCell(e.url, 90)}（${e.page_role === 'directory' ? '目录/批量' : '单店分店'}）：命中「${mdCell((e.closure_keywords || []).join('、'), 60)}」${linked}；${mdCell(e.review_note || '请人工打开官方页面核对公告原文与适用范围', 140)}`);
      }
      lines.push('- 以上仅为关键词提示，不自动认定闭店/搬迁，不自动撤店/下架/发布；请人工核对官方公告原文与适用范围。');
    }
    lines.push('');
  } else {
    lines.push('## 在线核对');
    lines.push('');
    lines.push('- 未执行（默认本地离线；仅在显式 `--online` 时访问固定白名单官方页面）。');
    lines.push('');
  }

  lines.push('> 本报告为只读候选复核材料：所有发现仅提示“待核实”，不自动认定真实/闭店/搬迁，不改数据、审核或上线图片。');
  lines.push('');
  return lines.join('\n');
}

/** 写入文件：先写同目录临时文件再原子重命名；不覆盖目录。 */
export function writeFileSafe(file, content) {
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, target);
}
