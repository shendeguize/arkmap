(function (global) {
  'use strict';

  // 上海市区概略范围：仅用于示意投影，不是行政边界。
  var EXTENT = { lonMin: 121.355, lonMax: 121.54, latMin: 31.175, latMax: 31.318 };
  var MID_LAT = (EXTENT.latMin + EXTENT.latMax) / 2;
  var COS_LAT = Math.cos((MID_LAT * Math.PI) / 180);
  var EXT_W = (EXTENT.lonMax - EXTENT.lonMin) * COS_LAT;
  var EXT_H = EXTENT.latMax - EXTENT.latMin;
  var MIN_K = 1;
  var MAX_K = 5;
  var LABEL_MAX_W = 168;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  // 可信近似走向的黄浦江与苏州河，只作相对位置参照，不表示精确岸线。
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

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function fmt(v) {
    return String(Math.round(v * 10) / 10);
  }

  function project(lon, lat) {
    return { x: (lon - EXTENT.lonMin) * COS_LAT, y: EXTENT.latMax - lat };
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

  function measureLabel(text) {
    var w = 0;
    for (var i = 0; i < text.length; i++) w += text.charCodeAt(i) > 255 ? 12 : 6.8;
    return Math.min(LABEL_MAX_W, Math.ceil(w) + 18);
  }

  function overlaps(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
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
      floor: raw.floor === null || raw.floor === undefined ? '' : String(raw.floor),
      lat: lat,
      lon: lon
    };
  }

  // 同坐标门店合并为一个点位，附近坐标（约 60 米内）合并为可展开的近邻组。
  function buildClusters(stores) {
    var items = [];
    for (var i = 0; i < stores.length; i++) {
      var s = normalizeStore(stores[i]);
      if (s) items.push(s);
    }
    items.sort(function (a, b) {
      if (a.lat !== b.lat) return b.lat - a.lat;
      if (a.lon !== b.lon) return a.lon - b.lon;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    var clusters = [];
    var eps = 0.0006;
    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      var found = null;
      for (var c = 0; c < clusters.length; c++) {
        if (Math.abs(clusters[c].lat - it.lat) <= eps && Math.abs(clusters[c].lon - it.lon) <= eps) {
          found = clusters[c];
          break;
        }
      }
      if (!found) {
        var p = project(it.lon, it.lat);
        found = { id: 'c' + clusters.length, lat: it.lat, lon: it.lon, x: p.x, y: p.y, stores: [] };
        clusters.push(found);
      }
      found.stores.push(it);
    }
    clusters.sort(function (a, b) { return b.stores.length - a.stores.length || a.y - b.y; });
    for (var k = 0; k < clusters.length; k++) {
      clusters[k].id = 'c' + k;
      var byName = {};
      for (var m = 0; m < clusters[k].stores.length; m++) {
        var key = shortName(clusters[k].stores[m]);
        if (!byName[key]) byName[key] = [];
        byName[key].push(clusters[k].stores[m]);
      }
      clusters[k].groups = Object.keys(byName).map(function (name) {
        return { name: name, stores: byName[name] };
      });
      clusters[k].label = clusters[k].groups.length === 1
        ? clusters[k].groups[0].name
        : shortMall(clusters[k].stores[0]) || shortName(clusters[k].stores[0]);
    }
    return clusters;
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

  function polyline(points, k, tx, ty) {
    var out = [];
    for (var i = 0; i < points.length; i++) {
      var p = project(points[i][0], points[i][1]);
      out.push(fmt(p.x * k + tx) + ',' + fmt(p.y * k + ty));
    }
    return out.join(' ');
  }

  function mount(container, onSelect) {
    if (!container) throw new Error('ArkMap.mount 需要容器元素');
    var select = typeof onSelect === 'function' ? onSelect : function () {};

    var root = document.createElement('div');
    root.className = 'am-root';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', '上海门店分布示意图');

    var stage = document.createElement('div');
    stage.className = 'am-stage';

    var svg = makeSvg('svg', { class: 'am-svg', 'aria-hidden': 'true', focusable: 'false' });
    svg.appendChild(makeSvg('rect', { class: 'am-water', x: '0', y: '0', width: '1', height: '1' }));
    var gGrid = makeSvg('g', { class: 'am-grid' });
    var gRivers = makeSvg('g', { class: 'am-rivers' });
    var gRegions = makeSvg('g', { class: 'am-regions' });
    var gWaterNames = makeSvg('g', { class: 'am-water-names' });
    var gLeaders = makeSvg('g', { class: 'am-leaders' });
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

    var legend = document.createElement('div');
    legend.className = 'am-legend';
    legend.setAttribute('aria-hidden', 'true');
    legend.innerHTML =
      '<span class="am-legend-item"><i class="am-dot am-dot-single"></i>单店</span>' +
      '<span class="am-legend-item"><i class="am-dot am-dot-cluster"></i>多店</span>' +
      '<span class="am-legend-item"><i class="am-dot am-dot-active"></i>选中</span>' +
      '<span class="am-legend-item"><i class="am-line"></i>水系</span>';

    var compass = document.createElement('div');
    compass.className = 'am-compass';
    compass.setAttribute('aria-hidden', 'true');
    compass.innerHTML =
      '<svg viewBox="0 0 28 28" aria-hidden="true"><path class="am-compass-arrow" d="M14 4l4.2 10.5L14 12l-4.2 2.5z"/><path class="am-compass-tail" d="M14 24l-4.2-9.5L14 16l4.2-1.5z"/></svg>' +
      '<span>北</span>';

    var controls = document.createElement('div');
    controls.className = 'am-controls';
    var btnIn = document.createElement('button');
    btnIn.type = 'button';
    btnIn.className = 'am-btn';
    btnIn.setAttribute('aria-label', '放大地图');
    btnIn.title = '放大';
    btnIn.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>';
    var btnOut = document.createElement('button');
    btnOut.type = 'button';
    btnOut.className = 'am-btn';
    btnOut.setAttribute('aria-label', '缩小地图');
    btnOut.title = '缩小';
    btnOut.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h12"/></svg>';
    var btnReset = document.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'am-btn am-btn-reset';
    btnReset.textContent = '复位';
    btnReset.title = '复位地图';
    controls.appendChild(btnIn);
    controls.appendChild(btnOut);
    controls.appendChild(btnReset);

    var pop = document.createElement('div');
    pop.className = 'am-pop';
    pop.hidden = true;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '该位置门店');

    var empty = document.createElement('div');
    empty.className = 'am-empty';
    empty.hidden = true;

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
      stores: [],
      activeId: null,
      clusters: [],
      w: 0,
      h: 0,
      k: 1,
      tx: 0,
      ty: 0,
      openId: null,
      visible: true,
      fitted: false
    };

    function baseScale() {
      if (!state.w || !state.h) return 1;
      return Math.min(state.w / EXT_W, state.h / EXT_H);
    }

    function fit() {
      var b = baseScale();
      state.k = b;
      state.tx = (state.w - EXT_W * b) / 2;
      state.ty = (state.h - EXT_H * b) / 2;
    }

    function clampView() {
      var b = baseScale();
      var minK = b;
      var maxK = b * MAX_K;
      state.k = clamp(state.k, minK, maxK);
      var left = -EXT_W * state.k * 0.08;
      var right = state.w + EXT_W * state.k * 0.08;
      var top = -EXT_H * state.k * 0.08;
      var bottom = state.h + EXT_H * state.k * 0.08;
      var minTx = state.w - EXT_W * state.k - EXT_W * state.k * 0.08;
      var maxTx = EXT_W * state.k * 0.08;
      var minTy = state.h - EXT_H * state.k - EXT_H * state.k * 0.08;
      var maxTy = EXT_H * state.k * 0.08;
      if (minTx > maxTx) { minTx = maxTx = (state.w - EXT_W * state.k) / 2; }
      if (minTy > maxTy) { minTy = maxTy = (state.h - EXT_H * state.k) / 2; }
      state.tx = clamp(state.tx, minTx, maxTx);
      state.ty = clamp(state.ty, minTy, maxTy);
      return { left: left, right: right, top: top, bottom: bottom };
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
      render();
    }

    function renderBase() {
      svg.setAttribute('viewBox', '0 0 ' + state.w + ' ' + state.h);
      svg.querySelector('.am-water').setAttribute('width', state.w);
      svg.querySelector('.am-water').setAttribute('height', state.h);
      gGrid.textContent = '';
      gRivers.textContent = '';
      gRegions.textContent = '';
      if (!state.w || !state.h) return;

      // 浅色细网格：随视图平移/缩放，给出纸张地图的空间尺度。
      var step = 24 * Math.max(1, state.k / baseScale());
      var ox = state.tx % step;
      if (ox > 0) ox -= step;
      var oy = state.ty % step;
      if (oy > 0) oy -= step;
      var lines = [];
      for (var x = ox; x <= state.w + 0.5; x += step) lines.push('M' + fmt(x) + ' 0V' + state.h);
      for (var y = oy; y <= state.h + 0.5; y += step) lines.push('M0 ' + fmt(y) + 'H' + state.w);
      gGrid.appendChild(makeSvg('path', { d: lines.join(''), 'stroke-width': state.k > baseScale() * 2 ? '0.6' : '0.8' }));

      var zoom = state.k / baseScale();
      var hp = makeSvg('polyline', { class: 'am-river-hp', points: polyline(HUANGPU, state.k, state.tx, state.ty) });
      var sz = makeSvg('polyline', { class: 'am-river-sz', points: polyline(SUZHOU, state.k, state.tx, state.ty) });
      hp.style.strokeWidth = fmt(12 * Math.min(2.4, Math.max(0.8, Math.sqrt(zoom)))) + 'px';
      sz.style.strokeWidth = fmt(4 * Math.min(2.4, Math.max(0.8, Math.sqrt(zoom)))) + 'px';
      gRivers.appendChild(hp);
      gRivers.appendChild(sz);

      var bounds = clampView();
      gWaterNames.textContent = '';
      var waterNames = [
        { name: '黄浦江', lon: 121.4825, lat: 31.188, angle: -62 },
        { name: '黄浦江', lon: 121.5155, lat: 31.2525, angle: 32 },
        { name: '苏州河', lon: 121.418, lat: 31.2255, angle: 14 }
      ];
      for (var wn = 0; wn < waterNames.length; wn++) {
        var wp = toScreen(project(waterNames[wn].lon, waterNames[wn].lat).x, project(waterNames[wn].lon, waterNames[wn].lat).y);
        if (wp.x < 10 || wp.y < 10 || wp.x > state.w - 10 || wp.y > state.h - 10) continue;
        var wt = makeSvg('text', {
          class: 'am-water-name', x: fmt(wp.x), y: fmt(wp.y), 'text-anchor': 'middle',
          transform: 'rotate(' + waterNames[wn].angle + ' ' + fmt(wp.x) + ' ' + fmt(wp.y) + ')'
        }, waterNames[wn].name);
        gWaterNames.appendChild(wt);
      }
      var reserved = [];
      for (var r = 0; r < REGIONS.length; r++) {
        var rp = toScreen(project(REGIONS[r].lon, REGIONS[r].lat).x, project(REGIONS[r].lon, REGIONS[r].lat).y);
        if (rp.x < -40 || rp.y < 0 || rp.x > state.w + 40 || rp.y > state.h + 10) continue;
        var txt = makeSvg('text', { class: 'am-region', x: fmt(rp.x), y: fmt(rp.y), 'text-anchor': 'middle' }, REGIONS[r].name);
        gRegions.appendChild(txt);
        var w = REGIONS[r].name.length * 12 + 8;
        reserved.push({ x: rp.x - w / 2, y: rp.y - 13, w: w, h: 16, kind: 'region' });
      }
      // 图注、图例、工具栏、方向标占据的区域不可被标记/标签覆盖。
      var stageRect = stage.getBoundingClientRect();
      var overlayEls = [notice, legend, controls, compass];
      for (var oe = 0; oe < overlayEls.length; oe++) {
        var or = overlayEls[oe].getBoundingClientRect ? overlayEls[oe].getBoundingClientRect() : null;
        if (!or || or.width <= 0 || or.height <= 0) continue;
        reserved.push({ x: or.left - stageRect.left - 4, y: or.top - stageRect.top - 4, w: or.width + 8, h: or.height + 8, kind: 'overlay' });
      }
      state.reserved = reserved;
      void bounds;
    }

    function renderMarks() {
      gMarks.textContent = '';
      gLeaders.textContent = '';
      var reserved = state.reserved || [];
      var marks = [];
      for (var i = 0; i < state.clusters.length; i++) {
        var c = state.clusters[i];
        var p = toScreen(c.x, c.y);
        if (p.x < -30 || p.y < -30 || p.x > state.w + 30 || p.y > state.h + 30) continue;
        var active = false;
        var activeStore = null;
        for (var s = 0; s < c.stores.length; s++) {
          if (c.stores[s].id === state.activeId) { active = true; activeStore = c.stores[s]; break; }
        }
        marks.push({
          c: c, p: p, x: p.x, y: p.y, active: active, activeStore: activeStore,
          r: c.stores.length > 1 ? 13 : 9
        });
      }
      // 屏幕空间避让：保留全部地理分组，重叠点按间距错开，圆心互不重叠且避开图注/图例/工具栏。
      var gap = 7;
      var margin = 18;
      for (var it = 0; it < 48; it++) {
        var moved = false;
        for (var a = 0; a < marks.length; a++) {
          for (var b = a + 1; b < marks.length; b++) {
            var ma = marks[a], mb = marks[b];
            var need = ma.r + mb.r + gap;
            var dx = mb.x - ma.x, dy = mb.y - ma.y;
            var d = Math.sqrt(dx * dx + dy * dy);
            if (d >= need) continue;
            moved = true;
            if (d < 0.01) { dx = (a % 2 ? 1 : -1) * 0.6; dy = (b % 2 ? 1 : -1) * 0.4; d = 0.72; }
            var push = (need - d) / 2 + 0.2;
            var ux = dx / d, uy = dy / d;
            var wa = ma.active ? 0.15 : 1, wb = mb.active ? 0.15 : 1;
            ma.x -= ux * push * wa; ma.y -= uy * push * wa;
            mb.x += ux * push * wb; mb.y += uy * push * wb;
          }
        }
        for (var m2 = 0; m2 < marks.length; m2++) {
          var mk0 = marks[m2];
          var rr = mk0.r + 3;
          for (var q = 0; q < reserved.length; q++) {
            var rv = reserved[q];
            if (rv.kind !== 'overlay') continue;
            var cx = clamp(mk0.x, rv.x, rv.x + rv.w);
            var cy = clamp(mk0.y, rv.y, rv.y + rv.h);
            var ddx = mk0.x - cx, ddy = mk0.y - cy;
            var dd = Math.sqrt(ddx * ddx + ddy * ddy);
            if (dd >= rr) continue;
            moved = true;
            if (dd >= 0.01) {
              mk0.x += (ddx / dd) * (rr - dd);
              mk0.y += (ddy / dd) * (rr - dd);
              continue;
            }
            // 圆心已在覆盖区内：选一条仍在画布范围内、位移最小的方向推出。
            var options = [
              { x: rv.x - rr, y: mk0.y, cost: mk0.x - (rv.x - rr) },
              { x: rv.x + rv.w + rr, y: mk0.y, cost: rv.x + rv.w + rr - mk0.x },
              { x: mk0.x, y: rv.y - rr, cost: mk0.y - (rv.y - rr) },
              { x: mk0.x, y: rv.y + rv.h + rr, cost: rv.y + rv.h + rr - mk0.y }
            ];
            var best = null;
            for (var oi = 0; oi < options.length; oi++) {
              var op = options[oi];
              if (op.x < rr || op.x > state.w - rr || op.y < rr || op.y > state.h - rr) continue;
              if (!best || op.cost < best.cost) best = op;
            }
            if (best) { mk0.x = best.x; mk0.y = best.y; }
          }
          mk0.x = clamp(mk0.x, rr, Math.max(rr, state.w - rr));
          mk0.y = clamp(mk0.y, rr, Math.max(rr, state.h - rr));
        }
        if (!moved) break;
      }

      var placed = reserved.slice();
      for (var pm = 0; pm < marks.length; pm++) {
        placed.push({ x: marks[pm].x - marks[pm].r - 2, y: marks[pm].y - marks[pm].r - 2, w: marks[pm].r * 2 + 4, h: marks[pm].r * 2 + 4, kind: 'mark' });
      }

      // 聚合点优先绘制并优先占据标签位置，选中点最后绘制在最上层。
      marks.sort(function (a, b) {
        return (a.c.stores.length > 1 ? 0 : 1) - (b.c.stores.length > 1 ? 0 : 1) ||
          (a.active ? 1 : 0) - (b.active ? 1 : 0);
      });

      // 细引线：被错开的点从原地理位置连回显示位置。
      for (var l = 0; l < marks.length; l++) {
        var lm = marks[l];
        var ldx = lm.x - lm.p.x, ldy = lm.y - lm.p.y;
        var ld = Math.sqrt(ldx * ldx + ldy * ldy);
        if (ld < 2.5) continue;
        var ux2 = ldx / ld, uy2 = ldy / ld;
        gLeaders.appendChild(makeSvg('line', {
          class: 'am-leader' + (lm.active ? ' am-leader-active' : ''),
          x1: fmt(lm.p.x + ux2 * 3), y1: fmt(lm.p.y + uy2 * 3),
          x2: fmt(lm.x - ux2 * (lm.r + 1)), y2: fmt(lm.y - uy2 * (lm.r + 1))
        }));
        gLeaders.appendChild(makeSvg('circle', { class: 'am-origin', cx: fmt(lm.p.x), cy: fmt(lm.p.y), r: '2.5' }));
      }

      for (var m = 0; m < marks.length; m++) {
        var mk = marks[m];
        var cl = mk.c;
        var multi = cl.stores.length > 1;
        var r = mk.r;
        var btn = makeSvg('g', {
          class: 'am-mark' + (multi ? ' am-mark-cluster' : '') + (mk.active ? ' am-active' : ''),
          transform: 'translate(' + fmt(mk.x) + ' ' + fmt(mk.y) + ')',
          role: 'button',
          tabindex: '0',
          'aria-label': cl.label + (multi ? '，共 ' + cl.stores.length + ' 家门店' : '')
        });
        btn.appendChild(makeSvg('circle', { class: 'am-hit', r: fmt(r + 10) }));
        btn.appendChild(makeSvg('circle', { class: 'am-ring', r: fmt(r + 4) }));
        btn.appendChild(makeSvg('circle', { class: 'am-dot', r: fmt(r) }));
        if (multi) {
          btn.appendChild(makeSvg('text', { class: 'am-count', y: '4', 'text-anchor': 'middle' }, String(cl.stores.length)));
        } else {
          btn.appendChild(makeSvg('circle', { class: 'am-core', r: '3' }));
        }
        (function (cluster, activeStore) {
          btn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            onMarkClick(cluster, activeStore);
          });
          btn.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              ev.stopPropagation();
              onMarkClick(cluster, activeStore);
            }
          });
        })(cl, mk.activeStore);
        gMarks.appendChild(btn);

        // 标签避让：优先显示选中/聚合点；单店标签在放不下时隐藏，仍可点圆点或从列表进入。
        {
          var text = mk.active && mk.activeStore ? shortName(mk.activeStore) : cl.label;
          var lw = measureLabel(text);
          var lh = 22;
          var cands = [
            { x: mk.x + r + 9, y: mk.y - lh / 2 },
            { x: mk.x - r - 9 - lw, y: mk.y - lh / 2 },
            { x: mk.x - lw / 2, y: mk.y - r - lh - 7 },
            { x: mk.x - lw / 2, y: mk.y + r + 7 }
          ];
          var chosen = null;
          for (var q2 = 0; q2 < cands.length; q2++) {
            var rect = { x: cands[q2].x, y: cands[q2].y, w: lw, h: lh };
            if (rect.x < 2 || rect.y < 2 || rect.x + rect.w > state.w - 2 || rect.y + rect.h > state.h - 2) continue;
            if (overlapArea({ x: rect.x - 2, y: rect.y - 2, w: rect.w + 4, h: rect.h + 4 }, placed) > 0) continue;
            chosen = rect;
            break;
          }
          if (!chosen && (mk.active || multi)) {
            var alt = { x: mk.x - lw / 2, y: mk.y - r - lh - 7, w: lw, h: lh };
            alt.x = clamp(alt.x, 2, Math.max(2, state.w - lw - 2));
            alt.y = clamp(alt.y, 2, Math.max(2, state.h - lh - 2));
            if (overlapArea(alt, placed) === 0) chosen = alt;
          }
          if (chosen) {
            placed.push({ x: chosen.x, y: chosen.y, w: chosen.w, h: chosen.h, kind: 'label' });
            var anchor = chosen.x < mk.x ? 'end' : 'start';
            var tx = anchor === 'end' ? chosen.x + chosen.w - 8 : chosen.x + 8;
            if (Math.abs(chosen.x + chosen.w / 2 - mk.x) < 4) {
              anchor = 'middle';
              tx = chosen.x + chosen.w / 2;
            }
            var ty = chosen.y + 15;
            var label = makeSvg('g', { class: 'am-label' + (mk.active ? ' am-label-active' : '') });
            label.appendChild(makeSvg('rect', {
              x: fmt(chosen.x), y: fmt(chosen.y), width: fmt(chosen.w), height: fmt(chosen.h), rx: '6'
            }));
            label.appendChild(makeSvg('text', { x: fmt(tx), y: fmt(ty), 'text-anchor': anchor }, text));
            gMarks.appendChild(label);
          }
        }
      }
    }

    function render() {
      if (!state.w || !state.h) return;
      renderBase();
      renderMarks();
      empty.hidden = state.stores.length > 0;
      empty.textContent = state.stores.length ? '' : '当前筛选条件下没有门店';
      var atBase = Math.abs(state.k - baseScale()) < 0.0001 && Math.abs(state.tx - (state.w - EXT_W * baseScale()) / 2) < 0.5 && Math.abs(state.ty - (state.h - EXT_H * baseScale()) / 2) < 0.5;
      btnIn.disabled = state.k >= baseScale() * MAX_K - 0.0001;
      btnOut.disabled = state.k <= baseScale() + 0.0001;
      btnReset.disabled = atBase;
    }

    function openPop(cluster) {
      state.openId = cluster.id;
      pop.textContent = '';
      var title = document.createElement('div');
      title.className = 'am-pop-title';
      title.textContent = (cluster.mall ? shortMall(cluster) : cluster.label) + ' · ' + cluster.stores.length + ' 家';
      pop.appendChild(title);
      var list = document.createElement('div');
      list.className = 'am-pop-list';
      for (var g = 0; g < cluster.groups.length; g++) {
        var group = cluster.groups[g];
        if (cluster.groups.length > 1) {
          var gh = document.createElement('div');
          gh.className = 'am-pop-group';
          gh.textContent = group.name + (group.stores.length > 1 ? '（' + group.stores.length + ' 家）' : '');
          list.appendChild(gh);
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
              closePop();
              render();
              select(id);
            });
          })(st.id);
          list.appendChild(item);
        }
      }
      pop.appendChild(list);
      pop.hidden = false;
      // 弹层始终限制在地图容器内。
      pop.style.left = '8px';
      pop.style.bottom = '48px';
      pop.style.top = 'auto';
      pop.style.maxHeight = Math.max(120, state.h - 100) + 'px';
    }

    function closePop() {
      state.openId = null;
      pop.hidden = true;
    }

    function onMarkClick(cluster, activeStore) {
      if (cluster.stores.length > 1) {
        if (state.openId === cluster.id) {
          closePop();
        } else {
          openPop(cluster);
        }
        return;
      }
      closePop();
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
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), k: state.k };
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
      render();
    });
    function endPointer(ev) {
      delete pointers[ev.pointerId];
      if (pinch && Object.keys(pointers).length < 2) pinch = null;
      if (drag && drag.id === ev.pointerId) {
        if (!drag.moved && ev.target === stage || (ev.target && ev.target === svg)) closePop();
        drag = null;
      }
    }
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);
    stage.addEventListener('click', function (ev) {
      if (ev.target === stage || ev.target === svg) closePop();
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
      else if (ev.key === 'Escape') { closePop(); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); state.tx += 40; render(); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); state.tx -= 40; render(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); state.ty += 40; render(); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); state.ty -= 40; render(); }
    });
    stage.setAttribute('tabindex', '-1');

    btnIn.addEventListener('click', function () { zoomAt(1.3, state.w / 2, state.h / 2); });
    btnOut.addEventListener('click', function () { zoomAt(1 / 1.3, state.w / 2, state.h / 2); });
    function reset() {
      closePop();
      fit();
      render();
    }
    btnReset.addEventListener('click', reset);
    root.addEventListener('pointerdown', function (ev) {
      if (pop.hidden) return;
      if (ev.target && pop.contains(ev.target)) return;
      if (ev.target && ev.target.closest && ev.target.closest('.am-mark, .am-controls')) return;
      closePop();
    });

    function measure() {
      var rect = stage.getBoundingClientRect();
      var w = Math.round(rect.width);
      var h = Math.round(rect.height);
      if (w <= 0 || h <= 0) {
        state.visible = false;
        return;
      }
      var wasHidden = !state.visible || !state.w;
      state.visible = true;
      if (w === state.w && h === state.h && !wasHidden) return;
      var prevW = state.w;
      var prevH = state.h;
      state.w = w;
      state.h = h;
      if (wasHidden || !state.fitted) {
        state.fitted = true;
        fit();
      } else {
        // 连续 resize 时保持视图中心对应的地理点不变。
        var cx = (prevW / 2 - state.tx) / state.k;
        var cy = (prevH / 2 - state.ty) / state.k;
        var oldK = state.k;
        var ratio = state.k / baseScale();
        state.k = baseScale() * ratio;
        void oldK;
        state.tx = w / 2 - cx * state.k;
        state.ty = h / 2 - cy * state.k;
      }
      render();
    }

    var ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(function () { measure(); });
      ro.observe(stage);
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', measure);
    }

    function update(stores, activeId) {
      var list = Array.isArray(stores) ? stores : [];
      state.stores = list;
      state.clusters = buildClusters(list);
      state.activeId = activeId === null || activeId === undefined ? null : String(activeId);
      if (state.openId) {
        var still = null;
        for (var i = 0; i < state.clusters.length; i++) {
          if (state.clusters[i].id === state.openId) { still = state.clusters[i]; break; }
        }
        if (!still) closePop();
        else openPop(still);
      }
      measure();
      if (state.w && state.h) render();
    }

    // 初始空状态提示；待 UI 调用 update 后渲染数据。
    measure();
    if (state.w && state.h) render();

    return {
      update: update,
      destroy: function () {
        if (ro) ro.disconnect();
        if (typeof window !== 'undefined' && window.removeEventListener) {
          window.removeEventListener('resize', measure);
        }
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  }

  global.ArkMap = { mount: mount };
})(typeof window !== 'undefined' ? window : this);
