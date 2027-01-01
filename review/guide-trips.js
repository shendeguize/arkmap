/* 收藏与逛店路线模块：纯前端、无依赖、无外部资源。
 * 契约：window.ArkTrips.mount({ root, onOpen, onChange }) -> 实例。
 * 收藏与路线按城市分别保存在 localStorage，存储失败时退回内存。
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'arkmap.trips.v1';
  var ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
  var CITY_RE = /^[a-z0-9-]{2,32}$/;
  var MAX_ITEMS = 200;
  var MAX_IMPORT_CHARS = 20000;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var AREA_NAV_HINT = '位置为大致区域，到附近后请按地址查找';

  var ICONS = {
    star: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5z',
    route: 'M8 18h7a3 3 0 0 0 0-6h-6a3 3 0 0 1 0-6h7',
    close: 'M6 6l12 12M18 6L6 18',
    nav: 'M21 3L3 10.2l7.2 2.8L13 20.5 21 3z',
    up: 'M12 19V5M6 11l6-6 6 6',
    down: 'M12 5v14M6 13l6 6 6-6',
    trash: 'M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13M10 11v6M14 11v6',
    copy: 'M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM5 15V5a1 1 0 0 1 1-1h9',
    share: 'M8.2 10.8l7.6-4.6M8.2 13.2l7.6 4.6',
    exportIcon: 'M12 4v11M7 11l5 5 5-5M5 20h14',
    importIcon: 'M12 16V5M7 9l5-5 5 5M5 20h14',
    plus: 'M12 5v14M5 12h14',
    alert: 'M12 4.5l8.5 15h-17L12 4.5zM12 10v4.5M12 17.2v.3',
  };

  function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  }
  function safeText(value, max) {
    if (typeof value !== 'string') return '';
    var text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return text.length > max ? text.slice(0, max) : text;
  }
  function validId(v) {
    return typeof v === 'string' && ID_RE.test(v);
  }
  function validCity(v) {
    return typeof v === 'string' && CITY_RE.test(v);
  }
  function finiteCoord(v) {
    var n = Number(v);
    return isFinite(n) && n !== 0 ? n : 0;
  }
  function normalizeList(list) {
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length && out.length < MAX_ITEMS; i++) {
      var id = list[i];
      if (validId(id) && out.indexOf(id) === -1) out.push(id);
    }
    return out;
  }
  function sanitizeStore(raw) {
    if (!isPlainObject(raw) || !validId(raw.id)) return null;
    return {
      id: raw.id,
      name: safeText(raw.name, 120) || '未命名门店',
      mall: safeText(raw.mall, 80),
      floor: safeText(raw.floor, 40),
      address: safeText(raw.address, 200),
      latitude: finiteCoord(raw.latitude),
      longitude: finiteCoord(raw.longitude),
      coordinate_precision: safeText(raw.coordinate_precision, 20),
    };
  }

  // ---- DOM helpers（只用 textContent / setAttribute，不拼 HTML） ----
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
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'trips-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    if (name === 'share') {
      ['18,5', '6,12', '18,19'].forEach(function (pair) {
        var c = pair.split(',');
        var circle = document.createElementNS(SVG_NS, 'circle');
        circle.setAttribute('cx', c[0]);
        circle.setAttribute('cy', c[1]);
        circle.setAttribute('r', '2.5');
        svg.appendChild(circle);
      });
    }
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICONS[name] || '');
    svg.appendChild(path);
    return svg;
  }
  function button(opts) {
    var btn = el('button', opts.className || 'trips-btn');
    btn.type = 'button';
    if (opts.focusKey) btn.setAttribute('data-focus', opts.focusKey);
    if (opts.label) btn.setAttribute('aria-label', opts.label);
    if (opts.title) btn.title = opts.title;
    if (opts.disabled) btn.disabled = true;
    if (opts.pressed !== undefined) btn.setAttribute('aria-pressed', opts.pressed ? 'true' : 'false');
    if (opts.icon) btn.appendChild(icon(opts.icon));
    if (opts.text) btn.appendChild(el('span', 'trips-btn-text', opts.text));
    if (opts.onClick) btn.addEventListener('click', opts.onClick);
    return btn;
  }
  function linkButton(href, iconName, text, focusKey, label) {
    var a = el('a', 'trips-btn');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    if (focusKey) a.setAttribute('data-focus', focusKey);
    if (label) a.setAttribute('aria-label', label);
    if (iconName) a.appendChild(icon(iconName));
    if (text) a.appendChild(el('span', 'trips-btn-text', text));
    return a;
  }

  function navUrl(store) {
    if (!store || !store.latitude || !store.longitude) return '';
    var pos = encodeURIComponent(store.longitude + ',' + store.latitude);
    return (
      'https://uri.amap.com/marker?position=' +
      pos +
      '&name=' +
      encodeURIComponent(store.name || '门店') +
      '&src=arkmap&coordinate=gaode&callnative=1'
    );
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
    var raw = safeText(floor, 40).toUpperCase();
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
    } catch (e) {
      return a < b ? -1 : a > b ? 1 : 0;
    }
  }
  function compareFloor(a, b) {
    var ra = floorRank(a);
    var rb = floorRank(b);
    if (ra !== rb) return ra - rb;
    return compareText(a || '', b || '');
  }
  // 仅对已逐店核实的“城市 + 完整商场名”做展示分组；映射集中在 guide-data.js，独立加载时保持原名。
  function mallLabel(store) {
    return store.mall || '商场待确认';
  }
  function mallGroupLabel(store, cityId) {
    var mall = store.mall || '商场待确认';
    if (store.mall && global.ArkData && typeof global.ArkData.mallGroupLabel === 'function') {
      return global.ArkData.mallGroupLabel(store.mall, cityId);
    }
    return mall;
  }
  function floorLabel(store) {
    var floor = store.floor;
    if (!floor) return '楼层待确认';
    return floor === '待确认' ? '楼层待确认' : floor;
  }
  function floorGroupInfo(store, floors) {
    var raw = store && store.floor ? store.floor : '';
    if (global.ArkData && typeof global.ArkData.floorGroupInfo === 'function') {
      return global.ArkData.floorGroupInfo(raw, floors);
    }
    var label = raw && raw !== '待确认' ? raw : '楼层待确认';
    return { key: raw || '楼层待确认', label: label };
  }
  function locationLine(store) {
    var parts = [mallLabel(store), floorLabel(store)];
    if (store.address) parts.push(store.address);
    return parts.join(' · ');
  }

  // 按商场、楼层分组，保持每组内原始顺序。
  function groupByMallFloor(ids, stores, cityId) {
    var groups = [];
    var mallIndex = {};
    var mallFloors = {};
    ids.forEach(function (id) {
      var store = stores[id];
      if (!store) return;
      var mall = mallGroupLabel(store, cityId);
      if (!mallFloors[mall]) mallFloors[mall] = [];
      mallFloors[mall].push(store && store.floor != null ? store.floor : '');
    });
    ids.forEach(function (id) {
      var store = stores[id];
      if (!store) return;
      var mall = mallGroupLabel(store, cityId);
      if (!mallIndex[mall]) {
        mallIndex[mall] = { mall: mall, floors: [], floorIndex: {}, count: 0 };
        groups.push(mallIndex[mall]);
      }
      var g = mallIndex[mall];
      var info = floorGroupInfo(store, mallFloors[mall]);
      var floor = info.label;
      if (!g.floorIndex[info.key]) {
        g.floorIndex[info.key] = { floor: floor, ids: [] };
        g.floors.push(g.floorIndex[info.key]);
      }
      g.floorIndex[info.key].ids.push(id);
      g.count += 1;
    });
    groups.sort(function (a, b) {
      return compareText(a.mall, b.mall);
    });
    groups.forEach(function (g) {
      g.floors.sort(function (a, b) {
        return compareFloor(a.floor, b.floor);
      });
    });
    return groups;
  }

  function copyToClipboard(text, done, fail) {
    if (!text) {
      fail();
      return;
    }
    if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
      global.navigator.clipboard.writeText(text).then(done, function () {
        if (legacyCopy(text)) done();
        else fail();
      });
      return;
    }
    if (legacyCopy(text)) done();
    else fail();
  }
  function legacyCopy(text) {
    try {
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
      } catch (e) {
        ok = false;
      }
      document.body.removeChild(area);
      return ok;
    } catch (e) {
      return false;
    }
  }

  function removeRouteParam() {
    try {
      var params = new URLSearchParams(global.location.search || '');
      if (!params.has('route')) return;
      params.delete('route');
      var qs = params.toString();
      var next = global.location.pathname + (qs ? '?' + qs : '') + (global.location.hash || '');
      global.history.replaceState(null, '', next);
    } catch (e) {
      /* 忽略 */
    }
  }

  function buildShareUrl(cityId, ids) {
    var base;
    try {
      base = global.location.origin + global.location.pathname;
    } catch (e) {
      base = String(global.location.href || '').split('?')[0].split('#')[0];
    }
    var parts = [];
    if (cityId && validCity(cityId)) parts.push('city=' + encodeURIComponent(cityId));
    var valid = (ids || []).filter(validId);
    if (valid.length) parts.push('route=' + valid.join(','));
    return base + (parts.length ? '?' + parts.join('&') : '');
  }

  function parseImportPayload(text, cityId) {
    var raw = typeof text === 'string' ? text.trim() : '';
    if (!raw) return { error: '请粘贴路线 JSON 后再预览。' };
    if (raw.length > MAX_IMPORT_CHARS) return { error: 'JSON 内容过长，请只粘贴路线数据。' };
    var data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return { error: 'JSON 格式无效，请检查后重试。' };
    }
    if (!isPlainObject(data)) return { error: 'JSON 顶层应为对象，包含 city 与 route。' };
    if (data.city !== undefined && data.city !== null && data.city !== '') {
      if (!validCity(data.city)) return { error: 'JSON 中的 city 无效。' };
      if (cityId && data.city !== cityId) return { error: '该路线属于其他城市，不能导入到当前城市。' };
    }
    var source = data.route;
    if (source === undefined && Array.isArray(data.stops)) {
      source = data.stops.map(function (s) {
        return isPlainObject(s) ? s.id : s;
      });
    }
    if (!Array.isArray(source)) return { error: 'JSON 缺少 route 数组（门店 ID 列表）。' };
    if (source.length > 500) return { error: '路线站点过多，无法导入。' };
    return { route: source };
  }

  function mount(options) {
    var opts = isPlainObject(options) ? options : {};
    var root = opts.root;
    if (!root || typeof root.appendChild !== 'function') {
      return {
        update: function () {},
        hasFavorite: function () { return false; },
        toggleFavorite: function () { return false; },
        hasStop: function () { return false; },
        toggleStop: function () { return false; },
        open: function () {},
        close: function () {},
      };
    }

    if (root.classList) root.classList.add('trips-root');
    else if (!/(^|\s)trips-root(\s|$)/.test(root.className || '')) {
      root.className = (root.className ? root.className + ' ' : '') + 'trips-root';
    }

    var state = {
      cityId: '',
      stores: {},
      storeIds: [],
      staleIds: {},
      favorites: [],
      route: [],
      cities: {},
      storageOk: true,
      view: null,
      pendingShare: null,
      handledShareRaw: null,
      shareOpen: false,
      preview: null,
      confirm: null,
      importText: '',
      importError: '',
      showImport: false,
      showExport: false,
      notice: '',
      lastFocus: null,
      tab: 'favorites',
      trustedCities: [],
      pendingSwitchCity: '',
    };

    function loadStorage() {
      state.cities = {};
      var raw = null;
      try {
        if (!global.localStorage) {
          state.storageOk = false;
          return;
        }
        raw = global.localStorage.getItem(STORAGE_KEY);
      } catch (e) {
        state.storageOk = false;
        return;
      }
      if (!raw) return;
      var parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        try {
          global.localStorage.removeItem(STORAGE_KEY);
        } catch (ignore) {
          /* 忽略 */
        }
        return;
      }
      if (!isPlainObject(parsed) || !isPlainObject(parsed.cities)) return;
      Object.keys(parsed.cities).forEach(function (cid) {
        if (!validCity(cid)) return;
        var entry = parsed.cities[cid];
        if (!isPlainObject(entry)) return;
        state.cities[cid] = {
          favorites: normalizeList(entry.favorites),
          route: normalizeList(entry.route),
        };
      });
    }

    function persist() {
      if (state.cityId) {
        var fav = normalizeList(state.favorites);
        var route = normalizeList(state.route);
        if (fav.length || route.length) {
          state.cities[state.cityId] = { favorites: fav, route: route };
        } else {
          delete state.cities[state.cityId];
        }
      }
      try {
        if (!global.localStorage) throw new Error('unavailable');
        global.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ version: 1, cities: state.cities })
        );
        state.storageOk = true;
      } catch (e) {
        state.storageOk = false;
      }
    }

    function isStaleId(id) {
      return Boolean(validId(id) && state.staleIds && state.staleIds[id]);
    }

    function sanitizeCurrentLists() {
      var fav = state.favorites.filter(function (id) {
        return Boolean(state.stores[id]) || isStaleId(id);
      });
      var route = state.route.filter(function (id) {
        return Boolean(state.stores[id]) || isStaleId(id);
      });
      var changed = fav.length !== state.favorites.length || route.length !== state.route.length;
      state.favorites = fav;
      state.route = route;
      if (changed) persist();
    }

    function checkRouteParam() {
      var raw = '';
      try {
        var params = new URLSearchParams(global.location.search || '');
        raw = params.get('route') || '';
      } catch (e) {
        raw = '';
      }
      if (!raw) return;
      if (raw === state.handledShareRaw) return;
      state.handledShareRaw = raw;
      var tokens = raw.split(',');
      if (tokens.length > 500) tokens = tokens.slice(0, 500);
      var valid = [];
      var ignored = 0;
      tokens.forEach(function (token) {
        var id = String(token).trim();
        if (!validId(id) || !state.stores[id]) {
          if (id) ignored += 1;
          return;
        }
        if (valid.indexOf(id) === -1 && valid.length < MAX_ITEMS) valid.push(id);
      });
      state.pendingShare = { ids: valid, ignored: ignored };
      state.shareOpen = false;
      state.preview = null;
      state.confirm = null;
      state.importError = '';
    }

    function notify() {
      if (typeof opts.onChange === 'function') {
        try {
          opts.onChange();
        } catch (e) {
          /* 回调异常不影响模块 */
        }
      }
    }

    function hasFavorite(id) {
      return validId(id) && (Boolean(state.stores[id]) || isStaleId(id)) && state.favorites.indexOf(id) !== -1;
    }
    function hasStop(id) {
      return validId(id) && (Boolean(state.stores[id]) || isStaleId(id)) && state.route.indexOf(id) !== -1;
    }
    function toggleFavorite(id) {
      if (!validId(id)) return false;
      var idx = state.favorites.indexOf(id);
      if (idx === -1) {
        if (!state.stores[id]) return false;
        if (state.favorites.length >= MAX_ITEMS) return false;
        state.favorites.push(id);
        state.notice = '已收藏。';
      } else {
        state.favorites.splice(idx, 1);
        state.notice = '已取消收藏。';
      }
      persist();
      notify();
      render();
      return true;
    }
    function toggleStop(id) {
      if (!validId(id)) return false;
      var idx = state.route.indexOf(id);
      if (idx === -1) {
        if (!state.stores[id]) return false;
        if (state.route.length >= MAX_ITEMS) return false;
        state.route.push(id);
        state.notice = '已加入路线。';
      } else {
        state.route.splice(idx, 1);
        state.notice = '已移出路线。';
      }
      state.preview = null;
      persist();
      notify();
      render();
      return true;
    }
    function moveStop(id, delta) {
      var idx = state.route.indexOf(id);
      if (idx === -1) return;
      var next = idx + delta;
      if (next < 0 || next >= state.route.length) return;
      var tmp = state.route[idx];
      state.route[idx] = state.route[next];
      state.route[next] = tmp;
      state.preview = null;
      persist();
      notify();
      var key = delta < 0 ? 'stop-up:' + id : 'stop-down:' + id;
      render(key);
    }

    function setRoute(ids) {
      state.route = normalizeList(ids).filter(function (id) {
        return Boolean(state.stores[id]);
      });
      state.preview = null;
      state.confirm = null;
      persist();
      notify();
    }

    function setCities(list) {
      var out = [];
      if (Array.isArray(list)) {
        for (var i = 0; i < list.length && out.length < 64; i++) {
          var c = list[i];
          if (!isPlainObject(c) || !validCity(c.id)) continue;
          var name = safeText(c.name, 40);
          if (!name) continue;
          var dup = false;
          for (var j = 0; j < out.length; j++) {
            if (out[j].id === c.id) {
              dup = true;
              break;
            }
          }
          if (!dup) out.push({ id: c.id, name: name });
        }
      }
      state.trustedCities = out;
      if (state.cityId || state.view) render();
    }
    function trustedCityName(cityId) {
      if (!validCity(cityId)) return '';
      for (var i = 0; i < state.trustedCities.length; i++) {
        if (state.trustedCities[i].id === cityId) return state.trustedCities[i].name;
      }
      return '';
    }
    function otherCityEntries() {
      var out = [];
      var ids = Object.keys(state.cities || {});
      ids.forEach(function (cid) {
        if (cid === state.cityId || !validCity(cid)) return;
        var name = trustedCityName(cid);
        if (!name) return;
        var entry = state.cities[cid];
        var favCount = normalizeList(entry && entry.favorites).length;
        var routeCount = normalizeList(entry && entry.route).length;
        if (!favCount && !routeCount) return;
        out.push({ id: cid, name: name, favorites: favCount, route: routeCount });
      });
      out.sort(function (a, b) {
        return compareText(a.name, b.name);
      });
      return out;
    }
    function clearCityScopedUi() {
      state.pendingShare = null;
      state.shareOpen = false;
      state.preview = null;
      state.confirm = null;
      state.importText = '';
      state.importError = '';
      state.showImport = false;
      state.showExport = false;
      state.notice = '';
    }
    function switchToCity(cid) {
      if (!validCity(cid) || cid === state.cityId || !trustedCityName(cid)) return false;
      if (typeof opts.onSwitchCity !== 'function') {
        state.notice = '请使用页面上的城市选择切换后查看。';
        render('city-switch:' + cid);
        return false;
      }
      // 切城前丢弃原城的导入/分享状态，且不把原城路线参数带到新城市。
      clearCityScopedUi();
      removeRouteParam();
      state.pendingSwitchCity = cid;
      var result;
      try {
        result = opts.onSwitchCity(cid);
      } catch (e) {
        result = false;
      }
      if (result === false) {
        state.pendingSwitchCity = '';
        state.notice = '切换城市失败，请稍后重试。';
        render('city-switch:' + cid);
        return false;
      }
      return true;
    }

    function open(view) {
      var next = view === 'route' ? 'route' : 'favorites';
      if (!state.view) {
        var active = document.activeElement;
        state.lastFocus = active && active !== document.body ? active : null;
      }
      state.view = next;
      state.tab = next;
      state.notice = '';
      state.confirm = null;
      state.importError = '';
      if (next === 'route') state.shareOpen = Boolean(state.pendingShare);
      render(next === 'route' ? 'tab-route' : 'tab-favorites');
    }
    function close() {
      if (!state.view) return;
      state.view = null;
      state.confirm = null;
      state.preview = null;
      state.showImport = false;
      state.showExport = false;
      render(null, true);
      var target = state.lastFocus;
      state.lastFocus = null;
      if (target && document.contains(target) && typeof target.focus === 'function') {
        try {
          target.focus({ preventScroll: true });
        } catch (e) {
          try {
            target.focus();
          } catch (ignore) {
            /* 忽略 */
          }
        }
        if (document.activeElement === target) return;
      }
      var fallback = findByFocus('bar-' + (state.tab === 'route' ? 'route' : 'favorites'));
      if (fallback) focusNode(fallback);
    }

    function focusNode(node) {
      if (!node || typeof node.focus !== 'function') return;
      try {
        node.focus({ preventScroll: true });
      } catch (e) {
        try {
          node.focus();
        } catch (ignore) {
          /* 忽略 */
        }
      }
    }
    function findByFocus(key) {
      if (!key) return null;
      var nodes = root.querySelectorAll('[data-focus]');
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute('data-focus') === key) return nodes[i];
      }
      return null;
    }
    function fallbackKey(key) {
      if (!key) return '';
      var m = /^(stop-up|stop-down):(.+)$/.exec(key);
      if (m) {
        var other = m[1] === 'stop-up' ? 'stop-down' : 'stop-up';
        return [other + ':' + m[2], 'stop-open:' + m[2], 'tab-route', 'panel-close'];
      }
      if (/^fav-remove:/.test(key)) return ['fav-open:' + key.slice(11), 'tab-favorites', 'panel-close'];
      if (/^fav-route:/.test(key)) return ['fav-open:' + key.slice(10), 'tab-favorites', 'panel-close'];
      if (/^stop-remove:/.test(key)) return ['tab-route', 'panel-close'];
      if (/^city-switch:/.test(key)) return ['panel-close', 'tab-' + state.tab];
      if (key === 'confirm-cancel') return ['panel-close'];
      if (key === 'share-ignore' || key === 'share-apply') return ['tab-route', 'panel-close'];
      if (key === 'import-preview' || key === 'import-apply' || key === 'import-cancel' || key === 'import-text') {
        return ['import-toggle', 'tab-route'];
      }
      if (key === 'export-copy' || key === 'export-close' || key === 'export-text') return ['export-toggle', 'tab-route'];
      if (key === 'clear-route' || key === 'export-toggle') return ['tab-route', 'panel-close'];
      return ['panel-close', 'tab-' + state.tab];
    }
    function restoreFocus(key) {
      var candidates = [key].concat(fallbackKey(key));
      for (var i = 0; i < candidates.length; i++) {
        var node = findByFocus(candidates[i]);
        if (node && !node.disabled && !(node.closest && node.closest('[hidden]'))) {
          focusNode(node);
          if (document.activeElement === node) return;
        }
      }
      var title = findByFocus('panel-title');
      if (title) focusNode(title);
    }
    function captureFocusKey(explicit) {
      if (typeof explicit === 'string' && explicit) return explicit;
      var active = document.activeElement;
      if (active && root.contains(active) && active.getAttribute) {
        return active.getAttribute('data-focus') || '';
      }
      return '';
    }

    function handleKeydown(event) {
      if (!state.view) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (state.confirm) {
          cancelConfirm();
          return;
        }
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      var panel = findByFocus('panel');
      if (!panel) return;
      var nodes = panel.querySelectorAll(
        'button, a[href], textarea, input, select, [tabindex]:not([tabindex="-1"])'
      );
      var focusable = [];
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n.disabled || n.hidden || n.getAttribute('aria-hidden') === 'true') continue;
        if (n.closest && n.closest('[hidden]')) continue;
        focusable.push(n);
      }
      if (!focusable.length) {
        event.preventDefault();
        focusNode(panel);
        return;
      }
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !panel.contains(document.activeElement)) {
          event.preventDefault();
          focusNode(last);
        }
      } else if (document.activeElement === last || !panel.contains(document.activeElement)) {
        event.preventDefault();
        focusNode(first);
      }
    }

    function cancelConfirm() {
      var prev = state.confirm && state.confirm.returnFocus;
      state.confirm = null;
      render(prev || 'panel-close');
    }
    function askConfirm(kind, message, action, returnFocus) {
      state.confirm = { kind: kind, message: message, action: action, returnFocus: returnFocus };
      render('confirm-cancel');
    }

    // ---- 行渲染 ----
    // 已核定迁址但当前离线数据已屏蔽的旧门店：保留收藏/路线条目，禁止导航与打开详情。
    function staleRow(id, opts) {
      var row = el('li', 'trips-row trips-row-stale');
      row.setAttribute('data-store-id', id);
      if (opts && opts.index !== undefined) {
        var badge = el('span', 'trips-index', String(opts.index + 1));
        badge.setAttribute('aria-hidden', 'true');
        row.appendChild(badge);
      }
      var main = el('div', 'trips-row-main');
      main.appendChild(el('p', 'trips-row-name', '已迁址门店'));
      main.appendChild(el('p', 'trips-row-loc', '有门店已迁址，请联网更新'));
      row.appendChild(main);
      var actions = el('div', 'trips-row-actions');
      if (opts && opts.kind === 'stop') {
        actions.appendChild(
          button({
            className: 'trips-icon-btn',
            icon: 'trash',
            label: '从路线移除该已迁址门店',
            title: '移除',
            focusKey: 'stop-remove:' + id,
            onClick: function () {
              toggleStop(id);
            },
          })
        );
      } else {
        actions.appendChild(
          button({
            className: 'trips-icon-btn',
            icon: 'star',
            label: '取消收藏该已迁址门店',
            title: '取消收藏',
            focusKey: 'fav-remove:' + id,
            onClick: function () {
              toggleFavorite(id);
            },
          })
        );
      }
      row.appendChild(actions);
      return row;
    }

    function staleIdsIn(ids) {
      return ids.filter(function (id) {
        return isStaleId(id) && !state.stores[id];
      });
    }

    function storeRow(store, opts) {
      var row = el('li', 'trips-row');
      row.setAttribute('data-store-id', store.id);
      if (opts.index !== undefined) {
        var badge = el('span', 'trips-index', String(opts.index + 1));
        badge.setAttribute('aria-hidden', 'true');
        row.appendChild(badge);
      }
      var main = el('div', 'trips-row-main');
      main.appendChild(el('p', 'trips-row-name', store.name));
      main.appendChild(el('p', 'trips-row-loc', locationLine(store)));
      row.appendChild(main);

      var actions = el('div', 'trips-row-actions');
      if (opts.index !== undefined) {
        actions.appendChild(
          button({
            className: 'trips-icon-btn',
            icon: 'up',
            label: '上移 ' + store.name,
            title: '上移',
            focusKey: 'stop-up:' + store.id,
            disabled: opts.index === 0,
            onClick: function () {
              moveStop(store.id, -1);
            },
          })
        );
        actions.appendChild(
          button({
            className: 'trips-icon-btn',
            icon: 'down',
            label: '下移 ' + store.name,
            title: '下移',
            focusKey: 'stop-down:' + store.id,
            disabled: opts.index === opts.total - 1,
            onClick: function () {
              moveStop(store.id, 1);
            },
          })
        );
      }
      actions.appendChild(
        button({
          className: 'trips-btn trips-btn-small',
          text: '详情',
          label: '打开 ' + store.name + ' 详情',
          focusKey: (opts.kind === 'stop' ? 'stop-open:' : 'fav-open:') + store.id,
          onClick: function () {
            if (typeof opts.onOpen === 'function') opts.onOpen(store.id);
          },
        })
      );
      var nav = navUrl(store);
      if (nav) {
        actions.appendChild(
          linkButton(
            nav,
            'nav',
            '高德导航',
            (opts.kind === 'stop' ? 'stop-nav:' : 'fav-nav:') + store.id,
            '高德导航前往 ' + store.name
          )
        );
        if (store.coordinate_precision === 'area') {
          actions.appendChild(el('p', 'trips-nav-area-hint', AREA_NAV_HINT));
        }
      }
      if (opts.kind === 'stop') {
        actions.appendChild(
          button({
            className: 'trips-icon-btn',
            icon: 'trash',
            label: '从路线移除 ' + store.name,
            title: '移除',
            focusKey: 'stop-remove:' + store.id,
            onClick: function () {
              toggleStop(store.id);
            },
          })
        );
      } else {
        var inRoute = state.route.indexOf(store.id) !== -1;
        actions.appendChild(
          button({
            className: 'trips-btn trips-btn-small',
            icon: inRoute ? 'trash' : 'plus',
            text: inRoute ? '移出路线' : '加入路线',
            label: (inRoute ? '从路线移出 ' : '加入路线 ') + store.name,
            focusKey: 'fav-route:' + store.id,
            pressed: inRoute,
            onClick: function () {
              toggleStop(store.id);
            },
          })
        );
        actions.appendChild(
          button({
            className: 'trips-icon-btn',
            icon: 'star',
            label: '取消收藏 ' + store.name,
            title: '取消收藏',
            focusKey: 'fav-remove:' + store.id,
            onClick: function () {
              toggleFavorite(store.id);
            },
          })
        );
      }
      row.appendChild(actions);
      return row;
    }

    function renderGrouped(ids, kind, onOpen) {
      var groups = groupByMallFloor(ids, state.stores, state.cityId);
      var wrap = el('div', 'trips-groups');
      groups.forEach(function (g) {
        var section = el('section', 'trips-group');
        var head = el('h3', 'trips-group-title');
        head.appendChild(el('span', '', g.mall));
        head.appendChild(el('span', 'trips-group-count', g.count + ' 家'));
        section.appendChild(head);
        g.floors.forEach(function (f) {
          var floorHead = el('p', 'trips-floor-title', f.floor);
          section.appendChild(floorHead);
          var list = el('ul', 'trips-list');
          f.ids.forEach(function (id) {
            var store = state.stores[id];
            if (!store) return;
            var idx = kind === 'stop' ? state.route.indexOf(id) : undefined;
            list.appendChild(
              storeRow(store, {
                kind: kind,
                index: idx !== undefined && idx >= 0 ? idx : undefined,
                total: state.route.length,
                onOpen: onOpen,
              })
            );
          });
          section.appendChild(list);
        });
        wrap.appendChild(section);
      });
      return wrap;
    }

    function renderRouteOrdered(onOpen) {
      var list = el('ul', 'trips-list trips-list-route');
      state.route.forEach(function (id, index) {
        var store = state.stores[id];
        if (!store) return;
        list.appendChild(
          storeRow(store, {
            kind: 'stop',
            index: index,
            total: state.route.length,
            onOpen: onOpen,
          })
        );
      });
      return list;
    }

    function renderSharePreview() {
      var share = state.pendingShare;
      if (!share || !state.shareOpen) return null;
      var box = el('section', 'trips-preview');
      box.setAttribute('aria-label', '分享路线预览');
      box.appendChild(el('h3', 'trips-subtitle', '分享路线预览'));
      if (!share.ids.length) {
        box.appendChild(el('p', 'trips-note', '分享链接中没有当前城市的可用门店。'));
        if (share.ignored > 0) {
          box.appendChild(el('p', 'trips-note', '已忽略 ' + share.ignored + ' 个无效、外城或已下架的门店 ID。'));
        }
        var actions = el('div', 'trips-actions');
        actions.appendChild(
          button({
            className: 'trips-btn',
            text: '忽略',
            focusKey: 'share-ignore',
            onClick: function () {
              dismissShare();
            },
          })
        );
        box.appendChild(actions);
        return box;
      }
      box.appendChild(el('p', 'trips-note', '共 ' + share.ids.length + ' 站，仅作为预览，确认后才会写入当前路线。'));
      if (share.ignored > 0) {
        box.appendChild(el('p', 'trips-note', '已忽略 ' + share.ignored + ' 个无效、外城或已下架的门店 ID。'));
      }
      if (state.route.length) {
        box.appendChild(
          el('p', 'trips-note trips-warn', '当前路线已有 ' + state.route.length + ' 站，确认导入会覆盖。')
        );
      }
      var names = el('ol', 'trips-preview-list');
      share.ids.forEach(function (id) {
        var store = state.stores[id];
        if (!store) return;
        var li = el('li', '');
        li.appendChild(el('span', 'trips-preview-name', store.name));
        li.appendChild(el('span', 'trips-preview-loc', ' · ' + mallLabel(store) + ' ' + floorLabel(store)));
        names.appendChild(li);
      });
      box.appendChild(names);
      var row = el('div', 'trips-actions');
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-primary',
          text: state.route.length ? '导入并覆盖当前路线' : '导入到路线',
          focusKey: 'share-apply',
          onClick: function () {
            applyShare();
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn',
          text: '忽略',
          focusKey: 'share-ignore',
          onClick: function () {
            dismissShare();
          },
        })
      );
      box.appendChild(row);
      return box;
    }

    function applyShare() {
      var share = state.pendingShare;
      if (!share || !share.ids.length) return;
      var ids = share.ids.slice();
      if (state.route.length) {
        askConfirm(
          'share-overwrite',
          '当前路线有 ' + state.route.length + ' 站，确认用分享路线覆盖？',
          function () {
            finishShare(ids);
          },
          'share-apply'
        );
        return;
      }
      finishShare(ids);
    }
    function finishShare(ids) {
      state.pendingShare = null;
      state.shareOpen = false;
      removeRouteParam();
      setRoute(ids);
      state.notice = '已导入分享路线，共 ' + state.route.length + ' 站。';
      render('tab-route');
    }
    function dismissShare() {
      state.pendingShare = null;
      state.shareOpen = false;
      removeRouteParam();
      state.notice = '已忽略分享路线。';
      render('tab-' + (state.tab === 'route' ? 'route' : 'favorites'));
    }

    function renderImportPreview() {
      var preview = state.preview;
      if (!preview) return null;
      var box = el('section', 'trips-preview');
      box.setAttribute('aria-label', '导入预览');
      box.appendChild(el('h3', 'trips-subtitle', '导入预览'));
      box.appendChild(el('p', 'trips-note', '可导入 ' + preview.ids.length + ' 站。'));
      if (preview.ignored > 0) {
        box.appendChild(el('p', 'trips-note', '已忽略 ' + preview.ignored + ' 个无效、外城或已下架的门店 ID。'));
      }
      if (state.route.length) {
        box.appendChild(
          el('p', 'trips-note trips-warn', '当前路线已有 ' + state.route.length + ' 站，确认导入会覆盖。')
        );
      }
      var names = el('ol', 'trips-preview-list');
      preview.ids.forEach(function (id) {
        var store = state.stores[id];
        if (!store) return;
        var li = el('li', '');
        li.appendChild(el('span', 'trips-preview-name', store.name));
        li.appendChild(el('span', 'trips-preview-loc', ' · ' + mallLabel(store) + ' ' + floorLabel(store)));
        names.appendChild(li);
      });
      box.appendChild(names);
      var row = el('div', 'trips-actions');
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-primary',
          text: state.route.length ? '确认覆盖当前路线' : '确认导入',
          focusKey: 'import-apply',
          onClick: function () {
            applyImport();
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn',
          text: '取消',
          focusKey: 'import-cancel',
          onClick: function () {
            state.preview = null;
            render('import-toggle');
          },
        })
      );
      box.appendChild(row);
      return box;
    }
    function previewImport() {
      var parsed = parseImportPayload(state.importText, state.cityId);
      if (parsed.error) {
        state.preview = null;
        state.importError = parsed.error;
        render('import-text');
        return;
      }
      var ids = [];
      var ignored = 0;
      parsed.route.forEach(function (token) {
        if (typeof token !== 'string' || !validId(token.trim()) || !state.stores[token.trim()]) {
          ignored += 1;
          return;
        }
        var id = token.trim();
        if (ids.indexOf(id) === -1 && ids.length < MAX_ITEMS) ids.push(id);
      });
      if (!ids.length) {
        state.preview = null;
        state.importError = '没有可在当前城市导入的门店，请检查路线内容。';
        render('import-text');
        return;
      }
      state.importError = '';
      state.preview = { ids: ids, ignored: ignored };
      render('import-apply');
    }
    function applyImport() {
      var preview = state.preview;
      if (!preview) return;
      var ids = preview.ids.slice();
      if (state.route.length) {
        askConfirm(
          'import-overwrite',
          '当前路线有 ' + state.route.length + ' 站，确认用导入路线覆盖？',
          function () {
            state.showImport = false;
            state.importText = '';
            setRoute(ids);
            state.notice = '已导入路线，共 ' + state.route.length + ' 站。';
            render('tab-route');
          },
          'import-apply'
        );
        return;
      }
      state.showImport = false;
      state.importText = '';
      setRoute(ids);
      state.notice = '已导入路线，共 ' + state.route.length + ' 站。';
      render('tab-route');
    }

    function renderConfirm() {
      var c = state.confirm;
      if (!c) return null;
      var box = el('div', 'trips-confirm');
      box.setAttribute('role', 'alertdialog');
      box.setAttribute('aria-label', '请确认操作');
      box.appendChild(el('p', 'trips-confirm-text', c.message));
      var row = el('div', 'trips-actions');
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-danger',
          text: '确认',
          focusKey: 'confirm-ok',
          onClick: function () {
            var action = c.action;
            state.confirm = null;
            if (typeof action === 'function') action();
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn',
          text: '取消',
          focusKey: 'confirm-cancel',
          onClick: cancelConfirm,
        })
      );
      box.appendChild(row);
      return box;
    }

    function renderExportBox() {
      if (!state.showExport) return null;
      var payload = JSON.stringify({ version: 1, city: state.cityId, route: state.route }, null, 2);
      var box = el('section', 'trips-preview');
      box.setAttribute('aria-label', '导出路线 JSON');
      box.appendChild(el('h3', 'trips-subtitle', '导出路线 JSON'));
      var area = el('textarea', 'trips-textarea');
      area.setAttribute('data-focus', 'export-text');
      area.setAttribute('aria-label', '路线 JSON 内容');
      area.setAttribute('readonly', '');
      area.rows = 5;
      area.value = payload;
      box.appendChild(area);
      var row = el('div', 'trips-actions');
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-primary',
          icon: 'copy',
          text: '复制 JSON',
          focusKey: 'export-copy',
          onClick: function () {
            copyToClipboard(
              payload,
              function () {
                state.notice = '路线 JSON 已复制。';
                render('export-copy');
              },
              function () {
                state.notice = '复制失败，请手动选择 JSON 文本复制。';
                render('export-text');
              }
            );
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn',
          text: '关闭',
          focusKey: 'export-close',
          onClick: function () {
            state.showExport = false;
            render('export-toggle');
          },
        })
      );
      box.appendChild(row);
      return box;
    }

    function renderImportBox() {
      if (!state.showImport) return null;
      var box = el('section', 'trips-preview');
      box.setAttribute('aria-label', '导入路线 JSON');
      box.appendChild(el('h3', 'trips-subtitle', '导入路线 JSON'));
      box.appendChild(
        el('p', 'trips-note', '粘贴导出的路线 JSON（含 city 与 route 数组），预览确认后才会替换当前路线。')
      );
      var area = el('textarea', 'trips-textarea');
      area.setAttribute('data-focus', 'import-text');
      area.setAttribute('aria-label', '粘贴路线 JSON');
      area.setAttribute('placeholder', '{"version":1,"city":"' + state.cityId + '","route":["store-..."]}');
      area.rows = 5;
      area.value = state.importText;
      area.addEventListener('input', function () {
        state.importText = area.value.slice(0, MAX_IMPORT_CHARS + 1);
        if (state.importError) {
          state.importError = '';
          var errNode = findByFocus('import-error');
          if (errNode) errNode.hidden = true;
        }
      });
      box.appendChild(area);
      if (state.importError) {
        var err = el('p', 'trips-error', state.importError);
        err.setAttribute('role', 'alert');
        err.setAttribute('data-focus', 'import-error');
        box.appendChild(err);
      }
      var row = el('div', 'trips-actions');
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-primary',
          text: '预览导入',
          focusKey: 'import-preview',
          onClick: previewImport,
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn',
          text: '关闭',
          focusKey: 'import-cancel',
          onClick: function () {
            state.showImport = false;
            state.preview = null;
            state.importError = '';
            render('import-toggle');
          },
        })
      );
      box.appendChild(row);
      return box;
    }

    function renderRouteActions() {
      var wrap = el('div', 'trips-tools');
      var row = el('div', 'trips-actions');
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-primary',
          icon: 'share',
          text: '复制分享链接',
          focusKey: 'copy-share',
          disabled: state.route.length === 0,
          onClick: function () {
            var url = buildShareUrl(state.cityId, state.route);
            copyToClipboard(
              url,
              function () {
                state.notice = '分享链接已复制。';
                render('copy-share');
              },
              function () {
                state.notice = '复制失败，请手动复制：' + url;
                render('copy-share');
              }
            );
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn',
          icon: 'exportIcon',
          text: state.showExport ? '收起导出' : '导出 JSON',
          focusKey: 'export-toggle',
          pressed: state.showExport,
          disabled: state.route.length === 0,
          onClick: function () {
            state.showExport = !state.showExport;
            state.showImport = false;
            state.preview = null;
            state.importError = '';
            render('export-toggle');
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn',
          icon: 'importIcon',
          text: state.showImport ? '收起导入' : '导入 JSON',
          focusKey: 'import-toggle',
          pressed: state.showImport,
          onClick: function () {
            state.showImport = !state.showImport;
            state.showExport = false;
            state.preview = null;
            state.importError = '';
            render('import-toggle');
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-danger',
          icon: 'trash',
          text: '清除路线',
          focusKey: 'clear-route',
          disabled: state.route.length === 0,
          onClick: function () {
            if (!state.route.length) return;
            askConfirm(
              'clear',
              '确认清除当前城市的全部路线站点？',
              function () {
                state.route = [];
                state.preview = null;
                persist();
                notify();
                state.notice = '路线已清除。';
                render('tab-route');
              },
              'clear-route'
            );
          },
        })
      );
      wrap.appendChild(row);
      var exportBox = renderExportBox();
      if (exportBox) wrap.appendChild(exportBox);
      var importBox = renderImportBox();
      if (importBox) wrap.appendChild(importBox);
      var importPreview = renderImportPreview();
      if (importPreview) wrap.appendChild(importPreview);
      return wrap;
    }

    function renderFavoritesView() {
      var body = el('div', 'trips-body');
      if (!state.favorites.length) {
        body.appendChild(el('p', 'trips-empty', '当前城市还没有收藏门店。在门店详情或列表中使用收藏功能后，会按商场和楼层整理在这里。'));
        return body;
      }
      body.appendChild(
        el('p', 'trips-note', '共收藏 ' + state.favorites.length + ' 家，按商场与楼层整理。')
      );
      body.appendChild(
        renderGrouped(state.favorites, 'favorite', function (id) {
          if (typeof opts.onOpen === 'function') opts.onOpen(id);
        })
      );
      var staleFav = staleIdsIn(state.favorites);
      if (staleFav.length) {
        var staleWrap = el('section', 'trips-group trips-group-stale');
        staleWrap.appendChild(el('h3', 'trips-group-title', '已迁址门店（请联网更新）'));
        var staleList = el('ul', 'trips-list trips-list-stale');
        staleFav.forEach(function (id) {
          staleList.appendChild(staleRow(id, { kind: 'favorite' }));
        });
        staleWrap.appendChild(staleList);
        body.appendChild(staleWrap);
      }
      return body;
    }

    function renderRouteView() {
      var body = el('div', 'trips-body');
      var shareBox = renderSharePreview();
      if (shareBox) body.appendChild(shareBox);
      body.appendChild(renderRouteActions());
      if (!state.route.length) {
        body.appendChild(el('p', 'trips-empty', '当前城市路线还没有站点。可从收藏列表或门店详情加入路线，再上移、下移调整顺序。'));
        return body;
      }
      body.appendChild(el('p', 'trips-note', '共 ' + state.route.length + ' 站，按顺序排列，可上移或下移调整。'));
      body.appendChild(renderRouteOrdered(function (id) {
        if (typeof opts.onOpen === 'function') opts.onOpen(id);
      }));
      var staleRoute = staleIdsIn(state.route);
      if (staleRoute.length) {
        var staleList = el('ul', 'trips-list trips-list-stale');
        staleRoute.forEach(function (id) {
          staleList.appendChild(staleRow(id, { kind: 'stop', index: state.route.indexOf(id), total: state.route.length }));
        });
        body.appendChild(staleList);
      }
      var groups = groupByMallFloor(state.route, state.stores, state.cityId);
      if (groups.length) {
        var summary = el('section', 'trips-summary');
        summary.appendChild(el('h3', 'trips-subtitle', '按商场楼层整理'));
        groups.forEach(function (g) {
          var block = el('div', 'trips-summary-group');
          block.appendChild(el('p', 'trips-summary-mall', g.mall + '（' + g.count + ' 站）'));
          var ul = el('ul', 'trips-summary-list');
          g.floors.forEach(function (f) {
            var li = el('li', '');
            li.appendChild(el('span', 'trips-floor-title', f.floor));
            var names = f.ids
              .map(function (id) {
                var store = state.stores[id];
                var pos = state.route.indexOf(id) + 1;
                return store ? pos + '. ' + store.name : '';
              })
              .filter(Boolean);
            li.appendChild(el('span', '', names.join('；')));
            ul.appendChild(li);
          });
          block.appendChild(ul);
          summary.appendChild(block);
        });
        body.appendChild(summary);
      }
      return body;
    }

    function renderNotice() {
      var share = state.pendingShare;
      if (!share) return null;
      var box = el('div', 'trips-notice');
      box.setAttribute('role', 'status');
      var text = share.ids.length
        ? '分享链接包含 ' + share.ids.length + ' 家当前城市门店'
        : '分享链接中没有当前城市的可用门店';
      if (share.ignored > 0) text += '（忽略 ' + share.ignored + ' 项）';
      box.appendChild(el('p', 'trips-notice-text', text));
      var row = el('div', 'trips-actions');
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-small trips-btn-primary',
          text: '预览路线',
          focusKey: 'share-preview',
          onClick: function () {
            state.shareOpen = true;
            open('route');
          },
        })
      );
      row.appendChild(
        button({
          className: 'trips-btn trips-btn-small',
          text: '忽略',
          focusKey: 'share-ignore',
          onClick: dismissShare,
        })
      );
      box.appendChild(row);
      return box;
    }

    function renderOtherCities() {
      var list = otherCityEntries();
      if (!list.length) return null;
      var section = el('section', 'trips-other');
      section.setAttribute('aria-label', '其他城市的收藏与路线');
      section.appendChild(el('h3', 'trips-subtitle', '其他城市'));
      section.appendChild(
        el('p', 'trips-note', '以下仅显示本机已保存的其他城市数据。切换城市会同步改变地图上的当前城市。')
      );
      var ul = el('ul', 'trips-other-list');
      list.forEach(function (item) {
        var li = el('li', 'trips-other-item');
        li.setAttribute('data-city', item.id);
        var info = el('div', 'trips-other-info');
        info.appendChild(el('p', 'trips-other-name', item.name));
        info.appendChild(el('p', 'trips-other-count', '收藏 ' + item.favorites + ' · 路线 ' + item.route));
        li.appendChild(info);
        li.appendChild(
          button({
            className: 'trips-btn trips-btn-small',
            text: '切换到' + item.name + '查看',
            label: '切换到' + item.name + '查看，将同步改变地图城市',
            focusKey: 'city-switch:' + item.id,
            onClick: function () {
              switchToCity(item.id);
            },
          })
        );
        ul.appendChild(li);
      });
      section.appendChild(ul);
      return section;
    }

    function renderPanel() {
      if (!state.view) return null;
      var view = state.view;
      var backdrop = el('div', 'trips-backdrop');
      backdrop.addEventListener('click', close);

      var panel = el('aside', 'trips-panel');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
      panel.setAttribute('aria-labelledby', 'trips-panel-title');
      panel.setAttribute('data-focus', 'panel');
      panel.setAttribute('tabindex', '-1');

      var head = el('div', 'trips-panel-head');
      var headText = el('div', 'trips-panel-head-text');
      var title = el('h2', 'trips-panel-title', view === 'route' ? '逛店路线' : '收藏门店');
      title.id = 'trips-panel-title';
      title.setAttribute('data-focus', 'panel-title');
      title.setAttribute('tabindex', '-1');
      headText.appendChild(title);
      var cityLabel = trustedCityName(state.cityId) || '当前城市';
      headText.appendChild(
        el(
          'p',
          'trips-panel-sub',
          view === 'route' ? cityLabel + ' · 路线 ' + state.route.length + ' 站' : cityLabel + ' · 收藏 ' + state.favorites.length + ' 家'
        )
      );
      head.appendChild(headText);
      head.appendChild(
        button({
          className: 'trips-icon-btn',
          icon: 'close',
          label: '关闭面板',
          focusKey: 'panel-close',
          onClick: close,
        })
      );
      panel.appendChild(head);

      var tabs = el('div', 'trips-tabs');
      tabs.setAttribute('role', 'tablist');
      tabs.setAttribute('aria-label', '收藏与路线');
      [
        { key: 'favorites', label: '收藏 ' + state.favorites.length },
        { key: 'route', label: '路线 ' + state.route.length },
      ].forEach(function (t) {
        var tab = el('button', 'trips-tab' + (view === t.key ? ' active' : ''), t.label);
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', view === t.key ? 'true' : 'false');
        tab.setAttribute('data-focus', 'tab-' + t.key);
        tab.addEventListener('click', function () {
          state.view = t.key;
          state.tab = t.key;
          state.confirm = null;
          if (t.key === 'route' && state.pendingShare) state.shareOpen = true;
          render('tab-' + t.key);
        });
        tabs.appendChild(tab);
      });
      panel.appendChild(tabs);

      var scroll = el('div', 'trips-panel-scroll');
      var confirmBox = renderConfirm();
      if (confirmBox) scroll.appendChild(confirmBox);
      if (state.notice) {
        var notice = el('p', 'trips-status', state.notice);
        notice.setAttribute('role', 'status');
        scroll.appendChild(notice);
      }
      if (!state.storageOk) {
        var warn = el('p', 'trips-warn-box', '浏览器本地存储不可用，收藏与路线仅在当前页面有效，刷新后不会保留。');
        warn.setAttribute('role', 'status');
        scroll.appendChild(warn);
      }
      if (view === 'route') scroll.appendChild(renderRouteView());
      else scroll.appendChild(renderFavoritesView());
      var otherBox = renderOtherCities();
      if (otherBox) scroll.appendChild(otherBox);
      panel.appendChild(scroll);

      var frag = document.createDocumentFragment();
      frag.appendChild(backdrop);
      frag.appendChild(panel);
      return frag;
    }

    function render(focusKey, closing) {
      var key = captureFocusKey(focusKey);
      clear(root);

      var bar = el('div', 'trips-bar');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', '收藏与逛店路线');
      bar.appendChild(
        button({
          className: 'trips-bar-btn',
          icon: 'star',
          text: '收藏 ' + state.favorites.length,
          label: '打开收藏，共 ' + state.favorites.length + ' 家',
          focusKey: 'bar-favorites',
          onClick: function () {
            open('favorites');
          },
        })
      );
      bar.appendChild(
        button({
          className: 'trips-bar-btn',
          icon: 'route',
          text: '路线 ' + state.route.length,
          label: '打开逛店路线，共 ' + state.route.length + ' 站',
          focusKey: 'bar-route',
          onClick: function () {
            open('route');
          },
        })
      );
      root.appendChild(bar);

      var noticeBox = renderNotice();
      if (noticeBox && !(state.view === 'route' && state.shareOpen)) root.appendChild(noticeBox);

      if (state.view) {
        var panel = renderPanel();
        if (panel) root.appendChild(panel);
      }

      if (key && !closing) restoreFocus(key);
    }

    root.addEventListener('keydown', handleKeydown);

    loadStorage();
    render();

    function update(cityId, stores, options) {
      var opts = isPlainObject(options) ? options : {};
      var cid = validCity(cityId) ? cityId : '';
      var cityChanged = cid !== state.cityId;
      state.cityId = cid;
      state.stores = {};
      state.storeIds = [];
      state.staleIds = {};
      if (Array.isArray(stores)) {
        for (var i = 0; i < stores.length; i++) {
          var s = sanitizeStore(stores[i]);
          if (s && !state.stores[s.id]) {
            state.stores[s.id] = s;
            state.storeIds.push(s.id);
          }
        }
      }
      (Array.isArray(opts.staleIds) ? opts.staleIds : []).forEach(function (id) {
        if (validId(id) && !state.stores[id]) state.staleIds[id] = true;
      });
      var skipShareCheck = false;
      if (cityChanged) {
        if (cid && cid === state.pendingSwitchCity) skipShareCheck = true;
        state.pendingSwitchCity = '';
        state.pendingShare = null;
        state.handledShareRaw = null;
        state.shareOpen = false;
        state.preview = null;
        state.confirm = null;
        state.importText = '';
        state.importError = '';
        state.showImport = false;
        state.showExport = false;
        state.notice = '';
      }
      var saved = cid && state.cities[cid] ? state.cities[cid] : { favorites: [], route: [] };
      state.favorites = normalizeList(saved.favorites);
      state.route = normalizeList(saved.route);
      sanitizeCurrentLists();
      if (!skipShareCheck) checkRouteParam();
      render();
    }

    return {
      update: update,
      setCities: setCities,
      hasFavorite: hasFavorite,
      toggleFavorite: toggleFavorite,
      hasStop: hasStop,
      toggleStop: toggleStop,
      open: open,
      close: close,
    };
  }

  global.ArkTrips = { mount: mount };
})(typeof window !== 'undefined' ? window : this);
