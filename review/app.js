/* 社区协作台：纯静态、无 Token、无 OAuth。
 * 数据来自同目录 data/overview.json 与 data/pending.json；
 * 公开 Issue 来自 GitHub REST API（未认证，可能受 60 次/小时限额影响，失败时降级展示本地数据）。
 */
const CFG = window.ARKMAP_CONFIG || { repo: "shendeguize/arkmap", repoUrl: "https://github.com/shendeguize/arkmap" };

const state = {
  overview: null,
  pending: null,
  issues: [],
  loading: true,
  issuesError: '',
  quickFilter: "all",
  publishedFilter: "all",
};

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function fmtDate(value) {
  if (!value) return "日期未知";
  return String(value).slice(0, 10);
}

function daysAgo(value) {
  if (!value) return null;
  const d = new Date(String(value).slice(0, 10) + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return null;
  return Math.floor((Date.now() - d.getTime()) / 86400000);
}

const LEVEL = {
  main: "主营方舟谷",
  many: "方舟谷较多",
  some: "有方舟谷",
  formerly: "曾经有售",
  none: "目前无方舟谷",
  unknown: "方舟相关度待核实",
};
const VERIFY = {
  "community-reported": "社区反馈（单来源）",
  corroborated: "社区反馈（多来源）",
  reviewed: "已核实",
  published: "已发布",
  dormant: "历史信息",
  disputed: "存在争议",
};
const PRODUCT = {
  pass: "通行证",
  official_goods: "官方周边",
  blind_box: "盲抽",
  second_hand: "中古",
  other: "其他",
};
const STATUS = { open: "营业中", closed: "已闭店", moved: "已搬迁", unknown: "状态待确认" };

function tag(text, cls = "") {
  return `<span class="tag ${cls}">${esc(text)}</span>`;
}

function sourceLink(source) {
  if (!source || !safeUrl(source.url)) return "";
  return `<a class="btn" href="${esc(safeUrl(source.url))}" target="_blank" rel="noopener noreferrer">查看来源</a>`;
}

function issueFormLink(template, title) {
  return `${CFG.repoUrl}/issues/new?template=${encodeURIComponent(template)}&title=${encodeURIComponent(title)}`;
}

function issueLabels(issue) {
  return (issue.labels || []).map((l) => (typeof l === "string" ? { name: l } : l));
}

function issueCard(issue) {
  const labels = issueLabels(issue);
  const labelTags = labels
    .slice(0, 10)
    .map((l) => tag(l.name, l.name.startsWith("status/ready") ? "good" : l.name.startsWith("risk/") ? "danger" : ""))
    .join("");
  const age = daysAgo(issue.created_at);
  const hints = [];
  if (labels.some((l) => l.name === "help/need-source")) hints.push("需要补充一条公开来源");
  if (labels.some((l) => l.name === "help/duplicate-check")) hints.push("需要判断是否重复");
  if (labels.some((l) => l.name === "help/freshness-check")) hints.push("信息可能过期，需要更新");
  if (labels.some((l) => l.name === "help/need-confirmation")) hints.push("等待有人顺手确认");
  return `
    <article class="card">
      <div class="card-top">
        <h3>${esc(issue.title || "（无标题）")}</h3>
        <span class="card-meta">#${esc(issue.number)}</span>
      </div>
      <div class="tag-row">${labelTags || tag("等待自动检查", "muted-tag")}</div>
      <p class="card-text">${esc(hints.join(" · ") || "可以打开 Issue 查看结构化字段与来源。")}</p>
      <div class="card-meta">${age == null ? "" : `${age} 天前提交`} · 公开 Issue</div>
      <div class="card-actions">
        <a class="btn primary" href="${esc(issue.html_url)}" target="_blank" rel="noopener noreferrer">去 GitHub 查看/确认</a>
      </div>
    </article>`;
}

function pendingStoreCard(store) {
  const source = (store.sources || [])[0];
  const tags = [
    tag(VERIFY[store.verification] || store.verification, "warn"),
    tag(LEVEL[store.arknights_level] || store.arknights_level),
    ...(store.product_types || []).map((p) => tag(PRODUCT[p] || p)),
  ].join("");
  const age = daysAgo(store.last_verified_at);
  return `
    <article class="card">
      <div class="card-top">
        <h3>${esc(store.name)}</h3>
        <span class="card-meta">${esc(store.id)}</span>
      </div>
      <div class="tag-row">${tags}</div>
      <p class="card-text">${esc(store.mall)}${store.floor ? " · " + esc(store.floor) : ""}<br />${esc(store.address)}</p>
      <p class="card-text">${esc(store.notes || "")}</p>
      <div class="card-meta">${store.source_count || (store.sources || []).length} 条来源 · ${
        age == null ? "日期未知" : age <= 0 ? "今天核对" : `${age} 天前核对`
      }</div>
      <div class="card-actions">
        ${sourceLink(source)}
        <a class="btn" href="${esc(issueFormLink("update-store.yml", `[信息修正] ${store.name}`))}" target="_blank" rel="noopener noreferrer">提供第二来源</a>
        <a class="btn" href="${esc(issueFormLink("observation.yml", `[目击记录] ${store.name}`))}" target="_blank" rel="noopener noreferrer">我也见过</a>
        <a class="btn" href="${esc(issueFormLink("closure-move.yml", `[闭店/搬迁] ${store.name}`))}" target="_blank" rel="noopener noreferrer">已搬迁/闭店</a>
      </div>
      <p class="card-note">不确定也是正常选项，可以直接跳过，不需要解释。</p>
    </article>`;
}

function publishedCard(store) {
  const tags = [
    tag(VERIFY[store.verification] || store.verification, store.verification === "corroborated" ? "good" : ""),
    tag(LEVEL[store.arknights_level] || store.arknights_level),
    tag(STATUS[store.status] || store.status),
  ].join("");
  const detailUrl = `${CFG.repoUrl}/blob/main/data/stores/${encodeURIComponent(store.id)}.json`;
  return `
    <article class="card">
      <div class="card-top">
        <h3>${esc(store.name)}</h3>
        <span class="card-meta">${esc(store.id)}</span>
      </div>
      <div class="tag-row">${tags}</div>
      <p class="card-text">${esc(store.mall)}${store.floor ? " · " + esc(store.floor) : ""}<br />${esc(store.address)}</p>
      <div class="card-meta">${store.source_count} 条来源 · ${store.observation_count} 条目击 · 最近核对 ${esc(fmtDate(store.last_verified_at))}</div>
      <div class="card-actions">
        <a class="btn" href="${esc(detailUrl)}" target="_blank" rel="noopener noreferrer">查看数据文件</a>
        <a class="btn" href="${esc(issueFormLink("update-store.yml", `[信息修正] ${store.name}`))}" target="_blank" rel="noopener noreferrer">纠错/补充</a>
      </div>
    </article>`;
}

function pendingStores() {
  return state.pending?.stores || [];
}

function pendingStoreIssueLike(store) {
  return {
    title: `待核实：${store.name}`,
    number: store.id,
    html_url: `${CFG.repoUrl}/blob/main/data/stores/${encodeURIComponent(store.id)}.json`,
    labels: [
      { name: "status/community-reported" },
      { name: "help/need-source" },
      { name: "effort/one-minute" },
    ],
    created_at: store.last_verified_at,
  };
}

function quickItems() {
  const items = [];
  const issueItems = state.issues.filter((issue) => {
    const names = issueLabels(issue).map((l) => l.name);
    return (
      names.some((n) => ["status/community-reported", "status/ready"].includes(n)) ||
      names.some((n) => n.startsWith("help/") || n.startsWith("risk/"))
    );
  });
  for (const issue of issueItems) items.push({ kind: "issue", issue });
  for (const store of pendingStores()) items.push({ kind: "store", store });
  return items;
}

function skeletonCards(count = 3) {
  return Array.from({ length: count })
    .map(
      () => `
      <article class="card skeleton-card" aria-hidden="true">
        <div class="card-top"><h3>占位</h3><span class="card-meta">—</span></div>
        <div class="tag-row">${tag("占位")}</div>
        <p class="card-text">占位</p>
        <div class="card-actions"><span class="btn">占位</span></div>
      </article>`
    )
    .join("");
}

function renderSkeletons() {
  $("quick-list").innerHTML = skeletonCards(4);
  $("source-list").innerHTML = skeletonCards(2);
  $("duplicate-list").innerHTML = skeletonCards(1);
  $("published-list").innerHTML = skeletonCards(3);
}

function matchesQuick(item, filter) {
  if (filter === "all") return true;
  const names =
    item.kind === "issue"
      ? issueLabels(item.issue).map((l) => l.name)
      : ["status/community-reported", "help/need-source", "effort/one-minute"];
  if (filter === "need-source") return names.includes("help/need-source") || names.includes("risk/source-missing");
  if (filter === "need-confirmation") return names.includes("help/need-confirmation") || names.includes("status/ready");
  if (filter === "freshness") return names.includes("help/freshness-check");
  if (filter === "duplicate") return names.includes("help/duplicate-check") || names.includes("risk/duplicate");
  return true;
}

function renderQuick() {
  const items = quickItems().filter((item) => matchesQuick(item, state.quickFilter));
  const all = quickItems();
  const counts = {
    all: all.length,
    "need-source": all.filter((i) => matchesQuick(i, "need-source")).length,
    "need-confirmation": all.filter((i) => matchesQuick(i, "need-confirmation")).length,
    freshness: all.filter((i) => matchesQuick(i, "freshness")).length,
    duplicate: all.filter((i) => matchesQuick(i, "duplicate")).length,
  };
  for (const btn of $("quick-filters").querySelectorAll("button[data-filter]")) {
    btn.dataset.count = String(counts[btn.dataset.filter] ?? 0);
  }
  $("quick-list").innerHTML = items
    .map((item) =>
      item.kind === "issue"
        ? issueCard(item.issue)
        : pendingStoreCard(item.store)
    )
    .join("");
  $("quick-empty").hidden = items.length > 0;
}

function renderSources() {
  const stores = pendingStores();
  $("source-list").innerHTML = stores.slice(0, 8).map(pendingStoreCard).join("");
  $("source-empty").hidden = stores.length > 0;
}

function renderDuplicates() {
  const issues = state.issues.filter((issue) =>
    issueLabels(issue).some((l) => ["risk/duplicate", "help/duplicate-check"].includes(l.name))
  );
  $("duplicate-list").innerHTML = issues.slice(0, 6).map(issueCard).join("");
  $("duplicate-empty").hidden = issues.length > 0;
}

function renderPublished() {
  const stores = (state.overview?.visible_stores || []).filter((s) => {
    if (state.publishedFilter === "all") return true;
    return s.arknights_level === state.publishedFilter;
  });
  $("published-list").innerHTML = stores.map(publishedCard).join("");
  $("published-empty").hidden = stores.length > 0;
}

function renderStats() {
  const overview = state.overview;
  $("stat-version").textContent = overview?.version ? String(overview.version).split("-")[0] : "—";
  $("stat-visible").textContent = overview?.counts?.visible_stores ?? "—";
  $("stat-pending").textContent = overview?.pending_store_count ?? "—";
  $("stat-issues").textContent = state.issues.length;
  for (const el of document.querySelectorAll(".skeleton-text")) el.classList.remove("skeleton-text");
  $("repo-link").href = CFG.repoUrl;
  $("footer-repo").href = CFG.repoUrl;
  const freshness = overview?.freshness || {};
  const pills = [
    ["近 7 天", (freshness.recent || 0) + (freshness.recent_intel || 0)],
    ["8～30 天", freshness.confirm_before_visit || 0],
    ["历史信息", freshness.historical || 0],
    ["待核实门店", overview?.pending_store_count ?? 0],
  ];
  $("freshness-bar").innerHTML = pills
    .map(
      ([label, value]) =>
        `<span class="freshness-pill">${esc(label)} <strong>${esc(value)}</strong></span>`
    )
    .join("");
}

function bindFilters() {
  $("quick-filters").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-filter]");
    if (!btn) return;
    state.quickFilter = btn.dataset.filter;
    for (const el of $("quick-filters").querySelectorAll("button")) {
      el.classList.toggle("active", el === btn);
    }
    renderQuick();
  });
  $("published-filters").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-filter]");
    if (!btn) return;
    state.publishedFilter = btn.dataset.filter;
    for (const el of $("published-filters").querySelectorAll("button")) {
      el.classList.toggle("active", el === btn);
    }
    renderPublished();
  });
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

