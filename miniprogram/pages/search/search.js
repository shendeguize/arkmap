const config = require('../../config.js');
const data = require('../../utils/data.js');
const national = require('../../utils/national.js');
const recordScope = require('../../utils/record-scope.js');
const previewMode = require('../../utils/preview-mode.js');
const { recordCountText } = require('../../utils/record-copy.js');
const {
  LEVEL_LABELS,
  VERIFY_LABELS,
  PRODUCT_LABELS,
  BOX_STATUS_LABELS,
} = require('../../utils/constants.js');

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

function cleanNote(value) {
  if (typeof value !== 'string') return '';
  return value
    // 仅移除独立出现的内部来源编号（如 S1、S1/S12），保留 iOS16、PS5、Switch 2 等商品名
    .replace(/(^|[\s；;，,、。：:（(【\["'“”])S\d+(?:\s*\/\s*S?\d+)*(?=\s|$|[；;，,、。：:）)】\]])[ \t]*/g, '$1')
    .replace(/[；;]/g, '，')
    .replace(/\s+/g, ' ')
    .replace(/^[，,、\s]+/, '')
    .replace(/[，,、\s]+$/, '')
    .trim();
}

function withDates(store, cityNameMap, fallbackCityName) {
  const cityName =
    store.city_name ||
    (cityNameMap && cityNameMap[store.city]) ||
    fallbackCityName ||
    '';
  return {
    ...store,
    cityName,
    cityText: cityName,
    levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
    verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
    productsText: (store.product_types || []).map((p) => PRODUCT_LABELS[p] || p).join(' / '),
    verifyDateText: dateText(store.last_verified_at) || '未知',
    locationText:
      store.mall ? store.mall + (store.floor ? ' · ' + store.floor : '') : store.address || '',
    observationText: recordCountText(store.observation_count),
  };
}

function withBox(box) {
  return {
    ...box,
    statusLabel: BOX_STATUS_LABELS[box.status] || box.status,
    operatorsText: (box.operators || []).join('、'),
    operatorsNoteText: cleanNote(box.operators_note),
    notesText: cleanNote(box.notes),
  };
}

// 统计真实分店记录条数：品牌公告、仅限旧址的历史目击不计入分店目击。
function branchRecordText(store, observations) {
  const list = Array.isArray(observations) ? observations : [];
  const branch = recordScope.branchObservations(store, list).length;
  if (branch === 0) return '分店记录：暂无（非实时库存；品牌公告或旧址历史不计入分店目击）';
  return '分店记录：' + branch + ' 条（非实时库存；品牌公告或旧址历史不计入分店目击）';
}

// 结果卡精简证据：只展示一次真实分店计数，并简短注明非实时库存、排除范围与迁址提醒。
function evidenceRecordText(store, observations) {
  const list = Array.isArray(observations) ? observations : [];
  const storeId = store && store.id;
  const branch = recordScope.branchObservations(store, list).length;
  const hasBrand = list.some(
    (obs) => obs && obs.store_id === storeId && recordScope.isBrandAnnouncement(obs)
  );
  const hasLegacy = list.some(
    (obs) => obs && obs.store_id === storeId && recordScope.isLegacyObservation(store, obs)
  );
  const rel = recordScope.relocation(store);
  const notes = ['非实时库存'];
  if (rel) {
    notes.push(
      '旧址已由' + rel.fromLabel + '迁至' + rel.toArea + '（' + rel.toMall + ' ' + rel.toFloor + '），旧址历史不计入'
    );
    if (hasBrand) notes.push('品牌公告不计入');
  } else if (hasBrand || hasLegacy) {
    if (hasBrand) notes.push('品牌公告不计入');
    if (hasLegacy) notes.push('旧址历史不计入');
  } else {
    notes.push('品牌公告或旧址历史不计入');
  }
  return '分店记录：' + (branch > 0 ? branch + ' 条' : '暂无') + '（' + notes.join('；') + '）';
}

function withBranchMeta(store, observations) {
  return {
    ...store,
    branchMetaText: branchRecordText(store, observations),
    evidenceText: evidenceRecordText(store, observations),
  };
}

// 迁址独立提示：不含分店计数，盒号日期命中时替代证据行显示，保证迁址提醒不被隐藏。
function relocationOnlyText(store) {
  const rel = recordScope.relocation(store);
  if (!rel) return '';
  return '旧址已由' + rel.fromLabel + '迁至' + rel.toArea + '（' + rel.toMall + ' ' + rel.toFloor + '），旧址历史不计入（非实时库存）';
}

// 紧凑盒号日期：仅在明确单个盒号上下文且本店有该盒号真实分店记录时展示，不编造、不取全店其他记录或他店日期。
// 命中日期时模板隐藏原证据行（含全店计数），只显示盒号日期行，并单独保留迁址提示，避免两行被误读为“该盒有两条/两条库存提醒”。
function withBoxDate(store, box, observations) {
  if (!box || !box.id || !box.box_no) return { ...store, boxDateText: '' };
  const date = recordScope.latestBoxObservedAt(store, box.id, observations);
  if (!date) return { ...store, boxDateText: '' };
  return {
    ...store,
    boxDateText: '盒号 ' + box.box_no + ' · 分店记录 ' + date + '（非实时库存）',
    relocationText: relocationOnlyText(store),
  };
}

function currentCity() {
  let app = null;
  try {
    app = getApp();
  } catch (err) {
    app = null;
  }
  const city = app && app.globalData && app.globalData.city;
  return city || config.defaultCity || 'shanghai';
}

// 读取离线全国快照：不发起任何网络或云函数调用。
function readNationalData() {
  const cities = national.listCities();
  const nameMap = {};
  for (const city of cities) nameMap[city.id] = city.name;
  const stores = national.allStores().map((store) => withDates(store, nameMap, ''));
  const boxes = national.boxes().map(withBox);
  const observations = [];
  for (const city of cities) {
    try {
      const result = national.city(city.id);
      const list = result && result.cityPkg && result.cityPkg.observations;
      if (Array.isArray(list)) observations.push(...list);
    } catch (err) {
      // 单城读取失败不阻断其他离线城市
    }
  }
  return {
    cities,
    nameMap,
    stores,
    boxes,
    observations,
    version: national.version(),
  };
}

// 判断盒号意图查询是否还带有其他筛选词（如 54.0 怪奇、52.0 不存在系列）。
function hasExtraBoxCondition(query) {
  let rest = String(query || '').trim();
  rest = rest.replace(/^\s*盒号(?:\s*[:：]\s*|\s*)(?=[0-9０-９])/, '');
  rest = rest.replace(/box-?pass-?\d{1,3}/gi, ' ');
  rest = rest.replace(/第?\s*\d{1,3}\s*(?:\.\d+)?\s*(?:弹|期|卷)?/g, ' ');
  rest = rest.replace(/通行认证|通行证/g, ' ');
  rest = rest.replace(/[，,、；;:：（）()\[\]【】「」\s]+/g, '');
  return rest.length > 0;
}

// 全国门店结果按命中城市计数：数字来自当前有效条件下全量去重结果，供原生城市选择器使用。
function buildStoreCityOptions(stores, nameMap, selectedId) {
  const list = Array.isArray(stores) ? stores : [];
  const counts = {};
  const order = [];
  const names = {};
  for (const store of list) {
    const id = store && store.city ? String(store.city) : '';
    if (!id) continue;
    if (!counts[id]) {
      counts[id] = 0;
      order.push(id);
    }
    counts[id] += 1;
    if (!names[id]) {
      names[id] = (nameMap && nameMap[id]) || store.cityText || id;
    }
  }
  const allLabel = '全部城市（' + list.length + '）';
  if (order.length === 0) {
    return {
      options: [],
      allLabel,
      index: 0,
      label: allLabel,
      show: false,
      selectedId: '',
      selectedName: '',
    };
  }
  const options = [{ id: '', name: '全部城市', count: list.length, label: allLabel }];
  for (const id of order) {
    options.push({ id, name: names[id], count: counts[id], label: names[id] + '（' + counts[id] + '）' });
  }
  const validSelected = selectedId && counts[selectedId] ? selectedId : '';
  const index = validSelected ? order.indexOf(validSelected) + 1 : 0;
  const picked = options[index];
  return {
    options,
    allLabel,
    index,
    label: picked.label,
    show: order.length >= 2 || Boolean(validSelected),
    selectedId: validSelected,
    selectedName: validSelected ? picked.name : '',
  };
}

function cityFilterReset() {
  return {
    storeCityId: '',
    storeCityOptions: [],
    storeCityIndex: 0,
    storeCityLabel: '',
    storeCityShow: false,
  };
}

Page({
  data: {
    loading: true,
    error: '',
    query: '',
    recentSearches: [],
    skeletonItems: [1, 2, 3],
    mode: 'store',
    scope: 'city',
    allStores: [],
    allBoxes: [],
    nationalStores: [],
    nationalBoxes: [],
    stores: [],
    boxes: [],
    storesTitle: '',
    storeCityId: '',
    storeCityOptions: [],
    storeCityIndex: 0,
    storeCityLabel: '',
    storeCityShow: false,
    boxesTitle: '',
    storeNotice: '门店记录不代表实时库存，到店前请先确认；方舟相关度不代表现货，品牌公告与旧址历史记录不计入分店记录。',
    boxScopeNotice: '本城全部门店 · 记录不代表实时库存，到店前请先确认。',
    storeEmpty: { kind: 'none', title: '', sub: '' },
    boxEmpty: { kind: 'none', title: '', sub: '' },
    selectedBox: null,
    boxStores: [],
    selectedBoxEmptyNote: '',
    city: config.defaultCity,
    cityName: '',
    version: '',
    updatedAt: '',
    source: 'bundled',
    stale: false,
  },

  onLoad(options) {
    this.loadRecent();
    const opts = options || {};
    const routeQuery = opts.query || opts.q || opts.box || opts.box_no;
    if (routeQuery) {
      this.setData({
        query: String(routeQuery),
        mode: opts.query || opts.q ? 'store' : 'box',
      });
    }
    const hintedScope = this.consumeScopeHint();
    if (hintedScope) this.setData({ scope: hintedScope });
    this.load();
  },

  onShow() {
    this.loadRecent();
    const hintedScope = this.consumeScopeHint();
    const scopeChanged = Boolean(hintedScope) && hintedScope !== this.data.scope;
    if (scopeChanged) {
      this.setData(
        Object.assign(
          {
            scope: hintedScope,
            selectedBox: null,
            boxStores: [],
            selectedBoxEmptyNote: '',
          },
          cityFilterReset()
        )
      );
    }
    let incomingQuery = '';
    try {
      const q = wx.getStorageSync('arkmap:searchQuery');
      if (q) {
        wx.removeStorageSync('arkmap:searchQuery');
        incomingQuery = String(q);
      }
    } catch (err) {
      incomingQuery = '';
    }
    const queryChanged = Boolean(incomingQuery);
    if (queryChanged) {
      this.setData(
        Object.assign(
          {
            query: incomingQuery,
            mode: 'box',
            selectedBox: null,
            boxStores: [],
            selectedBoxEmptyNote: '',
          },
          cityFilterReset()
        )
      );
    }
    const city = currentCity();
    const knownCity = this.loaded ? this.loadedCity : this.loadingCity;
    // 已加载城市后切往他城又回到当前城市：取消未完成的旧城加载，避免 loading 卡住或旧响应回写。
    if (this.loaded && this.loadingCity && this.loadingCity !== city) {
      this.loadToken = (this.loadToken || 0) + 1;
      this.loadingCity = '';
      this.setData({ loading: false, error: '' });
    }
    if (knownCity && city !== knownCity) {
      // 同一城市加载中重复 onShow 不重复发起请求。
      if (this.loadingCity !== city) {
        this.setData({ selectedBox: null, boxStores: [], selectedBoxEmptyNote: '' });
        this.load();
      }
      return;
    }
    if (scopeChanged || queryChanged) {
      if (this.loaded) this.runSearch();
    }
  },

  // 读取并清除其他页面写入的范围提示（例如附近页“搜索门店、盒号或全国”入口应激活全国）。
  consumeScopeHint() {
    try {
      const hint = wx.getStorageSync('arkmap:searchScope');
      if (!hint) return '';
      wx.removeStorageSync('arkmap:searchScope');
      return hint === 'national' || hint === 'city' ? hint : '';
    } catch (err) {
      return '';
    }
  },

  loadRecent() {
    try {
      const list = wx.getStorageSync('arkmap:recentSearches');
      if (Array.isArray(list)) this.setData({ recentSearches: list.slice(0, 5) });
    } catch (err) {
      // ignore
    }
  },

  saveRecent(value) {
    const q = String(value || '').trim();
    if (!q) return;
    const next = [q, ...(this.data.recentSearches || []).filter((x) => x !== q)].slice(0, 5);
    try {
      wx.setStorageSync('arkmap:recentSearches', next);
    } catch (err) {
      // ignore
    }
    this.setData({ recentSearches: next });
  },

  async load() {
    const city = currentCity();
    const token = (this.loadToken || 0) + 1;
    this.loadToken = token;
    this.loadingCity = city;
    this.setData({ loading: true, error: '' });
    try {
      let nationalData = null;
      try {
        nationalData = readNationalData();
      } catch (err) {
        nationalData = { cities: [], nameMap: {}, stores: [], boxes: [], observations: [], version: '' };
      }
      const preview = previewMode.isLocalPreview(wx);
      let result;
      // DevTools/develop 与非上海一律离线使用全国快照；上海正式/普通模拟保留原远程数据链路。
      if (city === 'shanghai' && !preview) {
        result = await data.loadCityData(city);
      } else {
        result = national.city(city);
      }
      // 异步加载不串：仅最新一次加载可回写页面，过期或城市已变的结果直接丢弃。
      if (token !== this.loadToken || currentCity() !== city) return;
      const cityName =
        (result.cityPkg && result.cityPkg.city_name) ||
        nationalData.nameMap[city] ||
        city;
      const allStores = ((result.cityPkg && result.cityPkg.stores) || []).map((store) =>
        withDates(store, nationalData.nameMap, cityName)
      );
      const allBoxes = ((result.catalog && result.catalog.boxes) || []).map(withBox);
      const cityChanged = Boolean(this.loaded && this.loadedCity !== city);
      this.cityPkg = result.cityPkg;
      this.cityObservations =
        result.cityPkg && Array.isArray(result.cityPkg.observations)
          ? result.cityPkg.observations
          : [];
      this.nationalData = nationalData;
      this.loaded = true;
      this.loadedCity = city;
      this.loadingCity = '';
      const patch = {
        loading: false,
        error: '',
        allStores,
        allBoxes,
        nationalStores: nationalData.stores,
        nationalBoxes: nationalData.boxes,
        city,
        cityName,
        version: (result.manifest && result.manifest.version) || nationalData.version || '',
        updatedAt:
          dateText(result.cityPkg && result.cityPkg.updated_at) ||
          dateText(result.manifest && result.manifest.generated_at) ||
          '未知',
        source: result.source,
        stale: Boolean(result.stale),
      };
      // 仅首次加载或切换城市时重置展开态；同城重载（如重新进入页面）保留展开盒号。
      if (cityChanged || !this.dataApplied) {
        patch.selectedBox = null;
        patch.boxStores = [];
        patch.selectedBoxEmptyNote = '';
      }
      this.dataApplied = true;
      this.setData(patch, () => this.runSearch());
    } catch (err) {
      if (token !== this.loadToken) return;
      if (this.loadingCity === city) this.loadingCity = '';
      this.setData({ loading: false, error: '搜索信息暂时无法加载，请检查网络后重试' });
    }
  },

  scopeDataset() {
    if (this.data.scope === 'national') {
      const fallback = this.nationalData || { stores: [], boxes: [], observations: [] };
      return {
        stores: this.data.nationalStores && this.data.nationalStores.length
          ? this.data.nationalStores
          : fallback.stores || [],
        boxes: this.data.nationalBoxes && this.data.nationalBoxes.length
          ? this.data.nationalBoxes
          : fallback.boxes || [],
        observations: fallback.observations || [],
      };
    }
    return {
      stores: this.data.allStores || [],
      boxes: this.data.allBoxes || [],
      observations: this.cityObservations || [],
    };
  },

  storeEmptyState(query, scope, boxes, storeCount) {
    const q = String(query || '').trim();
    if (!q) {
      if (scope === 'city' && Number(storeCount) === 0) {
        return {
          kind: 'city-empty',
          title: '当前城市（' + (this.data.cityName || this.data.city) + '）暂无收录门店',
          sub: '可切换到全国范围搜索，或通过投稿补充门店线索；仅表示尚未收录门店，不代表当地无货。',
        };
      }
      return { kind: 'none', title: '暂无门店', sub: '仅表示当前范围暂无已收录门店，不代表无货。' };
    }
    if (recordScope.isBoxQuery(q)) {
      const matched = recordScope.searchBoxes(boxes, q);
      if (matched.length > 0) {
        return {
          kind: 'box-no-record',
          title: '已收录该盒号，暂无分店记录',
          sub:
            '“' + q + '”在盒号目录中已收录；' + (scope === 'national' ? '全国' : '本城') +
            '范围内暂无分店记录。盒号记录不代表实时库存，到店前请先确认。',
        };
      }
      if (hasExtraBoxCondition(q)) {
        return {
          kind: 'box-combo-empty',
          title: '未找到同时满足这些条件的已收录盒号',
          sub: '可缩短关键词重试，或切换到盒号模式查看完整目录。',
        };
      }
      return {
        kind: 'box-unknown',
        title: '盒号目录暂无此号',
        sub: '当前已验证目录未收录“' + q + '”；可清空搜索查看全部盒号，或改用门店关键词搜索。',
      };
    }
    const cityIds = recordScope.queryCityIds(q);
    if (recordScope.isOperatorQuery(q)) {
      const matched = recordScope.searchBoxes(boxes, q);
      const hitText = matched.length
        ? '命中盒号目录：' + matched.map((box) => box.box_no).join('、') + '。'
        : '';
      return {
        kind: 'operator-only',
        title: '当前检索条件下无匹配门店',
        sub:
          '“' + q + '”是干员/角色词，' + hitText +
          '请切到“搜盒号”查看该目录，并展开查看分店记录；仅表示当前条件下无匹配门店，不代表无货。',
      };
    }
    if (
      scope === 'city' &&
      cityIds.length > 0 &&
      this.data.city &&
      cityIds.indexOf(this.data.city) === -1
    ) {
      return {
        kind: 'store-empty',
        title: '当前检索条件下无匹配门店',
        sub:
          '仅限当前条件（本城：' + (this.data.cityName || this.data.city) + '）下无匹配门店；“' +
          q + '”属于其他城市，可切换到全国范围查看。不代表无货。',
      };
    }
    if (recordScope.arkQueryInfo(q)) {
      return {
        kind: 'store-empty',
        title: '当前检索条件下无匹配门店',
        sub: '仅表示当前关键词与范围内没有明确方舟相关度或真实分店记录的门店，不代表无货；可切换本城/全国或换个关键词重试。',
      };
    }
    return {
      kind: 'store-empty',
      title: '当前检索条件下无匹配门店',
      sub: '仅表示当前关键词与范围内没有已收录匹配门店，不代表无货；可切换本城/全国或换个关键词重试。',
    };
  },

  boxEmptyState(query) {
    const q = String(query || '').trim();
    if (!q) return { kind: 'none', title: '', sub: '' };
    if (recordScope.isBoxQuery(q)) {
      if (hasExtraBoxCondition(q)) {
        return {
          kind: 'box-combo-empty',
          title: '未找到同时满足这些条件的已收录盒号',
          sub: '可缩短关键词重试，或清空搜索查看全部盒号。',
        };
      }
      return {
        kind: 'box-unknown',
        title: '盒号目录暂无此号',
        sub: '当前已验证目录未收录“' + q + '”；可改为盒号数字或商品名搜索。',
      };
    }
    return {
      kind: 'box-empty',
      title: '当前检索条件下没有匹配的盒号或干员',
      sub: '仅表示当前关键词下未匹配到已收录盒号，不代表无货或未发售；可换个关键词重试。',
    };
  },

  runSearch() {
    const query = this.data.query || '';
    const scope = this.data.scope;
    const dataset = this.scopeDataset();
    if (this.data.mode === 'box') {
      const boxes = recordScope.searchBoxes(dataset.boxes, query);
      const selectedStillVisible =
        this.data.selectedBox &&
        boxes.some((box) => box.id === this.data.selectedBox.id);
      this.setData({
        boxes,
        boxesTitle: boxes.length + ' 个盒号',
        boxScopeNotice:
          (scope === 'national' ? '全国门店' : '本城全部门店') +
          ' · 记录不代表实时库存，到店前请先确认。',
        boxEmpty: this.boxEmptyState(query),
        selectedBox: selectedStillVisible ? this.data.selectedBox : null,
        boxStores: selectedStillVisible ? this.data.boxStores : [],
        selectedBoxEmptyNote: selectedStillVisible ? this.data.selectedBoxEmptyNote : '',
      });
    } else {
      const boxContext = recordScope.singleBoxForQuery(dataset.boxes, query);
      const effective = recordScope.searchStores(
        dataset.stores,
        dataset.boxes,
        dataset.observations,
        query
      );
      const nameMap = (this.nationalData && this.nationalData.nameMap) || {};
      const cityFilter = buildStoreCityOptions(effective, nameMap, this.data.storeCityId);
      const filtered = cityFilter.selectedId
        ? effective.filter((store) => store && store.city === cityFilter.selectedId)
        : effective;
      const stores = filtered.map((store) =>
        withBoxDate(withBranchMeta(store, dataset.observations), boxContext, dataset.observations)
      );
      const arkInfo = recordScope.arkQueryInfo(query);
      const cityTitle =
        scope === 'national'
          ? cityFilter.selectedId
            ? '全国 · ' + cityFilter.selectedName
            : '全国'
          : this.data.cityName;
      this.setData({
        stores,
        storeCityId: cityFilter.selectedId,
        storeCityOptions: cityFilter.options,
        storeCityIndex: cityFilter.index,
        storeCityLabel: cityFilter.label,
        storeCityShow: scope === 'national' && cityFilter.show,
        storesTitle: stores.length + ' 家门店 · ' + cityTitle,
        storeNotice: arkInfo
          ? '方舟相关度或真实分店记录仅作参考，不代表现货；品牌公告与旧址历史记录不计入分店记录，到店前请先确认。'
          : '门店记录不代表实时库存，到店前请先确认；方舟相关度不代表现货，品牌公告与旧址历史记录不计入分店记录。',
        storeEmpty: this.storeEmptyState(
          query,
          scope,
          dataset.boxes,
          dataset.stores.length
        ),
      });
    }
  },

  onCityChange(e) {
    const raw = e && e.detail ? e.detail.value : 0;
    const idx = Number(raw);
    const options = this.data.storeCityOptions || [];
    const picked = options[Number.isFinite(idx) && idx >= 0 ? idx : 0];
    const id = picked && picked.id ? picked.id : '';
    if (id === (this.data.storeCityId || '')) return;
    // 仅筛选当前全国搜索结果，不修改全局城市、收藏、历史或定位。
    this.setData({ storeCityId: id }, () => this.runSearch());
  },

  onInput(e) {
    this.setData(
      Object.assign(
        {
          query: e.detail.value || '',
          selectedBox: null,
          boxStores: [],
          selectedBoxEmptyNote: '',
        },
        cityFilterReset()
      ),
      () => this.runSearch()
    );
  },

  onConfirm(e) {
    const q = (e && e.detail && e.detail.value) || this.data.query;
    this.saveRecent(q);
    const query = q || '';
    const patch = { query };
    if (query !== this.data.query) {
      patch.selectedBox = null;
      patch.boxStores = [];
      patch.selectedBoxEmptyNote = '';
      Object.assign(patch, cityFilterReset());
    }
    this.setData(patch, () => this.runSearch());
  },

  useRecent(e) {
    const q = e.currentTarget.dataset.query;
    if (!q) return;
    this.setData(
      Object.assign(
        {
          query: q,
          selectedBox: null,
          boxStores: [],
          selectedBoxEmptyNote: '',
        },
        cityFilterReset()
      ),
      () => this.runSearch()
    );
  },

  clearRecent() {
    try {
      wx.removeStorageSync('arkmap:recentSearches');
    } catch (err) {
      // ignore
    }
    this.setData({ recentSearches: [] });
  },

  clearQuery() {
    this.setData(
      Object.assign(
        {
          query: '',
          selectedBox: null,
          boxStores: [],
          selectedBoxEmptyNote: '',
        },
        cityFilterReset()
      ),
      () => this.runSearch()
    );
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.mode) return;
    this.setData(
      Object.assign(
        {
          mode,
          selectedBox: null,
          boxStores: [],
          selectedBoxEmptyNote: '',
        },
        cityFilterReset()
      ),
      () => this.runSearch()
    );
  },

  switchScope(e) {
    const scope = e.currentTarget.dataset.scope;
    if (!scope || (scope !== 'city' && scope !== 'national') || scope === this.data.scope) return;
    if (scope === 'national' && (!this.nationalData || !this.data.nationalStores.length)) {
      try {
        const loaded = readNationalData();
        this.nationalData = loaded;
        this.setData({ nationalStores: loaded.stores, nationalBoxes: loaded.boxes });
      } catch (err) {
        // ignore
      }
    }
    this.setData(
      Object.assign(
        {
          scope,
          selectedBox: null,
          boxStores: [],
          selectedBoxEmptyNote: '',
        },
        cityFilterReset()
      ),
      () => this.runSearch()
    );
  },

  selectBox(e) {
    const id = e.currentTarget.dataset.id;
    const dataset = this.scopeDataset();
    let box = dataset.boxes.find((b) => b.id === id);
    if (!box) box = (this.data.allBoxes || []).find((b) => b.id === id);
    if (!box) box = (this.data.nationalBoxes || []).find((b) => b.id === id);
    if (!box) return;
    this.saveRecent(this.data.query);
    // 复用受控检索：品牌公告与旧址历史目击不会派生为分店盒号记录。
    const boxStores = recordScope
      .searchStores(dataset.stores, dataset.boxes, dataset.observations, box.box_no || box.id)
      .map((store) =>
        withBoxDate(withBranchMeta(store, dataset.observations), box, dataset.observations)
      );
    const scope = this.data.scope;
    this.setData({
      selectedBox: box,
      boxStores,
      selectedBoxEmptyNote:
        boxStores.length === 0
          ? (scope === 'national' ? '全国' : '当前城市') +
            '暂无该盒号的分店记录；盒号记录不代表实时库存，也不代表无货，到店前请先确认。'
          : '',
    });
  },

  clearSelectedBox() {
    this.setData({ selectedBox: null, boxStores: [], selectedBoxEmptyNote: '' });
  },

  openStore(e) {
    const id = e.currentTarget.dataset.id;
    this.saveRecent(this.data.query);
    // 仅为按 id 进入详情，不修改全局城市或当前城市存储。
    if (id) wx.navigateTo({ url: '/pages/store/store?id=' + encodeURIComponent(id) });
  },

  submitObservation(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    if (!id) return;
    let name = dataset.name || '';
    if (!name) {
      const found = this.scopeDataset().stores.find((store) => store.id === id);
      if (found) name = found.name || '';
    }
    let url = '/pages/submit/submit?type=observation&storeId=' + encodeURIComponent(id);
    if (name) url += '&storeName=' + encodeURIComponent(name);
    wx.navigateTo({ url });
  },

  goCities() {
    wx.navigateTo({ url: '/pages/cities/cities' });
  },

  goSubmitNewStore() {
    const city = this.data.city || currentCity();
    wx.navigateTo({
      url: '/pages/submit/submit?type=new-store&city=' + encodeURIComponent(city),
    });
  },

  openTrips(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const tab = dataset.tab === 'favorites' ? 'favorites' : 'route';
    const city = this.data.city || currentCity();
    wx.navigateTo({
      url: '/pages/trips/trips?city=' + encodeURIComponent(city) + '&tab=' + tab,
    });
  },
});
