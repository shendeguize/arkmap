/* 社区协作台：纯静态、无 Token、无 OAuth、无站内写入。
 * 只读以下同站相对路径的数据：
 *   data/overview.json、data/pending.json   本地协作台快照（原有）
 *   data/coverage.json                      多城聚合统计（仅汇总数，正式契约）
 *   web-map-data/index.json                 多城索引（正式契约：20 城顺序/版本/公开数）
 *   data/cities.json                        本地预览/测试降级回退（仅非 http(s) 且 index 与 coverage 均缺失时尝试；Pages 不发布此文件）
 *   web-map-data/cities/<id>.json           所选城市的公开城市包（仅公开数 > 0 的城市，按城市缓存去重）
 *   每周复核周报不自动请求任何 JSON：真实入口为 GitHub Actions 每周一 09:00 只读运行及人工核验。
 * 公开 Issue 来自 GitHub REST API（未认证，可能受 60 次/小时限额影响，失败时降级展示本地数据）。
 */
(function () {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const CFG =
    (root && root.ARKMAP_CONFIG) || { repo: "shendeguize/arkmap", repoUrl: "https://github.com/shendeguize/arkmap" };

  const CITY_ID_RE = /^[a-z]{2,32}$/;
  const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
  const SAFE_TEMPLATE_RE = /^[a-z0-9-]+\.yml$/;
  const MAX_TEXT = 200;
  // 历史本地周报候选路径：不再自动请求（这些私有 JSON 不会发布到 Pages），
  // 周报真实入口是 GitHub Actions 每周一 09:00 的只读运行与人工核验。
  const WEEKLY_CANDIDATES = [
    "data/weekly-review.json",
    "data/weekly-report.json",
    "data/weekly-store-review.json",
    "data/weekly.json",
    "web-map-data/weekly-review.json",
    "web-map-data/weekly.json",
  ];

  const TYPE_ORDER = ["new-store", "update-store", "observation", "closure-move"];
  const TYPE_LABELS = {
    "new-store": "新增门店",
    "update-store": "信息修正",
    observation: "目击记录",
    "closure-move": "闭店/搬迁",
  };
  const TYPE_DESC = {
    "new-store": "提交一家可能售卖方舟谷/通行证/官方周边的线下门店",
    "update-store": "修正已有门店的名称、地址、楼层、方舟相关度或补充来源",
    observation: "记录近期在某门店看到/抽到的方舟商品或盒号",
    "closure-move": "反馈门店已闭店或搬迁（影响较大，请尽量提供公开来源）",
  };
  const TYPE_ICONS = {
    "new-store": "i-plus",
    "update-store": "i-edit",
    observation: "i-eye",
    "closure-move": "i-warn",
  };
  const TEMPLATE_BY_TYPE = {
    "new-store": "new-store.yml",
    "update-store": "update-store.yml",
    observation: "observation.yml",
    "closure-move": "closure-move.yml",
  };
  const TYPE_TITLE_PREFIX = {
    "new-store": "[新增门店]",
    "update-store": "[信息修正]",
    observation: "[目击记录]",
    "closure-move": "[闭店/搬迁]",
  };
  const QUICK_FILTERS = ["all", "need-source", "need-confirmation", "freshness", "duplicate"];
  const DUPLICATE_HINT_LABEL = "近名提示（含已核实分店）";
  const DUPLICATE_HINT_NOTE =
    "近名提示包含已核实的不同分店，不代表待处理重复。新投稿仍会单独查重，必要时转人工核对。";
  const DUPLICATE_ISSUE_HINT_NOTE =
    "以下投稿存在重复风险，仍需人工确认。近名汇总仅供统计，不在此重复列出。";

  const state = {
    overview: null,
    pending: null,
    coverage: null,
    cityIndex: null,
    cityContract: null,
    weekly: null,
    issues: [],
    loading: true,
    issuesError: "",
    quickFilter: "all",
    quickTypeFilter: "all",
    publishedFilter: "all",
    selectedCity: "all",
    cityDetail: null,
    cityDetailId: "",
    cityDetailError: "",
    cityDetailSeq: 0,
    cityDetailEmpty: false,
    cityPkgCache: new Map(),
    cityPkgInflight: new Map(),
  };

  const $ = (id) => (typeof document !== "undefined" ? document.getElementById(id) : null);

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

  function safeText(value, max = MAX_TEXT) {
    return String(value == null ? "" : value)
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  }

  function safeInt(value, fallback = null) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
    if (typeof value === "string" && /^\d{1,9}$/.test(value.trim())) return Number(value.trim());
    return fallback;
  }

  function fmtDate(value) {
    const text = safeText(value, 40);
    if (!text) return "日期未知";
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(text);
    return m ? m[1] : "日期未知";
  }

  function daysAgo(value) {
    const text = safeText(value, 40).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
    const d = new Date(text + "T00:00:00Z");
    if (Number.isNaN(d.getTime())) return null;
    return Math.floor((Date.now() - d.getTime()) / 86400000);
  }

  function fmtNum(value) {
    return value == null ? "—" : String(value);
  }

  function safeCityId(value) {
    const id = safeText(value, 40).toLowerCase();
    return CITY_ID_RE.test(id) ? id : "";
  }

  function safeStoreId(value) {
    const id = safeText(value, 90);
    return SAFE_ID_RE.test(id) && id.startsWith("store-") ? id : "";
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
  const MODE_LABEL = { online: "在线（固定白名单）", offline: "离线" };

  // ---- 链接构造（全部相对或明确的 GitHub 外链，输入经白名单校验） ----

  function issueFormLink(template, title, options = {}) {
    const tpl = String(template || "");
    if (!SAFE_TEMPLATE_RE.test(tpl)) return `${CFG.repoUrl}/issues/new/choose`;
    const parts = [`template=${encodeURIComponent(tpl)}`];
    if (title) parts.push(`title=${encodeURIComponent(safeText(title, 120))}`);
    const cityName = safeText(options.cityName, 30);
    if (cityName) parts.push(`city=${encodeURIComponent(cityName)}`);
    const storeId = safeStoreId(options.storeId);
    if (storeId) parts.push(`store-id=${encodeURIComponent(storeId)}`);
    return `${CFG.repoUrl}/issues/new?${parts.join("&")}`;
  }

  function contributeUrl(options = {}) {
    const type = TYPE_ORDER.includes(options.type) ? options.type : "new-store";
    const parts = [];
    const city = safeCityId(options.city);
    if (city) parts.push(`city=${encodeURIComponent(city)}`);
    parts.push(`type=${encodeURIComponent(type)}`);
    const store = safeStoreId(options.store);
    if (store) parts.push(`store=${encodeURIComponent(store)}`);
    return `./contribute.html?${parts.join("&")}`;
  }

  // ---- 数据解析（防御式，字段缺失/非法一律降级，不抛错） ----

  function parseCityContract(value) {
    if (!Array.isArray(value)) return null;
    const cities = [];
    const seen = new Set();
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const id = safeCityId(item.id);
      const name = safeText(item.name, 20);
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      const t = safeInt(item.target);
      cities.push({
        id,
        name,
        prefix: safeText(item.prefix, 4).toLowerCase(),
        target: t,
      });
    }
    return cities.length > 0 ? cities : null;
  }

  function parseCityIndex(value) {
    if (!value || typeof value !== "object" || !Array.isArray(value.cities)) return null;
    const cities = [];
    const seen = new Set();
    for (const item of value.cities) {
      if (!item || typeof item !== "object") continue;
      const id = safeCityId(item.id);
      const name = safeText(item.name, 20);
      if (!id || !name || seen.has(id)) continue;
      seen.add(id);
      cities.push({
        id,
        name,
        prefix: safeText(item.prefix, 4).toLowerCase(),
        target: safeInt(item.target),
        count: safeInt(item.count, 0),
      });
    }
    if (cities.length === 0) return null;
    return { version: safeText(value.version, 60), cities };
  }

  function parseCoverage(value) {
    if (!value || typeof value !== "object" || !Array.isArray(value.cities)) return null;
    const cities = [];
    const byId = new Map();
    for (const item of value.cities) {
      if (!item || typeof item !== "object") continue;
      const id = safeCityId(item.id);
      if (!id || byId.has(id)) continue;
      const row = {
        id,
        name: safeText(item.name, 20),
        target: safeInt(item.target),
        visible: safeInt(item.visible),
        eligible: safeInt(item.eligible),
        pending: safeInt(item.pending),
        stale: safeInt(item.stale),
        duplicates: safeInt(item.duplicates),
        arknights: safeInt(item.arknights),
      };
      byId.set(id, row);
      cities.push(row);
    }
    if (cities.length === 0) return null;
    return {
      cities,
      byId,
      totalEligible: safeInt(value.totalEligible),
      totalTarget: safeInt(value.totalTarget),
    };
  }

  function parseFreshness(value) {
    const src = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const pick = (...keys) => {
      for (const key of keys) {
        const n = safeInt(src[key]);
        if (n != null) return n;
      }
      return 0;
    };
    return {
      recent: pick("recent"),
      recent_intel: pick("recent_intel", "recent-intel"),
      confirm_before_visit: pick("confirm_before_visit", "confirm-before-visit"),
      historical: pick("historical"),
    };
  }

  function parseWeekly(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const hasCities = Array.isArray(value.cities);
    const hasTotals = value.totals && typeof value.totals === "object";
    if (!hasCities && !hasTotals) return null;
    const cities = [];
    const seen = new Set();
    if (hasCities) {
      for (const item of value.cities) {
        if (!item || typeof item !== "object") continue;
        const id = safeCityId(item.city_id || item.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        cities.push({
          id,
          name: safeText(item.city_name || item.name, 20),
          prefix: safeText(item.prefix, 4).toLowerCase(),
          target: safeInt(item.target),
          total: safeInt(item.total),
          targetGap: safeInt(item.target_gap),
          stale: safeInt(item.stale),
          staleWarn: safeInt(item.stale_warn),
          evidenceGap: safeInt(item.evidence_gap),
          manualCheck: safeInt(item.manual_check),
          closureHits: safeInt(item.closure_keyword_hits),
        });
      }
    }
    const t = hasTotals ? value.totals : {};
    const totals = {
      storesTotal: safeInt(t.stores_total),
      storesInContract: safeInt(t.stores_in_contract),
      unknownCityStores: safeInt(t.unknown_city_stores),
      invalidFiles: safeInt(t.invalid_files),
      staleStores: safeInt(t.stale_stores),
      staleWarnStores: safeInt(t.stale_warn_stores),
      evidenceGapStores: safeInt(t.evidence_gap_stores),
      manualCheckStores: safeInt(t.manual_check_stores),
      closureKeywordStores: safeInt(t.closure_keyword_stores),
      actionsTotal: safeInt(t.actions_total),
      cityTargetTotal: safeInt(t.city_target_total),
      targetGapTotal: safeInt(t.target_gap_total),
    };
    if (cities.length === 0 && !hasTotals) return null;
    return {
      generatedAt: safeText(value.generated_at, 40),
      mode: value.mode === "online" ? "online" : value.mode === "offline" ? "offline" : "",
      readOnly: value.read_only !== false,
      rules: {
        staleDays: safeInt(value.rules && value.rules.stale_days),
        staleWarnDays: safeInt(value.rules && value.rules.stale_warn_days),
      },
      totals,
      cities,
      byCity: new Map(cities.map((c) => [c.id, c])),
    };
  }

  function buildCityModel({ index = null, coverage = null, contract = null, weekly = null, overview = null } = {}) {
    const order = [];
    const byId = new Map();
    const add = (city) => {
      if (!city || !city.id) return;
      if (!byId.has(city.id)) {
        byId.set(city.id, { id: city.id, name: city.name || "", prefix: city.prefix || "", target: null });
        order.push(city.id);
      }
      const row = byId.get(city.id);
      if (city.name && !row.name) row.name = city.name;
      if (city.prefix && !row.prefix) row.prefix = city.prefix;
      if (city.target != null && row.target == null) row.target = city.target;
      if (city.count != null) row.count = city.count;
    };
    if (index && Array.isArray(index.cities)) {
      for (const c of index.cities) add(c);
    } else if (contract && contract.length) {
      for (const c of contract) add(c);
    } else if (coverage && coverage.cities) {
      for (const c of coverage.cities) add(c);
    }
    if (coverage && coverage.cities) {
      for (const c of coverage.cities) {
        if (!byId.has(c.id)) add(c);
        const row = byId.get(c.id);
        row.cov = c;
        if (c.name) row.name = row.name || c.name;
      }
    }
    const indexById = new Map(index && index.cities ? index.cities.map((c) => [c.id, c]) : []);
    const contractById = new Map(contract ? contract.map((c) => [c.id, c]) : []);
    const covById = new Map(
      coverage && Array.isArray(coverage.cities) ? coverage.cities.filter((c) => c && c.id).map((c) => [c.id, c]) : []
    );
    const cities = order.map((id) => {
      const row = byId.get(id);
      const idx = indexById.get(id);
      const cov = (coverage && coverage.byId && coverage.byId.get(id)) || (covById ? covById.get(id) : null) || row.cov || null;
      const con = contractById.get(id);
      const wk = weekly && weekly.byCity ? weekly.byCity.get(id) || null : null;
      const visible = idx && idx.count != null ? idx.count : cov ? cov.visible : null;
      const eligible = cov ? cov.eligible : null;
      const target = idx && idx.target != null ? idx.target : cov && cov.target != null ? cov.target : con ? con.target : null;
      const pending = cov ? cov.pending : null;
      const stale = cov && cov.stale != null ? cov.stale : null;
      const duplicates = cov ? cov.duplicates : null;
      const evidenceGap = wk ? wk.evidenceGap : null;
      const arknights = cov ? cov.arknights : null;
      const closureHits = wk ? wk.closureHits : null;
      const alerts = [];
      alerts.push({
        key: "pending",
        label: `待核 ${fmtNum(pending)}`,
        tone: pending > 0 ? "hot" : "muted-tag",
      });
      alerts.push({
        key: "evidence",
        label: `缺证 ${fmtNum(evidenceGap)}`,
        tone: evidenceGap == null ? "muted-tag" : evidenceGap > 0 ? "warn" : "good",
      });
      alerts.push({
        key: "stale",
        label: `过期 ${fmtNum(stale)}`,
        tone: stale == null ? "muted-tag" : stale > 0 ? "warn" : "good",
      });
      alerts.push({
        key: "duplicate",
        label: `${DUPLICATE_HINT_LABEL} ${fmtNum(duplicates)}`,
        tone: duplicates == null ? "muted-tag" : "muted-tag",
      });
      alerts.push({
        key: "arknights",
        label: `方舟相关 ${fmtNum(arknights)}（单独计数）`,
        tone: arknights == null ? "muted-tag" : "",
      });
      if (wk && stale != null && wk.stale !== stale) {
        alerts.push({
          key: "weekly-stale",
          label: `周报过期 ${fmtNum(wk.stale)}`,
          tone: wk.stale > 0 ? "warn" : "good",
        });
      }
      if (closureHits != null && closureHits > 0) {
        alerts.push({ key: "closure", label: `闭店/搬迁词 ${fmtNum(closureHits)}`, tone: "danger" });
      }
      return {
        id,
        name: row.name || (wk && wk.name) || id,
        prefix: row.prefix || (idx && idx.prefix) || (con && con.prefix) || "",
        target,
        visible,
        eligible,
        pending,
        stale,
        duplicates,
        evidenceGap,
        arknights,
        closureHits,
        weekly: wk,
        alerts,
      };
    });
    const sum = (key) =>
      cities.reduce((acc, c) => (c[key] == null ? acc : acc + c[key]), 0);
    const known = (key) => cities.some((c) => c[key] != null);
    const totalEligible =
      coverage && coverage.totalEligible != null ? coverage.totalEligible : known("eligible") ? sum("eligible") : null;
    const totalTarget =
      coverage && coverage.totalTarget != null ? coverage.totalTarget : known("target") ? sum("target") : null;
    const overviewVisible = overview
      ? safeInt(overview.counts && overview.counts.visible_stores, null) ??
        (Array.isArray(overview.visible_stores)
          ? overview.visible_stores.length
          : safeInt(overview.visible_stores))
      : null;
    const overviewPending = overview ? safeInt(overview.pending_store_count) : null;
    return {
      version: safeText((index && index.version) || (overview && overview.version) || "", 60),
      cities,
      byId: new Map(cities.map((c) => [c.id, c])),
      totalVisible: known("visible") ? sum("visible") : overviewVisible,
      totalEligible,
      totalTarget,
      totalPending: known("pending") ? sum("pending") : overviewPending,
      totalEvidenceGap: weekly && weekly.totals ? weekly.totals.evidenceGapStores : null,
      totalStale: known("stale") ? sum("stale") : null,
      totalDuplicates: known("duplicates") ? sum("duplicates") : null,
      totalArknights: known("arknights") ? sum("arknights") : null,
    };
  }

  // ---- 渲染工具 ----

  function tag(text, cls = "") {
    return `<span class="tag ${cls}">${esc(text)}</span>`;
  }

  function sourceLink(source) {
    if (!source || !safeUrl(source.url)) return "";
    return `<a class="btn" href="${esc(safeUrl(source.url))}" target="_blank" rel="noopener noreferrer">查看来源</a>`;
  }

  function issueLabels(issue) {
    return (issue && issue.labels ? issue.labels : []).map((l) => (typeof l === "string" ? { name: l } : l));
  }

  function issueTypeFromLabels(issue) {
    const names = issueLabels(issue).map((l) => l && l.name);
    if (names.includes("type/new-store")) return "new-store";
    if (names.includes("type/update")) return "update-store";
    if (names.includes("type/observation")) return "observation";
    if (names.includes("type/closure") || names.includes("type/move")) return "closure-move";
    const title = safeText(issue && issue.title, 120);
    if (title.startsWith("[新增门店]")) return "new-store";
    if (title.startsWith("[信息修正]")) return "update-store";
    if (title.startsWith("[目击记录]")) return "observation";
    if (title.startsWith("[闭店/搬迁]")) return "closure-move";
    return "";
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
    if (labels.some((l) => l.name === "risk/duplicate") && !labels.some((l) => l.name === "help/duplicate-check")) {
      hints.push("被自动标记为重复风险，需要人工确认是否重复");
    }
    if (labels.some((l) => l.name === "help/freshness-check")) hints.push("信息可能过期，需要更新");
    if (labels.some((l) => l.name === "help/need-confirmation")) hints.push("等待有人顺手确认");
    const type = issueTypeFromLabels(issue);
    const href = safeUrl(issue.html_url) || `${CFG.repoUrl}/issues`;
    return `
      <article class="card" data-issue-number="${esc(safeText(issue.number, 20))}">
        <div class="card-top">
          <h3>${esc(safeText(issue.title, 120) || "（无标题）")}</h3>
          <span class="card-meta">#${esc(safeText(issue.number, 20))}</span>
        </div>
        <div class="tag-row">${labelTags || tag("等待自动检查", "muted-tag")}${
          type ? tag(`投稿类型：${TYPE_LABELS[type]}`, "warn") : ""
        }</div>
        <p class="card-text">${esc(hints.join(" · ") || "可以打开 Issue 查看结构化字段与来源。")}</p>
        <div class="card-meta">${age == null ? "" : `${age} 天前提交`} · 公开 Issue</div>
        <div class="card-actions">
          <a class="btn primary" href="${esc(href)}" target="_blank" rel="noopener noreferrer">去 GitHub 查看/确认</a>
          ${
            type
              ? `<a class="btn" href="${esc(contributeUrl({ type }))}">网页投稿入口整理</a>`
              : ""
          }
        </div>
        <p class="card-note">最终提交与处理以 GitHub Issue 为准；网页入口只整理字段，不自动写入。</p>
      </article>`;
  }

  function pendingStoreCard(store) {
    const sources = Array.isArray(store.sources) ? store.sources : [];
    const source = sources.find((s) => s && safeUrl(s.url)) || null;
    const tags = [
      tag(VERIFY[store.verification] || safeText(store.verification, 40), "warn"),
      tag(LEVEL[store.arknights_level] || safeText(store.arknights_level, 40)),
      ...(Array.isArray(store.product_types) ? store.product_types : []).map((p) => tag(PRODUCT[p] || safeText(p, 20))),
    ].join("");
    const age = daysAgo(store.last_verified_at);
    const city = safeCityId(store.city);
    const storeId = safeStoreId(store.id);
    const cityName = safeText(store.city_name, 20);
    const name = safeText(store.name, 120) || "（未命名门店）";
    return `
      <article class="card" data-store-id="${esc(storeId)}">
        <div class="card-top">
          <h3>${esc(name)}</h3>
          <span class="card-meta">${esc(safeText(store.id, 60))}</span>
        </div>
        <div class="tag-row">${tags}</div>
        <p class="card-text">${esc(safeText(store.mall, 120))}${store.floor ? " · " + esc(safeText(store.floor, 60)) : ""}<br />${esc(safeText(store.address, 200))}</p>
        <p class="card-text">${esc(safeText(store.notes, 240))}</p>
        <div class="card-meta">${esc(fmtNum(safeInt(store.source_count, (store.sources || []).length) ?? 0))} 条来源 · ${
          age == null ? "日期未知" : age <= 0 ? "今天核对" : `${age} 天前核对`
        }</div>
        <div class="card-actions">
          ${sourceLink(source)}
          <a class="btn accent" href="${esc(contributeUrl({ city, type: "update-store", store: storeId }))}">网页：补充/修正</a>
          <a class="btn accent" href="${esc(contributeUrl({ city, type: "observation", store: storeId }))}">网页：目击记录</a>
          <a class="btn accent" href="${esc(contributeUrl({ city, type: "closure-move", store: storeId }))}">网页：闭店/搬迁</a>
          <a class="btn" href="${esc(issueFormLink("update-store.yml", `[信息修正] ${name}`, { cityName, storeId }))}" target="_blank" rel="noopener noreferrer">GitHub 补充第二来源</a>
          <a class="btn" href="${esc(issueFormLink("observation.yml", `[目击记录] ${name}`, { cityName, storeId }))}" target="_blank" rel="noopener noreferrer">GitHub 我也见过</a>
          <a class="btn" href="${esc(issueFormLink("closure-move.yml", `[闭店/搬迁] ${name}`, { cityName, storeId }))}" target="_blank" rel="noopener noreferrer">GitHub 已搬迁/闭店</a>
        </div>
        <p class="card-note">不确定也是正常选项，可以直接跳过，不需要解释。GitHub 表单提交需登录 GitHub 账号，内容公开可见、不匿名；隐私确认须本人手动勾选。</p>
      </article>`;
  }

  function publishedCard(store) {
    const city = safeCityId(store.city);
    const storeId = safeStoreId(store.id);
    const cityName = safeText(store.city_name, 20);
    const name = safeText(store.name, 120) || "（未命名门店）";
    const tags = [
      tag(VERIFY[store.verification] || safeText(store.verification, 40), store.verification === "corroborated" ? "good" : ""),
      tag(LEVEL[store.arknights_level] || safeText(store.arknights_level, 40)),
      tag(STATUS[store.status] || safeText(store.status, 20)),
    ].join("");
    const detailUrl = storeId ? `${CFG.repoUrl}/blob/main/data/stores/${encodeURIComponent(storeId)}.json` : "";
    return `
      <article class="card" data-store-id="${esc(storeId)}">
        <div class="card-top">
          <h3>${esc(name)}</h3>
          <span class="card-meta">${esc(safeText(store.id, 60))}</span>
        </div>
        <div class="tag-row">${tags}</div>
        <p class="card-text">${esc(safeText(store.mall, 120))}${store.floor ? " · " + esc(safeText(store.floor, 60)) : ""}<br />${esc(safeText(store.address, 200))}</p>
        <div class="card-meta">${esc(fmtNum(safeInt(store.source_count)))} 条来源 · ${esc(fmtNum(safeInt(store.observation_count)))} 条目击 · 最近核对 ${esc(fmtDate(store.last_verified_at))}</div>
        <div class="card-actions">
          ${detailUrl ? `<a class="btn" href="${esc(detailUrl)}" target="_blank" rel="noopener noreferrer">查看数据文件</a>` : ""}
          <a class="btn accent" href="${esc(contributeUrl({ city, type: "update-store", store: storeId }))}">网页：纠错/补充</a>
          <a class="btn accent" href="${esc(contributeUrl({ city, type: "observation", store: storeId }))}">网页：目击记录</a>
          <a class="btn" href="${esc(issueFormLink("update-store.yml", `[信息修正] ${name}`, { cityName, storeId }))}" target="_blank" rel="noopener noreferrer">GitHub 纠错/补充</a>
        </div>
      </article>`;
  }

  // ---- 渲染：城市进度 ----

  function renderCityAlerts(city) {
    return (city.alerts || []).map((a) => tag(a.label, a.tone)).join("");
  }

  function renderCityGrid(model, selectedCity = "all") {
    const cities = model && Array.isArray(model.cities) ? model.cities : [];
    if (cities.length === 0) {
      return `<p class="empty">多城进度数据暂未读取到。本地待核实门店、公开 Issue 与 GitHub 入口仍可正常使用。</p>`;
    }
    return cities
      .map((city) => {
        const selected = selectedCity === city.id;
        const cityName = safeText(city.name, 20);
        const label = `公开 ${fmtNum(city.visible)}，核实营业 ${fmtNum(city.eligible)}，目标 ${fmtNum(city.target)}`;
        return `
          <article class="city-card${selected ? " selected" : ""}" data-city-card="${esc(city.id)}" aria-label="${esc(cityName)}：${esc(label)}">
            <div class="city-card-head">
              <h3>${esc(cityName)}</h3>
              <span class="city-card-prefix">${esc(city.prefix || city.id)}</span>
            </div>
            <div class="city-metrics">
              <div class="city-metric visible"><b>${esc(fmtNum(city.visible))}</b><span>地图公开</span></div>
              <div class="city-metric eligible"><b>${esc(fmtNum(city.eligible))}</b><span>核实营业</span></div>
              <div class="city-metric target"><b>${esc(fmtNum(city.target))}</b><span>目标</span></div>
            </div>
            <div class="city-alerts" aria-label="复核提示">${renderCityAlerts(city)}</div>
            <div class="city-card-actions">
              <button type="button" class="btn small city-select-btn" data-select-city="${esc(city.id)}" data-focus-key="city-select-${esc(city.id)}" aria-pressed="${selected ? "true" : "false"}">${selected ? "已选择该城" : "查看该城门店"}</button>
              <a class="btn small accent" data-focus-key="city-contribute-${esc(city.id)}" href="${esc(contributeUrl({ city: city.id, type: "new-store" }))}">网页投稿：${esc(TYPE_LABELS["new-store"])}</a>
            </div>
          </article>`;
      })
      .join("");
  }

  function summarizeModel(model, selectedCity = "all") {
    if (!model) {
      return { version: "—", visible: null, eligible: null, target: null, pending: null, arknights: null, title: "" };
    }
    if (selectedCity !== "all" && model.byId && model.byId.has(selectedCity)) {
      const c = model.byId.get(selectedCity);
      return {
        version: model.version || "—",
        visible: c.visible,
        eligible: c.eligible,
        target: c.target,
        pending: c.pending,
        arknights: c.arknights,
        title: c.name,
      };
    }
    return {
      version: model.version || "—",
      visible: model.totalVisible,
      eligible: model.totalEligible,
      target: model.totalTarget,
      pending: model.totalPending,
      arknights: model.totalArknights,
      title: "",
    };
  }

  // ---- 渲染：每周复核周报 ----

  function weeklyStat(label, value) {
    return `<div class="weekly-stat"><b>${esc(fmtNum(value))}</b><span>${esc(label)}</span></div>`;
  }

  function renderWeeklyBody(weekly, cityModel = null, selectedCity = "all") {
    if (!weekly) {
      const fallback =
        cityModel && cityModel.cities && cityModel.cities.length
          ? `<div class="weekly-city-list">${(selectedCity === "all"
              ? cityModel.cities
              : cityModel.cities.filter((c) => c.id === selectedCity)
            )
              .map(
                (c) => `
              <div class="weekly-city-row">
                <strong>${esc(c.name)}</strong>
                <div class="tag-row">${renderCityAlerts(c)}</div>
              </div>`
              )
              .join("")}</div>`
          : "";
      return `
        <p class="empty">尚未读取到已发布的每周复核周报 JSON；网页不主动请求未发布的周报私有文件。周报由 GitHub Actions 每周一北京时间 09:00 只读运行，结果写入 Job Summary 并上传 14 天 artifact，需人工逐店核验；可点击上方“查看 Actions 周报”。以下仅展示统计汇总中的提示，缺证需等周报发布。</p>
        ${fallback}`;
    }
    const t = weekly.totals || {};
    const modeText = MODE_LABEL[weekly.mode] || "模式未知";
    const staleDays = weekly.rules && weekly.rules.staleDays != null ? ` · 过期口径 >${weekly.rules.staleDays} 天` : "";
    const rows = (weekly.cities || []).filter((c) => selectedCity === "all" || c.id === selectedCity);
    const cityList = rows.length
      ? `<div class="weekly-city-list">${rows
          .map((c) => {
            const tags = [
              tag(`现有 ${fmtNum(c.total)} / 目标 ${fmtNum(c.target)}`),
              tag(`过期 ${fmtNum(c.stale)}`, c.stale > 0 ? "warn" : "good"),
              ...(c.staleWarn > 0 ? [tag(`临近过期 ${c.staleWarn}`, "warn")] : []),
              tag(`缺证 ${fmtNum(c.evidenceGap)}`, c.evidenceGap > 0 ? "warn" : "good"),
              tag(`需人工 ${fmtNum(c.manualCheck)}`, c.manualCheck > 0 ? "warn" : "good"),
              ...(c.closureHits > 0 ? [tag(`闭店/搬迁词 ${c.closureHits}`, "danger")] : []),
              ...(c.targetGap > 0 ? [tag(`目标缺口 ${c.targetGap}`, "muted-tag")] : []),
            ].join("");
            return `
              <div class="weekly-city-row">
                <strong>${esc(c.name || c.id)}${c.prefix ? `（${esc(c.prefix)}）` : ""}</strong>
                <div class="tag-row">${tags}</div>
              </div>`;
          })
          .join("")}</div>`
      : `<p class="empty">周报中没有该城市的记录。</p>`;
    return `
      <div class="weekly-meta">
        ${tag(`生成 ${fmtDate(weekly.generatedAt)}`)}
        ${tag(`模式：${modeText}`)}
        ${tag(weekly.readOnly ? "只读报告" : "报告", "warn")}
        ${staleDays ? tag(staleDays.trim()) : ""}
      </div>
      <div class="weekly-summary">
        ${weeklyStat("契约内门店", t.storesInContract)}
        ${weeklyStat("过期门店", t.staleStores)}
        ${weeklyStat("临近过期", t.staleWarnStores)}
        ${weeklyStat("证据缺失", t.evidenceGapStores)}
        ${weeklyStat("需人工核实", t.manualCheckStores)}
        ${weeklyStat("闭店/搬迁关键词", t.closureKeywordStores)}
        ${weeklyStat("可操作核实项", t.actionsTotal)}
      </div>
      ${cityList}
      <p class="weekly-note">周报仅提示“待核实”，不自动认定闭店/搬迁，不自动改数据、建 Issue 或发布；具体门店明细见 Actions artifact。</p>`;
  }

  // ---- 筛选 ----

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

  function matchesQuickType(item, typeFilter) {
    if (typeFilter === "all") return true;
    if (item.kind !== "issue") return false;
    return issueTypeFromLabels(item.issue) === typeFilter;
  }

  function selectQuickItems({ issues = [], stores = [], filter = "all", typeFilter = "all" } = {}) {
    const issueItems = (Array.isArray(issues) ? issues : []).filter((issue) => {
      const names = issueLabels(issue).map((l) => l.name);
      return (
        names.some((n) => ["status/community-reported", "status/ready"].includes(n)) ||
        names.some((n) => n.startsWith("help/") || n.startsWith("risk/"))
      );
    });
    const items = [];
    for (const issue of issueItems) items.push({ kind: "issue", issue });
    for (const store of Array.isArray(stores) ? stores : []) items.push({ kind: "store", store });
    const typeFiltered = items.filter((item) => matchesQuickType(item, typeFilter));
    const filtered = typeFiltered.filter((item) => matchesQuick(item, filter));
    const count = (filterKey) => typeFiltered.filter((item) => matchesQuick(item, filterKey)).length;
    const typeCount = (typeKey) =>
      items.filter((item) => matchesQuickType(item, typeKey)).length;
    return {
      items: filtered,
      counts: {
        all: count("all"),
        "need-source": count("need-source"),
        "need-confirmation": count("need-confirmation"),
        freshness: count("freshness"),
        duplicate: count("duplicate"),
      },
      typeCounts: {
        all: items.length,
        "new-store": typeCount("new-store"),
        "update-store": typeCount("update-store"),
        observation: typeCount("observation"),
        "closure-move": typeCount("closure-move"),
      },
    };
  }

  // ---- 状态与 DOM 渲染 ----

  function cityModel() {
    return buildCityModel({
      index: state.cityIndex,
      coverage: state.coverage,
      contract: state.cityContract,
      weekly: state.weekly,
      overview: state.overview,
    });
  }

  function setText(id, text) {
    const el = $(id);
    if (el) el.textContent = String(text == null ? "" : text);
  }

  function setHidden(id, hidden) {
    const el = $(id);
    if (el) el.hidden = hidden;
  }

  function pendingStores() {
    const all = state.pending && Array.isArray(state.pending.stores) ? state.pending.stores : [];
    if (state.selectedCity === "all") return all;
    return all.filter((s) => safeCityId(s && s.city) === state.selectedCity);
  }

  function captureFocus() {
    if (typeof document === "undefined" || !document.activeElement) return null;
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    return {
      id: el.id || "",
      key: el.getAttribute ? el.getAttribute("data-focus-key") || "" : "",
    };
  }

  function restoreFocus(anchor) {
    if (!anchor || typeof document === "undefined") return;
    let target = null;
    if (anchor.key) {
      const nodes = document.querySelectorAll("[data-focus-key]");
      for (const node of nodes) {
        if (node.getAttribute("data-focus-key") === anchor.key) {
          target = node;
          break;
        }
      }
    }
    if (!target && anchor.id) target = document.getElementById(anchor.id);
    if (target && document.activeElement !== target && typeof target.focus === "function") {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }
  }

  function withFocus(fn) {
    const anchor = captureFocus();
    fn();
    restoreFocus(anchor);
  }

  function renderSelect(model) {
    const select = $("city-select");
    if (!select) return;
    const cities = model && model.cities ? model.cities : [];
    const options = [`<option value="all">全部城市${cities.length ? `（${cities.length} 城）` : ""}</option>`]
      .concat(cities.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`))
      .join("");
    const current = state.selectedCity === "all" || cities.some((c) => c.id === state.selectedCity) ? state.selectedCity : "all";
    state.selectedCity = current;
    select.innerHTML = options;
    select.value = current;
  }

  function renderCityStatus(model) {
    const el = $("city-status");
    if (!el) return;
    const summary = summarizeModel(model, state.selectedCity);
    if (!model || !model.cities.length) {
      el.textContent = "多城进度数据暂未读取到；本地待核实门店、公开 Issue 与 GitHub 入口仍可正常使用。";
      return;
    }
    if (state.selectedCity !== "all" && model.byId.has(state.selectedCity)) {
      const c = model.byId.get(state.selectedCity);
      el.textContent = `${c.name}：地图公开 ${fmtNum(c.visible)} 家 · 核实营业 ${fmtNum(c.eligible)} 家 · 目标 ${fmtNum(c.target)} 家 · 方舟相关 ${fmtNum(c.arknights)} 家（单独计数，不参与核实营业口径） · 待核 ${fmtNum(c.pending)} · 缺证 ${fmtNum(c.evidenceGap)} · 过期 ${fmtNum(c.stale)} · ${DUPLICATE_HINT_LABEL} ${fmtNum(c.duplicates)}（含已核实分店，非待办）`;
      return;
    }
    el.textContent = `共 ${model.cities.length} 城 · 地图公开 ${fmtNum(model.totalVisible)} 家 · 核实营业 ${fmtNum(model.totalEligible)} 家 · 目标合计 ${fmtNum(model.totalTarget)} 家 · 方舟相关 ${fmtNum(model.totalArknights)} 家（单独计数） · 待核 ${fmtNum(model.totalPending)}`;
    void summary;
  }

  function renderCities() {
    const model = cityModel();
    renderSelect(model);
    const grid = $("city-progress");
    if (grid) grid.innerHTML = renderCityGrid(model, state.selectedCity);
    renderCityStatus(model);
    return model;
  }

  function renderStats(model) {
    const summary = summarizeModel(model, state.selectedCity);
    setText("stat-version", summary.version ? String(summary.version).split("-")[0] : "—");
    setText("stat-visible", fmtNum(summary.visible));
    setText("stat-eligible", fmtNum(summary.eligible));
    setText("stat-target", fmtNum(summary.target));
    setText("stat-pending", fmtNum(summary.pending));
    setText("stat-arknights", fmtNum(summary.arknights));
    setText("stat-issues", state.issues.length);
    for (const el of document.querySelectorAll(".skeleton-text")) el.classList.remove("skeleton-text");
    const repoLink = $("repo-link");
    if (repoLink) repoLink.href = CFG.repoUrl;
    const footerRepo = $("footer-repo");
    if (footerRepo) footerRepo.href = CFG.repoUrl;
    const heroContribute = $("hero-contribute");
    if (heroContribute) {
      heroContribute.href = contributeUrl({
        city: state.selectedCity === "all" ? "" : state.selectedCity,
        type: "new-store",
      });
    }
    const bar = $("freshness-bar");
    const cityScoped = state.selectedCity !== "all" && model && model.byId && model.byId.has(state.selectedCity);
    if (bar) {
      let pills;
      if (cityScoped) {
        const c = model.byId.get(state.selectedCity);
        pills = [
          ["地图公开", fmtNum(c.visible)],
          ["核实营业", fmtNum(c.eligible)],
          ["目标", fmtNum(c.target)],
          ["待核", fmtNum(c.pending)],
          ["缺证", fmtNum(c.evidenceGap)],
          ["过期", fmtNum(c.stale)],
          [DUPLICATE_HINT_LABEL, fmtNum(c.duplicates)],
        ];
      } else {
        const freshness = parseFreshness(state.overview && state.overview.freshness);
        pills = [
          ["地图公开", fmtNum(summary.visible)],
          ["核实营业", fmtNum(summary.eligible)],
          ["目标合计", fmtNum(summary.target)],
          ["近 7 天", freshness.recent + freshness.recent_intel],
          ["8～30 天", freshness.confirm_before_visit],
          ["历史信息", freshness.historical],
          ["待核实门店", fmtNum(summary.pending)],
        ];
      }
      bar.innerHTML = pills
        .map(([label, value]) => `<span class="freshness-pill">${esc(label)} <strong>${esc(value)}</strong></span>`)
        .join("");
    }
    const freshnessNote = $("freshness-note");
    if (freshnessNote) freshnessNote.hidden = Boolean(cityScoped);
  }

  function renderSkeletons() {
    const cards = (count) =>
      Array.from({ length: count })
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
    if ($("quick-list")) $("quick-list").innerHTML = cards(4);
    if ($("source-list")) $("source-list").innerHTML = cards(2);
    if ($("duplicate-list")) $("duplicate-list").innerHTML = cards(1);
    if ($("published-list")) $("published-list").innerHTML = cards(3);
  }

  function renderQuick() {
    const stores = pendingStores();
    const selected = selectQuickItems({
      issues: state.issues,
      stores,
      filter: state.quickFilter,
      typeFilter: state.quickTypeFilter,
    });
    const quickFilters = $("quick-filters");
    if (quickFilters) {
      for (const btn of quickFilters.querySelectorAll("button[data-filter]")) {
        btn.dataset.count = String(selected.counts[btn.dataset.filter] ?? 0);
        const active = btn.dataset.filter === state.quickFilter;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }
    const typeFilters = $("quick-type-filters");
    if (typeFilters) {
      for (const btn of typeFilters.querySelectorAll("button[data-type-filter]")) {
        btn.dataset.count = String(selected.typeCounts[btn.dataset.typeFilter] ?? 0);
        const active = btn.dataset.typeFilter === state.quickTypeFilter;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      }
    }
    const list = $("quick-list");
    if (list) {
      list.innerHTML = selected.items
        .map((item) => (item.kind === "issue" ? issueCard(item.issue) : pendingStoreCard(item.store)))
        .join("");
    }
    setHidden("quick-empty", selected.items.length > 0);
    const cityText =
      state.selectedCity === "all"
        ? "全部城市"
        : (cityModel().byId.get(state.selectedCity) || { name: state.selectedCity }).name;
    setText(
      "quick-note",
      `当前范围：${cityText} · 处理筛选：${state.quickFilter === "all" ? "全部" : state.quickFilter} · 投稿类型：${
        state.quickTypeFilter === "all" ? "全部类型" : TYPE_LABELS[state.quickTypeFilter] || state.quickTypeFilter
      } · 显示 ${selected.items.length} 项（类型内共 ${selected.counts.all} 项）。本地待核实门店仅在选择“全部类型”时展示；GitHub 读取失败时会自动降级只显示本地数据。`
    );
  }

  function renderSources() {
    const stores = pendingStores();
    const list = $("source-list");
    if (list) list.innerHTML = stores.slice(0, 8).map(pendingStoreCard).join("");
    setHidden("source-empty", stores.length > 0);
  }

  function renderDuplicatePanel({ issues = [], totalDuplicates = null } = {}) {
    const dupIssues = (Array.isArray(issues) ? issues : []).filter((issue) =>
      issueLabels(issue).some((l) => ["risk/duplicate", "help/duplicate-check"].includes(l.name))
    );
    const hasHint = totalDuplicates != null && totalDuplicates > 0;
    const issueCards = dupIssues.slice(0, 6).map(issueCard).join("");
    const hintCard = hasHint
      ? `<article class="card" data-duplicate-hint="true">
          <div class="card-top"><h3>${esc(DUPLICATE_HINT_LABEL)}：原始 ${esc(fmtNum(totalDuplicates))} 对</h3><span class="card-meta">仅汇总数 · 非待办</span></div>
          <p class="card-text">${esc(DUPLICATE_HINT_NOTE)}</p>
        </article>`
      : "";
    const parts = [];
    if (issueCards) parts.push(issueCards);
    if (hintCard) {
      if (issueCards) parts.push(`<p class="card-note">${esc(DUPLICATE_ISSUE_HINT_NOTE)}</p>`);
      parts.push(hintCard);
    }
    return { html: parts.join(""), hasItems: dupIssues.length > 0 || hasHint, issueCount: dupIssues.length, hasHint };
  }

  function renderDuplicates() {
    const model = cityModel();
    const panel = renderDuplicatePanel({ issues: state.issues, totalDuplicates: model.totalDuplicates });
    const list = $("duplicate-list");
    if (list) list.innerHTML = panel.html;
    setHidden("duplicate-empty", panel.hasItems);
  }

  function publishedStoresForView() {
    if (state.selectedCity !== "all") {
      if (state.cityDetail && state.cityDetailId === state.selectedCity && Array.isArray(state.cityDetail.stores)) {
        return state.cityDetail.stores;
      }
      return [];
    }
    if (state.overview && Array.isArray(state.overview.visible_stores)) return state.overview.visible_stores;
    return [];
  }

  function renderPublished() {
    const stores = publishedStoresForView().filter((s) => {
      if (state.publishedFilter === "all") return true;
      return s && s.arknights_level === state.publishedFilter;
    });
    const list = $("published-list");
    if (list) list.innerHTML = stores.map(publishedCard).join("");
    setHidden("published-empty", stores.length > 0);
    const note = $("published-note");
    if (note) {
      let text = "";
      let show = false;
      if (state.selectedCity !== "all") {
        show = true;
        if (state.cityDetailError) {
          text = "该城市公开数据包暂时读取失败，已保留本地待核实门店与 GitHub 入口；请稍后重试或直接打开 GitHub。";
        } else if (state.cityDetailEmpty) {
          text =
            "该城市当前没有进入正式地图的公开门店（公开数量为 0）。按正式契约，公开数量为 0 的城市不生成城市包，本页不会请求该文件；若该城市公开数据包暂时读取失败，请稍后重试或直接打开 GitHub。";
        } else if (state.cityDetailId !== state.selectedCity || state.cityDetail == null) {
          text = "正在读取该城市公开门店…";
        } else if (!stores.length) {
          text = "该城市当前没有进入正式地图的公开门店（或公开数量为 0）。待核/未公开记录不在此列表展示。";
        } else {
          text = `当前显示 ${stores.length} 家公开门店（来自该城市公开数据包）。`;
        }
      } else if (state.overview && Array.isArray(state.overview.visible_stores)) {
        show = true;
        text = "未选择具体城市时，展示本地协作台快照中的上海公开门店；选择城市可读取对应公开城市包（无公开数据时保持空列表，不报错）。";
      }
      note.textContent = text;
      note.hidden = !show;
    }
  }

  function renderSubmitLinks() {
    const wrap = $("submit-links");
    if (!wrap) return;
    const model = cityModel();
    const city = state.selectedCity !== "all" && model.byId.has(state.selectedCity) ? state.selectedCity : "";
    const cityName = city && model.byId.get(city) ? model.byId.get(city).name : "";
    wrap.innerHTML = TYPE_ORDER.map(
      (type) => `
        <article class="submit-item" data-submit-type="${esc(type)}">
          <h3><svg class="icon" aria-hidden="true" focusable="false"><use href="#${esc(TYPE_ICONS[type])}"></use></svg>${esc(TYPE_LABELS[type])}</h3>
          <p>${esc(TYPE_DESC[type])}</p>
          <div class="card-actions">
            <a class="btn accent" href="${esc(contributeUrl({ city, type }))}">打开网页投稿入口</a>
            <a class="btn" href="${esc(issueFormLink(TEMPLATE_BY_TYPE[type], TYPE_LABELS[type], { cityName }))}" target="_blank" rel="noopener noreferrer">直接去 GitHub 表单</a>
          </div>
        </article>`
    ).join("");
  }

  function renderWeekly() {
    const body = $("weekly-body");
    if (!body) return;
    const model = cityModel();
    body.innerHTML = renderWeeklyBody(state.weekly, model, state.selectedCity);
  }

  function renderAll() {
    const model = renderCities();
    renderStats(model);
    renderQuick();
    renderSources();
    renderDuplicates();
    renderPublished();
    renderWeekly();
    renderSubmitLinks();
  }

  function bindFilters() {
    const quickFilters = $("quick-filters");
    if (quickFilters) {
      quickFilters.addEventListener("click", (event) => {
        const btn = event.target.closest("button[data-filter]");
        if (!btn) return;
        state.quickFilter = QUICK_FILTERS.includes(btn.dataset.filter) ? btn.dataset.filter : "all";
        renderQuick();
      });
    }
    const typeFilters = $("quick-type-filters");
    if (typeFilters) {
      typeFilters.addEventListener("click", (event) => {
        const btn = event.target.closest("button[data-type-filter]");
        if (!btn) return;
        const value = btn.dataset.typeFilter;
        state.quickTypeFilter = value === "all" || TYPE_ORDER.includes(value) ? value : "all";
        renderQuick();
      });
    }
    const publishedFilters = $("published-filters");
    if (publishedFilters) {
      publishedFilters.addEventListener("click", (event) => {
        const btn = event.target.closest("button[data-filter]");
        if (!btn) return;
        state.publishedFilter = btn.dataset.filter || "all";
        for (const el of publishedFilters.querySelectorAll("button")) {
          const active = el === btn;
          el.classList.toggle("active", active);
          el.setAttribute("aria-pressed", active ? "true" : "false");
        }
        renderPublished();
      });
    }
    const citySelect = $("city-select");
    if (citySelect) {
      citySelect.addEventListener("change", () => {
        selectCity(citySelect.value);
      });
    }
    const cityGrid = $("city-progress");
    if (cityGrid) {
      cityGrid.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-select-city]");
        if (!btn) return;
        const id = safeCityId(btn.dataset.selectCity);
        if (!id) return;
        selectCity(state.selectedCity === id ? "all" : id);
      });
    }
  }

  function selectCity(value) {
    const id = value === "all" ? "all" : safeCityId(value);
    const model = cityModel();
    state.selectedCity = id && (id === "all" || model.byId.has(id)) ? id : "all";
    withFocus(() => {
      renderCities();
      renderStats(cityModel());
      renderQuick();
      renderSources();
      renderWeekly();
      renderSubmitLinks();
      renderPublished();
    });
    loadCityDetail(state.selectedCity);
  }

  async function loadCityDetail(cityId) {
    const seq = ++state.cityDetailSeq;
    if (!cityId || cityId === "all") {
      state.cityDetail = null;
      state.cityDetailId = "";
      state.cityDetailError = "";
      state.cityDetailEmpty = false;
      renderPublished();
      return;
    }
    const model = cityModel();
    const city = model.byId.get(cityId) || null;
    state.cityDetail = null;
    state.cityDetailId = cityId;
    state.cityDetailError = "";
    state.cityDetailEmpty = false;
    // 正式契约：manifest 只为有公开门店的城市生成城市包（count > 0）。
    // count 为 0 的城市不在 web-map-data/cities/ 中，直接展示空态，不发起必然 404 的请求。
    if (city && city.visible === 0) {
      state.cityDetailEmpty = true;
      renderPublished();
      return;
    }
    const cached = state.cityPkgCache.get(cityId);
    if (cached) {
      if (seq !== state.cityDetailSeq) return;
      if (cached.ok) state.cityDetail = { stores: cached.stores };
      else state.cityDetailError = cached.error;
      renderPublished();
      return;
    }
    renderPublished();
    let inflight = state.cityPkgInflight.get(cityId);
    if (!inflight) {
      inflight = (async () => {
        try {
          const pkg = await fetchJson(`web-map-data/cities/${cityId}.json`);
          if (!pkg || typeof pkg !== "object" || pkg.city !== cityId || !Array.isArray(pkg.stores)) {
            throw new Error("城市公开包格式无效");
          }
          const result = { ok: true, stores: pkg.stores };
          state.cityPkgCache.set(cityId, result);
          return result;
        } catch (err) {
          const result = { ok: false, error: String((err && err.message) || err) };
          state.cityPkgCache.set(cityId, result);
          console.warn("无法读取城市公开包，已保留本地数据", err);
          return result;
        } finally {
          state.cityPkgInflight.delete(cityId);
        }
      })();
      state.cityPkgInflight.set(cityId, inflight);
    }
    const result = await inflight;
    if (seq !== state.cityDetailSeq || state.selectedCity !== cityId) return;
    if (result.ok) {
      state.cityDetail = { stores: result.stores };
      state.cityDetailError = "";
    } else {
      state.cityDetail = null;
      state.cityDetailError = result.error;
    }
    renderPublished();
  }

  // ---- 数据读取 ----

  async function fetchJson(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`${url} -> ${res.status}`);
    return res.json();
  }

  async function fetchOptional(url) {
    try {
      return await fetchJson(url);
    } catch {
      return null;
    }
  }

  async function fetchFirst(candidates) {
    for (const url of candidates) {
      const value = await fetchOptional(url);
      if (value) return value;
    }
    return null;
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
      const [owner = "", repoName = ""] = String(CFG.repo || "").split("/");
      const res = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues?state=open&per_page=100&sort=updated&direction=desc`,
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
      state.issuesError = String((err && err.message) || err);
      return [];
    }
  }

  function isHttpPage() {
    const loc = root && root.location;
    return Boolean(loc && (loc.protocol === "http:" || loc.protocol === "https:"));
  }

  async function main() {
    bindFilters();
    renderSkeletons();
    const [overviewRes, pendingRes] = await Promise.allSettled([
      fetchJson("data/overview.json"),
      fetchJson("data/pending.json"),
    ]);
    if (overviewRes.status === "fulfilled") state.overview = overviewRes.value;
    if (pendingRes.status === "fulfilled") state.pending = pendingRes.value;
    const coreError =
      (overviewRes.status === "rejected" && overviewRes.reason) ||
      (pendingRes.status === "rejected" && pendingRes.reason) ||
      null;

    // 正式契约：data/coverage.json 与 web-map-data/index.json 是公开同站数据。
    const [coverageRaw, indexRaw] = await Promise.all([
      fetchOptional("data/coverage.json"),
      fetchOptional("web-map-data/index.json"),
    ]);
    state.coverage = parseCoverage(coverageRaw);
    state.cityIndex = parseCityIndex(indexRaw);
    // data/cities.json 不在 Pages 发布白名单中：正常状态只使用 coverage/index；
    // 仅在本地预览/测试（非 http(s)）且两个正式契约文件都缺失时才尝试本地回退。
    let contractRaw = null;
    if (!isHttpPage() && !state.coverage && !state.cityIndex) contractRaw = await fetchOptional("data/cities.json");
    state.cityContract = parseCityContract(contractRaw);
    // 周报私有 JSON 不会发布到 Pages；在 http(s) 页面（生产 Pages）不主动请求这些不存在的文件。
    // 仅本地无 origin 的预览/测试环境保留读取本地周报候选文件的能力。
    const weeklyRaw = isHttpPage() ? null : await fetchFirst(WEEKLY_CANDIDATES);
    state.weekly = parseWeekly(weeklyRaw);

    state.issues = await fetchIssues();
    state.loading = false;
    setHidden("loading-note", true);
    if (coreError) {
      const banner = $("error-banner");
      if (banner) {
        banner.hidden = false;
        banner.textContent =
          "无法读取协作台基础数据文件，请确认已运行 npm run build 并部署 review/。" +
          String((coreError && coreError.message) || coreError);
      }
    }
    if (state.issuesError) {
      const notice = $("notice-banner");
      if (notice) {
        notice.hidden = false;
        notice.textContent =
          "GitHub Issues 暂时读取失败（可能受未认证 API 限额影响）；本地待核实门店、城市进度与每周复核提示仍可正常使用，并保留原 GitHub 外链。";
      }
    }
    renderAll();
    if (state.selectedCity !== "all") loadCityDetail(state.selectedCity);
  }

  // 纯函数测试钩子（浏览器无副作用；不暴露任何写操作）。
  const ArkHub = {
    esc,
    safeUrl,
    safeText,
    safeInt,
    fmtDate,
    daysAgo,
    parseCityContract,
    parseCityIndex,
    parseCoverage,
    parseFreshness,
    parseWeekly,
    buildCityModel,
    renderCityGrid,
    renderCityAlerts,
    renderWeeklyBody,
    renderDuplicatePanel,
    issueTypeFromLabels,
    issueFormLink,
    contributeUrl,
    matchesQuick,
    matchesQuickType,
    selectQuickItems,
    summarizeModel,
    pendingStoreCard,
    publishedCard,
    issueCard,
    TYPE_ORDER,
    TYPE_LABELS,
    TEMPLATE_BY_TYPE,
  };
  if (root) root.ArkHub = ArkHub;

  if (typeof document !== "undefined" && typeof fetch === "function") {
    main();
  }
})();