async function fetchIssues() {
  const cacheKey = `arkmap-issues-${CFG.repo}`;
  try {
    const cached = sessionStorage.getItem(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Date.now() - parsed.at < 5 * 60 * 1000) return parsed.issues;
    }
  } catch {
    // ignore
  }
  try {
    const res = await fetch(
      `https://api.github.com/repos/${CFG.repo}/issues?state=open&per_page=100&sort=updated&direction=desc`,
      { headers: { Accept: "application/vnd.github+json" } }
    );
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const issues = (await res.json()).filter((issue) => !issue.pull_request);
    try {
      sessionStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), issues }));
    } catch {
      // ignore
    }
    return issues;
  } catch (err) {
    console.warn("无法读取 GitHub Issues，将只展示本地待核实数据", err);
    state.issuesError = String(err.message || err);
    return [];
  }
}

async function main() {
  bindFilters();
  renderSkeletons();
  try {
    const [overview, pending] = await Promise.all([
      fetchJson("data/overview.json"),
      fetchJson("data/pending.json"),
    ]);
    state.overview = overview;
    state.pending = pending;
  } catch (err) {
    console.error(err);
    state.loading = false;
    $("loading-note").hidden = true;
    $("error-banner").hidden = false;
    $("error-banner").textContent =
      "无法读取协作台数据文件，请确认已运行 npm run build 并部署 review/。" + String(err.message || err);
    return;
  }
  state.issues = await fetchIssues();
  state.loading = false;
  $("loading-note").hidden = true;
  if (state.issuesError) {
    $("error-banner").hidden = false;
    $("error-banner").textContent =
      "GitHub Issues 暂时读取失败（可能受未认证 API 限额影响）；本地待核实门店数据仍可正常使用。";
  }
  renderStats();
  renderQuick();
  renderSources();
  renderDuplicates();
  renderPublished();
}

main();
