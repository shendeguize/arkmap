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
  var FRESHNESS_LABELS = {
    recent: '24 小时内',
    'recent-intel': '7 天内',
    'confirm-before-visit': '8～30 天，建议先确认',
    historical: '超过 30 天，历史信息',
  };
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
    return !label || label === '方舟相关度待核实' ? '待核实' : label;
  }

  function statusLabel(store) {
    if (store.status === 'open') return '上次核对时在营';
    if (store.status === 'closed') return '已闭店';
    if (store.status === 'moved') return '已搬迁';
    return '状态待确认';
  }

  function verificationLabel(store) {
    return VERIFY_LABELS[store.verification] || '';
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
  var cacheBadge = $('cache-badge');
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

  var state = {
    data: null,
    query: '',
    mall: '',
    district: '',
    obsOnly: false,
    view: 'list',
    filtered: [],
    activeId: '',
    map: null,
    mapOk: false,
    detailToken: 0,
    lastFocus: null,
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
  function readUrlState() {
    var params = new URLSearchParams(location.search);
    var q = (params.get('q') || '').slice(0, 80);
    var mall = params.get('mall') || '';
    var district = params.get('district') || '';
    var obs = params.get('obs') === '1';
    var view = params.get('view') === 'map' ? 'map' : 'list';
    state.query = q;
    state.mall = mall;
    state.district = district;
    state.obsOnly = obs;
    initialView = view;
    state.view = 'list';
  }

  function writeUrlState() {
    var params = new URLSearchParams();
    if (state.query) params.set('q', state.query);
    if (state.mall) params.set('mall', state.mall);
    if (state.district) params.set('district', state.district);
    if (state.obsOnly) params.set('obs', '1');
    if (state.view === 'map') params.set('view', 'map');
    var qs = params.toString();
    var next = location.pathname + (qs ? '?' + qs : '') + location.hash;
    if (next !== location.pathname + location.search + location.hash) {
      try {
        history.replaceState(null, '', next);
      } catch (err) {
        /* ignore */
      }
    }
  }

  function parseStoreHash(hash) {
    var match = /^#store=([a-z0-9-]{1,80})$/.exec(hash || '');
    if (!match) return '';
    var id = match[1];
    if (!ID_RE.test(id)) return '';
    if (!state.data) return '';
    var exists = state.data.stores.some(function (s) {
      return s.id === id;
    });
    return exists ? id : '';
  }

  function viewParamForUrl() {
    var params = new URLSearchParams(location.search);
    if (state.query) params.set('q', state.query);
    else params.delete('q');
    if (state.mall) params.set('mall', state.mall);
    else params.delete('mall');
    if (state.district) params.set('district', state.district);
    else params.delete('district');
    if (state.obsOnly) params.set('obs', '1');
    else params.delete('obs');
    if (state.view === 'map') params.set('view', 'map');
    else params.delete('view');
    var qs = params.toString();
    return location.pathname + (qs ? '?' + qs : '');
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
    if (view === 'map' && !state.mapOk) {
      state.view = 'list';
      applyView();
      writeUrlState();
      toast('地图暂时不可用，已切换为列表查店');
      return;
    }
    state.view = view === 'map' ? 'map' : 'list';
    applyView();
    writeUrlState();
    if (state.view === 'map' && state.data) {
      state.map && state.map.update(state.filtered, state.activeId);
    }
  }

  // ---- Filtering & list ----
  function hasActiveFilters() {
    return Boolean(state.query || state.mall || state.district || state.obsOnly);
  }

  function search(rawQuery) {
    if (window.ArkData && typeof window.ArkData.search === 'function') {
      var res = window.ArkData.search(state.data, rawQuery);
      if (Array.isArray(res)) return res;
    }
    var needle = rawQuery.toLowerCase().replace(/\s+/g, '');
    if (!needle) return state.data.stores.slice();
    return state.data.stores.filter(function (s) {
      var hay = [s.name, s.mall, s.floor, s.address, s.mall && districtOf(s)].join(' ').toLowerCase().replace(/\s+/g, '');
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
    var id = store.id;
    return state.data.observations.some(function (o) {
      return o && o.store_id === id;
    });
  }

  function buildCard(store) {
    var li = el('li', 'store-item');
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
    top.appendChild(levelTag);
    card.appendChild(top);

    card.appendChild(el('p', 'store-loc', locationText(store)));
    if (safeText(store.address)) card.appendChild(el('p', 'store-addr', safeText(store.address)));

    var meta = el('div', 'card-meta');
    meta.appendChild(el('span', 'meta-status', statusLabel(store)));
    var verified = safeDate(store.last_verified_at);
    if (verified) meta.appendChild(el('span', 'meta-date', '核对于 ' + verified));
    card.appendChild(meta);

    var obs = obsForStore(store.id);
    var tags = el('div', 'card-tags');
    var boxNums = boxNumbersForStore(store, obs);
    if (boxNums.length) {
      tags.appendChild(el('span', 'tag box-tag', '盒号 ' + boxNums.join(' / ')));
    }
    var products = Array.isArray(store.product_types) ? store.product_types : [];
    products.slice(0, 3).forEach(function (p) {
      if (PRODUCT_LABELS[p]) tags.appendChild(el('span', 'tag soft', PRODUCT_LABELS[p]));
    });
    if (tags.childNodes.length) card.appendChild(tags);

    if (obs.length) {
      var latest = latestObservationDate(obs);
      var obsText = latest
        ? '最近目击 ' + latest + ' · ' + obs.length + ' 条记录'
        : obs.length + ' 条记录';
      card.appendChild(el('p', 'card-obs', obsText));
    } else {
      card.appendChild(el('p', 'card-obs muted', '暂无公开目击记录'));
    }

    li.appendChild(card);
    return li;
  }

  function boxNumbersForStore(store, obs) {
    var ids = {};
    if (Array.isArray(store.box_ids)) {
      store.box_ids.forEach(function (id) {
        ids[id] = true;
      });
    }
    obs.forEach(function (o) {
      (Array.isArray(o.box_ids) ? o.box_ids : []).forEach(function (id) {
        ids[id] = true;
      });
    });
    var boxes = state.data && Array.isArray(state.data.boxes) ? state.data.boxes : [];
    var nums = [];
    boxes.forEach(function (b) {
      if (b && ids[b.id] && safeText(b.box_no)) nums.push(safeText(b.box_no));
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

  function renderList() {
    clear(listEl);
    var frag = document.createDocumentFragment();
    state.filtered.forEach(function (store) {
      frag.appendChild(buildCard(store));
    });
    listEl.appendChild(frag);
    var total = state.data ? state.data.stores.length : 0;
    resultCount.textContent = hasActiveFilters()
      ? '显示 ' + state.filtered.length + ' / 共 ' + total + ' 家门店'
      : '共 ' + total + ' 家门店';
    var resetVisible = hasActiveFilters();
    resetFilters.hidden = !resetVisible;
    stateEmpty.hidden = state.filtered.length !== 0;
    listEl.hidden = state.filtered.length === 0;
  }

  function applyFilters() {
    if (!state.data) return;
    var base = search(state.query);
    state.filtered = base.filter(function (s) {
      if (state.mall && safeText(s.mall) !== state.mall) return false;
      if (state.district && districtOf(s) !== state.district) return false;
      if (state.obsOnly && !storeHasObs(s)) return false;
      return true;
    });
    renderList();
    if (state.map && state.mapOk) state.map.update(state.filtered, state.activeId);
    writeUrlState();
  }

  function populateFilters() {
    var malls = [];
    var seenMall = {};
    var districts = [];
    var seenDistrict = {};
    var obsCount = 0;
    state.data.stores.forEach(function (s) {
      var mall = safeText(s.mall);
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

    if (state.mall && !seenMall[state.mall]) state.mall = '';
    if (state.district && !seenDistrict[state.district]) state.district = '';
    fMall.value = state.mall;
    fDistrict.value = state.district;
    fObs.setAttribute('aria-pressed', state.obsOnly ? 'true' : 'false');
    fObs.classList.toggle('active', state.obsOnly);
  }

  function syncControls() {
    qInput.value = state.query;
    clearBtn.hidden = !state.query;
    fMall.value = state.mall;
    fDistrict.value = state.district;
    fObs.setAttribute('aria-pressed', state.obsOnly ? 'true' : 'false');
    fObs.classList.toggle('active', state.obsOnly);
  }

  function resetAll() {
    state.query = '';
    state.mall = '';
    state.district = '';
    state.obsOnly = false;
    syncControls();
    applyFilters();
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

  function renderObservation(obs, detailBoxes) {
    var item = el('article', 'obs-item');
    var head = el('div', 'obs-head');
    var date = safeDate(obs.observed_at);
    head.appendChild(el('span', 'obs-date', '记录日期 ' + (date || '未知')));
    var freshness = FRESHNESS_LABELS[obs.freshness];
    if (freshness) head.appendChild(el('span', 'tag ' + (obs.freshness === 'historical' ? 'soft' : 'warn'), freshness));
    item.appendChild(head);

    var parts = [];
    (Array.isArray(obs.product_types) ? obs.product_types : []).forEach(function (p) {
      if (PRODUCT_LABELS[p]) parts.push(PRODUCT_LABELS[p]);
    });
    var boxIds = Array.isArray(obs.box_ids) ? obs.box_ids : [];
    boxIds.forEach(function (id) {
      var box = boxById(id, detailBoxes);
      if (box && safeText(box.box_no)) parts.push('盒号 ' + safeText(box.box_no));
    });
    if (parts.length) item.appendChild(el('p', 'obs-products', parts.join(' · ')));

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
    infoSec.appendChild(metaRow('最近核对', verified || '未知'));
    infoSec.appendChild(metaRow('门店状态', statusLabel(store)));
    infoSec.appendChild(metaRow('方舟相关度', level));
    var products = (Array.isArray(store.product_types) ? store.product_types : [])
      .map(function (p) {
        return PRODUCT_LABELS[p] || '';
      })
      .filter(Boolean);
    infoSec.appendChild(metaRow('商品类型', products.join(' / ') || '待核实'));
    detailBody.appendChild(infoSec);

    // Observations block (from list data)
    var obs = obsForStore(store.id);
    var obsSec = section(obs.length ? '公开记录（' + obs.length + '）' : '公开记录');
    if (!obs.length) {
      obsSec.appendChild(el('p', 'note', '暂无公开目击或相关记录。'));
    } else {
      obsSec.appendChild(el('p', 'note', '记录按日期展示，只代表当时的情况，不代表当前库存。'));
      obs.slice().sort(function (a, b) {
        return String(b.observed_at || '').localeCompare(String(a.observed_at || ''));
      }).forEach(function (o) {
        obsSec.appendChild(renderObservation(o, []));
      });
    }
    detailBody.appendChild(obsSec);

    var boxes = store.box_ids && store.box_ids.length ? boxNumbersForStore(store, obs) : [];
    if (boxes.length) {
      var boxSec = section('关联盒号');
      boxes.forEach(function (no) {
        boxSec.appendChild(el('span', 'tag box-tag', '盒号 ' + no));
      });
      detailBody.appendChild(boxSec);
    }

    var loadingNote = el('p', 'detail-loading', '正在读取来源与详情…');
    loadingNote.id = 'detail-loading';
    detailBody.appendChild(loadingNote);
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

  function openDetail(id, pushHash) {
    var store = storeById(id);
    if (!store) return;
    setMenuOpen(false);
    state.lastFocus = document.activeElement;
    state.activeId = id;
    state.detailToken += 1;
    var token = state.detailToken;

    detail.hidden = false;
    detailBackdrop.hidden = false;
    shell.classList.add('has-detail');
    document.body.classList.add('detail-open');
    detail.scrollTop = 0;
    renderDetailSummary(store);

    if (pushHash) {
      history.pushState(
        { store: id },
        '',
        viewParamForUrl() + '#store=' + encodeURIComponent(id)
      );
    }

    updateActiveCard();
    if (state.map && state.mapOk) state.map.update(state.filtered, state.activeId);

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

    try {
      detail.focus({ preventScroll: true });
    } catch (err) {
      detail.focus();
    }
  }

  function closeDetail(options) {
    var opts = options || {};
    if (detail.hidden) return;
    state.detailToken += 1;
    state.activeId = '';
    detail.hidden = true;
    detailBackdrop.hidden = true;
    shell.classList.remove('has-detail');
    document.body.classList.remove('detail-open');
    updateActiveCard();
    if (state.map && state.mapOk) state.map.update(state.filtered, '');
    if (!opts.keepHash) {
      try {
        history.replaceState(null, '', viewParamForUrl());
      } catch (err) {
        /* ignore */
      }
    }
    if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
      try {
        state.lastFocus.focus({ preventScroll: true });
      } catch (err) {
        /* ignore */
      }
    }
  }

  function updateActiveCard() {
    var cards = listEl.querySelectorAll('.store-card');
    for (var i = 0; i < cards.length; i++) {
      var active = cards[i].getAttribute('data-id') === state.activeId;
      cards[i].classList.toggle('active', active);
      if (active) cards[i].setAttribute('aria-current', 'true');
      else cards[i].removeAttribute('aria-current');
    }
  }

  function syncDetailFromHash() {
    var id = parseStoreHash(location.hash);
    if (id) {
      if (state.activeId !== id || detail.hidden) openDetail(id, false);
    } else if (OLD_ANCHORS[location.hash]) {
      location.replace('./hub.html' + location.hash);
    } else {
      closeDetail({ keepHash: true });
    }
  }

  // ---- Map ----
  function initMap() {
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

  // ---- Data loading ----
  function setLoading(isLoading) {
    stateLoading.hidden = !isLoading;
    if (isLoading) {
      stateError.hidden = true;
      stateEmpty.hidden = true;
      listEl.hidden = true;
    }
  }

  function showLoadError() {
    stateLoading.hidden = true;
    stateError.hidden = false;
    stateEmpty.hidden = true;
    listEl.hidden = true;
    resultCount.textContent = '门店资料暂不可用';
    resetFilters.hidden = true;
  }

  function onLoaded(data) {
    state.data = {
      stores: data.stores,
      observations: Array.isArray(data.observations) ? data.observations : [],
      boxes: Array.isArray(data.boxes) ? data.boxes : [],
      version: data.version,
      updatedAt: data.updatedAt,
      cached: Boolean(data.cached),
    };
    stateLoading.hidden = true;
    stateError.hidden = true;

    var date = safeDate(data && data.updatedAt);
    dataDate.textContent = date ? '资料日期 ' + date : '资料日期未知';
    cacheBadge.hidden = !(data && data.cached);
    cacheBadge.title = '当前显示的是浏览器本地缓存资料，可能不是最新。';

    fObsCount.textContent = '';
    populateFilters();
    syncControls();
    applyFilters();
    initMap();
    if (state.map && state.mapOk) state.map.update(state.filtered, state.activeId);
    if (initialView === 'map' && state.mapOk) state.view = 'map';
    applyView();
    writeUrlState();
    syncDetailFromHash();
  }

  function load() {
    setLoading(true);
    resultCount.textContent = '正在读取门店资料…';
    detail.hidden = true;
    detailBackdrop.hidden = true;
    if (!window.ArkData || typeof window.ArkData.load !== 'function') {
      showLoadError();
      return;
    }
    Promise.resolve()
      .then(function () {
        return window.ArkData.load();
      })
      .then(function (data) {
        if (!data || !Array.isArray(data.stores)) throw new Error('invalid data');
        onLoaded(data);
      })
      .catch(function () {
        showLoadError();
      });
  }

  // ---- Events ----
  qInput.addEventListener('input', function () {
    state.query = qInput.value.slice(0, 80);
    clearBtn.hidden = !state.query;
    applyFilters();
  });

  clearBtn.addEventListener('click', function () {
    state.query = '';
    qInput.value = '';
    clearBtn.hidden = true;
    applyFilters();
    qInput.focus();
  });

  fMall.addEventListener('change', function () {
    state.mall = fMall.value;
    applyFilters();
  });

  fDistrict.addEventListener('change', function () {
    state.district = fDistrict.value;
    applyFilters();
  });

  fObs.addEventListener('click', function () {
    state.obsOnly = !state.obsOnly;
    syncControls();
    applyFilters();
  });

  resetFilters.addEventListener('click', resetAll);
  resetEmpty.addEventListener('click', function () {
    resetAll();
    qInput.focus();
  });
  retryLoad.addEventListener('click', load);

  viewList.addEventListener('click', function () {
    setView('list');
  });
  viewMap.addEventListener('click', function () {
    setView('map');
    if (state.view === 'map' && state.map && state.mapOk) {
      state.map.update(state.filtered, state.activeId);
    }
  });

  detailClose.addEventListener('click', function () {
    closeDetail();
  });
  detailBackdrop.addEventListener('click', function () {
    closeDetail();
  });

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
    if (event.key !== 'Escape') return;
    if (isMenuOpen()) {
      setMenuOpen(false);
      if (moreToggle) moreToggle.focus();
      return;
    }
    if (!detail.hidden) {
      closeDetail();
    }
  });

  detailCopy.addEventListener('click', function () {
    var store = storeById(state.activeId);
    copyText(store ? safeText(store.address) : '', '地址已复制', '地址复制失败，请手动选择复制');
  });

  detailShare.addEventListener('click', function () {
    if (!state.activeId) return;
    var url =
      location.origin + location.pathname + location.search + '#store=' + encodeURIComponent(state.activeId);
    copyText(url, '分享链接已复制', '分享链接复制失败，请手动复制');
  });

  window.addEventListener('hashchange', function () {
    if (OLD_ANCHORS[location.hash]) {
      location.replace('./hub.html' + location.hash);
      return;
    }
    if (!state.data) return;
    syncDetailFromHash();
  });

  window.addEventListener('popstate', function () {
    if (!state.data) return;
    var params = new URLSearchParams(location.search);
    state.query = (params.get('q') || '').slice(0, 80);
    state.mall = params.get('mall') || '';
    state.district = params.get('district') || '';
    state.obsOnly = params.get('obs') === '1';
    var view = params.get('view') === 'map' && state.mapOk ? 'map' : 'list';
    state.view = view;
    syncControls();
    applyFilters();
    applyView();
    syncDetailFromHash();
  });

  // init
  readUrlState();
  syncControls();
  applyView();
  load();
})();
