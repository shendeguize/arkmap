(function () {
  'use strict';

  var OLD_ANCHORS = {
    '#quick': true,
    '#sources': true,
    '#duplicates': true,
    '#published': true,
    '#about': true,
  };

  if (OLD_ANCHORS[location.hash]) {
    location.replace('./hub.html' + location.hash);
    return;
  }

  var LEVEL_LABELS = {
    main: '主营方舟谷',
    many: '方舟谷较多',
    some: '有方舟谷',
    formerly: '曾经有售',
    none: '目前无方舟谷',
    unknown: '方舟相关度待核实',
  };
  var VERIFY_LABELS = {
    'community-reported': '社区反馈（单来源）',
    corroborated: '社区反馈（多来源）',
    reviewed: '已核实',
    published: '已发布',
    dormant: '历史信息',
    disputed: '存在争议',
  };
  var PRODUCT_LABELS = {
    pass: '通行证/通行认证',
    official_goods: '官方周边',
    blind_box: '盲抽/盲盒',
    second_hand: '中古',
    other: '其他',
  };
  var BOX_STATUS_LABELS = {
    on_sale: '已发售',
    preorder: '预售',
    reprint: '再贩',
    announced: '已公布',
    discontinued: '已下架/停售',
    unknown: '状态待确认',
  };
  // 新鲜度统一口径：以北京时间和目击日期为准；旧数据的 freshness 字段仅作日期缺失时的回退。
  var FRESHNESS_LABELS = {
    recent: '当天',
    'recent-intel': '7 日内',
    'confirm-before-visit': '30 日内',
    historical: '历史',
  };
  var BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
  function beijingToday() {
    try {
      return new Date(Date.now() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
    } catch (err) {
      return '';
    }
  }
  function dayNumber(date) {
    if (!DATE_RE.test(date)) return NaN;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) return NaN;
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
  }
  function freshnessLabel(date, fallbackKey) {
    var today = beijingToday();
    var a = dayNumber(date);
    var b = dayNumber(today);
    if (isFinite(a) && isFinite(b)) {
      var days = b - a;
      if (days < 0) days = 0;
      if (days === 0) return '当天';
      if (days <= 7) return '7 日内';
      if (days <= 30) return '30 日内';
      return '历史';
    }
    return FRESHNESS_LABELS[fallbackKey] || '';
  }
  function boxDigitsFromId(id) {
    var m = /(\d+)$/.exec(safeText(id));
    return m ? m[1] : '';
  }
  var SOURCE_TYPE_LABELS = {
    news_article: '新闻/媒体报道',
    web_note: '公开笔记/攻略',
    official_account: '官方账号/商品页',
    official_site: '官方网站',
    map: '地图/地点页',
    player_report: '玩家实拍/投稿',
    maintainer: '维护者整理',
    other: '其他公开来源',
  };

  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + name);
    svg.appendChild(use);
    return svg;
  }

  function safeText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function safeDate(value) {
    var text = safeText(value).slice(0, 10);
    return DATE_RE.test(text) ? text : '';
  }

  function safeHttpUrl(value) {
    var text = safeText(value);
    if (!text) return '';
    try {
      var url = new URL(text);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
      return url.href;
    } catch (err) {
      return '';
    }
  }

  function districtOf(store) {
    var match = /^上海市(.+?区)/.exec(safeText(store.address));
    return match ? match[1] : '';
  }

  // 仅对已逐店核实的“城市 + 完整商场名”做展示分组；映射集中在 guide-data.js，其余名称保持原样。
  function mallGroupLabel(mall, cityId) {
    if (window.ArkData && typeof window.ArkData.mallGroupLabel === 'function') {
      return window.ArkData.mallGroupLabel(mall, cityId);
    }
    var text = safeText(mall);
    return text || '商场待确认';
  }
  function mallFilterLabel(mall, cityId) {
    return mallGroupLabel(mall, cityId);
  }
  function sameMallCompanions(store, stores, cityId) {
    if (window.ArkData && typeof window.ArkData.sameMallCompanions === 'function') {
      return window.ArkData.sameMallCompanions(store, stores, cityId) || [];
    }
    var cid = safeText(cityId);
    if (!cid || !store || !safeText(store.id)) return [];
    if (safeText(store.city) && safeText(store.city) !== cid) return [];
    var canonical = mallFilterLabel(store.mall, cid);
    if (!safeText(store.mall)) return [];
    var seen = Object.create(null);
    var out = [];
    (Array.isArray(stores) ? stores : []).forEach(function (s) {
      if (!s || !safeText(s.id) || s.id === store.id || seen[s.id]) return;
      if (s.city && s.city !== cid) return;
      if (s.status === 'closed') return;
      if (mallFilterLabel(s.mall, cid) !== canonical) return;
      seen[s.id] = true;
      out.push(s);
    });
    return out;
  }
  function peerMallGuideUrl(cityId, mall) {
    var cid = safeText(cityId);
    var label = safeText(mall);
    if (!CITY_ID_RE.test(cid) || !label) return '';
    return '?view=guide&city=' + encodeURIComponent(cid) + '&mall=' + encodeURIComponent(label);
  }
  function canonicalMallFilter(value, stores, cityId) {
    if (window.ArkData && typeof window.ArkData.canonicalMallFilter === 'function') {
      return window.ArkData.canonicalMallFilter(value, stores, cityId);
    }
    var text = safeText(value);
    if (!text) return '';
    var found = '';
    (stores || []).forEach(function (s) {
      var rawMall = safeText(s.mall);
      if (!rawMall) return;
      if (rawMall === text) found = mallFilterLabel(rawMall, cityId);
      else if (mallFilterLabel(rawMall, cityId) === text) found = text;
    });
    return found;
  }
  function canonicalGuideMall(value, stores, cityId) {
    if (window.ArkData && typeof window.ArkData.canonicalGuideMall === 'function') {
      return window.ArkData.canonicalGuideMall(value, stores, cityId);
    }
    var text = safeText(value);
    if (!text) return '';
    var found = '';
    (stores || []).forEach(function (s) {
      var rawMall = safeText(s && s.mall);
      if (!rawMall) return;
      var label = mallFilterLabel(rawMall, cityId);
      if (rawMall === text || label === text) found = label;
    });
    return found;
  }
  function canonicalGuideMallStatus(value, stores, cityId) {
    if (window.ArkData && typeof window.ArkData.canonicalGuideMallStatus === 'function') {
      return window.ArkData.canonicalGuideMallStatus(value, stores, cityId);
    }
    return canonicalGuideMall(value, stores, cityId) ? 'ok' : 'unknown';
  }

  function locationText(store) {
    var parts = [];
    var mall = safeText(store.mall);
    var floor = safeText(store.floor);
    if (mall) parts.push(mall);
    if (floor) parts.push(floor === '待确认' ? '楼层待确认' : floor);
    return parts.join(' · ') || '位置待确认';
  }

  function levelLabel(store) {
    var label = LEVEL_LABELS[store.arknights_level] || '';
    // 头部展示层区分“方舟状态”与“门店核验”，避免与“门店已核实”并排时歧义；底层枚举与筛选不变。
    return !label || label === '方舟相关度待核实' ? '方舟待核实' : label;
  }

  function statusLabel(store) {
    if (store.status === 'open') return '上次核对时在营';
    if (store.status === 'closed') return '已闭店';
    if (store.status === 'moved') return '已搬迁';
    return '状态待确认';
  }

  function verificationLabel(store) {
    var label = VERIFY_LABELS[store.verification] || '';
    // 仅头部展示层加“门店”定语，与“方舟待核实”区分；不改底层枚举。
    return label === '已核实' ? '门店已核实' : label;
  }

  function relocationOf(store) {
    if (window.ArkData && typeof window.ArkData.relocation === 'function') {
      var rel = window.ArkData.relocation(store);
      if (rel && typeof rel === 'object') return rel;
    }
    return null;
  }

  function isLegacyObservation(store, obs) {
    if (window.ArkData && typeof window.ArkData.isLegacyObservation === 'function') {
      return window.ArkData.isLegacyObservation(store, obs) === true;
    }
    return false;
  }

  function isBrandAnnouncement(obs) {
    if (window.ArkData && typeof window.ArkData.isBrandAnnouncement === 'function') {
      return window.ArkData.isBrandAnnouncement(obs) === true;
    }
    return false;
  }

  function branchObservationsForStore(storeId) {
    return obsForStore(storeId).filter(function (o) {
      return o && !isBrandAnnouncement(o);
    });
  }

  function brandObservationsForStore(storeId) {
    return obsForStore(storeId).filter(function (o) {
      return o && isBrandAnnouncement(o);
    });
  }

  // 单个盒号日期：仅在明确盒号上下文（唯一命中盒号或展开的盒号目录条目）且本店有该盒号真实分店记录时展示，
  // 不编造、不借用全店其他记录或他店日期。
  function boxDateTextFor(store, box) {
    if (!box || !safeText(box.id) || !safeText(box.box_no)) return '';
    if (!window.ArkData || typeof window.ArkData.latestBoxObservedAt !== 'function') return '';
    var observations = state.data && Array.isArray(state.data.observations) ? state.data.observations : [];
    var date = window.ArkData.latestBoxObservedAt(store, safeText(box.id), observations);
    if (!date) return '';
    return '盒号 ' + safeText(box.box_no) + ' · 分店记录 ' + date + '（非实时库存）';
  }

  function queryBoxContext() {
    var q = safeText(state.query);
    if (!q || !window.ArkData || typeof window.ArkData.singleBoxForQuery !== 'function') return null;
    var boxes = state.data && Array.isArray(state.data.boxes) && state.data.boxes.length ? state.data.boxes : emptyCatalogBoxes();
    if (!Array.isArray(boxes) || !boxes.length) return null;
    return window.ArkData.singleBoxForQuery(boxes, q);
  }

  function oldNamesText(rel) {
    if (!rel || !Array.isArray(rel.oldNames)) return '';
    return rel.oldNames.map(safeText).filter(Boolean).join('、');
  }

  function navUrl(store) {
    var lat = Number(store.latitude);
    var lng = Number(store.longitude);
    if (!isFinite(lat) || !isFinite(lng) || !lat || !lng) return '';
    var name = safeText(store.name) || '门店';
    var pos = encodeURIComponent(lng + ',' + lat);
    return (
      'https://uri.amap.com/marker?position=' +
      pos +
      '&name=' +
      encodeURIComponent(name) +
      '&src=arkmap&coordinate=gaode&callnative=1'
    );
  }

  // DOM refs
  var shell = $('shell');
  var qInput = $('q');
  var clearBtn = $('clear-q');
  var fMall = $('f-mall');
  var fDistrict = $('f-district');
  var fObs = $('f-obs');
  var fObsCount = $('f-obs-count');
  var resultCount = $('result-count');
  var resetFilters = $('reset-filters');
  var resetEmpty = $('reset-empty');
  var retryLoad = $('retry-load');
  var stateLoading = $('state-loading');
  var stateError = $('state-error');
  var stateEmpty = $('state-empty');
  var listEl = $('store-list');
  var dataDate = $('data-date');
  var dataAge = $('data-age');
  var cacheBadge = $('cache-badge');
  var dataWarning = $('data-warning');
  var dataWarningText = $('data-warning-text');
  var reloadData = $('reload-data');
  var catalogWarning = $('catalog-warning');
  var appEl = document.querySelector('.app');
  var controlsEl = document.querySelector('.controls');
  var viewList = $('view-list');
  var viewMap = $('view-map');
  var mapCanvas = $('map-canvas');
  var mapFallback = $('map-fallback');
  var mapPanel = $('map-panel');
  var detail = $('detail');
  var detailBackdrop = $('detail-backdrop');
  var detailTitle = $('detail-title');
  var detailTags = $('detail-tags');
  var detailBody = $('detail-body');
  var detailClose = $('detail-close');
  var detailNav = $('detail-nav');
  var detailCopy = $('detail-copy');
  var detailShare = $('detail-share');
  var toastEl = $('toast');
  var moreToggle = $('more-toggle');
  var morePanel = $('more-panel');
  var fCity = $('f-city');
  var nationalToggle = $('national-toggle');
  var nationalNote = $('national-note');
  var nationalEmpty = $('national-empty');
  var nationalEmptyTitle = $('national-empty-title');
  var nationalEmptySub = $('national-empty-sub');
  var nationalEmptyBoxCatalog = $('national-empty-box-catalog');
  var nationalResetFilters = $('national-reset-filters');
  var nationalCityRow = $('national-city-row');
  var nationalCitySelect = $('f-national-city');
  var nationalScopeNote = $('national-scope-note');
  var filtersToggle = $('filters-toggle');
  var filtersCount = $('filters-count');
  var moreFilters = $('more-filters');
  var fLevel = $('f-level');
  var fProduct = $('f-product');
  var fFresh = $('f-fresh');
  var fSort = $('f-sort');
  var fVerified = $('f-verified');
  var fVerifiedCount = $('f-verified-count');
  var guideToggle = $('guide-toggle');
  var guideShareBar = $('guide-share-bar');
  var guideShareScope = $('guide-share-scope');
  var guideShareBtn = $('guide-share');
  var boxCatalogToggle = $('box-catalog-toggle');
  var boxCatalogPanel = $('box-catalog-panel');
  var boxCatalogScope = $('box-catalog-scope');
  var boxCatalogQ = $('box-catalog-q');
  var boxCatalogClear = $('box-catalog-clear');
  var boxCatalogBack = $('box-catalog-back');
  var boxCatalogStatus = $('box-catalog-status');
  var boxCatalogEmpty = $('box-catalog-empty');
  var boxCatalogEmptyTitle = $('box-catalog-empty-title');
  var boxCatalogEmptySub = $('box-catalog-empty-sub');
  var boxCatalogClearEmpty = $('box-catalog-clear-empty');
  var boxCatalogContribute = $('box-catalog-contribute');
  var boxCatalogList = $('box-catalog-list');
  var emptyBoxCatalog = $('empty-box-catalog');
  var stateEmptyTitle = $('state-empty-title');
  var stateEmptySub = $('state-empty-sub');
  var emptyContribute = $('empty-contribute');
  var detailFav = $('detail-fav');
  var detailFavText = $('detail-fav-text');
  var detailStop = $('detail-stop');
  var detailStopText = $('detail-stop-text');
  var brandCity = $('brand-city');
  var navContribute = $('nav-contribute');
  var tripsRoot = $('trips-root');

  var RECENT_CITY_KEY = 'arkmap.guide.city.v1';
  var CITY_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
  var STORE_ID_RE = /^store-[a-z]{2,4}-[0-9]{3}$/;
  var LEVEL_ORDER = { main: 0, many: 1, some: 2, unknown: 3, formerly: 4, none: 5 };
  var LEVEL_TAG_TITLE = '方舟相关度：门店与明日方舟周边的关联程度，不代表实时库存';

  var state = {
    data: null,
    cityId: 'shanghai',
    cityName: '上海',
    cityMeta: null,
    cities: [],
    citiesFailed: false,
    query: '',
    mall: '',
    district: '',
    obsOnly: false,
    level: '',
    product: '',
    fresh: '',
    verifiedOnly: false,
    sort: '',
    view: 'list',
    guide: false,
    guideMallRaw: '',
    initialGuide: false,
    suppressRecentCity: false,
    pendingGuideNotice: '',
    filtered: [],
    activeId: '',
    map: null,
    mapOk: false,
    pendingMapView: false,
    loading: false,
    detailToken: 0,
    detailAnchorSuspended: false,
    savedScrollRestoration: null,
    lastFocus: null,
    lastClosedId: '',
    catalogUnavailable: false,
    partialBoxes: false,
    loadToken: 0,
    deepStoreId: '',
    pendingOpenId: '',
    pendingOpenReplace: false,
    pendingOpenSkipPush: false,
    pendingNationalRestore: null,
    nationalReturn: null,
    pendingNotice: '',
    boxCatalog: {
      open: false,
      query: '',
      selectedId: '',
      autoSelected: false,
      boxes: null,
      loading: false,
      error: '',
      token: 0,
      prevScroll: 0,
      prevListScroll: 0,
      opener: null,
    },
    trips: null,
    emptyCatalog: {
      loading: false,
      boxes: null,
      error: '',
      token: 0,
    },
    national: {
      active: false,
      query: '',
      originCity: '',
      cityFilter: '',
      results: [],
      failed: [],
      loading: false,
      error: '',
      token: 0,
    },
  };

  var initialView = 'list';
  var toastTimer = null;
  function toast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.hidden = true;
    }, 2400);
  }

  function setMenuOpen(open) {
    if (!moreToggle) return;
    moreToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    var wrap = moreToggle.parentNode;
    if (wrap) wrap.classList.toggle('menu-open', Boolean(open));
  }

  function isMenuOpen() {
    return Boolean(moreToggle && moreToggle.parentNode && moreToggle.parentNode.classList.contains('menu-open'));
  }

  // ---- Copy helpers ----
  function legacyCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (err) {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }

  function copyText(text, okMessage, failMessage) {
    if (!text) {
      toast(failMessage || '没有可复制的内容');
      return;
    }
    var done = function () {
      toast(okMessage || '已复制');
    };
    var fail = function () {
      if (legacyCopy(text)) {
        done();
        return;
      }
      toast(failMessage || '复制失败，请手动复制');
      try {
        window.prompt('请手动复制：', text);
      } catch (err) {
        /* ignore */
      }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fail);
    } else {
      fail();
    }
  }

  // ---- URL state ----
  var FILTER_PARAM_KEYS = ['q', 'mall', 'district', 'obs', 'level', 'product', 'fresh', 'verified', 'sort', 'view', 'city'];

  function readRecentCity() {
    try {
      var value = localStorage.getItem(RECENT_CITY_KEY);
      return typeof value === 'string' && CITY_ID_RE.test(value) ? value : '';
    } catch (err) {
      return '';
    }
  }

  function writeRecentCity(cityId) {
    if (!cityId || !CITY_ID_RE.test(cityId)) return;
    try {
      localStorage.setItem(RECENT_CITY_KEY, cityId);
    } catch (err) {
      /* 存储不可用时忽略 */
    }
  }

  function normalizeStoreId(value) {
    var id = typeof value === 'string' ? value.trim() : '';
    return STORE_ID_RE.test(id) ? id : '';
  }

  function hashStoreId(hash) {
    var match = /^#store=([a-z0-9-]{1,80})$/.exec(hash || '');
    return match ? normalizeStoreId(match[1]) : '';
  }

  function readUrlState() {
    var params = new URLSearchParams(location.search);
    var q = (params.get('q') || '').slice(0, 80);
    var mall = params.get('mall') || '';
    var district = params.get('district') || '';
    var obs = params.get('obs') === '1';
    var level = LEVEL_ORDER[params.get('level')] !== undefined ? params.get('level') : '';
    var product = PRODUCT_LABELS[params.get('product')] ? params.get('product') : '';
    var fresh = params.get('fresh') === '7' || params.get('fresh') === '30' ? params.get('fresh') : '';
    var verified = params.get('verified') === '1';
    var sort = params.get('sort') === 'updated' || params.get('sort') === 'verified' ? params.get('sort') : '';
    var rawView = params.get('view');
    var view = rawView === 'map' ? 'map' : 'list';
    var guide = rawView === 'guide';
    var city = params.get('city') || '';
    var queryStore = normalizeStoreId(params.get('store') || '');
    var anchorStore = hashStoreId(location.hash);
    // 公开门店深链（?store= 或旧格式 #store=）仅接受受控 ID，城市由公开索引/城市包解析；
    // 显式 city 仅作为普通 URL 状态初始化，若与门店实际公开城市冲突以门店所在城市为准。
    state.explicitCity = CITY_ID_RE.test(city) ? city : '';
    // 初始城市（显式 city、最近城市或默认）用于全国搜索返回与显式切换判定。
    state.initialCity = state.explicitCity || readRecentCity() || 'shanghai';
    state.cityId = state.initialCity;
    state.deepStoreId = queryStore || anchorStore || '';
    state.nationalReturn = null;
    state.query = guide ? '' : q;
    state.mall = mall;
    state.district = guide ? '' : district;
    state.obsOnly = guide ? false : obs;
    state.level = guide ? '' : level;
    state.product = guide ? '' : product;
    state.fresh = guide ? '' : fresh;
    state.verifiedOnly = guide ? false : verified;
    state.sort = guide ? '' : sort;
    state.guide = guide;
    state.guideMallRaw = guide ? mall : '';
    state.initialGuide = guide;
    initialView = view;
    state.view = 'list';
  }

  function filterParams() {
    if (state.guide) {
      var guideParams = new URLSearchParams();
      guideParams.set('view', 'guide');
      if (state.cityId) guideParams.set('city', state.cityId);
      if (state.mall) {
        var guideMall = state.data ? canonicalGuideMall(state.mall, state.data.stores, state.cityId) : '';
        if (guideMall) guideParams.set('mall', guideMall);
      }
      return guideParams;
    }
    var params = new URLSearchParams(location.search);
    params.delete('store');
    if (state.query) params.set('q', state.query);
    else params.delete('q');
    if (state.mall) params.set('mall', state.mall);
    else params.delete('mall');
    if (state.district) params.set('district', state.district);
    else params.delete('district');
    if (state.obsOnly) params.set('obs', '1');
    else params.delete('obs');
    if (state.level) params.set('level', state.level);
    else params.delete('level');
    if (state.product) params.set('product', state.product);
    else params.delete('product');
    if (state.fresh) params.set('fresh', state.fresh);
    else params.delete('fresh');
    if (state.verifiedOnly) params.set('verified', '1');
    else params.delete('verified');
    if (state.sort) params.set('sort', state.sort);
    else params.delete('sort');
    if (state.view === 'map') params.set('view', 'map');
    else params.delete('view');
    if (state.cityId) params.set('city', state.cityId);
    return params;
  }

  function writeUrlState(mode) {
    if (nationalUrlLock > 0) return;
    var params = filterParams();
    var qs = params.toString();
    var next = location.pathname + (qs ? '?' + qs : '') + location.hash;
    if (next === location.pathname + location.search + location.hash) return;
    try {
      if (mode === 'push') history.pushState(null, '', next);
      else history.replaceState(null, '', next);
    } catch (err) {
      /* ignore */
    }
  }

  // ---- 全国搜索返回上下文 ----
  var nationalUrlLock = 0;
  var suppressNationalPop = 0;
  function applyNationalSnapshot(ctx) {
    var f = (ctx && ctx.filters) || {};
    state.query = ctx && typeof ctx.query === 'string' ? ctx.query : '';
    state.mall = typeof f.mall === 'string' ? f.mall : '';
    state.district = typeof f.district === 'string' ? f.district : '';
    state.obsOnly = Boolean(f.obsOnly);
    state.level = typeof f.level === 'string' ? f.level : '';
    state.product = typeof f.product === 'string' ? f.product : '';
    state.fresh = typeof f.fresh === 'string' ? f.fresh : '';
    state.verifiedOnly = Boolean(f.verifiedOnly);
    state.sort = typeof f.sort === 'string' ? f.sort : '';
    state.national.cityFilter = ctx && typeof ctx.cityFilter === 'string' && CITY_ID_RE.test(ctx.cityFilter) ? ctx.cityFilter : '';
    state.view = f.view === 'map' && state.mapOk ? 'map' : 'list';
    state.guide = Boolean(f.guide);
  }
  function buildNationalContext(query, sourceId) {
    var panel = $('national-panel');
    var card = null;
    var active = document.activeElement || null;
    if (active && active.closest) card = active.closest('.national-card');
    if ((!card || (sourceId && card.getAttribute('data-id') !== sourceId)) && sourceId) {
      var cards = panel ? panel.querySelectorAll('.national-card') : [];
      card = null;
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].getAttribute('data-id') === sourceId) {
          card = cards[i];
          break;
        }
      }
    }
    var ns = state.national;
    return {
      cityId: ns.originCity || state.initialCity || state.cityId,
      query: query || '',
      active: Boolean(query),
      results: query ? ns.results.slice() : [],
      failed: query ? ns.failed.slice() : [],
      cityFilter: query ? ns.cityFilter : '',
      sourceId: sourceId || (card ? card.getAttribute('data-id') || '' : ''),
      detailId: '',
      phase: 'opening',
      returning: false,
      pushed: false,
      filters: {
        mall: state.mall,
        district: state.district,
        obsOnly: state.obsOnly,
        level: state.level,
        product: state.product,
        fresh: state.fresh,
        verifiedOnly: state.verifiedOnly,
        sort: state.sort,
        view: state.view,
        guide: state.guide,
      },
      scroll: {
        panel: panel && typeof panel.scrollTop === 'number' ? panel.scrollTop : 0,
        list: listEl && typeof listEl.scrollTop === 'number' ? listEl.scrollTop : 0,
        win: panelScrollTop(),
      },
    };
  }
  function applyNationalScroll(ctx) {
    var panel = $('national-panel');
    var scroll = (ctx && ctx.scroll) || {};
    try {
      restorePanelScroll(Number(scroll.win) || 0);
      if (listEl && typeof listEl.scrollTop === 'number') listEl.scrollTop = Number(scroll.list) || 0;
      if (panel && typeof panel.scrollTop === 'number') panel.scrollTop = Number(scroll.panel) || 0;
    } catch (err) {
      /* ignore */
    }
  }
  function restoreNationalFocus(sourceId) {
    var panel = $('national-panel');
    var cands = [];
    if (sourceId) {
      var cards = panel ? panel.querySelectorAll('.national-card') : [];
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].getAttribute('data-id') === sourceId && isVisibleFocusable(cards[i])) {
          cands.push(cards[i]);
          break;
        }
      }
      if (!cands.length) {
        for (var j = 0; j < cards.length; j++) {
          if (cards[j].getAttribute('data-id') === sourceId) {
            cands.push(cards[j]);
            break;
          }
        }
      }
    }
    cands.push(qInput, nationalToggle);
    for (var c = 0; c < cands.length; c++) {
      var node = cands[c];
      if (!node || typeof node.focus !== 'function') continue;
      if (node.closest && node.closest('[hidden]')) continue;
      if (node === qInput || node === nationalToggle) {
        var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
        if (!rect || (rect.width === 0 && rect.height === 0)) continue;
      }
      try {
        node.focus({ preventScroll: true });
      } catch (err) {
        try {
          node.focus();
        } catch (ignore) {
          continue;
        }
      }
      if (document.activeElement === node) return;
    }
  }
  function restoreNationalOrigin(ctx) {
    if (!ctx) return;
    state.pendingNationalRestore = null;
    state.pendingOpenId = '';
    state.pendingOpenReplace = false;
    state.pendingOpenSkipPush = false;
    state.loadToken += 1;
    state.cityId = ctx.cityId;
    state.cityName = cityNameFor(ctx.cityId);
    state.cityMeta = (state.data && state.data.cityMeta) || { id: ctx.cityId, name: state.cityName };
    applyNationalSnapshot(ctx);
    var active = Boolean(ctx.active && ctx.query);
    var ns = state.national;
    ns.active = active;
    ns.query = ctx.query || '';
    ns.results = active && Array.isArray(ctx.results) ? ctx.results.slice() : [];
    ns.failed = active && Array.isArray(ctx.failed) ? ctx.failed.slice() : [];
    ns.cityFilter = active && typeof ctx.cityFilter === 'string' && CITY_ID_RE.test(ctx.cityFilter) ? ctx.cityFilter : '';
    ns.loading = false;
    ns.error = '';
    ns.token += 1;
    if (active) ns.originCity = ctx.cityId;
    if (nationalToggle) {
      nationalToggle.setAttribute('aria-pressed', active ? 'true' : 'false');
      nationalToggle.classList.toggle('active', active);
    }
    state.nationalReturn = null;
    nationalUrlLock += 1;
    try {
      renderCityOptions();
      updateBrandCity();
      syncControls();
      applyFilters();
      if (active) {
        renderList();
        renderNationalResults();
      }
      applyView();
      if (state.map && state.mapOk) state.map.update(state.filtered, '', state.cityMeta);
    } finally {
      nationalUrlLock = Math.max(0, nationalUrlLock - 1);
    }
    applyNationalScroll(ctx);
    restoreNationalFocus(ctx.sourceId || state.lastClosedId);
  }
  function beginNationalReturn(ctx) {
    if (!ctx) return;
    ctx.phase = 'returning';
    ctx.returning = true;
    state.pendingOpenId = '';
    state.pendingOpenReplace = false;
    state.pendingNationalRestore = null;
    if (!detail.hidden) closeDetail({ keepHash: true, skipRestore: true });
    var dataCity = state.data && state.data.cityId ? state.data.cityId : '';
    if (dataCity === ctx.cityId || state.cityId === ctx.cityId) {
      restoreNationalOrigin(ctx);
      return;
    }
    applyNationalSnapshot(ctx);
    var ns = state.national;
    ns.active = false;
    ns.token += 1;
    ns.loading = false;
    if (nationalToggle) {
      nationalToggle.setAttribute('aria-pressed', 'false');
      nationalToggle.classList.remove('active');
    }
    state.cityId = ctx.cityId;
    state.cityName = cityNameFor(ctx.cityId);
    state.cityMeta = { id: ctx.cityId, name: state.cityName };
    state.pendingNationalRestore = ctx;
    renderCityOptions();
    updateBrandCity();
    load(ctx.cityId, { keepNationalReturn: true });
  }
  function cancelPendingNationalRestore() {
    if (!state.pendingNationalRestore) return;
    state.pendingNationalRestore = null;
    state.national.active = false;
    state.national.originCity = '';
    state.national.cityFilter = '';
    if (nationalToggle) {
      nationalToggle.setAttribute('aria-pressed', 'false');
      nationalToggle.classList.remove('active');
    }
    renderNationalResults();
  }

  function parseStoreHash(hash) {
    var id = hashStoreId(hash);
    if (!id) return '';
    if (!state.data) return '';
    var exists = state.data.stores.some(function (s) {
      return s.id === id;
    });
    return exists ? id : '';
  }

  function viewParamForUrl() {
    var params = filterParams();
    var qs = params.toString();
    return location.pathname + (qs ? '?' + qs : '');
  }

  function syncGuideUi() {
    if (guideToggle) {
      guideToggle.setAttribute('aria-pressed', state.guide ? 'true' : 'false');
      guideToggle.classList.toggle('active', state.guide);
    }
    var showShare = Boolean(state.guide && state.data && !state.boxCatalog.open && !nationalMode());
    if (guideShareBar) guideShareBar.hidden = !showShare;
    if (guideShareScope && showShare) {
      var shareMall = state.mall ? canonicalGuideMall(state.mall, state.data.stores, state.cityId) : '';
      guideShareScope.textContent = shareMall
        ? '分享范围：此商场楼层导览（' + shareMall + '）'
        : '分享范围：本城楼层导览（' + (state.cityName || '当前城市') + '）';
    }
    if (guideShareBtn) guideShareBtn.hidden = !showShare;
    var shareVisible = Boolean(state.guide && state.data && !nationalMode());
    if (listEl && listEl.className === 'guide-list-root') listEl.hidden = !shareVisible;
  }

  function renderGuideNotice() {
    if (!nationalNote) return;
    if (!state.guide || !state.data || state.boxCatalog.open || nationalMode()) return;
    // 分享栏已单独标注当前导览范围，这里只保留隐私边界，避免同一范围重复两遍。
    nationalNote.textContent = '楼层导览范围：分享不包含个人路线、收藏或定位';
    nationalNote.hidden = false;
  }

  function guideViewShareUrl() {
    var city = CITY_ID_RE.test(state.cityId || '') ? state.cityId : '';
    if (!city) return '';
    var parts = ['view=guide', 'city=' + encodeURIComponent(city)];
    var mall = state.data && state.mall ? canonicalGuideMall(state.mall, state.data.stores, state.cityId) : '';
    if (mall) parts.push('mall=' + encodeURIComponent(mall));
    return location.origin + location.pathname + '?' + parts.join('&');
  }

  function exitGuide() {
    var wasGuide = state.guide;
    if (wasGuide) {
      state.guide = false;
      state.guideMallRaw = '';
      state.mall = '';
      if (fMall) fMall.value = '';
      syncGuideUi();
    }
    return wasGuide;
  }

  function exitGuideToCityList() {
    var wasGuide = exitGuide();
    if (wasGuide && state.data) applyFilters();
    else syncGuideUi();
    return wasGuide;
  }

  function normalizeGuideState(announce) {
    if (!state.guide || !state.data) {
      syncGuideUi();
      return;
    }
    var raw = state.guideMallRaw;
    if (raw) {
      var status = canonicalGuideMallStatus(raw, state.data.stores, state.cityId);
      var canonical = status === 'ok' ? canonicalGuideMall(raw, state.data.stores, state.cityId) : '';
      if (canonical) {
        state.mall = canonical;
      } else {
        state.mall = '';
        state.suppressRecentCity = true;
        state.pendingGuideNotice = status === 'ambiguous'
          ? '该商场名称存在歧义，已显示本城导览'
          : '未找到该商场，已显示本城导览';
      }
      state.guideMallRaw = '';
    } else if (state.mall) {
      var canonicalCurrent = canonicalGuideMall(state.mall, state.data.stores, state.cityId);
      if (canonicalCurrent) state.mall = canonicalCurrent;
    }
    if (fMall) fMall.value = state.mall;
    if (announce && state.pendingGuideNotice) {
      toast(state.pendingGuideNotice);
    }
    syncGuideUi();
  }

  // ---- View switching ----
  function applyView() {
    var view = state.view === 'map' ? 'map' : 'list';
    shell.setAttribute('data-view', view);
    viewList.setAttribute('aria-pressed', view === 'list' ? 'true' : 'false');
    viewMap.setAttribute('aria-pressed', view === 'map' ? 'true' : 'false');
    viewList.classList.toggle('active', view === 'list');
    viewMap.classList.toggle('active', view === 'map');
  }

  function setView(view) {
    setMenuOpen(false);
    cancelPendingNationalRestore();
    initialView = 'list';
    exitGuideToCityList();
    if (view === 'map' && !state.mapOk) {
      if (state.loading) {
        state.pendingMapView = true;
        state.view = 'map';
        applyView();
        writeUrlState();
        return;
      }
      state.pendingMapView = false;
      state.view = 'list';
      applyView();
      writeUrlState();
      toast('地图暂时不可用，已切换为列表查店');
      return;
    }
    state.pendingMapView = false;
    state.view = view === 'map' ? 'map' : 'list';
    applyView();
    writeUrlState();
    if (state.view === 'map' && state.data) {
      state.map && state.map.update(state.filtered, state.activeId, state.cityMeta);
    }
  }

  // ---- Filtering & list ----
  function nationalMode() {
    return Boolean(state.national.active && state.national.query);
  }

  function nationalHasActiveFilters() {
    return Boolean(
      state.obsOnly ||
        state.level ||
        state.product ||
        state.fresh ||
        state.verifiedOnly ||
        state.sort ||
        state.national.cityFilter
    );
  }

  function hasActiveFilters() {
    return Boolean(
      state.query ||
        state.mall ||
        state.district ||
        state.obsOnly ||
        state.level ||
        state.product ||
        state.fresh ||
        state.verifiedOnly ||
        state.sort
    );
  }

  function activeFilterCount() {
    var n = 0;
    if (!nationalMode()) {
      if (state.mall) n += 1;
      if (state.district) n += 1;
    }
    if (state.obsOnly) n += 1;
    if (state.level) n += 1;
    if (state.product) n += 1;
    if (state.fresh) n += 1;
    if (state.verifiedOnly) n += 1;
    if (state.sort) n += 1;
    return n;
  }

  function search(rawQuery) {
    if (window.ArkData && typeof window.ArkData.search === 'function') {
      var res = window.ArkData.search(state.data, rawQuery);
      if (Array.isArray(res)) return res;
    }
    var needle = rawQuery.toLowerCase().replace(/\s+/g, '');
    if (!needle) return state.data.stores.slice();
    return state.data.stores.filter(function (s) {
      var rel = relocationOf(s);
      var oldParts = rel ? rel.oldNames.concat([rel.oldAddress, rel.fromLabel]).join(' ') : '';
      var hay = [s.name, s.mall, s.floor, s.address, s.mall && districtOf(s), oldParts].join(' ').toLowerCase().replace(/\s+/g, '');
      return hay.indexOf(needle) !== -1;
    });
  }

  function obsForStore(storeId) {
    if (!state.data) return [];
    return state.data.observations.filter(function (o) {
      return o && o.store_id === storeId;
    });
  }

  function storeHasObs(store) {
    var id = store && store.id;
    if (!id || !state.data || !Array.isArray(state.data.observations)) return false;
    return state.data.observations.some(function (o) {
      return o && o.store_id === id && !isBrandAnnouncement(o) && !isLegacyObservation(store, o);
    });
  }

  function daysSince(date) {
    var a = dayNumber(safeDate(date));
    var b = dayNumber(beijingToday());
    if (!isFinite(a) || !isFinite(b)) return NaN;
    return b - a;
  }

  function storeVerifiedOpen(store) {
    if (store.status !== 'open') return false;
    if (store.verification !== 'reviewed' && store.verification !== 'corroborated') return false;
    return Boolean(safeDate(store.last_verified_at));
  }

  function cnFloorNumber(text) {
    if (!text) return NaN;
    if (/^\d+$/.test(text)) return Number(text);
    var digits = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
    if (text === '十') return 10;
    var ten = text.indexOf('十');
    if (ten !== -1) {
      if (text.indexOf('十', ten + 1) !== -1) return NaN;
      var tensPart = text.slice(0, ten);
      var onesPart = text.slice(ten + 1);
      if (tensPart.length > 1 || onesPart.length > 1) return NaN;
      var tens = tensPart ? digits[tensPart] : 1;
      var ones = onesPart ? digits[onesPart] : 0;
      if (tens === undefined || ones === undefined) return NaN;
      return tens * 10 + ones;
    }
    if (text.length === 1 && digits[text] !== undefined) return digits[text];
    return NaN;
  }

  // 楼层排序值：地下负层为负、地上层为正，未知/夹层为 900 排末尾；只影响排序，不改展示原文。
  function floorRank(floor) {
    var raw = safeText(floor).toUpperCase();
    if (!raw || /待确认/.test(raw) || /夹层|夹楼/.test(raw)) return 900;
    var text = raw.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ');
    if (!text.trim()) return 900;
    var found = [];
    var m;
    var undergroundRe = /(?:^|[^A-Z0-9])(B|负|地下)\s*(\d+|[零〇一二两三四五六七八九十]+)\s*(?:F|层|楼)?/g;
    while ((m = undergroundRe.exec(text))) {
      var under = cnFloorNumber(m[2]);
      if (isFinite(under) && under > 0) {
        found.push({ index: m.index + m[0].indexOf(m[1]), rank: -under });
      }
    }
    var floorRe = /(?:^|[^A-Z0-9])(?:L\s*)?(\d+|[零〇一二两三四五六七八九十]+)\s*(?:F|层|楼)/g;
    while ((m = floorRe.exec(text))) {
      var token = m[0].replace(/^[^A-Z0-9]/, '');
      var above = cnFloorNumber(m[1]);
      if (isFinite(above)) found.push({ index: m.index + m[0].length - token.length, rank: above });
    }
    var lRe = /(?:^|[^A-Z0-9])L\s*(\d+)(?![A-Z0-9])/g;
    while ((m = lRe.exec(text))) {
      var tokenL = m[0].replace(/^[^A-Z0-9]/, '');
      var lNum = Number(m[1]);
      if (isFinite(lNum)) found.push({ index: m.index + m[0].length - tokenL.length, rank: lNum });
    }
    if (!found.length) return 900;
    found.sort(function (a, b) {
      return a.index - b.index;
    });
    return found[0].rank;
  }

  function compareText(a, b) {
    try {
      return a.localeCompare(b, 'zh-Hans-CN');
    } catch (err) {
      return a < b ? -1 : a > b ? 1 : 0;
    }
  }

  function timeValue(value) {
    var text = safeText(value);
    if (!text) return 0;
    var t = Date.parse(text);
    return isFinite(t) ? t : 0;
  }

  function compareUpdatedDesc(a, b) {
    var d = timeValue(b.updated_at) - timeValue(a.updated_at);
    if (d) return d;
    d = timeValue(b.last_verified_at) - timeValue(a.last_verified_at);
    if (d) return d;
    return compareText(safeText(a.name), safeText(b.name));
  }

  function compareVerifiedDesc(a, b) {
    var d = timeValue(b.last_verified_at) - timeValue(a.last_verified_at);
    if (d) return d;
    return compareText(safeText(a.name), safeText(b.name));
  }

  function sortStores(list) {
    var out = list.slice();
    if (state.sort === 'updated') {
      out.sort(compareUpdatedDesc);
    } else if (state.sort === 'verified') {
      out.sort(compareVerifiedDesc);
    }
    return out;
  }

  // 全国结果与城市筛选共用同一组非城市绑定条件；商场/区域仅本城专用，不参与全国筛选。
  function filterNationalResults(items) {
    return (Array.isArray(items) ? items : []).filter(function (item) {
      var store = item && item.store;
      if (!store) return false;
      if (state.obsOnly && item.hasObs !== true) return false;
      if (state.level && store.arknights_level !== state.level) return false;
      if (state.product) {
        var products = Array.isArray(store.product_types) ? store.product_types : [];
        if (products.indexOf(state.product) === -1) return false;
      }
      if (state.fresh) {
        var d = daysSince(store.last_verified_at);
        if (!isFinite(d) || d < 0 || d > Number(state.fresh)) return false;
      }
      if (state.verifiedOnly && !storeVerifiedOpen(store)) return false;
      return true;
    });
  }

  function sortNationalItems(items) {
    var out = items.slice();
    if (state.sort === 'updated') {
      out.sort(function (a, b) {
        return compareUpdatedDesc(a.store, b.store);
      });
    } else if (state.sort === 'verified') {
      out.sort(function (a, b) {
        return compareVerifiedDesc(a.store, b.store);
      });
    }
    return out;
  }

  function nationalCityName(cityId) {
    for (var i = 0; i < state.cities.length; i++) {
      if (state.cities[i].id === cityId) return state.cities[i].name;
    }
    var results = state.national.results || [];
    for (var j = 0; j < results.length; j++) {
      if (results[j] && results[j].cityId === cityId && results[j].cityName) return results[j].cityName;
    }
    return cityId;
  }

  function nationalCityCounts(items) {
    var counts = {};
    var seen = {};
    (Array.isArray(items) ? items : []).forEach(function (item) {
      if (!item || !item.cityId || !CITY_ID_RE.test(item.cityId)) return;
      var storeId = item.store && item.store.id ? item.store.id : '';
      var key = item.cityId + '|' + storeId;
      if (seen[key]) return;
      seen[key] = true;
      counts[item.cityId] = (counts[item.cityId] || 0) + 1;
    });
    return counts;
  }

  function nationalCityOrder(counts) {
    var order = [];
    var added = {};
    state.cities.forEach(function (c) {
      if (c && CITY_ID_RE.test(c.id) && Object.prototype.hasOwnProperty.call(counts, c.id)) {
        order.push({ id: c.id, name: c.name });
        added[c.id] = true;
      }
    });
    Object.keys(counts).forEach(function (id) {
      if (!added[id]) order.push({ id: id, name: nationalCityName(id) });
    });
    return order;
  }

  function filterNationalCity(items, cityId) {
    if (!cityId) return items;
    return items.filter(function (item) {
      return item && item.cityId === cityId;
    });
  }

  function syncNationalCityFilter(visible, ns, buckets) {
    if (!nationalCityRow || !nationalCitySelect) return;
    if (!visible) {
      nationalCityRow.hidden = true;
      clear(nationalCitySelect);
      nationalCitySelect.value = '';
      return;
    }
    if (!buckets) return;
    var order = nationalCityOrder(buckets);
    var hasSelected = Boolean(ns.cityFilter && Object.prototype.hasOwnProperty.call(buckets, ns.cityFilter));
    if (!hasSelected) ns.cityFilter = '';
    if (order.length <= 1 && !ns.cityFilter) {
      nationalCityRow.hidden = true;
      clear(nationalCitySelect);
      nationalCitySelect.value = '';
      return;
    }
    var total = 0;
    order.forEach(function (c) {
      total += buckets[c.id] || 0;
    });
    clear(nationalCitySelect);
    nationalCitySelect.appendChild(new Option('全部城市（' + total + '）', ''));
    order.forEach(function (c) {
      nationalCitySelect.appendChild(new Option(c.name + '（' + buckets[c.id] + '）', c.id));
    });
    nationalCitySelect.value = ns.cityFilter || '';
    nationalCityRow.hidden = false;
  }

  function renderCardActions(store) {
    var actions = el('div', 'card-actions');
    var trips = state.trips;
    var fav = Boolean(trips && trips.hasFavorite(store.id));
    var stop = Boolean(trips && trips.hasStop(store.id));
    if (trips) {
      var favBtn = el('button', 'card-action' + (fav ? ' is-on' : ''));
      favBtn.type = 'button';
      favBtn.setAttribute('data-act', 'fav');
      favBtn.setAttribute('data-id', store.id);
      favBtn.setAttribute('aria-pressed', fav ? 'true' : 'false');
      favBtn.setAttribute('aria-label', (fav ? '取消收藏 ' : '收藏 ') + (safeText(store.name) || '门店'));
      favBtn.appendChild(icon('i-star'));
      favBtn.appendChild(el('span', '', fav ? '已收藏' : '收藏'));
      actions.appendChild(favBtn);

      var stopBtn = el('button', 'card-action' + (stop ? ' is-on' : ''));
      stopBtn.type = 'button';
      stopBtn.setAttribute('data-act', 'stop');
      stopBtn.setAttribute('data-id', store.id);
      stopBtn.setAttribute('aria-pressed', stop ? 'true' : 'false');
      stopBtn.setAttribute('aria-label', (stop ? '从路线移出 ' : '加入路线 ') + (safeText(store.name) || '门店'));
      stopBtn.appendChild(icon('i-route'));
      stopBtn.appendChild(el('span', '', stop ? '已加入路线' : '加入路线'));
      actions.appendChild(stopBtn);
    }
    return actions;
  }

  function buildCard(store, boxContext) {
    var li = el('li', 'store-item');
    var wrap = el('div', 'store-card-wrap');
    if (store.id === state.activeId) wrap.classList.add('active');
    var card = el('a', 'store-card');
    card.href = '#store=' + encodeURIComponent(store.id);
    card.setAttribute('data-id', store.id);
    if (store.id === state.activeId) {
      card.classList.add('active');
      card.setAttribute('aria-current', 'true');
    }

    var top = el('div', 'card-top');
    top.appendChild(el('h3', 'store-name', safeText(store.name) || '未命名门店'));
    var level = levelLabel(store);
    var levelTag = el('span', 'tag level-' + (store.arknights_level || 'unknown'), level);
    levelTag.setAttribute('title', LEVEL_TAG_TITLE);
    top.appendChild(levelTag);
    card.appendChild(top);

    var rel = relocationOf(store);
    if (rel) {
      var relNote = el('p', 'relocation-note card-relocation');
      relNote.appendChild(el('strong', '', '迁址提示：'));
      relNote.appendChild(document.createTextNode('已由' + safeText(rel.fromLabel) + '于 ' + safeText(rel.movedOn) + ' 迁至' + safeText(rel.toArea) + '（' + safeText(rel.toMall) + ' ' + safeText(rel.toFloor) + '），旧址记录不代表现址。'));
      card.appendChild(relNote);
    }

    card.appendChild(el('p', 'store-loc', locationText(store)));
    if (safeText(store.address)) card.appendChild(el('p', 'store-addr', safeText(store.address)));

    var meta = el('div', 'card-meta');
    meta.appendChild(el('span', 'meta-status', statusLabel(store)));
    var verified = safeDate(store.last_verified_at);
    if (verified) meta.appendChild(el('span', 'meta-date', '核对于 ' + verified));
    card.appendChild(meta);

    var obs = branchObservationsForStore(store.id);
    var brandObs = brandObservationsForStore(store.id);
    var tags = el('div', 'card-tags');
    var boxNums = boxNumbersForStore(store, obs);
    if (boxNums.length) {
      var lookup = boxLookup([]);
      var labels = storeBoxIds(store, obs)
        .map(function (id) {
          var no = boxLabelForId(id, lookup);
          if (!no) return '';
          return lookup[id] ? '盒号 ' + no : '盒号 ' + no + '（编号）';
        })
        .filter(Boolean);
      if (labels.length) tags.appendChild(el('span', 'tag box-tag', labels.join(' / ')));
    }
    var products = Array.isArray(store.product_types) ? store.product_types : [];
    products.slice(0, 3).forEach(function (p) {
      if (PRODUCT_LABELS[p]) tags.appendChild(el('span', 'tag soft', PRODUCT_LABELS[p]));
    });
    if (tags.childNodes.length) card.appendChild(tags);

    var boxDateText = boxDateTextFor(store, boxContext);
    if (boxDateText) {
      card.appendChild(el('p', 'card-obs box-date', boxDateText));
    } else if (obs.length) {
      var latest = latestObservationDate(obs);
      var when = latest ? freshnessLabel(latest, '') : '';
      var legacyCount = 0;
      obs.forEach(function (o) {
        if (isLegacyObservation(store, o)) legacyCount += 1;
      });
      var obsText = latest
        ? '最近目击 ' + latest + (when ? '（' + when + '）' : '') + ' · ' + obs.length + ' 条记录'
        : obs.length + ' 条记录';
      if (legacyCount > 0) {
        obsText =
          (legacyCount === obs.length
            ? '旧址历史目击（仅限旧址，不代表现址）'
            : '含 ' + legacyCount + ' 条旧址历史目击（仅限旧址，不代表现址）') +
          (latest ? ' · 最近 ' + latest + (when ? '（' + when + '）' : '') : '') +
          ' · ' + obs.length + ' 条记录';
      }
      card.appendChild(el('p', 'card-obs' + (legacyCount > 0 ? ' legacy-obs' : ''), obsText));
    } else {
      card.appendChild(el('p', 'card-obs muted', '暂无公开目击记录'));
    }
    if (brandObs.length) {
      card.appendChild(el('p', 'card-obs brand-obs', '含 ' + brandObs.length + ' 条品牌公告 · 未证实本店到货（不计分店目击）'));
    }

    wrap.appendChild(card);
    wrap.appendChild(renderCardActions(store));
    li.appendChild(wrap);
    return li;
  }

  function boxLookup(detailBoxes) {
    var map = {};
    var list = state.data && Array.isArray(state.data.boxes) ? state.data.boxes : [];
    list.forEach(function (b) {
      if (b && safeText(b.id) && safeText(b.box_no)) map[safeText(b.id)] = safeText(b.box_no);
    });
    if (Array.isArray(detailBoxes)) {
      detailBoxes.forEach(function (b) {
        if (b && safeText(b.id) && safeText(b.box_no)) map[safeText(b.id)] = safeText(b.box_no);
      });
    }
    return map;
  }

  // 目录缺失时只回退到 box_id 末尾数字（与站内搜索口径一致），不猜测完整盒号。
  function boxLabelForId(id, lookup) {
    var key = safeText(id);
    if (!key) return '';
    if (lookup && lookup[key]) return lookup[key];
    var digits = boxDigitsFromId(key);
    return digits;
  }

  function effectiveStoreBoxIds(store) {
    var raw = Array.isArray(store.box_ids) ? store.box_ids : [];
    if (!state.data || !Array.isArray(state.data.observations)) return raw;
    var brandRefs = {};
    var backed = {};
    state.data.observations.forEach(function (o) {
      if (!o || o.store_id !== store.id) return;
      var target = isBrandAnnouncement(o) ? brandRefs : backed;
      (Array.isArray(o.box_ids) ? o.box_ids : []).forEach(function (id) {
        var key = safeText(id);
        if (key) target[key] = true;
      });
    });
    return raw.filter(function (id) {
      var key = safeText(id);
      return !(brandRefs[key] && !backed[key]);
    });
  }

  function storeBoxIds(store, obs) {
    var ids = [];
    var seen = {};
    function add(id) {
      var key = safeText(id);
      if (!key || seen[key]) return;
      seen[key] = true;
      ids.push(key);
    }
    effectiveStoreBoxIds(store).forEach(add);
    obs.forEach(function (o) {
      if (isBrandAnnouncement(o)) return;
      (Array.isArray(o.box_ids) ? o.box_ids : []).forEach(add);
    });
    return ids;
  }

  function boxNumbersForStore(store, obs, detailBoxes) {
    var lookup = boxLookup(detailBoxes);
    var nums = [];
    storeBoxIds(store, obs).forEach(function (id) {
      var no = boxLabelForId(id, lookup);
      if (no && nums.indexOf(no) === -1) nums.push(no);
    });
    return nums;
  }

  function latestObservationDate(obs) {
    var best = '';
    obs.forEach(function (o) {
      var d = safeDate(o.observed_at);
      if (d && d > best) best = d;
    });
    return best;
  }

  // ---- Box catalog (盒号目录) ----
  function catalogDisplayBoxes() {
    var list = Array.isArray(state.boxCatalog.boxes) ? state.boxCatalog.boxes : [];
    var out = [];
    list.forEach(function (b) {
      if (!b || typeof b !== 'object') return;
      var id = safeText(b.id);
      var no = safeText(b.box_no);
      if (!ID_RE.test(id) || !no) return;
      out.push({
        id: id,
        box_no: no,
        name: safeText(b.name),
        series: safeText(b.series),
        status: safeText(b.status),
        product_type: safeText(b.product_type),
        operators: Array.isArray(b.operators) ? b.operators.filter(function (x) { return typeof x === 'string' && x; }) : [],
      });
    });
    return out;
  }

  function boxEvidenceMap() {
    var map = {};
    if (!state.data) return map;
    state.data.stores.forEach(function (store) {
      if (!store || !ID_RE.test(safeText(store.id))) return;
      var branchObs = branchObservationsForStore(store.id).filter(function (o) {
        return !isLegacyObservation(store, o);
      });
      storeBoxIds(store, branchObs).forEach(function (id) {
        if (!map[id]) map[id] = [];
        if (map[id].indexOf(store) === -1) map[id].push(store);
      });
    });
    return map;
  }

  function setCatalogMode(open) {
    if (appEl) appEl.classList.toggle('catalog-open', Boolean(open));
  }

  function catalogHiddenNodes() {
    var nodes = [];
    if (resultCount) nodes.push(resultCount);
    if (resetFilters) nodes.push(resetFilters);
    if (guideToggle) nodes.push(guideToggle);
    if (guideShareBar) nodes.push(guideShareBar);
    if (catalogWarning) nodes.push(catalogWarning);
    if (nationalNote) nodes.push(nationalNote);
    if (emptyBoxCatalog) nodes.push(emptyBoxCatalog);
    return nodes;
  }

  function syncCatalogChrome() {
    var open = state.boxCatalog.open;
    if (!open) return;
    if (nationalPanelEl) nationalPanelEl.hidden = true;
    if (controlsEl) controlsEl.hidden = false;
    catalogHiddenNodes().forEach(function (node) {
      node.hidden = true;
    });
    if (moreFilters) moreFilters.hidden = true;
    listEl.hidden = true;
    stateEmpty.hidden = true;
    if (boxCatalogToggle) {
      boxCatalogToggle.hidden = false;
      boxCatalogToggle.setAttribute('aria-expanded', 'true');
      boxCatalogToggle.classList.add('active');
    }
    if (boxCatalogQ) boxCatalogQ.setAttribute('aria-label', '按商品名、盒号或别名查找盒号');
  }

  function buildBoxCatalogDetail(entry, stores, totalStores) {
    var wrap = el('div', 'box-catalog-detail');
    var cityName = state.cityName || '当前城市';
    if (stores.length) {
      var ul = el('ul', 'box-catalog-store-list');
      sortStores(stores).forEach(function (store) {
        ul.appendChild(buildCard(store, entry));
      });
      wrap.appendChild(ul);
    } else {
      var box = el('div', 'box-catalog-no-record');
      box.setAttribute('role', 'status');
      box.appendChild(el('p', 'box-catalog-no-record-text', '已收录该盒号，暂无' + cityName + '分店记录（不代表无货）。'));
      box.appendChild(el('p', 'note', '分店记录为门店级目击或盒号线索，不代表实时库存，也不代表无货。'));
      var actions = el('div', 'state-actions box-catalog-actions');
      var contrib = el('a', 'btn small', totalStores === 0 ? '投稿新增门店' : '投稿盒号目击');
      contrib.href = contributeUrl(totalStores === 0 ? 'new-store' : 'observation', '');
      actions.appendChild(contrib);
      var switchBtn = el('button', 'btn small box-catalog-switch-city');
      switchBtn.type = 'button';
      switchBtn.setAttribute('data-act', 'switch-city');
      switchBtn.textContent = '切换城市';
      actions.appendChild(switchBtn);
      box.appendChild(actions);
      wrap.appendChild(box);
    }
    return wrap;
  }

  function catalogMatchedEntries(entries, q) {
    if (!q) return entries;
    if (window.ArkData && typeof window.ArkData.searchBoxes === 'function') {
      return window.ArkData.searchBoxes(entries, q);
    }
    var needle = q.toLowerCase().replace(/\s+/g, '');
    return entries.filter(function (e) {
      return (e.box_no + ' ' + e.name + ' ' + e.id).toLowerCase().replace(/\s+/g, '').indexOf(needle) !== -1;
    });
  }

  function isExactBoxQuery(q, matched) {
    if (!q || matched.length !== 1) return false;
    var norm = String(q)
      .replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xfee0); })
      .replace(/[:：]/g, ':')
      .toLowerCase()
      .replace(/\s+/g, '');
    var num = norm.replace(/^盒号[:：]?/, '').replace(/\.0$/, '');
    if (!/^\d{1,3}$/.test(num)) return false;
    return matched[0].box_no.replace(/\.0$/, '') === num;
  }

  function uniqueBoxEntries(list) {
    var seen = {};
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (b) {
      if (!b || typeof b !== 'object') return;
      var id = safeText(b.id);
      var no = safeText(b.box_no);
      if (!ID_RE.test(id) || !no) return;
      if (seen[id] || seen['no:' + no]) return;
      seen[id] = true;
      seen['no:' + no] = true;
      out.push({
        id: id,
        box_no: no,
        name: safeText(b.name),
        series: safeText(b.series),
        status: safeText(b.status),
      });
    });
    return out;
  }

  // 空态复用同源盒号目录：按真实目录结果匹配任意查询词；泛词命中整个目录时不批量展示。
  function catalogMatchesForEmpty(boxes, q) {
    var text = safeText(q);
    if (!text || !Array.isArray(boxes) || !boxes.length) return [];
    var matched = uniqueBoxEntries(searchBoxesIn(boxes, text));
    if (!matched.length) return [];
    var total = uniqueBoxEntries(boxes).length;
    if (total > 1 && matched.length >= total) return [];
    return matched;
  }

  function isBoxLikeQuery(q) {
    var text = safeText(q);
    if (!text) return false;
    if (window.ArkData && typeof window.ArkData.isBoxQuery === 'function') return window.ArkData.isBoxQuery(text);
    return /\d/.test(text);
  }

  function searchBoxesIn(boxes, q) {
    var text = safeText(q);
    if (!text || !Array.isArray(boxes)) return [];
    if (window.ArkData && typeof window.ArkData.searchBoxes === 'function') {
      return window.ArkData.searchBoxes(boxes, text);
    }
    var needle = text.toLowerCase().replace(/\s+/g, '');
    return boxes.filter(function (b) {
      return b && (safeText(b.box_no) + ' ' + safeText(b.name) + ' ' + safeText(b.id)).toLowerCase().replace(/\s+/g, '').indexOf(needle) !== -1;
    });
  }

  function emptyCatalogBoxes() {
    var own = state.data && Array.isArray(state.data.boxes) ? state.data.boxes : [];
    if (own.length) return own;
    return state.emptyCatalog.boxes;
  }

  function resetEmptyCatalogForLoad() {
    var ec = state.emptyCatalog;
    ec.token += 1;
    ec.loading = false;
    ec.boxes = null;
    ec.error = '';
  }

  function retryEmptyCatalogAfterError() {
    var ec = state.emptyCatalog;
    if (!ec.error) return;
    ec.token += 1;
    ec.loading = false;
    ec.boxes = null;
    ec.error = '';
  }

  function refreshEmptyViews() {
    if (state.boxCatalog.open) return;
    if (state.national.active && state.national.query) renderNationalResults();
    else renderList();
  }

  function ensureEmptyCatalogBoxes() {
    var ec = state.emptyCatalog;
    if (!state.data) return;
    var own = Array.isArray(state.data.boxes) ? state.data.boxes : [];
    if (own.length || ec.loading || ec.boxes || ec.error) return;
    if (!window.ArkData || typeof window.ArkData.catalog !== 'function') {
      ec.error = '盒号目录暂时无法读取';
      return;
    }
    ec.loading = true;
    ec.error = '';
    ec.token += 1;
    var token = ec.token;
    var dataRef = state.data;
    var loadToken = state.loadToken;
    Promise.resolve()
      .then(function () {
        return window.ArkData.catalog(dataRef);
      })
      .then(
        function (boxes) {
          if (token !== ec.token || loadToken !== state.loadToken || dataRef !== state.data) return;
          ec.loading = false;
          ec.boxes = Array.isArray(boxes) ? boxes : [];
          ec.error = '';
          refreshEmptyViews();
        },
        function () {
          if (token !== ec.token || loadToken !== state.loadToken || dataRef !== state.data) return;
          ec.loading = false;
          ec.boxes = null;
          ec.error = '盒号目录暂时无法读取';
          refreshEmptyViews();
        }
      );
  }

  function ensureEmptyBoxList(parent, id, label) {
    if (!parent) return null;
    var list = document.getElementById(id);
    if (!list) {
      list = el('ul', 'empty-box-list');
      list.id = id;
      list.setAttribute('aria-label', label);
      parent.appendChild(list);
    }
    return list;
  }

  function renderEmptyBoxMatches(list, matches, scopeLabel) {
    if (!list) return;
    clear(list);
    if (!matches || !matches.length) {
      list.hidden = true;
      return;
    }
    matches.forEach(function (box) {
      var li = el('li', 'empty-box-item');
      var top = el('div', 'empty-box-top');
      top.appendChild(el('span', 'empty-box-no', '盒号 ' + box.box_no));
      top.appendChild(el('span', 'tag soft', BOX_STATUS_LABELS[box.status] || '状态待确认'));
      li.appendChild(top);
      if (box.name) li.appendChild(el('p', 'empty-box-name', box.name));
      list.appendChild(li);
    });
    list.hidden = false;
  }

  function updateSearchNote() {
    if (!nationalNote) return;
    var q = safeText(state.query);
    if (state.guide && !nationalMode() && state.data && !state.boxCatalog.open) {
      renderGuideNotice();
      return;
    }
    if (!q || !state.data || state.boxCatalog.open) {
      nationalNote.hidden = true;
      nationalNote.textContent = '';
      return;
    }
    var cityName = state.cityName || '当前城市';
    var national = state.national.active && Boolean(state.national.query);
    if (national) {
      // 全国模式与范围提示（含非实时库存）合并为一条，避免同屏重复告警。
      nationalNote.hidden = true;
      nationalNote.textContent = '';
      return;
    }
    var scope = '本城搜索（' + cityName + '）';
    nationalNote.textContent = scope + ' · 方舟相关度/分店记录不代表实时库存';
    nationalNote.hidden = false;
  }

  function renderBoxCatalog() {
    var panel = boxCatalogPanel;
    if (!panel) return;
    var bc = state.boxCatalog;
    if (!bc.open) {
      panel.hidden = true;
      setCatalogMode(false);
      return;
    }
    panel.hidden = false;
    setCatalogMode(true);
    syncCatalogChrome();
    if (boxCatalogQ && boxCatalogQ.value !== bc.query) boxCatalogQ.value = bc.query;
    if (boxCatalogClear) boxCatalogClear.hidden = !bc.query;
    var totalStores = state.data ? state.data.stores.length : 0;
    if (boxCatalogScope) {
      boxCatalogScope.textContent =
        (state.cityName || '当前城市') + '全部门店 · 记录不代表实时库存 · 分店记录为门店级目击/盒号线索' + (state.data && state.data.cached ? ' · 离线缓存' : '');
    }
    clear(boxCatalogList);
    if (boxCatalogEmpty) boxCatalogEmpty.hidden = true;
    if (boxCatalogStatus) boxCatalogStatus.classList.remove('is-error');
    if (bc.loading) {
      if (boxCatalogStatus) boxCatalogStatus.textContent = '正在读取盒号目录…';
      return;
    }
    if (bc.error) {
      if (boxCatalogStatus) {
        boxCatalogStatus.textContent = bc.error;
        boxCatalogStatus.classList.add('is-error');
      }
      return;
    }
    var entries = catalogDisplayBoxes();
    var q = bc.query.trim();
    var matched = catalogMatchedEntries(entries, q);
    if (q && !bc.autoSelected) {
      bc.autoSelected = true;
      if (isExactBoxQuery(q, matched)) bc.selectedId = matched[0].id;
    }
    if (boxCatalogStatus) {
      boxCatalogStatus.textContent = q
        ? '匹配 ' + matched.length + ' / ' + entries.length + ' 个盒号'
        : '共 ' + entries.length + ' 个盒号';
    }
    if (!matched.length) {
      var boxLike = false;
      if (q && window.ArkData && typeof window.ArkData.isBoxQuery === 'function') {
        boxLike = window.ArkData.isBoxQuery(q);
      } else if (q) {
        boxLike = /\d/.test(q);
      }
      if (boxCatalogEmpty) {
        boxCatalogEmpty.hidden = false;
        if (boxCatalogEmptyTitle) {
          boxCatalogEmptyTitle.textContent = !entries.length && !q
            ? '盒号目录暂无可显示的盒号。'
            : boxLike
              ? '盒号目录暂无此号。'
              : '盒号目录没有匹配“' + q + '”的盒号。';
        }
        if (boxCatalogEmptySub) {
          boxCatalogEmptySub.textContent = q
            ? boxLike
              ? '当前已验证目录未收录“' + q + '”；可清空搜索查看全部盒号，或通过现有投稿表单补充目击线索（不会自动发布）。'
              : '可以换个商品名、盒号或“通行证”等别名，或清空搜索查看全部盒号。'
            : '当前目录未返回任何盒号，请稍后重新加载。';
        }
        if (boxCatalogClearEmpty) boxCatalogClearEmpty.hidden = !q;
        if (boxCatalogContribute) {
          boxCatalogContribute.hidden = !q;
          boxCatalogContribute.href = contributeUrl('observation', '');
        }
      }
      return;
    }
    var evidence = boxEvidenceMap();
    var cityName = state.cityName || '当前城市';
    var frag = document.createDocumentFragment();
    matched.forEach(function (entry) {
      var stores = evidence[entry.id] || [];
      var li = el('li', 'box-catalog-entry');
      var btn = el('button', 'box-catalog-item');
      btn.type = 'button';
      btn.setAttribute('data-box-id', entry.id);
      var selected = bc.selectedId === entry.id;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.setAttribute('aria-expanded', selected ? 'true' : 'false');
      var top = el('div', 'box-catalog-top');
      top.appendChild(el('span', 'box-catalog-no', '盒号 ' + entry.box_no));
      top.appendChild(el('span', 'tag soft', BOX_STATUS_LABELS[entry.status] || '状态待确认'));
      btn.appendChild(top);
      btn.appendChild(el('p', 'box-catalog-name', entry.name || '商品名待确认'));
      btn.appendChild(
        el(
          'p',
          'box-catalog-meta' + (stores.length ? '' : ' no-evidence'),
          stores.length
            ? stores.length + ' 家有记录'
            : selected
              ? '已收录该盒号'
              : '已收录该盒号，暂无' + cityName + '分店记录'
        )
      );
      li.appendChild(btn);
      if (selected) li.appendChild(buildBoxCatalogDetail(entry, stores, totalStores));
      frag.appendChild(li);
    });
    boxCatalogList.appendChild(frag);
  }

  function loadBoxCatalog() {
    var bc = state.boxCatalog;
    bc.token += 1;
    var token = bc.token;
    bc.loading = true;
    bc.error = '';
    renderBoxCatalog();
    if (!window.ArkData || typeof window.ArkData.catalog !== 'function') {
      bc.loading = false;
      bc.error = '当前数据层不支持盒号目录；仍可使用搜索框按盒号数字查找门店。';
      renderBoxCatalog();
      return;
    }
    Promise.resolve()
      .then(function () {
        return window.ArkData.catalog(state.data);
      })
      .then(
        function (boxes) {
          if (token !== bc.token || !bc.open) return;
          bc.loading = false;
          bc.boxes = Array.isArray(boxes) ? boxes : [];
          bc.error = '';
          if (!state.emptyCatalog.boxes || state.emptyCatalog.error) {
            state.emptyCatalog.boxes = bc.boxes.slice();
            state.emptyCatalog.error = '';
          }
          renderBoxCatalog();
        },
        function () {
          if (token !== bc.token || !bc.open) return;
          bc.loading = false;
          bc.boxes = null;
          bc.error = '盒号目录暂时无法读取或与当前数据版本不一致，无法展示目录；仍可使用搜索框按盒号数字查找门店。';
          renderBoxCatalog();
        }
      );
  }

  function openBoxCatalog(initialQuery) {
    if (!state.data) return;
    cancelPendingNationalRestore();
    var bc = state.boxCatalog;
    var active = document.activeElement;
    bc.opener =
      active && active !== document.body && !(boxCatalogPanel && boxCatalogPanel.contains(active))
        ? active
        : null;
    bc.prevScroll = panelScrollTop();
    bc.prevListScroll = listEl && typeof listEl.scrollTop === 'number' ? listEl.scrollTop : 0;
    bc.open = true;
    bc.selectedId = '';
    bc.autoSelected = false;
    if (typeof initialQuery === 'string') {
      bc.query = initialQuery.slice(0, 80);
    } else if (
      state.query &&
      (isCatalogLikeQuery(state.query) || catalogMatchesForEmpty(emptyCatalogBoxes(), state.query).length > 0)
    ) {
      bc.query = state.query.slice(0, 80);
    }
    if (boxCatalogToggle) {
      boxCatalogToggle.hidden = false;
      boxCatalogToggle.setAttribute('aria-expanded', 'true');
      boxCatalogToggle.classList.add('active');
    }
    loadBoxCatalog();
  }

  function isCatalogLikeQuery(query) {
    var text = safeText(query);
    if (!text) return false;
    if (window.ArkData && typeof window.ArkData.isBoxQuery === 'function' && window.ArkData.isBoxQuery(text)) return true;
    return /怪奇|通行证|通行认证|盲盒|亚克力/.test(text);
  }

  function panelScrollTop() {
    var elNode = document.scrollingElement || document.documentElement;
    return elNode ? elNode.scrollTop || 0 : 0;
  }

  function restorePanelScroll(top) {
    try {
      if (window.scrollTo) window.scrollTo(0, top);
      if (panelScrollTop() !== top) {
        var scrollers = [listEl, boxCatalogPanel];
        scrollers.forEach(function (node) {
          if (node && typeof node.scrollTop === 'number') node.scrollTop = top;
        });
      }
    } catch (err) {
      /* ignore */
    }
  }

  function closeBoxCatalog(restoreFocus) {
    var bc = state.boxCatalog;
    if (!bc.open) return;
    bc.open = false;
    bc.token += 1;
    bc.selectedId = '';
    bc.autoSelected = false;
    if (boxCatalogPanel) boxCatalogPanel.hidden = true;
    setCatalogMode(false);
    if (boxCatalogToggle) {
      boxCatalogToggle.setAttribute('aria-expanded', 'false');
      boxCatalogToggle.classList.remove('active');
    }
    updateCatalogBanner();
    if (state.national.active && state.national.query) renderNationalResults();
    else renderList();
    restorePanelScroll(bc.prevScroll);
    if (listEl && typeof listEl.scrollTop === 'number') listEl.scrollTop = bc.prevListScroll;
    if (restoreFocus) {
      var target = null;
      var opener = bc.opener;
      bc.opener = null;
      if (opener && opener.isConnected && typeof opener.focus === 'function' && !(boxCatalogPanel && boxCatalogPanel.contains(opener))) {
        if (!opener.closest || !opener.closest('[hidden]')) target = opener;
      }
      if (!target) target = boxCatalogToggle;
      if (target) {
        try {
          target.focus({ preventScroll: true });
        } catch (err) {
          target.focus();
        }
      }
    } else {
      bc.opener = null;
    }
  }

  function resetBoxCatalogForLoad() {
    var bc = state.boxCatalog;
    bc.open = false;
    bc.token += 1;
    bc.query = '';
    bc.selectedId = '';
    bc.autoSelected = false;
    bc.boxes = null;
    bc.loading = false;
    bc.error = '';
    if (boxCatalogPanel) boxCatalogPanel.hidden = true;
    setCatalogMode(false);
    if (boxCatalogToggle) {
      boxCatalogToggle.setAttribute('aria-expanded', 'false');
      boxCatalogToggle.classList.remove('active');
      boxCatalogToggle.hidden = true;
    }
    if (boxCatalogQ) boxCatalogQ.value = '';
    if (boxCatalogClear) boxCatalogClear.hidden = true;
  }

  function clearBoxCatalogQuery() {
    var bc = state.boxCatalog;
    bc.query = '';
    bc.selectedId = '';
    bc.autoSelected = false;
    if (boxCatalogQ) boxCatalogQ.value = '';
    if (boxCatalogClear) boxCatalogClear.hidden = true;
    renderBoxCatalog();
  }

  function buildGuide() {
    var malls = [];
    var byMall = {};
    state.filtered.forEach(function (store) {
      var mall = mallGroupLabel(store.mall, state.cityId);
      if (!byMall[mall]) {
        byMall[mall] = { mall: mall, floors: [], byFloor: {}, count: 0, rawFloors: [] };
        malls.push(byMall[mall]);
      }
      byMall[mall].rawFloors.push(safeText(store.floor));
    });
    state.filtered.forEach(function (store) {
      var mall = mallGroupLabel(store.mall, state.cityId);
      var g = byMall[mall];
      var floorRaw = safeText(store.floor);
      var floorInfo = null;
      if (window.ArkData && typeof window.ArkData.floorGroupInfo === 'function') {
        floorInfo = window.ArkData.floorGroupInfo(floorRaw, g.rawFloors);
      }
      var floorKey = floorInfo ? floorInfo.key : floorRaw || '楼层待确认';
      var floor = floorInfo ? floorInfo.label : !floorRaw || floorRaw === '待确认' ? '楼层待确认' : floorRaw;
      if (!g.byFloor[floorKey]) {
        g.byFloor[floorKey] = { floor: floor, stores: [] };
        g.floors.push(g.byFloor[floorKey]);
      }
      g.byFloor[floorKey].stores.push(store);
      g.count += 1;
    });
    malls.sort(function (a, b) {
      return compareText(a.mall, b.mall);
    });
    var frag = document.createDocumentFragment();
    malls.forEach(function (g) {
      var sec = el('section', 'guide-group');
      var head = el('h3', 'guide-mall-title');
      head.appendChild(el('span', '', g.mall));
      head.appendChild(el('span', 'guide-count', g.count + ' 家'));
      sec.appendChild(head);
      g.floors.sort(function (a, b) {
        var ra = floorRank(a.floor);
        var rb = floorRank(b.floor);
        if (ra !== rb) return ra - rb;
        return compareText(a.floor, b.floor);
      });
      g.floors.forEach(function (f) {
        var fhead = el('p', 'guide-floor-title', f.floor);
        sec.appendChild(fhead);
        var ul = el('ul', 'store-list guide-list');
        var guideBoxContext = queryBoxContext();
        f.stores.forEach(function (store) {
          ul.appendChild(buildCard(store, guideBoxContext));
        });
        sec.appendChild(ul);
      });
      frag.appendChild(sec);
    });
    return frag;
  }

  function renderList() {
    clear(listEl);
    if (state.guide && state.filtered.length) {
      listEl.className = 'guide-list-root';
      listEl.appendChild(buildGuide());
    } else {
      listEl.className = 'store-list';
      var frag = document.createDocumentFragment();
      var listBoxContext = queryBoxContext();
      state.filtered.forEach(function (store) {
        frag.appendChild(buildCard(store, listBoxContext));
      });
      listEl.appendChild(frag);
    }
    var total = state.data ? state.data.stores.length : 0;
    resultCount.hidden = false;
    resultCount.textContent = hasActiveFilters()
      ? state.filtered.length + ' / ' + total + ' 家'
      : '共 ' + total + ' 家门店';
    resultCount.setAttribute(
      'aria-label',
      hasActiveFilters()
        ? '显示 ' + state.filtered.length + ' / 共 ' + total + ' 家门店'
        : '共 ' + total + ' 家门店'
    );
    var resetVisible = hasActiveFilters();
    resetFilters.hidden = !resetVisible;
    if (guideToggle) guideToggle.hidden = !(state.data && state.filtered.length > 0);
    syncGuideUi();
    if (boxCatalogToggle) boxCatalogToggle.hidden = !state.data;
    updateEmptyState(total);
    var showEmpty = state.filtered.length === 0 && !(state.national.active && state.national.query);
    stateEmpty.hidden = !showEmpty;
    listEl.hidden = state.filtered.length === 0;
    updateSearchNote();
  }

  function updateEmptyState(total) {
    if (!stateEmptyTitle || !stateEmptySub) return;
    var cityName = state.cityName || '当前城市';
    var emptyCity = total === 0 && !hasActiveFilters();
    if (emptyCity) {
      stateEmptyTitle.textContent = cityName + '暂未收录公开门店。';
      stateEmptySub.textContent = '如果知道当地售卖明日方舟周边的门店，可以通过投稿补充；投稿会由 GitHub 公开表单收集。';
      resetEmpty.hidden = true;
    } else {
      stateEmptyTitle.textContent = '没有符合条件的门店。';
      stateEmptySub.textContent = '可以换个关键词，或重置筛选查看' + cityName + '全部门店。';
      resetEmpty.hidden = false;
    }
    var catalogHint = '';
    var matchedBoxes = [];
    var q = safeText(state.query);
    var boxLike = isBoxLikeQuery(q);
    var catalogLike = isCatalogLikeQuery(q);
    if (!emptyCity && state.filtered.length === 0 && q && state.data && search(q).length === 0) {
      var boxes = emptyCatalogBoxes();
      if (!boxes) {
        ensureEmptyCatalogBoxes();
        boxes = emptyCatalogBoxes();
      }
      if (boxes) matchedBoxes = catalogMatchesForEmpty(boxes, q);
      var catalogOnlyGeneric = boxes && !matchedBoxes.length && boxLike;
      if (matchedBoxes.length || catalogOnlyGeneric || !boxes) {
        catalogHint = '本城（' + cityName + '）暂无分店记录（不代表无货）。';
        if (!boxes && state.emptyCatalog.error) {
          catalogHint = '本城（' + cityName + '）暂无分店记录（不代表无货）；盒号目录暂时无法读取，可稍后重试。';
        } else if (catalogOnlyGeneric) {
          catalogHint = '本城（' + cityName + '）暂无分店记录（不代表无货）；盒号目录暂无“' + q + '”，可改为盒号数字或商品名搜索。';
        }
      }
    }
    if (catalogHint) {
      stateEmptyTitle.textContent = matchedBoxes.length ? '盒号目录已收录' : '本城暂无分店记录';
      stateEmptySub.textContent = catalogHint;
    }
    var cityBoxList = ensureEmptyBoxList(stateEmpty, 'city-empty-boxes', '本城命中的盒号目录条目');
    renderEmptyBoxMatches(cityBoxList, matchedBoxes, '本城（' + cityName + '）');
    if (emptyBoxCatalog) {
      var showCatalogBtn = matchedBoxes.length > 0 || (Boolean(catalogHint) && (boxLike || catalogLike));
      emptyBoxCatalog.hidden = !showCatalogBtn;
      emptyBoxCatalog.textContent = '查看盒号目录';
      emptyBoxCatalog.setAttribute('data-catalog-query', showCatalogBtn ? q : '');
    }
    if (emptyContribute) {
      emptyContribute.href = contributeUrl('new-store', '');
      emptyContribute.hidden = state.national.active && Boolean(state.national.query);
    }
  }

  function contributeUrl(type, storeId) {
    var params = new URLSearchParams();
    if (state.cityId) params.set('city', state.cityId);
    params.set('type', type);
    if (storeId && ID_RE.test(storeId)) params.set('store', storeId);
    return './contribute.html?' + params.toString();
  }

  function applyFilters() {
    if (!state.data) return;
    if (state.mall) {
      var canonicalMall = state.guide
        ? canonicalGuideMall(state.mall, state.data.stores, state.cityId)
        : canonicalMallFilter(state.mall, state.data.stores, state.cityId);
      if (canonicalMall) state.mall = canonicalMall;
      else if (state.guide) state.mall = '';
      if (fMall && !nationalMode()) fMall.value = state.mall;
    }
    var base = search(state.query);
    state.filtered = sortStores(
      base.filter(function (s) {
        if (state.mall && mallFilterLabel(s.mall, state.cityId) !== state.mall) return false;
        if (state.district && districtOf(s) !== state.district) return false;
        if (state.obsOnly && !storeHasObs(s)) return false;
        if (state.level && s.arknights_level !== state.level) return false;
        if (state.product) {
          var products = Array.isArray(s.product_types) ? s.product_types : [];
          if (products.indexOf(state.product) === -1) return false;
        }
        if (state.fresh) {
          var d = daysSince(s.last_verified_at);
          if (!isFinite(d) || d < 0 || d > Number(state.fresh)) return false;
        }
        if (state.verifiedOnly && !storeVerifiedOpen(s)) return false;
        return true;
      })
    ).map(function (s) {
      return Object.assign({}, s, { mallGroup: mallGroupLabel(s.mall, state.cityId) });
    });
    syncMoreControls();
    if (state.boxCatalog.open) {
      if (state.map && state.mapOk) state.map.update(state.filtered, state.activeId, state.cityMeta);
      writeUrlState();
      return;
    }
    if (state.national.active && state.national.query) {
      renderNationalResults();
    } else {
      renderList();
    }
    if (state.map && state.mapOk) state.map.update(state.filtered, state.activeId, state.cityMeta);
    writeUrlState();
  }

  function populateFilters() {
    var malls = [];
    var seenMall = {};
    var districts = [];
    var seenDistrict = {};
    var obsCount = 0;
    var verifiedCount = 0;
    state.data.stores.forEach(function (s) {
      var rawMall = safeText(s.mall);
      var mall = rawMall ? mallFilterLabel(rawMall, state.cityId) : '';
      if (mall && !seenMall[mall]) {
        seenMall[mall] = true;
        malls.push(mall);
      }
      var d = districtOf(s);
      if (d && !seenDistrict[d]) {
        seenDistrict[d] = true;
        districts.push(d);
      }
      if (storeHasObs(s)) obsCount += 1;
      if (storeVerifiedOpen(s)) verifiedCount += 1;
    });

    clear(fMall);
    fMall.appendChild(new Option('全部商场', ''));
    malls.forEach(function (m) {
      fMall.appendChild(new Option(m, m));
    });
    clear(fDistrict);
    fDistrict.appendChild(new Option('全部区域', ''));
    districts.forEach(function (d) {
      fDistrict.appendChild(new Option(d, d));
    });
    fObsCount.textContent = String(obsCount);
    if (fVerifiedCount) fVerifiedCount.textContent = String(verifiedCount);

    if (state.mall) {
      var filterKey = state.guide
        ? canonicalGuideMall(state.mall, state.data.stores, state.cityId)
        : canonicalMallFilter(state.mall, state.data.stores, state.cityId);
      if (!filterKey || !seenMall[filterKey]) state.mall = '';
      else state.mall = filterKey;
    }
    if (state.district && !seenDistrict[state.district]) state.district = '';
    fMall.value = state.mall;
    fDistrict.value = state.district;
    fObs.setAttribute('aria-pressed', state.obsOnly ? 'true' : 'false');
    fObs.classList.toggle('active', state.obsOnly);
    syncMoreControls();
  }

  function syncMoreControls() {
    if (fLevel) fLevel.value = state.level;
    if (fProduct) fProduct.value = state.product;
    if (fFresh) fFresh.value = state.fresh;
    if (fSort) fSort.value = state.sort;
    if (fVerified) {
      fVerified.setAttribute('aria-pressed', state.verifiedOnly ? 'true' : 'false');
      fVerified.classList.toggle('active', state.verifiedOnly);
    }
    var n = activeFilterCount();
    if (filtersCount) {
      filtersCount.textContent = n ? String(n) : '';
      filtersCount.hidden = n === 0;
    }
    if (filtersToggle) {
      filtersToggle.classList.toggle('active', n > 0);
      var expanded = moreFilters && !moreFilters.hidden;
      filtersToggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
    syncNationalScope();
  }

  // 商场/区域仅本城专用：全国模式下禁用（不参与全国筛选、不静默用本城区名过滤异城），退出全国恢复原选择。
  var nationalScopeState = false;
  function syncNationalScope() {
    var nat = nationalMode();
    if (appEl) appEl.classList.toggle('national-mode', nat);
    if (fMall) {
      fMall.disabled = nat;
      fMall.setAttribute('aria-disabled', nat ? 'true' : 'false');
      fMall.value = nat ? '' : state.mall;
    }
    if (fDistrict) {
      fDistrict.disabled = nat;
      fDistrict.setAttribute('aria-disabled', nat ? 'true' : 'false');
      fDistrict.value = nat ? '' : state.district;
    }
    if (nationalScopeNote) {
      nationalScopeNote.hidden = !nat;
      nationalScopeNote.textContent = nat
        ? '商场/区域本城专用，切回恢复；非实时库存。'
        : '';
    }
    if (nat !== nationalScopeState) {
      nationalScopeState = nat;
      if (!nat && state.data) populateFilters();
    }
  }

  function syncControls() {
    qInput.value = state.query;
    clearBtn.hidden = !state.query;
    fObs.setAttribute('aria-pressed', state.obsOnly ? 'true' : 'false');
    fObs.classList.toggle('active', state.obsOnly);
    syncMoreControls();
  }

  function resetAll() {
    state.query = '';
    state.mall = '';
    state.district = '';
    state.obsOnly = false;
    state.level = '';
    state.product = '';
    state.fresh = '';
    state.verifiedOnly = false;
    state.sort = '';
    syncControls();
    if (state.national.active) {
      state.national.query = '';
      state.national.cityFilter = '';
      state.national.token += 1;
      state.national.loading = false;
      renderNationalResults();
    }
    applyFilters();
  }

  // ---- National search ----
  function renderNationalResults() {
    var ns = state.national;
    var panel = $('national-panel');
    var list = $('national-list');
    var status = $('national-status');
    var failedEl = $('national-failed');
    if (!panel || !list || !status) return;
    var active = ns.active && Boolean(ns.query);
    panel.hidden = !active;
    if (boxCatalogPanel) boxCatalogPanel.hidden = !state.boxCatalog.open;
    if (state.boxCatalog.open) return;
    updateSearchNote();
    syncMoreControls();
    syncNationalCityFilter(active && !ns.loading && !ns.error, ns);
    listEl.hidden = active || state.filtered.length === 0;
    stateEmpty.hidden = active || state.filtered.length !== 0;
    resultCount.hidden = active;
    resetFilters.hidden = active || !hasActiveFilters();
    if (nationalResetFilters) nationalResetFilters.hidden = !active || !nationalHasActiveFilters();
    if (guideToggle) guideToggle.hidden = active || !(state.data && state.filtered.length > 0);
    syncGuideUi();
    if (boxCatalogToggle) boxCatalogToggle.hidden = !state.data;
    if (nationalEmpty) {
      nationalEmpty.hidden = true;
      if (nationalEmptyBoxCatalog) nationalEmptyBoxCatalog.hidden = true;
      var oldNationalBoxes = document.getElementById('national-empty-boxes');
      if (oldNationalBoxes) {
        clear(oldNationalBoxes);
        oldNationalBoxes.hidden = true;
      }
    }
    if (!active) return;
    clear(list);
    status.textContent = '';
    if (failedEl) {
      failedEl.hidden = true;
      failedEl.textContent = '';
    }
    if (ns.loading) {
      if (fObsCount) fObsCount.textContent = '';
      if (fVerifiedCount) fVerifiedCount.textContent = '';
      status.textContent = '正在搜索全国门店…';
      return;
    }
    if (ns.error) {
      if (fObsCount) fObsCount.textContent = '';
      if (fVerifiedCount) fVerifiedCount.textContent = '';
      status.textContent = ns.error;
      if (nationalResetFilters) nationalResetFilters.hidden = true;
      return;
    }
    var all = Array.isArray(ns.results) ? ns.results : [];
    if (fObsCount) {
      fObsCount.textContent = all.length
        ? String(all.filter(function (item) { return item && item.hasObs === true; }).length)
        : '';
    }
    if (fVerifiedCount) {
      fVerifiedCount.textContent = all.length
        ? String(all.filter(function (item) { return item && item.store && storeVerifiedOpen(item.store); }).length)
        : '';
    }
    var matched = filterNationalResults(all);
    var cityBuckets = nationalCityCounts(matched);
    if (!ns.loading && !ns.error) {
      if (ns.cityFilter && !Object.prototype.hasOwnProperty.call(cityBuckets, ns.cityFilter)) ns.cityFilter = '';
    }
    syncNationalCityFilter(true, ns, cityBuckets);
    var filtered = sortNationalItems(filterNationalCity(matched, ns.cityFilter));
    var hiddenByFilters = all.length - filtered.length;
    var filterLabels = [];
    if (ns.cityFilter) filterLabels.push('城市：' + nationalCityName(ns.cityFilter));
    if (state.obsOnly) filterLabels.push('有目击');
    if (state.level) filterLabels.push('方舟相关度：' + (LEVEL_LABELS[state.level] || state.level));
    if (state.product) filterLabels.push('商品：' + (PRODUCT_LABELS[state.product] || state.product));
    if (state.fresh) filterLabels.push(state.fresh + ' 日内核对');
    if (state.verifiedOnly) filterLabels.push('营业已核实');
    var sortLabel = state.sort === 'updated' ? '最近更新' : state.sort === 'verified' ? '最近核对' : '';
    var scopeText = '关键词“' + ns.query + '”';
    var countText;
    if (all.length) {
      if (filtered.length) {
        countText =
          '全国搜索：' +
          filtered.length +
          ' 家门店' +
          (hiddenByFilters > 0 ? '（共匹配 ' + all.length + ' 家，已按筛选隐藏 ' + hiddenByFilters + ' 家）' : '') +
          '（' +
          scopeText +
          (filterLabels.length ? ' · ' + filterLabels.join(' / ') : '') +
          (sortLabel ? ' · 排序：' + sortLabel : '') +
          '）';
      } else {
        countText = '共匹配 ' + all.length + ' 家门店，当前筛选条件下显示 0 家（' + scopeText + ' · ' + filterLabels.join(' / ') + '）';
      }
    } else {
      countText = ns.failed.length
        ? '已读取城市中未找到匹配“' + ns.query + '”的门店。'
        : '全国搜索未找到匹配“' + ns.query + '”的门店。';
    }
    status.textContent = countText;
    if (ns.failed.length && failedEl) {
      var names = ns.failed
        .map(function (id) {
          for (var i = 0; i < state.cities.length; i++) {
            if (state.cities[i].id === id) return state.cities[i].name;
          }
          return id;
        })
        .join('、');
      failedEl.textContent = '以下城市资料暂时读取失败，结果可能不完整：' + names + '。';
      failedEl.hidden = false;
    }
    var frag = document.createDocumentFragment();
    filtered.forEach(function (item) {
      var store = item.store;
      if (!store || !ID_RE.test(store.id) || !CITY_ID_RE.test(item.cityId)) return;
      var li = el('li', 'national-item');
      var btn = el('button', 'national-card');
      btn.type = 'button';
      btn.setAttribute('data-city', item.cityId);
      btn.setAttribute('data-id', store.id);
      var top = el('div', 'card-top');
      top.appendChild(el('h3', 'store-name', safeText(store.name) || '未命名门店'));
      top.appendChild(el('span', 'tag soft', item.cityName));
      var nationalLevelTag = el('span', 'tag level-' + (store.arknights_level || 'unknown'), levelLabel(store));
      nationalLevelTag.setAttribute('title', LEVEL_TAG_TITLE);
      top.appendChild(nationalLevelTag);
      btn.appendChild(top);
      btn.appendChild(el('p', 'store-loc', locationText(store)));
      var relNational = relocationOf(store);
      if (relNational) {
        btn.appendChild(el('p', 'relocation-note', '迁址提示：' + safeText(relNational.notice)));
      }
      var meta = el('div', 'card-meta');
      meta.appendChild(el('span', 'meta-status', statusLabel(store)));
      var verified = safeDate(store.last_verified_at);
      if (verified) meta.appendChild(el('span', 'meta-date', '核对于 ' + verified));
      btn.appendChild(meta);
      if (safeText(item.boxNo) && safeDate(item.boxDate)) {
        btn.appendChild(
          el('p', 'card-obs box-date', '盒号 ' + safeText(item.boxNo) + ' · 分店记录 ' + safeDate(item.boxDate) + '（非实时库存）')
        );
      }
      btn.appendChild(
        el(
          'span',
          'national-action',
          item.cityId === state.cityId
            ? '查看详情'
            : '切换到' + item.cityName + '并查看详情'
        )
      );
      li.appendChild(btn);
      frag.appendChild(li);
    });
    list.appendChild(frag);
    if (!filtered.length) {
      if (all.length) renderNationalFilteredEmpty(all.length, hiddenByFilters, filterLabels);
      else renderNationalEmptyBox();
    }
  }

  // 有匹配门店但被筛选条件全部隐藏：明确区别于“暂无分店记录”，并提供清除筛选入口。
  function renderNationalFilteredEmpty(matchedCount, hiddenCount, filterLabels) {
    if (!nationalEmpty || !nationalEmptyTitle || !nationalEmptySub) return;
    var boxList = ensureEmptyBoxList(nationalEmpty, 'national-empty-boxes', '全国搜索命中的盒号目录条目');
    renderEmptyBoxMatches(boxList, [], '本次全国搜索的已查城市');
    nationalEmptyTitle.textContent = '当前筛选条件下没有显示的门店';
    nationalEmptySub.textContent =
      '本次全国搜索共匹配 ' +
      matchedCount +
      ' 家门店，其中 ' +
      hiddenCount +
      ' 家被当前筛选（' +
      filterLabels.join(' / ') +
      '）隐藏；不代表没有分店记录或没有收录，可清除筛选查看全部匹配门店。';
    if (nationalEmptyBoxCatalog) nationalEmptyBoxCatalog.hidden = true;
    if (nationalResetFilters) nationalResetFilters.hidden = false;
    nationalEmpty.hidden = false;
  }

  function renderNationalEmptyBox() {
    if (!nationalEmpty || !nationalEmptyTitle || !nationalEmptySub) return;
    var ns = state.national;
    var q = safeText(ns.query);
    if (!ns.active || !q) return;
    if (nationalResetFilters) nationalResetFilters.hidden = true;
    var boxLike = isBoxLikeQuery(q);
    var catalogLike = isCatalogLikeQuery(q);
    var boxes = emptyCatalogBoxes();
    if (!boxes) {
      ensureEmptyCatalogBoxes();
      boxes = emptyCatalogBoxes();
    }
    var matched = catalogMatchesForEmpty(boxes, q);
    var cityName = state.cityName || '当前城市';
    var scopeText = '查看目录时分店记录按当前城市（' + cityName + '）展示。';
    var boxList = ensureEmptyBoxList(nationalEmpty, 'national-empty-boxes', '全国搜索命中的盒号目录条目');
    if (!matched.length && !boxLike && boxes) {
      renderEmptyBoxMatches(boxList, [], '本次全国搜索的已查城市');
      return;
    }
    if (matched.length) {
      nationalEmptyTitle.textContent = '目录已收录，当前已查城市暂无关联门店';
      nationalEmptySub.textContent =
        '“' + q + '”在盒号目录中已收录；本次全国搜索（' +
        (ns.failed.length ? '已成功读取的城市' : '各城市') +
        '）暂无分店记录（不代表无货）。' + scopeText;
      renderEmptyBoxMatches(boxList, matched, '本次全国搜索的已查城市');
      if (nationalEmptyBoxCatalog) {
        nationalEmptyBoxCatalog.hidden = false;
        nationalEmptyBoxCatalog.textContent = '查看盒号目录';
        nationalEmptyBoxCatalog.setAttribute('data-catalog-query', q);
      }
    } else if (!boxes) {
      renderEmptyBoxMatches(boxList, [], '本次全国搜索的已查城市');
      if (state.emptyCatalog.error) {
        nationalEmptyTitle.textContent = '盒号目录暂时无法读取';
        nationalEmptySub.textContent = '暂时无法确认“' + q + '”是否已收录在盒号目录；可稍后重试或打开盒号目录。' + scopeText;
        if (nationalEmptyBoxCatalog) {
          nationalEmptyBoxCatalog.hidden = false;
          nationalEmptyBoxCatalog.textContent = '查看盒号目录';
          nationalEmptyBoxCatalog.setAttribute('data-catalog-query', q);
        }
      } else {
        nationalEmptyTitle.textContent = '正在核对盒号目录…';
        nationalEmptySub.textContent = '正在核对“' + q + '”是否已收录在盒号目录。' + scopeText;
        if (nationalEmptyBoxCatalog) nationalEmptyBoxCatalog.hidden = true;
      }
    } else if (boxLike) {
      var partial = [];
      (q.match(/\d+(?:\.0)?/g) || []).forEach(function (num) {
        partial = partial.concat(searchBoxesIn(boxes, num));
      });
      partial = uniqueBoxEntries(partial);
      if (partial.length) {
        nationalEmptyTitle.textContent = '未找到同时满足这些条件的已收录盒号';
        nationalEmptySub.textContent =
          '盒号目录中有与查询中盒号匹配的记录，但未同时满足其余条件“' + q + '”；可缩短关键词重试。' + scopeText;
        renderEmptyBoxMatches(boxList, partial, '本次全国搜索的已查城市');
      } else {
        nationalEmptyTitle.textContent = '盒号目录暂无此号。';
        nationalEmptySub.textContent = '当前已验证目录未收录“' + q + '”；可改为盒号数字或商品名搜索，或切换城市查看。' + scopeText;
        renderEmptyBoxMatches(boxList, [], '本次全国搜索的已查城市');
      }
      if (nationalEmptyBoxCatalog) nationalEmptyBoxCatalog.hidden = true;
    } else {
      renderEmptyBoxMatches(boxList, [], '本次全国搜索的已查城市');
      return;
    }
    nationalEmpty.hidden = false;
  }

  function runNationalSearch() {
    var ns = state.national;
    var query = state.query.trim();
    if (ns.active && !ns.originCity) ns.originCity = state.cityId;
    ns.query = query;
    ns.token += 1;
    var token = ns.token;
    if (!ns.active || !query) {
      ns.cityFilter = '';
      ns.loading = false;
      ns.error = '';
      renderNationalResults();
      return;
    }
    if (!window.ArkData || typeof window.ArkData.national !== 'function') {
      ns.loading = false;
      ns.error = '当前数据层不支持全国搜索。';
      renderNationalResults();
      return;
    }
    ns.loading = true;
    ns.error = '';
    renderNationalResults();
    Promise.resolve()
      .then(function () {
        return window.ArkData.national(query);
      })
      .then(
        function (res) {
          if (token !== ns.token) return;
          ns.loading = false;
          ns.results = res && Array.isArray(res.results) ? res.results : [];
          ns.failed = res && Array.isArray(res.failed) ? res.failed : [];
          renderNationalResults();
        },
        function () {
          if (token !== ns.token) return;
          ns.loading = false;
          ns.results = [];
          ns.failed = [];
          ns.error = '全国搜索暂时失败，请稍后重试或切回本城搜索。';
          renderNationalResults();
        }
      );
  }

  function setNationalActive(active) {
    var ns = state.national;
    ns.active = Boolean(active);
    var hadGuide = false;
    if (ns.active) {
      hadGuide = exitGuideToCityList();
      ns.originCity = state.cityId;
      if (hadGuide) writeUrlState();
    }
    else {
      ns.originCity = '';
      ns.cityFilter = '';
      state.nationalReturn = null;
    }
    if (nationalToggle) {
      nationalToggle.setAttribute('aria-pressed', ns.active ? 'true' : 'false');
      nationalToggle.classList.toggle('active', ns.active);
    }
    syncNationalScope();
    if (ns.active) {
      if (!state.query.trim()) {
        ns.results = [];
        ns.failed = [];
        ns.loading = false;
        ns.error = '';
        ns.query = '';
        ns.cityFilter = '';
      } else {
        runNationalSearch();
        return;
      }
    } else {
      // 退出全国：清掉全国面板状态，但保留当前搜索词与通用筛选/排序，
      // 基于本城数据重新计算 filtered、控件计数、结果数与 URL，不无提示清条件。
      ns.query = '';
      ns.cityFilter = '';
      ns.results = [];
      ns.failed = [];
      ns.loading = false;
      ns.error = '';
      ns.token += 1;
      syncControls();
      applyFilters();
      renderNationalResults();
      return;
    }
    renderNationalResults();
  }

  function openNationalResult(cityId, storeId) {
    if (!CITY_ID_RE.test(cityId) || !ID_RE.test(storeId)) return;
    var originQuery = state.national.query || state.query.trim();
    var ctx = buildNationalContext(originQuery, storeId);
    ctx.originData = state.data;
    ctx.detailCity = cityId;
    ctx.detailId = '';
    ctx.phase = 'opening';
    ctx.returning = false;
    ctx.pushed = cityId !== state.cityId || !state.data;
    ctx.noDetailPush = true;
    state.nationalReturn = ctx;
    state.national.active = false;
    state.national.token += 1;
    state.national.loading = false;
    if (nationalToggle) {
      nationalToggle.setAttribute('aria-pressed', 'false');
      nationalToggle.classList.remove('active');
    }
    if (cityId === state.cityId && state.data) {
      renderNationalResults();
      if (!storeById(storeId)) {
        state.nationalReturn = null;
        return;
      }
      openDetail(storeId, true);
      return;
    }
    state.pendingOpenId = storeId;
    state.pendingOpenReplace = true;
    state.pendingOpenSkipPush = true;
    switchCity(cityId, { push: true, keepQuery: true, nationalOpen: true });
  }

  // ---- Detail ----
  function storeById(id) {
    if (!state.data) return null;
    for (var i = 0; i < state.data.stores.length; i++) {
      if (state.data.stores[i].id === id) return state.data.stores[i];
    }
    return null;
  }

  function boxById(id, detailBoxes) {
    var list = (state.data && state.data.boxes) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i];
    }
    if (Array.isArray(detailBoxes)) {
      for (var j = 0; j < detailBoxes.length; j++) {
        if (detailBoxes[j] && detailBoxes[j].id === id) return detailBoxes[j];
      }
    }
    return null;
  }

  function section(titleText) {
    var sec = el('section', 'detail-section');
    sec.appendChild(el('h3', 'section-title', titleText));
    return sec;
  }

  function metaRow(key, value) {
    var row = el('div', 'meta-row');
    row.appendChild(el('span', 'meta-key', key));
    row.appendChild(el('span', 'meta-val', value || '—'));
    return row;
  }

  function precisionNote(store) {
    var p = store.coordinate_precision;
    if (p === 'store') return '导航到门店位置，到店以现场为准。';
    if (p === 'area') return '位置为大致区域，导航到附近后请按地址查找，到店以现场为准。';
    return '导航到商场后请按楼层查找，到店以现场为准。';
  }

  function renderObservation(obs, detailBoxes, store) {
    var item = el('article', 'obs-item');
    var brand = isBrandAnnouncement(obs);
    var legacy = !brand && store ? isLegacyObservation(store, obs) : false;
    if (legacy) item.classList.add('is-legacy-obs');
    if (brand) item.classList.add('is-brand-obs');
    var head = el('div', 'obs-head');
    var date = safeDate(obs.observed_at);
    head.appendChild(el('span', 'obs-date', (brand ? '公告日期 ' : '记录日期 ') + (date || '未知')));
    var when = freshnessLabel(date, obs.freshness);
    if (when) head.appendChild(el('span', 'tag ' + (when === '历史' ? 'soft' : 'warn'), when));
    if (legacy) head.appendChild(el('span', 'tag legacy-tag', '仅限旧址'));
    if (brand) head.appendChild(el('span', 'tag brand-tag', '品牌公告 · 未证实本店到货'));
    item.appendChild(head);
    if (legacy) {
      item.appendChild(
        el('p', 'obs-legacy-note', '旧址历史目击：发生于迁址前的旧址，仅限旧址记录，不代表现址或当前库存。')
      );
    }
    if (brand) {
      item.appendChild(
        el('p', 'obs-brand-note', '品牌级公告，未证实本店到货；不计作分店目击、门店盒号或本店在售依据。')
      );
    }

    if (!brand) {
      var parts = [];
      (Array.isArray(obs.product_types) ? obs.product_types : []).forEach(function (p) {
        if (PRODUCT_LABELS[p]) parts.push(PRODUCT_LABELS[p]);
      });
      var boxIds = Array.isArray(obs.box_ids) ? obs.box_ids : [];
      if (boxIds.length) {
        var lookup = boxLookup(detailBoxes);
        boxIds.forEach(function (id) {
          var no = boxLabelForId(id, lookup);
          if (no) parts.push('盒号 ' + no + (lookup[safeText(id)] ? '' : '（编号）'));
        });
      }
      if (parts.length) item.appendChild(el('p', 'obs-products', parts.join(' · ')));
    }

    var title = safeText(obs.source_title);
    var sourceType = SOURCE_TYPE_LABELS[obs.source_type] || '公开来源';
    var url = safeHttpUrl(obs.source_url);
    if (title || url) {
      var srcLine = el('p', 'obs-source');
      if (url) {
        var a = el('a', 'source-link', title || '查看来源');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        srcLine.appendChild(a);
      } else {
        srcLine.appendChild(el('span', '', title));
      }
      item.appendChild(srcLine);
    }
    var author = safeText(obs.source_author);
    item.appendChild(el('p', 'obs-meta', sourceType + (author ? ' · ' + author : '')));
    return item;
  }

  function renderDetailSummary(store) {
    clear(detailTags);
    detailTitle.textContent = safeText(store.name) || '未命名门店';
    var rel = relocationOf(store);

    var level = levelLabel(store);
    detailTags.appendChild(el('span', 'tag level-' + (store.arknights_level || 'unknown'), level));
    var verify = verificationLabel(store);
    if (verify) detailTags.appendChild(el('span', 'tag soft', verify));
    detailTags.appendChild(el('span', 'tag soft', statusLabel(store)));

    clear(detailBody);

    // Location block
    var locSec = section('位置');
    var addr = safeText(store.address);
    locSec.appendChild(el('p', 'detail-loc', locationText(store)));
    locSec.appendChild(el('p', 'detail-addr', addr || '暂无地址'));
    var peerCityRaw = safeText(store.city).toLowerCase();
    var peerCity = CITY_ID_RE.test(peerCityRaw) ? peerCityRaw : state.cityId;
    var peerMall = safeText(store.mall) ? mallFilterLabel(store.mall, peerCity) : '';
    var peerCount = 0;
    if (peerCity && peerMall && state.data && Array.isArray(state.data.stores)) {
      peerCount = sameMallCompanions(store, state.data.stores, peerCity).length;
    }
    var peerLink = el('a', 'detail-peer-mall');
    peerLink.setAttribute('data-testid', 'peer-mall');
    if (peerCount > 0) {
      var peerUrl = peerMallGuideUrl(peerCity, peerMall);
      if (peerUrl) {
        peerLink.setAttribute('href', peerUrl);
        peerLink.href = peerUrl;
        peerLink.textContent = '逛同商场 · 另 ' + peerCount + ' 家';
      } else {
        peerLink.hidden = true;
        peerLink.removeAttribute('href');
      }
    } else {
      peerLink.hidden = true;
      peerLink.removeAttribute('href');
    }
    locSec.appendChild(peerLink);
    if (rel) {
      var relBox = el('div', 'relocation-note detail-relocation');
      relBox.appendChild(el('p', 'relocation-title', '迁址提示'));
      relBox.appendChild(el('p', 'relocation-text', safeText(rel.notice)));
      relBox.appendChild(el('p', 'relocation-meta', '旧名：' + oldNamesText(rel)));
      relBox.appendChild(el('p', 'relocation-meta', '旧址：' + safeText(rel.oldAddress) + '（已失效，请勿前往）'));
      relBox.appendChild(el('p', 'relocation-meta', '现址导航：' + safeText(rel.toAddress) + '（仅导航至现址）'));
      relBox.appendChild(el('p', 'relocation-meta', '迁址公告见下方公开来源。'));
      locSec.appendChild(relBox);
    }
    var nav = navUrl(store);
    detailNav.hidden = !nav;
    if (nav) detailNav.href = nav;
    else detailNav.removeAttribute('href');
    detailCopy.disabled = !addr;
    locSec.appendChild(el('p', 'note', precisionNote(store)));
    locSec.appendChild(
      el(
        'p',
        'note warn-note',
        '页面记录反映当时的情况，不代表实时库存；营业状态与商品情况以现场为准，到店前请先确认。'
      )
    );
    detailBody.appendChild(locSec);

    // Info block
    var infoSec = section('门店信息');
    var verified = safeDate(store.last_verified_at);
    infoSec.appendChild(metaRow('最近核对', verified ? verified + '（' + freshnessLabel(verified, '') + '）' : '未知'));
    infoSec.appendChild(metaRow('门店状态', statusLabel(store)));
    if (rel) {
      infoSec.appendChild(metaRow('迁址', rel.movedOn + ' 迁至' + rel.toArea + '（' + rel.toMall + ' ' + rel.toFloor + '）'));
    }
    infoSec.appendChild(metaRow('方舟相关度', level));
    var products = (Array.isArray(store.product_types) ? store.product_types : [])
      .map(function (p) {
        return PRODUCT_LABELS[p] || '';
      })
      .filter(Boolean);
    infoSec.appendChild(metaRow('商品类型', products.join(' / ') || '待核实'));
    detailBody.appendChild(infoSec);

    // Observations block (from list data)：分店记录与品牌公告分开呈现，品牌公告不计作分店目击。
    var obs = branchObservationsForStore(store.id);
    var brandObs = brandObservationsForStore(store.id);
    var obsSec = section(obs.length ? '公开记录（' + obs.length + '）' : '公开记录');
    obsSec.id = 'detail-observations';
    if (!obs.length) {
      obsSec.appendChild(el('p', 'note', '暂无分店目击或相关记录。'));
    } else {
      var hasLegacyObs = obs.some(function (o) {
        return isLegacyObservation(store, o);
      });
      obsSec.appendChild(
        el(
          'p',
          'note',
          hasLegacyObs
            ? '迁址前的目击发生在旧址，以下旧址历史目击仅限旧址，不代表现址或当前库存。'
            : '记录按日期展示，只代表当时的情况，不代表当前库存。'
        )
      );
      obs.slice().sort(function (a, b) {
        return String(b.observed_at || '').localeCompare(String(a.observed_at || ''));
      }).forEach(function (o) {
        obsSec.appendChild(renderObservation(o, [], store));
      });
    }
    appendBrandObservations(obsSec, brandObs, [], store);
    detailBody.appendChild(obsSec);

    var lookup0 = boxLookup([]);
    var holder = el('div', 'detail-boxes');
    holder.id = 'detail-boxes';
    renderAssociatedBoxes(holder, store, branchObservationsForStore(store.id), [], lookup0);
    detailBody.appendChild(holder);

    var contribSec = section('投稿补充');
    contribSec.appendChild(el('p', 'note', '发现信息有误、有新的目击或门店闭店搬迁？通过 GitHub 公开表单提交，由你登录账号确认。'));
    var contribRow = el('div', 'detail-contrib');
    [
      { type: 'update-store', text: '纠错' },
      { type: 'observation', text: '目击' },
      { type: 'closure-move', text: '闭店搬迁' },
    ].forEach(function (item) {
      var a = el('a', 'btn small', item.text);
      a.href = contributeUrl(item.type, store.id);
      contribRow.appendChild(a);
    });
    contribSec.appendChild(contribRow);
    detailBody.appendChild(contribSec);

    var loadingNote = el('p', 'detail-loading', '正在读取来源与详情…');
    loadingNote.id = 'detail-loading';
    detailBody.appendChild(loadingNote);
    updateDetailTripButtons();
  }

  function updateDetailTripButtons() {
    var id = state.activeId;
    var trips = state.trips;
    var fav = Boolean(id && trips && trips.hasFavorite(id));
    var stop = Boolean(id && trips && trips.hasStop(id));
    if (detailFav) {
      detailFav.disabled = !trips || !id;
      detailFav.setAttribute('aria-pressed', fav ? 'true' : 'false');
      detailFav.classList.toggle('is-on', fav);
      if (detailFavText) detailFavText.textContent = fav ? '已收藏' : '收藏';
    }
    if (detailStop) {
      detailStop.disabled = !trips || !id;
      detailStop.setAttribute('aria-pressed', stop ? 'true' : 'false');
      detailStop.classList.toggle('is-on', stop);
      if (detailStopText) detailStopText.textContent = stop ? '已加入路线' : '加入路线';
    }
  }

  function renderAssociatedBoxes(holder, store, obs, detailBoxes, lookup) {
    clear(holder);
    var map = lookup || boxLookup(detailBoxes);
    var boxes = storeBoxIds(store, obs)
      .map(function (id) {
        var no = boxLabelForId(id, map);
        return no ? { text: '盒号 ' + no + (map[id] ? '' : '（编号）'), missing: !map[id] } : null;
      })
      .filter(Boolean);
    if (!boxes.length) {
      if (state.catalogUnavailable && storeBoxIds(store, obs).length) {
        var warnSec = section('关联盒号');
        warnSec.appendChild(el('p', 'note', '盒号目录暂时无法读取，相关盒号无法确认，请以门店详情为准。'));
        holder.appendChild(warnSec);
      }
      return;
    }
    var boxSec = section('关联盒号');
    var anyMissing = false;
    boxes.forEach(function (b) {
      if (b.missing) anyMissing = true;
      boxSec.appendChild(el('span', 'tag box-tag', b.text));
    });
    if (anyMissing) {
      boxSec.appendChild(el('p', 'note', '盒号目录暂时无法读取，以上为编号；完整盒号以门店详情为准。'));
    }
    holder.appendChild(boxSec);
  }

  function appendBrandObservations(obsSec, brandObs, detailBoxes, store) {
    if (!brandObs.length) return;
    var groupTitle = el('h4', 'obs-group-title', '品牌公告 · 未证实本店到货（不计分店目击）');
    obsSec.appendChild(groupTitle);
    obsSec.appendChild(
      el('p', 'note', '以下为品牌级公开公告，保留原日期与来源；不能证明本店到货或在售。')
    );
    brandObs.slice().sort(function (a, b) {
      return String(b.observed_at || '').localeCompare(String(a.observed_at || ''));
    }).forEach(function (o) {
      obsSec.appendChild(renderObservation(o, detailBoxes, store));
    });
  }

  function renderObservationBoxes(store, detailData) {
    var obsSec = $('detail-observations');
    if (!obsSec) return;
    var obs = branchObservationsForStore(store.id);
    var brandObs = brandObservationsForStore(store.id);
    if (!obs.length && !brandObs.length) return;
    var detailBoxes = Array.isArray(detailData.boxes) ? detailData.boxes : [];
    while (obsSec.firstChild) obsSec.removeChild(obsSec.firstChild);
    obsSec.appendChild(el('h3', 'section-title', obs.length ? '公开记录（' + obs.length + '）' : '公开记录'));
    if (obs.length) {
      var hasLegacyObs = obs.some(function (o) {
        return isLegacyObservation(store, o);
      });
      obsSec.appendChild(
        el(
          'p',
          'note',
          hasLegacyObs
            ? '迁址前的目击发生在旧址，以下旧址历史目击仅限旧址，不代表现址或当前库存。'
            : '记录按日期展示，只代表当时的情况，不代表当前库存。'
        )
      );
      obs.slice().sort(function (a, b) {
        return String(b.observed_at || '').localeCompare(String(a.observed_at || ''));
      }).forEach(function (o) {
        obsSec.appendChild(renderObservation(o, detailBoxes, store));
      });
    } else {
      obsSec.appendChild(el('p', 'note', '暂无分店目击或相关记录。'));
    }
    appendBrandObservations(obsSec, brandObs, detailBoxes, store);
  }

  function renderDetailExtra(store, detailData) {
    var existing = $('detail-loading');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    if (!detailData) return;
    var detailBoxes = Array.isArray(detailData.boxes) ? detailData.boxes : [];

    var sources = Array.isArray(detailData.sources) ? detailData.sources : [];
    if (sources.length) {
      var srcSec = section('公开来源（' + sources.length + '）');
      srcSec.appendChild(el('p', 'note', '只整理事实、日期与公开链接，不复制原文和图片。'));
      sources.forEach(function (src) {
        if (!src || typeof src !== 'object') return;
        var box = el('div', 'source-item');
        var title = safeText(src.title);
        var url = safeHttpUrl(src.url);
        if (url) {
          var a = el('a', 'source-link', title || '查看来源');
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          box.appendChild(a);
        } else {
          box.appendChild(el('p', 'source-title', title || '公开来源'));
        }
        var meta = [];
        var author = safeText(src.author);
        if (author) meta.push(author);
        var pub = safeDate(src.published_at);
        if (pub) meta.push('发布 ' + pub);
        var acc = safeDate(src.accessed_at);
        if (acc) meta.push('核验 ' + acc);
        meta.push(SOURCE_TYPE_LABELS[src.type] || '公开来源');
        box.appendChild(el('p', 'obs-meta', meta.join(' · ')));
        srcSec.appendChild(box);
      });
      detailBody.appendChild(srcSec);
    }

    if (detailBoxes.length) {
      var holder = $('detail-boxes');
      if (holder && state.activeId === store.id) {
        renderAssociatedBoxes(holder, store, branchObservationsForStore(store.id), detailBoxes);
      }
      renderObservationBoxes(store, detailData);
      var detailSec = section('盒号详情');
      detailBoxes.forEach(function (b) {
        if (!b || typeof b !== 'object') return;
        var item = el('div', 'box-item');
        var head = el('div', 'obs-head');
        head.appendChild(el('span', 'box-no', '盒号 ' + (safeText(b.box_no) || '未知')));
        head.appendChild(el('span', 'tag soft', BOX_STATUS_LABELS[b.status] || '状态待确认'));
        item.appendChild(head);
        var name = safeText(b.name);
        if (name) item.appendChild(el('p', 'obs-source', name));
        item.appendChild(el('p', 'obs-meta', '状态描述商品是否发售，不代表门店当前有货。'));
        detailSec.appendChild(item);
      });
      detailBody.appendChild(detailSec);
    }
  }

  // 详情弹层按模态处理：背景主内容不可聚焦、鼠标/触摸不可交互，Tab 在弹层内循环。
  // inert 同时会把背景从辅助技术树中移除，不需要额外 aria-hidden。
  function syncBackgroundInert(open) {
    if (!appEl) return;
    if (open) {
      appEl.setAttribute('inert', '');
    } else {
      appEl.removeAttribute('inert');
    }
  }

  function isVisibleFocusable(node) {
    if (!node || node.disabled) return false;
    if (node.hidden) return false;
    if (node.closest && node.closest('[hidden]')) return false;
    return true;
  }

  function detailFocusables() {
    var nodes = detail.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      if (isVisibleFocusable(nodes[i])) out.push(nodes[i]);
    }
    return out;
  }

  function focusDetailInitial() {
    try {
      detail.focus({ preventScroll: true });
    } catch (err) {
      detail.focus();
    }
  }

  function trapDetailTab(event) {
    if (detail.hidden) return false;
    var items = detailFocusables();
    var active = document.activeElement;
    if (!items.length) {
      event.preventDefault();
      focusDetailInitial();
      return true;
    }
    var idx = items.indexOf(active);
    if (idx === -1) {
      event.preventDefault();
      (event.shiftKey ? items[items.length - 1] : items[0]).focus();
      return true;
    }
    if (event.shiftKey && idx === 0) {
      event.preventDefault();
      items[items.length - 1].focus();
      return true;
    }
    if (!event.shiftKey && idx === items.length - 1) {
      event.preventDefault();
      items[0].focus();
      return true;
    }
    return false;
  }

  function restoreFocusAfterClose(closedId) {
    var candidates = [];
    if (state.lastFocus && state.lastFocus.isConnected && state.lastFocus !== document.body && document.contains(state.lastFocus)) {
      candidates.push(state.lastFocus);
    }
    var card = null;
    if (closedId) {
      var roots = [listEl];
      if (boxCatalogList) roots.push(boxCatalogList);
      for (var r = 0; r < roots.length && !card; r++) {
        var cards = roots[r].querySelectorAll('.store-card');
        for (var i = 0; i < cards.length; i++) {
          if (cards[i].getAttribute('data-id') === closedId) {
            card = cards[i];
            break;
          }
        }
      }
    }
    if (card && isVisibleFocusable(card)) candidates.push(card);
    candidates.push(qInput, viewList);
    state.lastFocus = null;
    for (var c = 0; c < candidates.length; c++) {
      var node = candidates[c];
      if (!node || typeof node.focus !== 'function') continue;
      if (node === qInput || node === viewList) {
        if (node.closest && node.closest('[hidden]')) continue;
        var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
        if (!rect || (rect.width === 0 && rect.height === 0)) continue;
      }
      try {
        node.focus({ preventScroll: true });
      } catch (err) {
        try {
          node.focus();
        } catch (ignore) {
          continue;
        }
      }
      if (document.activeElement === node) return;
    }
  }

  // 详情弹层打开期间：body 变为 overflow:hidden 会让滚动容器从 html 换到 body，
  // 浏览器滚动锚定/原生 scrollRestoration 据此重算并覆盖自定义滚动恢复。
  // 仅弹层期间临时关闭浏览器默认恢复与滚动锚定；关闭时立即还原，不影响其他页面。
  function suspendBrowserScrollRestore() {
    if (state.detailAnchorSuspended) return;
    state.detailAnchorSuspended = true;
    try {
      if (typeof document.documentElement.style.setProperty === 'function') {
        state.savedOverflowAnchor = document.documentElement.style.getPropertyValue
          ? document.documentElement.style.getPropertyValue('overflow-anchor')
          : '';
        state.savedOverflowAnchorPriority = document.documentElement.style.getPropertyPriority
          ? document.documentElement.style.getPropertyPriority('overflow-anchor')
          : '';
        document.documentElement.style.setProperty('overflow-anchor', 'none');
      }
    } catch (err) {
      /* ignore */
    }
    try {
      if (window.history && typeof window.history.scrollRestoration === 'string') {
        state.savedScrollRestoration = window.history.scrollRestoration;
        window.history.scrollRestoration = 'manual';
      }
    } catch (err) {
      /* ignore */
    }
  }
  function resumeBrowserScrollRestore() {
    if (!state.detailAnchorSuspended) return;
    state.detailAnchorSuspended = false;
    try {
      if (typeof document.documentElement.style.removeProperty === 'function') {
        if (state.savedOverflowAnchor) {
          document.documentElement.style.setProperty('overflow-anchor', state.savedOverflowAnchor, state.savedOverflowAnchorPriority || '');
        } else {
          document.documentElement.style.removeProperty('overflow-anchor');
        }
      }
    } catch (err) {
      /* ignore */
    }
    try {
      if (
        window.history &&
        typeof window.history.scrollRestoration === 'string' &&
        state.savedScrollRestoration
      ) {
        window.history.scrollRestoration = state.savedScrollRestoration;
      }
    } catch (err) {
      /* ignore */
    }
    state.savedScrollRestoration = null;
  }

  function openDetail(id, pushHash) {
    var store = storeById(id);
    if (!store) {
      if (state.data && Array.isArray(state.data.staleRelocationIds) && state.data.staleRelocationIds.indexOf(id) !== -1) {
        toast('有门店已迁址，请联网更新');
      }
      return;
    }
    setMenuOpen(false);
    var alreadyOpen = !detail.hidden;
    if (!alreadyOpen) {
      var active = document.activeElement;
      // 仅记录弹层外的真实触发元素；分享直达/空焦点时留空，关闭后回退到卡片或搜索框。
      state.lastFocus = active && active !== document.body && !detail.contains(active) ? active : null;
    }
    state.lastClosedId = '';
    state.activeId = id;
    state.detailToken += 1;
    var token = state.detailToken;
    var nr = state.nationalReturn;
    if (nr && nr.phase === 'opening' && !nr.returning && nr.detailCity === state.cityId) {
      nr.phase = 'open';
      nr.detailId = id;
    }

    suspendBrowserScrollRestore();
    detail.hidden = false;
    detailBackdrop.hidden = false;
    shell.classList.add('has-detail');
    document.body.classList.add('detail-open');
    syncBackgroundInert(true);
    detail.scrollTop = 0;
    renderDetailSummary(store);

    if (pushHash) {
      var nextUrl = viewParamForUrl() + '#store=' + encodeURIComponent(id);
      try {
        if (pushHash === 'replace') history.replaceState({ store: id }, '', nextUrl);
        else {
          history.pushState({ store: id }, '', nextUrl);
          if (state.nationalReturn) state.nationalReturn.pushed = true;
        }
      } catch (err) {
        /* ignore */
      }
    }

    updateActiveCard();
    if (state.map && state.mapOk) state.map.update(state.filtered, state.activeId, state.cityMeta);

    var loadDetail = window.ArkData && typeof window.ArkData.detail === 'function'
      ? window.ArkData.detail(store, state.data)
      : Promise.reject(new Error('detail unavailable'));

    Promise.resolve(loadDetail).then(
      function (detailData) {
        if (token !== state.detailToken) return;
        renderDetailExtra(store, detailData);
      },
      function () {
        if (token !== state.detailToken) return;
        var existing = $('detail-loading');
        if (existing) {
          existing.textContent = '来源与盒号详情暂时无法加载，以上为门店基础信息与公开记录。';
          existing.classList.add('error-text');
        }
      }
    );

    focusDetailInitial();
  }

  function hideDetailVisual() {
    var closedId = state.activeId || state.lastClosedId;
    state.lastClosedId = closedId;
    state.detailToken += 1;
    state.activeId = '';
    detail.hidden = true;
    detailBackdrop.hidden = true;
    shell.classList.remove('has-detail');
    document.body.classList.remove('detail-open');
    resumeBrowserScrollRestore();
    syncBackgroundInert(false);
    updateActiveCard();
    if (state.map && state.mapOk) state.map.update(state.filtered, '', state.cityMeta);
    return closedId;
  }

  function closeDetail(options) {
    var opts = options || {};
    if (detail.hidden) return;
    var nr = state.nationalReturn;
    if (nr && !opts.skipNationalReturn && (nr.phase === 'open' || nr.phase === 'opening')) {
      if (nr.phase === 'opening') {
        nr.phase = 'open';
        nr.detailId = state.activeId;
      }
      nr.phase = 'returning';
      nr.returning = true;
      hideDetailVisual();
      if (nr.pushed && typeof history.back === 'function') {
        try {
          history.back();
          return;
        } catch (err) {
          /* fall through to sync restore */
        }
      }
      beginNationalReturn(nr);
      writeUrlState();
      return;
    }
    var closedId = hideDetailVisual();
    if (!opts.keepHash) {
      try {
        history.replaceState(null, '', viewParamForUrl());
      } catch (err) {
        /* ignore */
      }
    }
    if (!opts.skipRestore) {
      restoreFocusAfterClose(closedId);
    }
  }

  function updateActiveCard() {
    var roots = [listEl];
    if (boxCatalogList) roots.push(boxCatalogList);
    roots.forEach(function (root) {
      var wraps = root.querySelectorAll('.store-card-wrap');
      for (var w = 0; w < wraps.length; w++) {
        var inner = wraps[w].querySelector('.store-card');
        wraps[w].classList.toggle('active', Boolean(inner && inner.getAttribute('data-id') === state.activeId));
      }
      var cards = root.querySelectorAll('.store-card');
      for (var i = 0; i < cards.length; i++) {
        var active = cards[i].getAttribute('data-id') === state.activeId;
        cards[i].classList.toggle('active', active);
        if (active) cards[i].setAttribute('aria-current', 'true');
        else cards[i].removeAttribute('aria-current');
      }
    });
  }

  function syncDetailFromHash(options) {
    var opts = options || {};
    var id = parseStoreHash(location.hash);
    if (id) {
      if (state.activeId !== id || detail.hidden) openDetail(id, false);
    } else if (OLD_ANCHORS[location.hash]) {
      location.replace('./hub.html' + location.hash);
    } else {
      var staleHash = /^#store=([a-z0-9-]{1,80})$/.exec(location.hash || '');
      if (
        staleHash &&
        state.data &&
        Array.isArray(state.data.staleRelocationIds) &&
        state.data.staleRelocationIds.indexOf(staleHash[1]) !== -1
      ) {
        toast('有门店已迁址，请联网更新');
      }
      closeDetail({ keepHash: true, skipRestore: Boolean(opts.skipRestore) });
    }
  }

  // ---- Map ----
  function initMap() {
    if (state.map) return;
    if (!window.ArkMap || typeof window.ArkMap.mount !== 'function') {
      degradeMap();
      return;
    }
    try {
      state.map = window.ArkMap.mount(mapCanvas, function (id) {
        if (typeof id !== 'string' || !ID_RE.test(id)) return;
        if (!storeById(id)) return;
        openDetail(id, true);
      });
      if (!state.map || typeof state.map.update !== 'function') throw new Error('invalid map api');
      state.mapOk = true;
      mapCanvas.hidden = false;
      mapFallback.hidden = true;
    } catch (err) {
      state.map = null;
      degradeMap();
    }
  }

  function degradeMap() {
    state.mapOk = false;
    mapCanvas.hidden = true;
    mapFallback.hidden = false;
    state.view = 'list';
    applyView();
    writeUrlState();
  }

  // ---- Trips (favorites & route) ----
  function initTrips() {
    if (state.trips || !window.ArkTrips || typeof window.ArkTrips.mount !== 'function' || !tripsRoot) return;
    try {
      state.trips = window.ArkTrips.mount({
        root: tripsRoot,
        onOpen: function (id) {
          if (typeof id !== 'string' || !ID_RE.test(id)) return;
          if (!storeById(id)) return;
          openDetail(id, true);
        },
        onSwitchCity: function (cityId) {
          if (typeof cityId !== 'string' || !CITY_ID_RE.test(cityId)) return false;
          var known = false;
          for (var i = 0; i < state.cities.length; i++) {
            if (state.cities[i].id === cityId) {
              known = true;
              break;
            }
          }
          if (!known || cityId === state.cityId) return false;
          switchCity(cityId, { push: true });
          return true;
        },
        onChange: function () {
          syncTripMarkers();
        },
      });
    } catch (err) {
      state.trips = null;
    }
  }

  function syncTripMarkers() {
    if (!state.trips) return;
    var roots = [listEl];
    if (boxCatalogList) roots.push(boxCatalogList);
    roots.forEach(function (root) {
      var nodes = root.querySelectorAll('.card-action[data-act]');
      for (var i = 0; i < nodes.length; i++) {
        var btn = nodes[i];
        var id = btn.getAttribute('data-id');
        var act = btn.getAttribute('data-act');
        var on = act === 'fav' ? state.trips.hasFavorite(id) : state.trips.hasStop(id);
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        var label = btn.querySelector('span');
        if (label) {
          if (act === 'fav') label.textContent = on ? '已收藏' : '收藏';
          else label.textContent = on ? '已加入路线' : '加入路线';
        }
        btn.setAttribute('aria-label', (on ? (act === 'fav' ? '取消收藏 ' : '从路线移出 ') : act === 'fav' ? '收藏 ' : '加入路线 ') + (safeText(storeById(id) && storeById(id).name) || '门店'));
      }
    });
    updateDetailTripButtons();
  }

  // ---- Data loading ----
  function setLoading(isLoading) {
    state.loading = Boolean(isLoading);
    stateLoading.hidden = !isLoading;
    if (isLoading) {
      stateError.hidden = true;
      stateEmpty.hidden = true;
      listEl.hidden = true;
      if (nationalPanelEl) nationalPanelEl.hidden = true;
      if (boxCatalogToggle) boxCatalogToggle.hidden = true;
      if (nationalNote) {
        nationalNote.hidden = true;
        nationalNote.textContent = '';
      }
    }
  }

  function showLoadError(cityName) {
    state.loading = false;
    stateLoading.hidden = true;
    stateError.hidden = false;
    stateEmpty.hidden = true;
    listEl.hidden = true;
    if (nationalNote) {
      nationalNote.hidden = true;
      nationalNote.textContent = '';
    }
    resultCount.textContent = '门店资料暂不可用';
    resultCount.hidden = false;
    resetFilters.hidden = true;
    if (boxCatalogToggle) boxCatalogToggle.hidden = true;
    var msg = stateError.querySelector('p');
    if (msg) {
      msg.textContent = (cityName || state.cityName || '当前城市') + '门店资料暂时读取失败，请检查网络后重试。';
    }
    if (reloadData) reloadData.disabled = false;
  }

  function referencedBoxIds(data) {
    var seen = {};
    var out = [];
    function add(id) {
      var key = safeText(id);
      if (!key || seen[key]) return;
      seen[key] = true;
      out.push(key);
    }
    (data.stores || []).forEach(function (s) {
      if (s && Array.isArray(s.box_ids)) s.box_ids.forEach(add);
    });
    (data.observations || []).forEach(function (o) {
      if (o && Array.isArray(o.box_ids)) o.box_ids.forEach(add);
    });
    return out;
  }

  function evaluateCatalog(data) {
    var refs = referencedBoxIds(data);
    var byId = {};
    (data.boxes || []).forEach(function (b) {
      if (b && safeText(b.id)) byId[safeText(b.id)] = b;
    });
    var known = 0;
    var missing = 0;
    refs.forEach(function (id) {
      if (byId[id] && safeText(byId[id].box_no)) known += 1;
      else missing += 1;
    });
    return { refs: refs.length, known: known, missing: missing, catalogEmpty: (data.boxes || []).length === 0 };
  }

  function updateDataBanner(data) {
    var date = safeDate(data && data.updatedAt);
    var age = date ? freshnessLabel(date, '') : '';
    dataDate.textContent = date ? '资料日期 ' + date : '资料日期未知';
    if (age) {
      dataAge.textContent = age;
      dataAge.hidden = false;
      dataAge.className = 'data-age' + (age === '历史' ? ' is-stale' : age === '当天' ? ' is-fresh' : '');
    } else {
      dataAge.hidden = true;
      dataAge.textContent = '';
    }
    var cached = Boolean(data && data.cached);
    cacheBadge.hidden = !cached;
    cacheBadge.title = '当前显示的是浏览器本地缓存资料，可能不是最新。';
    var staleIds = data && Array.isArray(data.staleRelocationIds) ? data.staleRelocationIds : [];
    var staleNote = staleIds.length ? '有门店已迁址，请联网更新（已隐藏旧址记录，收藏与路线保留）。' : '';
    var msg = '';
    if (cached) {
      msg = '当前为离线缓存' + (date ? '（资料日期 ' + date + '）' : '') + '，可能不是最新；请重新加载。';
    } else if (age === '历史') {
      msg = '资料日期已超过 30 天，记录仅供历史参考，到店前请先确认。';
    }
    if (staleNote) msg = msg ? msg + staleNote : staleNote;
    if (msg) {
      dataWarningText.textContent = msg;
      dataWarning.hidden = false;
    } else {
      dataWarningText.textContent = '';
      dataWarning.hidden = true;
    }
  }

  function updateCatalogBanner() {
    var info = state.data ? evaluateCatalog(state.data) : { missing: 0, catalogEmpty: false };
    state.catalogUnavailable = info.missing > 0 && info.catalogEmpty;
    state.partialBoxes = info.missing > 0 && !info.catalogEmpty;
    if (state.catalogUnavailable) {
      catalogWarning.textContent = '盒号目录暂时无法读取，列表仅显示可从盒号编号确认的数字，完整盒号以门店详情为准。';
      catalogWarning.hidden = false;
    } else if (state.partialBoxes) {
      catalogWarning.textContent = '部分关联盒号未收录在目录中，仅显示编号数字，完整盒号以门店详情为准。';
      catalogWarning.hidden = false;
    } else {
      catalogWarning.hidden = true;
    }
  }

  function renderCityOptions() {
    if (!fCity) return;
    clear(fCity);
    var list = state.cities && state.cities.length ? state.cities : [{ id: state.cityId, name: state.cityName }];
    var hasCurrent = false;
    list.forEach(function (c) {
      if (!c || !CITY_ID_RE.test(c.id) || typeof c.name !== 'string') return;
      if (c.id === state.cityId) hasCurrent = true;
      fCity.appendChild(new Option(c.name, c.id));
    });
    if (!hasCurrent) fCity.appendChild(new Option(state.cityName || state.cityId, state.cityId));
    fCity.value = state.cityId;
  }

  function updateBrandCity() {
    if (brandCity) brandCity.textContent = (state.cityName || '') + '谷店地图';
    if (mapPanel) mapPanel.setAttribute('aria-label', (state.cityName || '') + '门店地图');
    document.title = 'arkmap ' + (state.cityName || '') + '谷店地图';
    if (navContribute) navContribute.href = contributeUrl('new-store', '');
  }

  function onLoaded(data, requestedCity, token) {
    if (token !== state.loadToken) return;
    state.data = {
      stores: data.stores,
      observations: Array.isArray(data.observations) ? data.observations : [],
      boxes: Array.isArray(data.boxes) ? data.boxes : [],
      version: data.version,
      updatedAt: data.updatedAt,
      cached: Boolean(data.cached),
      staleRelocationIds: Array.isArray(data.staleRelocationIds) ? data.staleRelocationIds.slice() : [],
      cityId: data.cityId || requestedCity,
      cityName: data.cityName || '',
      cityMeta: data.cityMeta || null,
      channel: typeof data.channel === 'string' ? data.channel : '',
    };
    state.cityId = data.cityId || requestedCity;
    state.cityName = data.cityName || state.cityId;
    state.cityMeta = data.cityMeta || { id: state.cityId, name: state.cityName };
    renderCityOptions();
    updateBrandCity();
    state.loading = false;
    stateLoading.hidden = true;
    stateError.hidden = true;

    updateDataBanner(data);
    updateCatalogBanner();
    syncBackgroundInert(false);
    if (reloadData) reloadData.disabled = false;
    fObsCount.textContent = '';
    normalizeGuideState(true);
    if (!state.suppressRecentCity) writeRecentCity(state.cityId);
    populateFilters();
    syncControls();
    applyFilters();
    var wantMapView = initialView === 'map' || state.pendingMapView;
    state.pendingMapView = false;
    initialView = 'list';
    initMap();
    if (state.map && state.mapOk) state.map.update(state.filtered, state.activeId, state.cityMeta);
    if (wantMapView) {
      if (state.mapOk) state.view = 'map';
      else {
        state.view = 'list';
        applyView();
        writeUrlState();
        toast('地图暂时不可用，已切换为列表查店');
      }
    }
    applyView();
    if (state.trips) {
      state.trips.update(state.cityId, data.stores, {
        staleIds: Array.isArray(data.staleRelocationIds) ? data.staleRelocationIds : [],
      });
    }
    syncTripMarkers();
    var pendingNational = state.pendingNationalRestore;
    state.pendingNationalRestore = null;
    if (pendingNational && pendingNational.cityId === state.cityId) {
      var activeNational = Boolean(pendingNational.active && pendingNational.query);
      state.query = pendingNational.query || '';
      state.national.active = activeNational;
      state.national.query = pendingNational.query || '';
      state.national.originCity = activeNational ? pendingNational.cityId : '';
      state.national.results = activeNational && Array.isArray(pendingNational.results) ? pendingNational.results.slice() : [];
      state.national.failed = activeNational && Array.isArray(pendingNational.failed) ? pendingNational.failed.slice() : [];
      state.national.cityFilter = activeNational && typeof pendingNational.cityFilter === 'string' && CITY_ID_RE.test(pendingNational.cityFilter) ? pendingNational.cityFilter : '';
      state.national.loading = false;
      state.national.error = '';
      state.national.token += 1;
      if (nationalToggle) {
        nationalToggle.setAttribute('aria-pressed', activeNational ? 'true' : 'false');
        nationalToggle.classList.toggle('active', activeNational);
      }
      syncControls();
      applyFilters();
      if (activeNational) {
        renderList();
        renderNationalResults();
      }
    }
    writeUrlState();
    state.suppressRecentCity = false;
    state.pendingGuideNotice = '';
    if (pendingNational && pendingNational.cityId === state.cityId) {
      applyNationalScroll(pendingNational);
      restoreNationalFocus(pendingNational.sourceId || state.lastClosedId);
      state.lastClosedId = '';
      return;
    }
    var pending = state.pendingOpenId;
    state.pendingOpenId = '';
    var pendingReplace = Boolean(state.pendingOpenReplace);
    var pendingSkipPush = Boolean(state.pendingOpenSkipPush);
    state.pendingOpenReplace = false;
    state.pendingOpenSkipPush = false;
    if (pending && storeById(pending)) {
      openDetail(pending, pendingReplace || pendingSkipPush ? 'replace' : true);
    } else {
      if (pending || state.pendingNotice) toast(state.pendingNotice || '未找到该门店公开信息。');
      var nrPending = state.nationalReturn;
      if (nrPending && nrPending.phase === 'opening' && !nrPending.returning) {
        beginNationalReturn(nrPending);
        state.pendingNotice = '';
        return;
      }
      syncDetailFromHash();
    }
    state.pendingNotice = '';
  }

  function resolveStoreDeepLink(storeId) {
    if (!storeId) return;
    var fallbackCity = state.cityId;
    var resolve = window.ArkData && typeof window.ArkData.resolveStore === 'function' ? window.ArkData.resolveStore : null;
    var finish = function (resolved) {
      var res = resolved && typeof resolved === 'object' ? resolved : null;
      if (res && res.ok && CITY_ID_RE.test(res.cityId || '') && res.storeId === storeId) {
        state.cityId = res.cityId;
        state.cityName = res.cityName || cityNameFor(res.cityId);
        state.cityMeta = res.cityMeta || { id: state.cityId, name: state.cityName };
        state.pendingOpenId = storeId;
        state.pendingOpenReplace = true;
        state.pendingNotice = '';
        load(state.cityId);
        return;
      }
      if (res && res.reason === 'stale' && CITY_ID_RE.test(res.cityId || '')) {
        state.cityId = res.cityId;
        state.cityName = res.cityName || cityNameFor(res.cityId);
        state.cityMeta = res.cityMeta || { id: state.cityId, name: state.cityName };
        state.pendingNotice = '有门店已迁址，请联网更新';
        load(state.cityId);
        return;
      }
      state.pendingNotice = res && res.reason === 'unavailable' ? '门店链接暂时无法解析，请稍后重试。' : '未找到该门店的公开信息。';
      if (CITY_ID_RE.test(fallbackCity || '')) state.cityId = fallbackCity;
      load(state.cityId);
    };
    var request;
    try {
      request = resolve ? resolve(storeId) : Promise.resolve(null);
    } catch (err) {
      request = Promise.reject(err);
    }
    Promise.resolve(request).then(finish, function () {
      finish({ ok: false, reason: 'unavailable' });
    });
  }

  function load(cityId, options) {
    var opts = options || {};
    var targetCity = CITY_ID_RE.test(cityId || '') ? cityId : state.cityId || 'shanghai';
    var nrLoad = state.nationalReturn;
    if (!opts.nationalOpen && !opts.keepNationalReturn) cancelPendingNationalRestore();
    if (nrLoad && opts.nationalOpen) nrLoad.nationalOpen = true;
    if (nrLoad && !opts.nationalOpen && !opts.keepNationalReturn) {
      state.nationalReturn = null;
      if (nrLoad.phase === 'returning' && nrLoad.openedHistory && typeof history.back === 'function') {
        suppressNationalPop += 1;
        try {
          history.back();
        } catch (err) {
          suppressNationalPop = Math.max(0, suppressNationalPop - 1);
        }
      }
    }
    state.loadToken += 1;
    var token = state.loadToken;
    resetBoxCatalogForLoad();
    resetEmptyCatalogForLoad();
    setLoading(true);
    resultCount.hidden = false;
    resultCount.textContent = '正在读取门店资料…';
    state.detailToken += 1;
    state.activeId = '';
    detail.hidden = true;
    detailBackdrop.hidden = true;
    shell.classList.remove('has-detail');
    document.body.classList.remove('detail-open');
    resumeBrowserScrollRestore();
    syncBackgroundInert(false);
    if (reloadData) reloadData.disabled = true;
    if (nationalPanelEl) nationalPanelEl.hidden = true;
    if (state.national.active && state.national.query) {
      renderNationalResults();
    }
    if (!window.ArkData || typeof window.ArkData.load !== 'function') {
      showLoadError();
      return;
    }
    var request;
    try {
      // 显式使用 load({city})；旧版无参 load() 仅供未升级数据层回退。
      request = window.ArkData.load({ city: targetCity });
    } catch (err) {
      request = Promise.reject(err);
    }
    Promise.resolve(request).then(
      function (data) {
        if (token !== state.loadToken) return;
        if (!data || !Array.isArray(data.stores)) throw new Error('invalid data');
        onLoaded(data, targetCity, token);
      },
      function () {
        if (token !== state.loadToken) return;
        state.loading = false;
        state.data = null;
        state.filtered = [];
        state.cityId = targetCity;
        state.cityName = cityNameFor(targetCity);
        state.cityMeta = { id: targetCity, name: state.cityName };
        renderCityOptions();
        updateBrandCity();
        showLoadError(state.cityName);
        var hadMapIntent = state.pendingMapView || initialView === 'map' || state.view === 'map';
        state.pendingMapView = false;
        initialView = 'list';
        if (hadMapIntent) {
          state.view = 'list';
          applyView();
          writeUrlState();
        }
        if (state.map && state.mapOk) state.map.update([], '', state.cityMeta);
        if (state.trips) state.trips.update('', []);
        if (nationalPanelEl) nationalPanelEl.hidden = true;
        resultCount.textContent = state.cityName + '门店资料暂不可用';
      }
    );
  }

  function cityNameFor(cityId) {
    for (var i = 0; i < state.cities.length; i++) {
      if (state.cities[i].id === cityId) return state.cities[i].name;
    }
    return cityId === 'shanghai' ? '上海' : cityId;
  }

  function switchCity(cityId, options) {
    var opts = options || {};
    if (!CITY_ID_RE.test(cityId || '')) return;
    if (cityId === state.cityId && state.data && !opts.force) {
      if (state.national.active) setNationalActive(false);
      return;
    }
    var nrSwitch = state.nationalReturn;
    if (!opts.nationalOpen) cancelPendingNationalRestore();
    if (nrSwitch && !opts.nationalOpen) {
      state.nationalReturn = null;
      if (nrSwitch.phase === 'returning' && nrSwitch.openedHistory && typeof history.back === 'function') {
        suppressNationalPop += 1;
        try {
          history.back();
          setTimeout(function () {
            if (suppressNationalPop > 0) suppressNationalPop -= 1;
          }, 120);
        } catch (err) {
          suppressNationalPop = Math.max(0, suppressNationalPop - 1);
        }
        opts = Object.assign({}, opts, { push: true });
      }
    }
    state.cityId = cityId;
    state.cityName = cityNameFor(cityId);
    state.cityMeta = { id: cityId, name: state.cityName };
    state.mall = '';
    state.district = '';
    state.obsOnly = false;
    state.level = '';
    state.product = '';
    state.fresh = '';
    state.verifiedOnly = false;
    state.sort = '';
    exitGuide();
    syncMoreControls();
    syncGuideUi();
    state.national.active = false;
    state.national.token += 1;
    state.national.loading = false;
    state.national.cityFilter = '';
    if (nationalToggle) {
      nationalToggle.setAttribute('aria-pressed', 'false');
      nationalToggle.classList.remove('active');
    }
    renderCityOptions();
    updateBrandCity();
    if (opts.nationalOpen && state.nationalReturn) {
      state.nationalReturn.navigating = true;
      nationalUrlLock += 1;
    }
    if (opts.push) writeUrlState('push');
    else writeUrlState();
    if (opts.nationalOpen) {
      state.cityName = cityNameFor(cityId);
      state.cityMeta = { id: cityId, name: state.cityName };
      renderCityOptions();
      updateBrandCity();
      if (state.nationalReturn) state.nationalReturn.openedHistory = true;
      try {
        var params = filterParams();
        var qs = params.toString();
        var next = location.pathname + (qs ? '?' + qs : '') + '#store=' + encodeURIComponent(state.pendingOpenId || '');
        history.pushState({ store: state.pendingOpenId || '' }, '', next);
      } catch (err) {
        /* ignore */
      }
      nationalUrlLock = Math.max(0, nationalUrlLock - 1);
    }
    load(cityId, { push: Boolean(opts.push), nationalOpen: Boolean(opts.nationalOpen) });
  }

  function loadCityIndex() {
    if (!window.ArkData || typeof window.ArkData.cities !== 'function') return Promise.resolve(false);
    return Promise.resolve()
      .then(function () {
        return window.ArkData.cities();
      })
      .then(
        function (index) {
          if (!index || !Array.isArray(index.cities)) return;
          state.cities = index.cities.filter(function (c) {
            return c && CITY_ID_RE.test(c.id) && typeof c.name === 'string';
          });
          state.citiesFailed = false;
          renderCityOptions();
          if (state.trips && typeof state.trips.setCities === 'function') {
            state.trips.setCities(state.cities);
          }
          return true;
        },
        function () {
          state.citiesFailed = true;
          renderCityOptions();
          return false;
        }
      );
  }

  function startGuideLoad() {
    var requested = state.explicitCity || '';
    var finish = function () {
      var hasCity = function (id) {
        return state.cities.some(function (c) { return c.id === id; });
      };
      if (requested && hasCity(requested)) {
        state.cityId = requested;
        state.initialCity = requested;
        state.cityName = cityNameFor(requested);
        state.suppressRecentCity = false;
        load(requested);
        return;
      }
      // 未知/无效城市：安全回落到最近或默认城市，不把无效或回退城市写成用户默认城市。
      var recent = readRecentCity();
      var fallback = recent && hasCity(recent) ? recent : 'shanghai';
      if (requested) {
        state.pendingGuideNotice = '导览链接中的城市暂未收录，已回落到默认城市楼层导览。';
      }
      state.explicitCity = '';
      state.cityId = fallback;
      state.initialCity = fallback;
      state.cityName = cityNameFor(fallback);
      state.cityMeta = { id: fallback, name: state.cityName };
      state.suppressRecentCity = true;
      renderCityOptions();
      updateBrandCity();
      load(fallback);
    };
    loadCityIndex().then(finish, finish);
  }

  function syncUrlControlsFromLocation() {
    var params = new URLSearchParams(location.search);
    state.query = (params.get('q') || '').slice(0, 80);
    state.mall = params.get('mall') || '';
    state.district = params.get('district') || '';
    state.obsOnly = params.get('obs') === '1';
    state.level = LEVEL_ORDER[params.get('level')] !== undefined ? params.get('level') : '';
    state.product = PRODUCT_LABELS[params.get('product')] ? params.get('product') : '';
    state.fresh = params.get('fresh') === '7' || params.get('fresh') === '30' ? params.get('fresh') : '';
    state.verifiedOnly = params.get('verified') === '1';
    state.sort = params.get('sort') === 'updated' || params.get('sort') === 'verified' ? params.get('sort') : '';
    var rawView = params.get('view');
    var view = rawView === 'map' && state.mapOk ? 'map' : 'list';
    state.view = view;
    state.guide = rawView === 'guide';
    state.guideMallRaw = state.guide ? state.mall : '';
    var city = params.get('city') || '';
    state.national.cityFilter = '';
    syncControls();
  }

  // ---- Events ----
  qInput.addEventListener('input', function () {
    state.query = qInput.value.slice(0, 80);
    clearBtn.hidden = !state.query;
    retryEmptyCatalogAfterError();
    if (state.boxCatalog.open) {
      closeBoxCatalog(false);
      return;
    }
    if (state.national.active) {
      state.national.cityFilter = '';
      if (state.query.trim()) runNationalSearch();
      else {
        state.national.query = '';
        state.national.cityFilter = '';
        state.national.token += 1;
        state.national.loading = false;
        renderNationalResults();
      }
    }
    applyFilters();
  });

  clearBtn.addEventListener('click', function () {
    state.query = '';
    qInput.value = '';
    clearBtn.hidden = true;
    retryEmptyCatalogAfterError();
    if (state.boxCatalog.open) closeBoxCatalog(false);
    if (state.national.active) {
      state.national.query = '';
      state.national.cityFilter = '';
      state.national.token += 1;
      state.national.loading = false;
      renderNationalResults();
    }
    applyFilters();
    qInput.focus();
  });

  if (fCity) {
    fCity.addEventListener('change', function () {
      switchCity(fCity.value, { push: true });
    });
  }

  if (nationalCitySelect) {
    nationalCitySelect.addEventListener('change', function () {
      if (!state.national.active || !state.national.query) {
        state.national.cityFilter = '';
        return;
      }
      var value = nationalCitySelect.value;
      state.national.cityFilter = CITY_ID_RE.test(value) ? value : '';
      renderNationalResults();
    });
  }

  if (nationalToggle) {
    nationalToggle.addEventListener('click', function () {
      if (state.boxCatalog.open) closeBoxCatalog(false);
      setNationalActive(!state.national.active);
    });
  }

  if (filtersToggle && moreFilters) {
    filtersToggle.addEventListener('click', function () {
      moreFilters.hidden = !moreFilters.hidden;
      syncMoreControls();
    });
  }

  if (guideToggle) {
    guideToggle.addEventListener('click', function () {
      if (state.boxCatalog.open) return;
      if (state.guide) {
        exitGuideToCityList();
        return;
      }
      state.guide = true;
      state.view = 'list';
      state.pendingMapView = false;
      state.guideMallRaw = state.mall || '';
      normalizeGuideState(false);
      applyView();
      renderList();
      writeUrlState('push');
    });
  }

  if (guideShareBtn) {
    guideShareBtn.addEventListener('click', function () {
      if (!state.guide || !state.data) return;
      var url = guideViewShareUrl();
      copyText(url, '导览链接已复制', '导览链接复制失败，请手动复制');
    });
  }

  if (fMall) {
    fMall.addEventListener('change', function () {
      if (state.national.active) {
        // 全国模式禁用本城商场筛选，避免把本城商场名静默用于跨城结果。
        fMall.value = state.mall;
        return;
      }
      state.mall = fMall.value;
      applyFilters();
    });
  }

  if (fDistrict) {
    fDistrict.addEventListener('change', function () {
      if (state.national.active) {
        fDistrict.value = state.district;
        return;
      }
      state.district = fDistrict.value;
      applyFilters();
    });
  }

  fObs.addEventListener('click', function () {
    state.obsOnly = !state.obsOnly;
    syncControls();
    applyFilters();
  });

  if (fLevel) {
    fLevel.addEventListener('change', function () {
      state.level = fLevel.value;
      syncMoreControls();
      applyFilters();
    });
  }
  if (fProduct) {
    fProduct.addEventListener('change', function () {
      state.product = fProduct.value;
      syncMoreControls();
      applyFilters();
    });
  }
  if (fFresh) {
    fFresh.addEventListener('change', function () {
      state.fresh = fFresh.value;
      syncMoreControls();
      applyFilters();
    });
  }
  if (fSort) {
    fSort.addEventListener('change', function () {
      state.sort = fSort.value;
      syncMoreControls();
      applyFilters();
    });
  }
  if (fVerified) {
    fVerified.addEventListener('click', function () {
      state.verifiedOnly = !state.verifiedOnly;
      syncMoreControls();
      applyFilters();
    });
  }

  listEl.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var btn = target.closest('.card-action[data-act]');
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    var id = btn.getAttribute('data-id');
    var act = btn.getAttribute('data-act');
    if (!state.trips || !ID_RE.test(id)) return;
    if (act === 'fav') state.trips.toggleFavorite(id);
    else if (act === 'stop') state.trips.toggleStop(id);
  });

  var nationalListEl = $('national-list');
  if (nationalListEl) {
    nationalListEl.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      var btn = target.closest('.national-card');
      if (!btn) return;
      openNationalResult(btn.getAttribute('data-city'), btn.getAttribute('data-id'));
    });
  }

  if (boxCatalogToggle) {
    boxCatalogToggle.addEventListener('click', function () {
      if (state.boxCatalog.open) closeBoxCatalog(true);
      else openBoxCatalog();
    });
  }
  if (boxCatalogBack) {
    boxCatalogBack.addEventListener('click', function () {
      closeBoxCatalog(true);
    });
  }
  if (boxCatalogQ) {
    boxCatalogQ.addEventListener('input', function () {
      state.boxCatalog.query = boxCatalogQ.value.slice(0, 80);
      state.boxCatalog.selectedId = '';
      state.boxCatalog.autoSelected = false;
      if (boxCatalogClear) boxCatalogClear.hidden = !state.boxCatalog.query;
      renderBoxCatalog();
    });
  }
  if (boxCatalogClear) {
    boxCatalogClear.addEventListener('click', function () {
      clearBoxCatalogQuery();
      if (boxCatalogQ) boxCatalogQ.focus();
    });
  }
  if (boxCatalogClearEmpty) {
    boxCatalogClearEmpty.addEventListener('click', function () {
      clearBoxCatalogQuery();
      if (boxCatalogQ) boxCatalogQ.focus();
    });
  }
  if (boxCatalogList) {
    boxCatalogList.addEventListener('click', function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      var action = target.closest('.card-action[data-act]');
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        var actionId = action.getAttribute('data-id');
        var act = action.getAttribute('data-act');
        if (!state.trips || !ID_RE.test(actionId)) return;
        if (act === 'fav') state.trips.toggleFavorite(actionId);
        else if (act === 'stop') state.trips.toggleStop(actionId);
        return;
      }
      var switchBtn = target.closest('.box-catalog-switch-city');
      if (switchBtn) {
        if (fCity) {
          try {
            fCity.focus({ preventScroll: true });
          } catch (err) {
            fCity.focus();
          }
        }
        toast('可在上方切换城市查看其他范围');
        return;
      }
      var item = target.closest('.box-catalog-item');
      if (!item) return;
      var id = item.getAttribute('data-box-id');
      if (!ID_RE.test(id || '')) return;
      state.boxCatalog.autoSelected = false;
      state.boxCatalog.selectedId = state.boxCatalog.selectedId === id ? '' : id;
      renderBoxCatalog();
      var again = boxCatalogList.querySelector('.box-catalog-item[data-box-id="' + id + '"]');
      if (again) {
        try {
          again.focus({ preventScroll: true });
        } catch (err) {
          again.focus();
        }
      }
    });
  }
  if (emptyBoxCatalog) {
    emptyBoxCatalog.addEventListener('click', function () {
      var hintQuery = emptyBoxCatalog.getAttribute('data-catalog-query') || '';
      openBoxCatalog(hintQuery);
    });
  }
  if (nationalEmptyBoxCatalog) {
    nationalEmptyBoxCatalog.addEventListener('click', function () {
      var query = nationalEmptyBoxCatalog.getAttribute('data-catalog-query') || state.national.query || '';
      openBoxCatalog(query);
    });
  }
  resetFilters.addEventListener('click', resetAll);
  if (nationalResetFilters) {
    nationalResetFilters.addEventListener('click', function () {
      state.obsOnly = false;
      state.level = '';
      state.product = '';
      state.fresh = '';
      state.verifiedOnly = false;
      state.sort = '';
      state.national.cityFilter = '';
      syncControls();
      applyFilters();
    });
  }
  resetEmpty.addEventListener('click', function () {
    resetAll();
    qInput.focus();
  });
  retryLoad.addEventListener('click', function () {
    load(state.cityId);
  });

  viewList.addEventListener('click', function () {
    setView('list');
  });
  viewMap.addEventListener('click', function () {
    setView('map');
    if (state.view === 'map' && state.map && state.mapOk) {
      state.map.update(state.filtered, state.activeId, state.cityMeta);
    }
  });

  detailClose.addEventListener('click', function () {
    closeDetail();
  });
  detailBackdrop.addEventListener('click', function () {
    closeDetail();
  });

  if (detailFav) {
    detailFav.addEventListener('click', function () {
      if (!state.trips || !state.activeId) return;
      state.trips.toggleFavorite(state.activeId);
    });
  }
  if (detailStop) {
    detailStop.addEventListener('click', function () {
      if (!state.trips || !state.activeId) return;
      state.trips.toggleStop(state.activeId);
    });
  }

  if (moreToggle) {
    moreToggle.addEventListener('click', function (event) {
      event.stopPropagation();
      setMenuOpen(!isMenuOpen());
    });
  }
  if (morePanel) {
    morePanel.addEventListener('click', function (event) {
      if (event.target && event.target.closest && event.target.closest('a')) setMenuOpen(false);
    });
  }
  document.addEventListener('click', function (event) {
    if (isMenuOpen() && !(morePanel && morePanel.contains(event.target)) && event.target !== moreToggle) {
      setMenuOpen(false);
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Tab') {
      trapDetailTab(event);
      return;
    }
    if (event.key !== 'Escape') return;
    if (isMenuOpen()) {
      setMenuOpen(false);
      if (moreToggle) moreToggle.focus();
      return;
    }
    if (!detail.hidden) {
      event.preventDefault();
      closeDetail();
      return;
    }
    if (state.boxCatalog.open) {
      event.preventDefault();
      closeBoxCatalog(true);
    }
  });

  if (reloadData) {
    reloadData.addEventListener('click', function () {
      load(state.cityId);
      toast('正在重新加载门店资料');
    });
  }

  detailCopy.addEventListener('click', function () {
    var store = storeById(state.activeId);
    copyText(store ? safeText(store.address) : '', '地址已复制', '地址复制失败，请手动选择复制');
  });

  detailShare.addEventListener('click', function () {
    if (!state.activeId) return;
    var url =
      location.origin + viewParamForUrl() + '#store=' + encodeURIComponent(state.activeId);
    copyText(url, '分享链接已复制', '分享链接复制失败，请手动复制');
  });

  window.addEventListener('hashchange', function () {
    if (OLD_ANCHORS[location.hash]) {
      location.replace('./hub.html' + location.hash);
      return;
    }
    if (!state.data) return;
    syncDetailFromHash({ skipRestore: true });
  });

  window.addEventListener('popstate', function () {
    if (suppressNationalPop > 0) {
      suppressNationalPop = Math.max(0, suppressNationalPop - 1);
      return;
    }
    if (!state.data) {
      return;
    }
    var nr = state.nationalReturn;
    if (nr && nr.phase === 'returning') {
      nr.returning = false;
      beginNationalReturn(nr);
      return;
    }
    if (nr && nr.phase === 'open' && !parseStoreHash(location.hash)) {
      nr.phase = 'returning';
      nr.returning = true;
      hideDetailVisual();
      beginNationalReturn(nr);
      return;
    }
    var params = new URLSearchParams(location.search);
    var city = params.get('city') || '';
    if (CITY_ID_RE.test(city) && city !== state.cityId) {
      state.nationalReturn = null;
    }
    syncUrlControlsFromLocation();
    normalizeGuideState(true);
    applyFilters();
    applyView();
    if (CITY_ID_RE.test(city) && city !== state.cityId) {
      state.cityId = city;
      state.cityName = cityNameFor(city);
      state.cityMeta = { id: city, name: state.cityName };
      renderCityOptions();
      updateBrandCity();
      load(city);
      return;
    }
    if (state.national.active && state.national.query) runNationalSearch();
    syncDetailFromHash({ skipRestore: true });
  });

  // init
  var nationalPanelEl = $('national-panel');
  readUrlState();
  renderCityOptions();
  updateBrandCity();
  syncControls();
  applyView();
  initTrips();
  loadCityIndex();
  if (state.deepStoreId) resolveStoreDeepLink(state.deepStoreId);
  else if (state.initialGuide) startGuideLoad();
  else load(state.cityId);
})();
