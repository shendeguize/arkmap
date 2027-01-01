(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var MAX_K = 5;
  var LABEL_MAX_W = 168;
  var CLUSTER_EPS = 0.0006;

  // 旧版上海数据（无 city / cityMeta）兼容用的最小标识；不维护任何城市清单或城市边界硬编码。
  // 各城市的名称与范围只来自 update(stores, activeId, cityMeta) 传入的 meta 与真实门店坐标。
  var LEGACY_CITY = { id: 'shanghai', name: '上海' };

  // 兜底范围：旧版上海空数据用 SHANGHAI_FALLBACK；其他城市无门店且无 bounds 时用中性范围，
  // 避免把上海地理范围误当成其他城市的视图。
  var SHANGHAI_FALLBACK = { west: 121.355, south: 31.175, east: 121.54, north: 31.318 };
  var NEUTRAL_FALLBACK = { west: 0, south: 0, east: 0.03, north: 0.022 };
  var EMPTY_CITY = { id: '', name: '', bounds: null, isShanghai: false };

  // 可信近似走向的黄浦江与苏州河，只作相对位置参照，不表示精确岸线。
  // 仅在上海（shanghai）渲染，其他城市严禁复用。
  var HUANGPU = [
    [121.468, 31.166], [121.474, 31.178], [121.482, 31.19], [121.492, 31.201],
    [121.498, 31.209], [121.501, 31.219], [121.497, 31.228], [121.491, 31.235],
    [121.492, 31.241], [121.499, 31.245], [121.508, 31.247], [121.517, 31.25],
    [121.526, 31.256], [121.535, 31.264], [121.54, 31.276], [121.538, 31.291],
    [121.533, 31.306], [121.529, 31.32]
  ];
  var SUZHOU = [
    [121.378, 31.228], [121.392, 31.227], [121.405, 31.224], [121.418, 31.227],
    [121.43, 31.233], [121.442, 31.237], [121.455, 31.24], [121.468, 31.241],
    [121.478, 31.242], [121.489, 31.244]
  ];
  var REGIONS = [
    { name: '人民广场', lon: 121.4705, lat: 31.2285 },
    { name: '南京东路', lon: 121.4865, lat: 31.2405 },
    { name: '陆家嘴', lon: 121.508, lat: 31.2375 },
    { name: '静安寺', lon: 121.4455, lat: 31.2235 },
    { name: '徐家汇', lon: 121.429, lat: 31.197 },
    { name: '中山公园', lon: 121.418, lat: 31.2195 },
    { name: '五角场', lon: 121.513, lat: 31.3065 }
  ];
  var WATER_NAMES = [
    { name: '黄浦江', lon: 121.4825, lat: 31.188, angle: -62 },
    { name: '黄浦江', lon: 121.5155, lat: 31.2525, angle: 32 },
    { name: '苏州河', lon: 121.418, lat: 31.2255, angle: 14 }
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function fmt(v) {
    return String(Math.round(v * 10) / 10);
  }

  function stripParens(text) {
    var s = String(text || '').trim();
    var cut = s.replace(/[（(][^）)]*[）)]\s*$/, '').trim();
    return cut || s;
  }

  function shortName(store) {
    return stripParens(store.name) || stripParens(store.mall) || '门店';
  }

  function shortMall(store) {
    return stripParens(store.mall) || stripParens(store.name) || '门店';
  }

  function textWidth(text, fontSize) {
    var size = fontSize || 12;
    var w = 0;
    for (var i = 0; i < text.length; i++) {
      w += text.charCodeAt(i) > 255 ? size : size * 0.57;
    }
    return w;
  }

  function fitLabelText(text) {
    var maxText = LABEL_MAX_W - 18;
    if (textWidth(text, 12) <= maxText) return text;
    var out = '';
    for (var i = 0; i < text.length; i++) {
      if (textWidth(out + text.charAt(i) + '…', 12) > maxText) break;
      out += text.charAt(i);
    }
    return (out || text.charAt(0)) + '…';
  }

  function measureLabel(text) {
    return Math.min(LABEL_MAX_W, Math.ceil(textWidth(text, 12)) + 18);
  }

  function overlapArea(rect, list) {
    var total = 0;
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      var w = Math.min(rect.x + rect.w, o.x + o.w) - Math.max(rect.x, o.x);
      var h = Math.min(rect.y + rect.h, o.y + o.h) - Math.max(rect.y, o.y);
      if (w > 0 && h > 0) total += w * h;
    }
    return total;
  }

  // 标签到圆环外缘的最短距离：单点环半径 13、聚合环半径 17，各含 1.5 描边的一半。
  function ringEdgeDistance(rect, mark) {
    var ringRadius = (mark.multi ? 17 : 13) + 0.75;
    var dx = Math.max(rect.x - mark.x, 0, mark.x - (rect.x + rect.w));
    var dy = Math.max(rect.y - mark.y, 0, mark.y - (rect.y + rect.h));
    return Math.sqrt(dx * dx + dy * dy) - ringRadius;
  }

  function closerToOtherMark(rect, ownMark, marks) {
    var ownDist = ringEdgeDistance(rect, ownMark);
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      if (mark === ownMark) continue;
      if (ringEdgeDistance(rect, mark) < ownDist) return true;
    }
    return false;
  }

  function normalizeStore(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var lat = Number(raw.latitude);
    var lon = Number(raw.longitude);
    if (!isFinite(lat) || !isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return {
      id: raw.id === null || raw.id === undefined ? '' : String(raw.id),
      name: raw.name === null || raw.name === undefined ? '' : String(raw.name),
      mall: raw.mall === null || raw.mall === undefined ? '' : String(raw.mall),
      mallGroup: raw.mallGroup === null || raw.mallGroup === undefined ? '' : String(raw.mallGroup),
      floor: raw.floor === null || raw.floor === undefined ? '' : String(raw.floor),
      city: raw.city === null || raw.city === undefined ? '' : String(raw.city).trim().toLowerCase(),
      cityName: raw.city_name === null || raw.city_name === undefined ? '' : String(raw.city_name).trim(),
      lat: lat,
      lon: lon
    };
  }

  function normalizeBounds(bounds) {
    if (!Array.isArray(bounds) || bounds.length < 4) return null;
    var west = Number(bounds[0]);
    var south = Number(bounds[1]);
    var east = Number(bounds[2]);
    var north = Number(bounds[3]);
    if (!isFinite(west) || !isFinite(south) || !isFinite(east) || !isFinite(north)) return null;
    if (west >= east || south >= north) return null;
    if (west < -180 || east > 180 || south < -90 || north > 90) return null;
    return { west: west, south: south, east: east, north: north };
  }

  function sameExtent(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return Math.abs(a.west - b.west) < 1e-9 && Math.abs(a.south - b.south) < 1e-9 &&
      Math.abs(a.east - b.east) < 1e-9 && Math.abs(a.north - b.north) < 1e-9;
  }

  function inferCityId(stores) {
    var counts = {};
    var bestId = '';
    var bestCount = 0;
    var bestName = '';
    var anyCityInfo = false;
    var firstName = '';
    for (var i = 0; i < stores.length; i++) {
      var s = stores[i];
      if (s.cityName) {
        anyCityInfo = true;
        if (!firstName) firstName = s.cityName;
      }
      if (!s.city) continue;
      anyCityInfo = true;
      if (!counts[s.city]) counts[s.city] = { count: 0, name: s.cityName };
      counts[s.city].count += 1;
      if (s.cityName && !counts[s.city].name) counts[s.city].name = s.cityName;
      if (counts[s.city].count > bestCount) {
        bestCount = counts[s.city].count;
        bestId = s.city;
        bestName = counts[s.city].name || '';
      }
    }
    return { id: bestId, name: bestName || firstName, anyCityInfo: anyCityInfo };
  }

  // cityMeta 可选 {id,name,bounds}；未传时按门店 city/city_name 推断，缺失则视为旧版上海数据。
  // 不查任何内置城市表：bounds 仅来自 cityMeta（或由实际门店坐标自适应推算）。
  function resolveCity(cityMeta, stores) {
    var meta = cityMeta && typeof cityMeta === 'object' ? cityMeta : null;
    var metaId = '';
    var metaName = '';
    var bounds = null;
    if (meta) {
      if (meta.id !== null && meta.id !== undefined) metaId = String(meta.id).trim().toLowerCase();
      if (meta.name !== null && meta.name !== undefined) metaName = String(meta.name).trim();
      bounds = normalizeBounds(meta.bounds);
    }
    var inferred = inferCityId(stores);
    var id = metaId || inferred.id;
    var name = metaName || inferred.name;
    var hasExplicitCity = Boolean(metaId || metaName);
    if (!id && !hasExplicitCity && !inferred.anyCityInfo) {
      // 完全没有城市信息时才按旧版上海数据兼容处理。
      id = LEGACY_CITY.id;
    }
    var isShanghai;
    if (metaId) isShanghai = metaId === LEGACY_CITY.id;
    else if (metaName) isShanghai = metaName === LEGACY_CITY.name;
    else isShanghai = id === LEGACY_CITY.id || (!id && name === LEGACY_CITY.name);
    if (!name && isShanghai) name = LEGACY_CITY.name;
    return {
      id: id,
      name: name || id,
      bounds: bounds,
      isShanghai: isShanghai
    };
  }

  // 视图范围基于真实 GCJ-02 门店坐标自适应；不按任何行政边界过滤门店。
  function computeExtent(city, stores) {
    var b = city && city.bounds;
    var minLonSpan;
    var minLatSpan;
    if (b) {
      minLonSpan = (b.east - b.west) * 0.12;
      minLatSpan = (b.north - b.south) * 0.12;
    } else {
      minLonSpan = 0.03;
      minLatSpan = 0.022;
    }
    if (!stores || !stores.length) {
      if (b) return { west: b.west, south: b.south, east: b.east, north: b.north };
      return city && city.isShanghai ? SHANGHAI_FALLBACK : NEUTRAL_FALLBACK;
    }
    var minLon = Infinity;
    var maxLon = -Infinity;
    var minLat = Infinity;
    var maxLat = -Infinity;
    for (var i = 0; i < stores.length; i++) {
      var s = stores[i];
      if (s.lon < minLon) minLon = s.lon;
      if (s.lon > maxLon) maxLon = s.lon;
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
    }
    var cLon = (minLon + maxLon) / 2;
    var cLat = (minLat + maxLat) / 2;
    var spanLon = Math.max(maxLon - minLon, minLonSpan) * 1.24;
    var spanLat = Math.max(maxLat - minLat, minLatSpan) * 1.24;
    return {
      west: cLon - spanLon / 2,
      east: cLon + spanLon / 2,
      south: cLat - spanLat / 2,
      north: cLat + spanLat / 2
    };
  }

  function makeProjection(ext) {
    var midLat = (ext.south + ext.north) / 2;
    var cosLat = Math.cos((midLat * Math.PI) / 180);
    var width = (ext.east - ext.west) * cosLat;
    var height = ext.north - ext.south;
    return {
      cosLat: cosLat,
      width: width,
      height: height,
      project: function (lon, lat) {
        return { x: (lon - ext.west) * cosLat, y: ext.north - lat };
      }
    };
  }

  // 同坐标及约 60 米内门店合并为一个可展开集群；使用经纬度网格避免 O(n²) 比较。
  function buildClusters(stores, proj) {
    var items = [];
    for (var i = 0; i < stores.length; i++) if (stores[i]) items.push(stores[i]);
    items.sort(function (a, b) {
      if (a.lat !== b.lat) return b.lat - a.lat;
      if (a.lon !== b.lon) return a.lon - b.lon;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    var clusters = [];
    var buckets = {};
    function bucketKey(lat, lon) {
      return Math.floor(lat / CLUSTER_EPS) + ',' + Math.floor(lon / CLUSTER_EPS);
    }
    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      var gx = Math.floor(it.lon / CLUSTER_EPS);
      var gy = Math.floor(it.lat / CLUSTER_EPS);
      var found = null;
      for (var dy = -1; dy <= 1 && !found; dy++) {
        for (var dx = -1; dx <= 1 && !found; dx++) {
          var list = buckets[(gy + dy) + ',' + (gx + dx)];
          if (!list) continue;
          for (var bi = 0; bi < list.length; bi++) {
            var cand = list[bi];
            if (Math.abs(cand.lat - it.lat) <= CLUSTER_EPS && Math.abs(cand.lon - it.lon) <= CLUSTER_EPS) {
              found = cand;
              break;
            }
          }
        }
      }
      if (!found) {
        var p = proj.project(it.lon, it.lat);
        found = { id: 'c' + clusters.length, lat: it.lat, lon: it.lon, x: p.x, y: p.y, stores: [] };
        clusters.push(found);
        var key = bucketKey(it.lat, it.lon);
        if (!buckets[key]) buckets[key] = [];
        buckets[key].push(found);
      }
      found.stores.push(it);
    }
    clusters.sort(function (a, b) {
      return b.stores.length - a.stores.length || a.y - b.y || a.x - b.x;
    });
    for (var k = 0; k < clusters.length; k++) {
      var cl = clusters[k];
      cl.id = 'c' + k;
      var byName = {};
      var order = [];
      for (var m = 0; m < cl.stores.length; m++) {
        var nk = shortName(cl.stores[m]);
        if (!byName[nk]) { byName[nk] = []; order.push(nk); }
        byName[nk].push(cl.stores[m]);
      }
      cl.groups = [];
      for (var gi = 0; gi < order.length; gi++) {
        cl.groups.push({ name: order[gi], stores: byName[order[gi]] });
      }
      var unifiedMall = '';
      if (cl.groups.length > 1) {
        var firstGroup = cl.stores[0].mallGroup || '';
        if (firstGroup) {
          unifiedMall = firstGroup;
          for (var ug = 1; ug < cl.stores.length; ug++) {
            if ((cl.stores[ug].mallGroup || '') !== firstGroup) {
              unifiedMall = '';
              break;
            }
          }
        }
      }
      cl.label = unifiedMall || (cl.groups.length === 1
        ? cl.groups[0].name
        : shortMall(cl.stores[0]) || shortName(cl.stores[0]));
      cl.mall = unifiedMall || shortMall(cl.stores[0]) || cl.label;
    }
    return clusters;
  }

  function makeStoreKey(stores) {
    var parts = [];
    for (var i = 0; i < stores.length; i++) {
      var s = stores[i];
      parts.push(s.id + '@' + s.lat.toFixed(6) + ',' + s.lon.toFixed(6));
    }
    parts.sort();
    return stores.length + '|' + parts.join('|');
  }

  function makeSvg(tag, attrs, text) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var key in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, key)) el.setAttribute(key, attrs[key]);
      }
    }
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function mount(container, onSelect) {
    if (!container) throw new Error('ArkMap.mount 需要容器元素');
    var select = typeof onSelect === 'function' ? onSelect : function () {};

    var initialCity = EMPTY_CITY;
    var initialProj = makeProjection(NEUTRAL_FALLBACK);

    var root = document.createElement('div');
    root.className = 'am-root';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', '门店分布示意图');

    var stage = document.createElement('div');
    stage.className = 'am-stage';

    // 仅装饰层 aria-hidden；点位标记位于可聚焦层，绝不放在 aria-hidden 祖先内。
    var svg = makeSvg('svg', { class: 'am-svg', focusable: 'false', role: 'group', 'aria-label': '门店点位' });
    svg.appendChild(makeSvg('rect', { class: 'am-water', x: '0', y: '0', width: '1', height: '1', 'aria-hidden': 'true' }));
    var gGrid = makeSvg('g', { class: 'am-grid', 'aria-hidden': 'true' });
    var gRivers = makeSvg('g', { class: 'am-rivers', 'aria-hidden': 'true' });
    var gRegions = makeSvg('g', { class: 'am-regions', 'aria-hidden': 'true' });
    var gWaterNames = makeSvg('g', { class: 'am-water-names', 'aria-hidden': 'true' });
    var gLeaders = makeSvg('g', { class: 'am-leaders', 'aria-hidden': 'true' });
    var gMarks = makeSvg('g', { class: 'am-marks' });
    svg.appendChild(gGrid);
    svg.appendChild(gRivers);
    svg.appendChild(gRegions);
    svg.appendChild(gWaterNames);
    svg.appendChild(gLeaders);
    svg.appendChild(gMarks);

    var notice = document.createElement('p');
    notice.className = 'am-notice';
    notice.textContent = '门店分布示意';
    notice.setAttribute('aria-hidden', 'true');

    var legend = document.createElement('div');
    legend.className = 'am-legend';
    legend.setAttribute('aria-hidden', 'true');
    var legendDefs = [
      { cls: 'am-dot am-dot-single', label: '单店' },
      { cls: 'am-dot am-dot-cluster', label: '多店' },
      { cls: 'am-dot am-dot-active', label: '选中' },
      { cls: 'am-line', label: '水系', water: true }
    ];
    var legendWater = null;
    for (var li = 0; li < legendDefs.length; li++) {
      var lItem = document.createElement('span');
      lItem.className = 'am-legend-item' + (legendDefs[li].water ? ' am-legend-water' : '');
      var lIcon = document.createElement('i');
      lIcon.className = legendDefs[li].cls;
      lItem.appendChild(lIcon);
      lItem.appendChild(document.createTextNode(legendDefs[li].label));
      if (legendDefs[li].water) legendWater = lItem;
      legend.appendChild(lItem);
    }

    var compass = document.createElement('div');
    compass.className = 'am-compass';
    compass.setAttribute('aria-hidden', 'true');
    var compassSvg = makeSvg('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true', focusable: 'false' });
    compassSvg.appendChild(makeSvg('path', { class: 'am-compass-arrow', d: 'M14 4l4.2 10.5L14 12l-4.2 2.5z' }));
    compassSvg.appendChild(makeSvg('path', { class: 'am-compass-tail', d: 'M14 24l-4.2-9.5L14 16l4.2-1.5z' }));
    compass.appendChild(compassSvg);
    compass.appendChild(document.createTextNode('北'));

    var controls = document.createElement('div');
    controls.className = 'am-controls';
    var btnIn = document.createElement('button');
    btnIn.type = 'button';
    btnIn.className = 'am-btn';
    btnIn.setAttribute('aria-label', '放大地图');
    btnIn.title = '放大';
    var plusIcon = makeSvg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', focusable: 'false' });
    plusIcon.appendChild(makeSvg('path', { d: 'M10 4v12M4 10h12' }));
    btnIn.appendChild(plusIcon);
    var btnOut = document.createElement('button');
    btnOut.type = 'button';
    btnOut.className = 'am-btn';
    btnOut.setAttribute('aria-label', '缩小地图');
    btnOut.title = '缩小';
    var minusIcon = makeSvg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', focusable: 'false' });
    minusIcon.appendChild(makeSvg('path', { d: 'M4 10h12' }));
    btnOut.appendChild(minusIcon);
    var btnReset = document.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'am-btn am-btn-reset';
    btnReset.textContent = '复位';
    btnReset.title = '复位地图';
    btnReset.setAttribute('aria-label', '复位地图');
    controls.appendChild(btnIn);
    controls.appendChild(btnOut);
    controls.appendChild(btnReset);

    var pop = document.createElement('div');
    pop.className = 'am-pop';
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '该位置门店');
    pop.setAttribute('tabindex', '-1');

    var empty = document.createElement('div');
    empty.className = 'am-empty';
    empty.hidden = true;
    empty.setAttribute('role', 'status');

    stage.appendChild(svg);
    root.appendChild(stage);
    root.appendChild(notice);
    root.appendChild(legend);
    root.appendChild(controls);
    root.appendChild(compass);
    root.appendChild(pop);
    root.appendChild(empty);
    container.appendChild(root);

    var state = {
      rawStores: [],
      normStores: [],
      storeKey: '',
      activeId: null,
      clusters: [],
      city: initialCity,
      extent: NEUTRAL_FALLBACK,
      proj: initialProj,
      w: 0,
      h: 0,
      k: 1,
      tx: 0,
      ty: 0,
      openId: null,
      popOrigin: null,
      visible: true,
      fitted: false,
      overlayReserved: [],
      regionReserved: [],
      baseSig: '',
      markEls: []
    };

    function baseScale() {
      if (!state.w || !state.h) return 1;
      return Math.min(state.w / state.proj.width, state.h / state.proj.height);
    }

    function fit() {
      if (!state.w || !state.h) { state.fitted = false; return; }
      var b = baseScale();
      state.k = b;
      state.tx = (state.w - state.proj.width * b) / 2;
      state.ty = (state.h - state.proj.height * b) / 2;
      state.fitted = true;
    }

    function clampView() {
      var b = baseScale();
      var minK = b;
      var maxK = b * MAX_K;
      state.k = clamp(state.k, minK, maxK);
      var pad = 0.08;
      var minTx = state.w - state.proj.width * state.k - state.proj.width * state.k * pad;
      var maxTx = state.proj.width * state.k * pad;
      var minTy = state.h - state.proj.height * state.k - state.proj.height * state.k * pad;
      var maxTy = state.proj.height * state.k * pad;
      if (minTx > maxTx) { minTx = maxTx = (state.w - state.proj.width * state.k) / 2; }
      if (minTy > maxTy) { minTy = maxTy = (state.h - state.proj.height * state.k) / 2; }
      state.tx = clamp(state.tx, minTx, maxTx);
      state.ty = clamp(state.ty, minTy, maxTy);
    }

    function toScreen(x, y) {
      return { x: x * state.k + state.tx, y: y * state.k + state.ty };
    }

    function zoomAt(factor, px, py) {
      if (!state.w || !state.h) return;
      var nextK = clamp(state.k * factor, baseScale(), baseScale() * MAX_K);
      var ratio = nextK / state.k;
      state.tx = px - (px - state.tx) * ratio;
      state.ty = py - (py - state.ty) * ratio;
      state.k = nextK;
      clampView();
      render();
    }

    function polyline(points) {
      var out = [];
      for (var i = 0; i < points.length; i++) {
        var p = state.proj.project(points[i][0], points[i][1]);
        var sp = toScreen(p.x, p.y);
        out.push(fmt(sp.x) + ',' + fmt(sp.y));
      }
      return out.join(' ');
    }

    function updateReserved() {
      var out = [];
      var stageRect = stage.getBoundingClientRect ? stage.getBoundingClientRect() : null;
      if (stageRect && stageRect.width > 0 && stageRect.height > 0) {
        var overlayEls = [notice, legend, controls, compass];
        for (var i = 0; i < overlayEls.length; i++) {
          var or = overlayEls[i].getBoundingClientRect ? overlayEls[i].getBoundingClientRect() : null;
          if (!or || or.width <= 0 || or.height <= 0) continue;
          out.push({
            x: or.left - stageRect.left - 4,
            y: or.top - stageRect.top - 4,
            w: or.width + 8,
            h: or.height + 8,
            kind: 'overlay'
          });
        }
      }
      state.overlayReserved = out;
    }

    function applyCityUI() {
      root.setAttribute('aria-label', (state.city.name || '') + '门店分布示意图');
      root.setAttribute('data-city', state.city.id || '');
      if (legendWater) legendWater.hidden = !state.city.isShanghai;
    }

    function renderBase() {
      var sig = state.w + 'x' + state.h + '|' + state.k.toFixed(3) + '|' + state.tx.toFixed(2) + '|' +
        state.ty.toFixed(2) + '|' + state.city.id + '|' + (state.city.isShanghai ? '1' : '0');
      if (sig === state.baseSig) return;
      state.baseSig = sig;

      svg.setAttribute('viewBox', '0 0 ' + state.w + ' ' + state.h);
      var water = svg.querySelector('.am-water');
      water.setAttribute('width', state.w);
      water.setAttribute('height', state.h);
      gGrid.textContent = '';
      gRivers.textContent = '';
      gRegions.textContent = '';
      gWaterNames.textContent = '';
      state.regionReserved = [];
      if (!state.w || !state.h) return;

      // 浅色细网格：随视图平移/缩放，给出纸张地图的空间尺度（所有城市通用）。
      var zoom = state.k / baseScale();
      var step = 24 * Math.max(1, zoom);
      var ox = state.tx % step;
      if (ox > 0) ox -= step;
      var oy = state.ty % step;
      if (oy > 0) oy -= step;
      var lines = [];
      for (var x = ox; x <= state.w + 0.5; x += step) lines.push('M' + fmt(x) + ' 0V' + state.h);
      for (var y = oy; y <= state.h + 0.5; y += step) lines.push('M0 ' + fmt(y) + 'H' + state.w);
      gGrid.appendChild(makeSvg('path', { d: lines.join(''), 'stroke-width': zoom > 2 ? '0.6' : '0.8' }));

      if (!state.city.isShanghai) return;

      var hp = makeSvg('polyline', { class: 'am-river-hp', points: polyline(HUANGPU) });
      var sz = makeSvg('polyline', { class: 'am-river-sz', points: polyline(SUZHOU) });
      hp.style.strokeWidth = fmt(12 * Math.min(2.4, Math.max(0.8, Math.sqrt(zoom)))) + 'px';
      sz.style.strokeWidth = fmt(4 * Math.min(2.4, Math.max(0.8, Math.sqrt(zoom)))) + 'px';
      gRivers.appendChild(hp);
      gRivers.appendChild(sz);

      for (var wn = 0; wn < WATER_NAMES.length; wn++) {
        var wp0 = state.proj.project(WATER_NAMES[wn].lon, WATER_NAMES[wn].lat);
        var wp = toScreen(wp0.x, wp0.y);
        if (wp.x < 10 || wp.y < 10 || wp.x > state.w - 10 || wp.y > state.h - 10) continue;
        gWaterNames.appendChild(makeSvg('text', {
          class: 'am-water-name', x: fmt(wp.x), y: fmt(wp.y), 'text-anchor': 'middle',
          transform: 'rotate(' + WATER_NAMES[wn].angle + ' ' + fmt(wp.x) + ' ' + fmt(wp.y) + ')'
        }, WATER_NAMES[wn].name));
      }

      var reservedRegions = [];
      for (var r = 0; r < REGIONS.length; r++) {
        var rp0 = state.proj.project(REGIONS[r].lon, REGIONS[r].lat);
        var rp = toScreen(rp0.x, rp0.y);
        if (rp.x < -40 || rp.y < 0 || rp.x > state.w + 40 || rp.y > state.h + 10) continue;
        gRegions.appendChild(makeSvg('text', {
          class: 'am-region', x: fmt(rp.x), y: fmt(rp.y), 'text-anchor': 'middle'
        }, REGIONS[r].name));
        var w = REGIONS[r].name.length * 12 + 8;
        reservedRegions.push({ x: rp.x - w / 2, y: rp.y - 13, w: w, h: 16, kind: 'region' });
      }
      state.regionReserved = reservedRegions;
    }

    // 屏幕空间避让：空间网格限制每轮只看邻近点，避免密集点位的 O(n²) 卡顿。
    function resolvePositions(marks, reserved, w, h) {
      if (!marks.length) return;
      var gap = 12;
      var cell = 52;
      var maxIter = marks.length > 140 ? 16 : 28;
      var overlays = [];
      for (var r = 0; r < reserved.length; r++) {
        if (reserved[r].kind === 'overlay') overlays.push(reserved[r]);
      }
      for (var iter = 0; iter < maxIter; iter++) {
        var moved = false;
        var grid = {};
        for (var i = 0; i < marks.length; i++) {
          var mk = marks[i];
          var key = Math.floor(mk.y / cell) + ',' + Math.floor(mk.x / cell);
          if (!grid[key]) grid[key] = [];
          grid[key].push(i);
        }
        for (var a = 0; a < marks.length; a++) {
          var ma = marks[a];
          var gx = Math.floor(ma.x / cell);
          var gy = Math.floor(ma.y / cell);
          for (var dy = -1; dy <= 1; dy++) {
            for (var dx = -1; dx <= 1; dx++) {
              var bucket = grid[(gy + dy) + ',' + (gx + dx)];
              if (!bucket) continue;
              for (var bi = 0; bi < bucket.length; bi++) {
                var bIdx = bucket[bi];
                if (bIdx <= a) continue;
                var mb = marks[bIdx];
                var need = ma.r + mb.r + gap;
                var ddx = mb.x - ma.x;
                var ddy = mb.y - ma.y;
                var d = Math.sqrt(ddx * ddx + ddy * ddy);
                if (d >= need) continue;
                moved = true;
                if (d < 0.01) {
                  ddx = (a % 2 ? 1 : -1) * 0.6;
                  ddy = (bIdx % 2 ? 1 : -1) * 0.4;
                  d = 0.72;
                }
                var push = (need - d) / 2 + 0.2;
                var ux = ddx / d;
                var uy = ddy / d;
                var wa = ma.active ? 0.15 : 1;
                var wb = mb.active ? 0.15 : 1;
                ma.x -= ux * push * wa;
                ma.y -= uy * push * wa;
                mb.x += ux * push * wb;
                mb.y += uy * push * wb;
              }
            }
          }
        }
        for (var m = 0; m < marks.length; m++) {
          var mk0 = marks[m];
          var rr0 = mk0.r + 3;
          for (var q = 0; q < overlays.length; q++) {
            var rv = overlays[q];
            var cx = clamp(mk0.x, rv.x, rv.x + rv.w);
            var cy = clamp(mk0.y, rv.y, rv.y + rv.h);
            var ox = mk0.x - cx;
            var oy = mk0.y - cy;
            var od = Math.sqrt(ox * ox + oy * oy);
            if (od >= rr0) continue;
            moved = true;
            if (od >= 0.01) {
              mk0.x += (ox / od) * (rr0 - od);
              mk0.y += (oy / od) * (rr0 - od);
              continue;
            }
            var options = [
              { x: rv.x - rr0, y: mk0.y, cost: mk0.x - (rv.x - rr0) },
              { x: rv.x + rv.w + rr0, y: mk0.y, cost: rv.x + rv.w + rr0 - mk0.x },
              { x: mk0.x, y: rv.y - rr0, cost: mk0.y - (rv.y - rr0) },
              { x: mk0.x, y: rv.y + rv.h + rr0, cost: rv.y + rv.h + rr0 - mk0.y }
            ];
            var best = null;
            for (var oi = 0; oi < options.length; oi++) {
              var op = options[oi];
              if (op.x < rr0 || op.x > w - rr0 || op.y < rr0 || op.y > h - rr0) continue;
              if (!best || op.cost < best.cost) best = op;
            }
            if (best) { mk0.x = best.x; mk0.y = best.y; }
          }
          mk0.x = clamp(mk0.x, rr0, Math.max(rr0, w - rr0));
          mk0.y = clamp(mk0.y, rr0, Math.max(rr0, h - rr0));
        }
        if (!moved) break;
      }
    }

    function navigateMark(fromEl, key) {
      var list = state.markEls;
      if (!list.length) return;
      var current = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].el === fromEl) { current = list[i]; break; }
      }
      if (!current) return;
      var dirX = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
      var dirY = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
      var best = null;
      var bestScore = Infinity;
      for (var j = 0; j < list.length; j++) {
        var cand = list[j];
        if (cand.el === fromEl) continue;
        var dx = cand.x - current.x;
        var dy = cand.y - current.y;
        var along = dx * dirX + dy * dirY;
        if (along <= 0.5) continue;
        var perp = Math.abs(dx * dirY - dy * dirX);
        if (perp > along * 1.8 + 12) continue;
        var score = along + perp * 1.6;
        if (score < bestScore) { bestScore = score; best = cand; }
      }
      if (best && best.el && typeof best.el.focus === 'function') {
        try { best.el.focus({ preventScroll: true }); } catch (e) { best.el.focus(); }
      }
    }

    function renderMarks() {
      // 重绘会重建点位节点；若焦点原本在点位标记上，记录该点所属门店集合并在重建后恢复，避免键盘操作丢焦点。
      var activeEl = typeof document !== 'undefined' && document ? document.activeElement : null;
      var focusClusterId = null;
      if (activeEl && activeEl.closest) {
        var focusMark = activeEl.closest('.am-mark');
        if (focusMark) focusClusterId = focusMark.getAttribute('data-cluster-id');
      }
      var focusSignature = null;
      if (focusClusterId) {
        for (var fc = 0; fc < state.clusters.length; fc++) {
          if (state.clusters[fc].id === focusClusterId) {
            focusSignature = makeStoreKey(state.clusters[fc].stores);
            break;
          }
        }
      }
      gMarks.textContent = '';
      gLeaders.textContent = '';
      state.markEls = [];
      var reserved = (state.overlayReserved || []).concat(state.regionReserved || []);
      var marks = [];
      for (var i = 0; i < state.clusters.length; i++) {
        var c = state.clusters[i];
        var geo = state.proj.project(c.lon, c.lat);
        var p = toScreen(geo.x, geo.y);
        var active = false;
        var activeStore = null;
        for (var s = 0; s < c.stores.length; s++) {
          if (c.stores[s].id === state.activeId) { active = true; activeStore = c.stores[s]; break; }
        }
        marks.push({
          c: c,
          p: p,
          x: p.x,
          y: p.y,
          active: active,
          activeStore: activeStore,
          r: c.stores.length > 1 ? 13 : 9,
          multi: c.stores.length > 1
        });
      }
      resolvePositions(marks, reserved, state.w, state.h);

      var placed = reserved.slice();
      for (var pm = 0; pm < marks.length; pm++) {
        placed.push({
          x: marks[pm].x - marks[pm].r - 2,
          y: marks[pm].y - marks[pm].r - 2,
          w: marks[pm].r * 2 + 4,
          h: marks[pm].r * 2 + 4,
          kind: 'mark'
        });
      }

      // 先画聚合点再画单店，选中点最后绘制在最上层。
      var drawOrder = marks.slice().sort(function (a, b) {
        return (a.multi ? 0 : 1) - (b.multi ? 0 : 1) ||
          b.c.stores.length - a.c.stores.length ||
          (a.active ? 1 : 0) - (b.active ? 1 : 0);
      });

      // 细引线：被错开的点从原地理位置连回显示位置。
      for (var l = 0; l < drawOrder.length; l++) {
        var lm = drawOrder[l];
        var ldx = lm.x - lm.p.x;
        var ldy = lm.y - lm.p.y;
        var ld = Math.sqrt(ldx * ldx + ldy * ldy);
        if (ld < 2.5) continue;
        var ux2 = ldx / ld;
        var uy2 = ldy / ld;
        gLeaders.appendChild(makeSvg('line', {
          class: 'am-leader' + (lm.active ? ' am-leader-active' : ''),
          x1: fmt(lm.p.x + ux2 * 3), y1: fmt(lm.p.y + uy2 * 3),
          x2: fmt(lm.x - ux2 * (lm.r + 1)), y2: fmt(lm.y - uy2 * (lm.r + 1))
        }));
        gLeaders.appendChild(makeSvg('circle', { class: 'am-origin', cx: fmt(lm.p.x), cy: fmt(lm.p.y), r: '2.5' }));
      }

      for (var m = 0; m < drawOrder.length; m++) {
        var mk = drawOrder[m];
        var cl = mk.c;
        var multi = mk.multi;
        var r = mk.r;
        var countText = cl.stores.length > 99 ? '99+' : String(cl.stores.length);
        var btn = makeSvg('g', {
          class: 'am-mark' + (multi ? ' am-mark-cluster' : '') + (mk.active ? ' am-active' : ''),
          transform: 'translate(' + fmt(mk.x) + ' ' + fmt(mk.y) + ')',
          role: 'button',
          tabindex: '0',
          'data-cluster-id': cl.id,
          'data-count': String(cl.stores.length),
          'aria-label': cl.label + (multi ? '，共 ' + cl.stores.length + ' 家门店' : '')
        });
        if (!multi) btn.setAttribute('data-store-id', cl.stores[0].id);
        btn.appendChild(makeSvg('circle', { class: 'am-hit', r: fmt(r + 5) }));
        btn.appendChild(makeSvg('circle', { class: 'am-ring', r: fmt(r + 4) }));
        btn.appendChild(makeSvg('circle', { class: 'am-dot', r: fmt(r) }));
        if (multi) {
          btn.appendChild(makeSvg('text', {
            class: 'am-count' + (countText.length > 2 ? ' am-count-sm' : ''),
            y: '4', 'text-anchor': 'middle'
          }, countText));
        } else {
          btn.appendChild(makeSvg('circle', { class: 'am-core', r: '3' }));
        }
        (function (cluster, activeStore, el) {
          el.addEventListener('click', function (ev) {
            ev.stopPropagation();
            onMarkClick(cluster, activeStore, el);
          });
          el.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              ev.stopPropagation();
              onMarkClick(cluster, activeStore, el);
            } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
              ev.preventDefault();
              ev.stopPropagation();
              navigateMark(el, ev.key);
            }
          });
        })(cl, mk.activeStore, btn);
        gMarks.appendChild(btn);
        state.markEls.push({ el: btn, x: mk.x, y: mk.y, cluster: cl });
      }

      // 分层标签：选中点 > 聚合点（店多优先）> 单店；放不下时单店标签隐藏但仍可聚焦/列表进入。
      var labelOrder = marks.slice().sort(function (a, b) {
        if (a.active !== b.active) return a.active ? -1 : 1;
        if (a.multi !== b.multi) return a.multi ? -1 : 1;
        return b.c.stores.length - a.c.stores.length || a.y - b.y || a.x - b.x;
      });
      for (var lmI = 0; lmI < labelOrder.length; lmI++) {
        var mkL = labelOrder[lmI];
        var clL = mkL.c;
        var rawText = mkL.active && mkL.activeStore ? shortName(mkL.activeStore) : clL.label;
        var text = fitLabelText(rawText);
        var lw = measureLabel(text);
        var lh = 22;
        var rL = mkL.r;
        var cands = [
          { x: mkL.x + rL + 9, y: mkL.y - lh / 2 },
          { x: mkL.x - rL - 9 - lw, y: mkL.y - lh / 2 },
          { x: mkL.x - lw / 2, y: mkL.y - rL - lh - 7 },
          { x: mkL.x - lw / 2, y: mkL.y + rL + 7 }
        ];
        // 紧贴候选位均被保留区或已放标签占用时：仅整个场景只有一个标记才允许沿同方向逐级外扩，
        // 多点场景沿用原有避让，避免标签外扩到相邻标记旁造成归属误读。
        if (marks.length === 1) {
          var gaps = [10, 24, 42, 64];
          for (var gi = 0; gi < gaps.length; gi++) {
            var gapX = gaps[gi];
            cands.push({ x: mkL.x + rL + 9 + gapX, y: mkL.y - lh / 2 });
            cands.push({ x: mkL.x - rL - 9 - lw - gapX, y: mkL.y - lh / 2 });
            cands.push({ x: mkL.x - lw / 2, y: mkL.y - rL - lh - 7 - gapX });
            cands.push({ x: mkL.x - lw / 2, y: mkL.y + rL + 7 + gapX });
          }
        }
        var chosen = null;
        for (var q2 = 0; q2 < cands.length; q2++) {
          var rect = { x: cands[q2].x, y: cands[q2].y, w: lw, h: lh };
          if (rect.x < 2 || rect.y < 2 || rect.x + rect.w > state.w - 2 || rect.y + rect.h > state.h - 2) continue;
          if (overlapArea({ x: rect.x - 2, y: rect.y - 2, w: rect.w + 4, h: rect.h + 4 }, placed) > 0) continue;
          if (closerToOtherMark(rect, mkL, marks)) continue;
          chosen = rect;
          break;
        }
        if (!chosen && (mkL.active || mkL.multi)) {
          var alt = { x: clamp(mkL.x - lw / 2, 2, Math.max(2, state.w - lw - 2)), y: clamp(mkL.y - rL - lh - 7, 2, Math.max(2, state.h - lh - 2)), w: lw, h: lh };
          if (overlapArea(alt, placed) === 0 && !closerToOtherMark(alt, mkL, marks)) chosen = alt;
        }
        if (!chosen) continue;
        placed.push({ x: chosen.x, y: chosen.y, w: chosen.w, h: chosen.h, kind: 'label' });
        var anchor = chosen.x < mkL.x ? 'end' : 'start';
        var tx = anchor === 'end' ? chosen.x + chosen.w - 8 : chosen.x + 8;
        if (Math.abs(chosen.x + chosen.w / 2 - mkL.x) < 4) {
          anchor = 'middle';
          tx = chosen.x + chosen.w / 2;
        }
        var ty = chosen.y + 15;
        var label = makeSvg('g', { class: 'am-label' + (mkL.active ? ' am-label-active' : ''), 'aria-hidden': 'true' });
        label.appendChild(makeSvg('rect', {
          x: fmt(chosen.x), y: fmt(chosen.y), width: fmt(chosen.w), height: fmt(chosen.h), rx: '6'
        }));
        label.appendChild(makeSvg('text', { x: fmt(tx), y: fmt(ty), 'text-anchor': anchor }, text));
        gMarks.appendChild(label);
      }

      if (focusSignature) {
        var restoreId = null;
        for (var fr = 0; fr < state.clusters.length; fr++) {
          if (makeStoreKey(state.clusters[fr].stores) === focusSignature) {
            restoreId = state.clusters[fr].id;
            break;
          }
        }
        var restoreEl = restoreId ? findMarkEl(restoreId) : null;
        if (restoreEl && typeof restoreEl.focus === 'function') {
          try { restoreEl.focus({ preventScroll: true }); } catch (e2) { restoreEl.focus(); }
        }
      }
    }

    function render() {
      if (!state.w || !state.h) return;
      renderBase();
      renderMarks();
      empty.hidden = state.normStores.length > 0;
      empty.textContent = state.normStores.length
        ? ''
        : (state.rawStores.length ? '当前筛选条件下没有可显示的门店位置' : '当前筛选条件下没有门店');
      var b = baseScale();
      var atBase = Math.abs(state.k - b) < 0.0001 &&
        Math.abs(state.tx - (state.w - state.proj.width * b) / 2) < 0.5 &&
        Math.abs(state.ty - (state.h - state.proj.height * b) / 2) < 0.5;
      btnIn.disabled = state.k >= b * MAX_K - 0.0001;
      btnOut.disabled = state.k <= b + 0.0001;
      btnReset.disabled = atBase;
    }

    function findMarkEl(clusterId) {
      for (var i = 0; i < state.markEls.length; i++) {
        if (state.markEls[i].cluster.id === clusterId) return state.markEls[i].el;
      }
      return null;
    }

    function openPop(cluster, origin, focusPop) {
      state.openId = cluster.id;
      state.popOrigin = origin || findMarkEl(cluster.id) || state.popOrigin;
      pop.textContent = '';
      var title = document.createElement('div');
      title.className = 'am-pop-title';
      var titleText = (cluster.groups && cluster.groups.length > 1 ? cluster.mall : cluster.label) +
        ' · 共 ' + cluster.stores.length + ' 家';
      title.textContent = titleText;
      pop.appendChild(title);
      var list = document.createElement('div');
      list.className = 'am-pop-list';
      for (var g = 0; g < cluster.groups.length; g++) {
        var group = cluster.groups[g];
        if (cluster.groups.length > 1) {
          var repeatsItemName = group.stores.length === 1 &&
            shortName(group.stores[0]) === group.name;
          if (!repeatsItemName) {
            var gh = document.createElement('div');
            gh.className = 'am-pop-group';
            gh.textContent = group.name + (group.stores.length > 1 ? '（' + group.stores.length + ' 家）' : '');
            list.appendChild(gh);
          }
        }
        for (var s = 0; s < group.stores.length; s++) {
          var st = group.stores[s];
          var item = document.createElement('button');
          item.type = 'button';
          item.className = 'am-pop-item' + (st.id === state.activeId ? ' am-active' : '');
          item.setAttribute('data-store-id', st.id);
          var nm = document.createElement('span');
          nm.className = 'am-pop-name';
          nm.textContent = shortName(st);
          item.appendChild(nm);
          if (st.floor && st.floor !== '待确认') {
            var fl = document.createElement('span');
            fl.className = 'am-pop-floor';
            fl.textContent = st.floor;
            item.appendChild(fl);
          }
          (function (id) {
            item.addEventListener('click', function (ev) {
              ev.stopPropagation();
              state.activeId = id;
              closePop(false);
              render();
              select(id);
            });
          })(st.id);
          list.appendChild(item);
        }
      }
      pop.appendChild(list);
      pop.setAttribute('aria-label', titleText);
      pop.hidden = false;
      pop.style.left = '8px';
      pop.style.top = 'auto';
      pop.style.maxHeight = Math.max(120, state.h - 100) + 'px';
      if (focusPop) {
        var first = list.querySelector('.am-pop-item');
        if (first && typeof first.focus === 'function') {
          try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); }
        }
      }
    }

    function closePop(restoreFocus) {
      var wasOpen = Boolean(state.openId) || !pop.hidden;
      state.openId = null;
      pop.hidden = true;
      var origin = state.popOrigin;
      state.popOrigin = null;
      if (restoreFocus && wasOpen && origin && origin.isConnected && typeof origin.focus === 'function') {
        try { origin.focus({ preventScroll: true }); } catch (e) { origin.focus(); }
      }
    }

    function onMarkClick(cluster, activeStore, el) {
      if (cluster.stores.length > 1) {
        if (state.openId === cluster.id) {
          closePop(true);
        } else {
          openPop(cluster, el, true);
        }
        return;
      }
      closePop(false);
      var id = cluster.stores[0].id;
      state.activeId = id;
      render();
      select(id);
    }

    // 交互：拖动平移、滚轮缩放、双指缩放、点击空白收起弹层。
    var drag = null;
    var pointers = {};
    var pinch = null;
    stage.addEventListener('pointerdown', function (ev) {
      if (ev.button !== undefined && ev.button !== 0 && ev.pointerType === 'mouse') return;
      pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
      var ids = Object.keys(pointers);
      if (ids.length === 2) {
        var a = pointers[ids[0]];
        var b = pointers[ids[1]];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: state.k };
        drag = null;
        return;
      }
      if (ev.target && ev.target.closest && ev.target.closest('.am-mark')) return;
      drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, tx: state.tx, ty: state.ty, moved: false };
      try { stage.setPointerCapture(ev.pointerId); } catch (e) {}
    });
    stage.addEventListener('pointermove', function (ev) {
      if (pointers[ev.pointerId]) {
        pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
      }
      if (pinch) {
        var ids = Object.keys(pointers);
        if (ids.length >= 2) {
          var a = pointers[ids[0]];
          var b = pointers[ids[1]];
          var d = Math.hypot(a.x - b.x, a.y - b.y);
          var rect = stage.getBoundingClientRect();
          var cx = (a.x + b.x) / 2 - rect.left;
          var cy = (a.y + b.y) / 2 - rect.top;
          var factor = (pinch.k * (d / pinch.dist)) / state.k;
          zoomAt(factor, cx, cy);
          return;
        }
      }
      if (!drag || drag.id !== ev.pointerId) return;
      var dx = ev.clientX - drag.x;
      var dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (!drag.moved) return;
      state.tx = drag.tx + dx;
      state.ty = drag.ty + dy;
      clampView();
      render();
    });
    function endPointer(ev) {
      delete pointers[ev.pointerId];
      if (pinch && Object.keys(pointers).length < 2) pinch = null;
      if (drag && drag.id === ev.pointerId) {
        if (!drag.moved && (ev.target === stage || ev.target === svg)) closePop(false);
        drag = null;
      }
    }
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);
    stage.addEventListener('click', function (ev) {
      if (ev.target === stage || ev.target === svg) closePop(false);
    });
    stage.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var rect = stage.getBoundingClientRect();
      var factor = ev.deltaY < 0 ? 1.18 : 1 / 1.18;
      zoomAt(factor, ev.clientX - rect.left, ev.clientY - rect.top);
    }, { passive: false });
    stage.addEventListener('keydown', function (ev) {
      if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); zoomAt(1.25, state.w / 2, state.h / 2); }
      else if (ev.key === '-') { ev.preventDefault(); zoomAt(1 / 1.25, state.w / 2, state.h / 2); }
      else if (ev.key === '0') { ev.preventDefault(); reset(); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); state.tx += 40; clampView(); render(); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); state.tx -= 40; clampView(); render(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); state.ty += 40; clampView(); render(); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); state.ty -= 40; clampView(); render(); }
    });
    stage.setAttribute('tabindex', '-1');

    btnIn.addEventListener('click', function () { zoomAt(1.3, state.w / 2, state.h / 2); });
    btnOut.addEventListener('click', function () { zoomAt(1 / 1.3, state.w / 2, state.h / 2); });
    function reset() {
      closePop(false);
      fit();
      render();
    }
    btnReset.addEventListener('click', reset);

    root.addEventListener('pointerdown', function (ev) {
      if (pop.hidden) return;
      if (ev.target && pop.contains(ev.target)) return;
      if (ev.target && ev.target.closest && ev.target.closest('.am-mark, .am-controls')) return;
      closePop(false);
    });

    root.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape' || pop.hidden) return;
      ev.preventDefault();
      ev.stopPropagation();
      closePop(true);
    });

    pop.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        var items = pop.querySelectorAll('.am-pop-item');
        if (!items.length) return;
        var idx = -1;
        for (var i = 0; i < items.length; i++) {
          if (items[i] === document.activeElement) { idx = i; break; }
        }
        var next = ev.key === 'ArrowDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx < 0 ? 0 : idx - 1);
        ev.preventDefault();
        try { items[next].focus({ preventScroll: true }); } catch (e) { items[next].focus(); }
      } else if (ev.key === 'Home' || ev.key === 'End') {
        var all = pop.querySelectorAll('.am-pop-item');
        if (!all.length) return;
        ev.preventDefault();
        var target = ev.key === 'Home' ? all[0] : all[all.length - 1];
        try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
      } else if (ev.key === 'PageDown' || ev.key === 'PageUp') {
        ev.preventDefault();
        pop.scrollTop += (ev.key === 'PageDown' ? 1 : -1) * Math.max(40, pop.clientHeight * 0.8);
      }
    });

    function measureView() {
      var rect = stage.getBoundingClientRect();
      var w = Math.round(rect.width);
      var h = Math.round(rect.height);
      if (w <= 0 || h <= 0) {
        state.visible = false;
        return false;
      }
      var wasHidden = !state.visible || !state.w || !state.h;
      state.visible = true;
      if (w === state.w && h === state.h && !wasHidden) return false;
      var prevW = state.w;
      var prevH = state.h;
      state.w = w;
      state.h = h;
      if (wasHidden || !state.fitted) {
        fit();
      } else {
        // 连续 resize 时保持视图中心对应的地理点不变。
        var cx = (prevW / 2 - state.tx) / state.k;
        var cy = (prevH / 2 - state.ty) / state.k;
        var ratio = state.k / baseScale();
        state.k = baseScale() * ratio;
        state.tx = w / 2 - cx * state.k;
        state.ty = h / 2 - cy * state.k;
        clampView();
      }
      state.baseSig = '';
      return true;
    }

    var ro = null;
    function handleResize() {
      var changed = measureView();
      if (changed) {
        updateReserved();
        if (state.w && state.h) render();
      }
    }
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(handleResize);
      ro.observe(stage);
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', handleResize);
    }

    function update(stores, activeId, cityMeta) {
      var rawList = Array.isArray(stores) ? stores : [];
      var norm = [];
      for (var i = 0; i < rawList.length; i++) {
        var s = normalizeStore(rawList[i]);
        if (s) norm.push(s);
      }
      var nextActive = activeId === null || activeId === undefined ? null : String(activeId);
      var nextCity = resolveCity(cityMeta, norm);
      var nextKey = makeStoreKey(norm);
      var cityChanged = state.city.id !== nextCity.id || state.city.name !== nextCity.name ||
        state.city.isShanghai !== nextCity.isShanghai || !sameExtent(state.city.bounds, nextCity.bounds);
      var storesChanged = nextKey !== state.storeKey;
      var activeChanged = nextActive !== state.activeId;
      var cityOrStoresChanged = cityChanged || storesChanged;

      state.rawStores = rawList;
      state.normStores = norm;
      state.storeKey = nextKey;
      state.activeId = nextActive;

      if (cityChanged) {
        state.city = nextCity;
        applyCityUI();
        closePop(false);
      }

      if (cityOrStoresChanged) {
        var nextExtent = computeExtent(state.city, norm);
        var extentChanged = cityChanged || !sameExtent(nextExtent, state.extent);
        if (extentChanged) {
          state.extent = nextExtent;
          state.proj = makeProjection(nextExtent);
          state.baseSig = '';
        }
        state.clusters = buildClusters(norm, state.proj);
        if (state.openId) closePop(false);
        if (cityChanged || extentChanged) {
          state.fitted = false;
          if (state.w && state.h) fit();
        }
      }

      var sizeChanged = measureView();
      if (sizeChanged || cityChanged) updateReserved();
      if ((cityOrStoresChanged || sizeChanged || activeChanged) && state.w && state.h) render();
    }

    applyCityUI();
    measureView();
    if (state.w && state.h) {
      updateReserved();
      render();
    }

    return {
      update: update,
      destroy: function () {
        if (ro) ro.disconnect();
        if (typeof window !== 'undefined' && window.removeEventListener) {
          window.removeEventListener('resize', handleResize);
        }
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  }

  global.ArkMap = { mount: mount };
})(typeof window !== 'undefined' ? window : this);
