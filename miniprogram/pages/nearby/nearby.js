const config = require('../../config.js');
const data = require('../../utils/data.js');
const national = require('../../utils/national.js');
const recordScope = require('../../utils/record-scope.js');
const previewMode = require('../../utils/preview-mode.js');
const floorOrder = require('../../utils/floor-order.js');
const mallGroup = require('../../utils/mall-group.js');
const guideLink = require('../../utils/guide-link.js');
const { recordCountText } = require('../../utils/record-copy.js');
const {
  LEVEL_LABELS,
  VERIFY_LABELS,
  PRODUCT_LABELS,
  STATUS_LABELS,
} = require('../../utils/constants.js');

const LEVEL_WEIGHT = { main: 0, many: 1, some: 2, formerly: 3, unknown: 4, none: 5 };
const VERIFY_WEIGHT = { reviewed: 0, published: 0, corroborated: 1, dormant: 2 };
const LEVEL_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'some-plus', label: '有方舟谷及以上' },
  { value: 'main-many', label: '主营或方舟谷较多' },
];
const MAX_MARKER_LOCATIONS = 50;
const DEFAULT_CENTER = { lat: 31.2304, lng: 121.4737 };
const CITY_PREFIXES = [
  '上海市',
  '北京市',
  '深圳市',
  '广州市',
  '成都市',
  '杭州市',
  '南京市',
  '武汉市',
  '重庆市',
  '西安市',
  '苏州市',
  '天津市',
  '长沙市',
  '郑州市',
  '青岛市',
  '济南市',
  '沈阳市',
  '厦门市',
  '福州市',
  '昆明市',
];

function dateText(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

function levelWeight(level) {
  return Object.prototype.hasOwnProperty.call(LEVEL_WEIGHT, level) ? LEVEL_WEIGHT[level] : 9;
}

function verifyWeight(verify) {
  return Object.prototype.hasOwnProperty.call(VERIFY_WEIGHT, verify) ? VERIFY_WEIGHT[verify] : 9;
}

function sortStores(stores) {
  return [...stores].sort((a, b) => {
    const lv = levelWeight(a.arknights_level) - levelWeight(b.arknights_level);
    if (lv !== 0) return lv;
    const vv = verifyWeight(a.verification) - verifyWeight(b.verification);
    if (vv !== 0) return vv;
    return String(b.last_verified_at || '').localeCompare(String(a.last_verified_at || ''));
  });
}

function coordinateKey(store) {
  return `${store.latitude},${store.longitude}`;
}

function groupTitle(stores, city) {
  if (stores.length === 1) return stores[0].name;
  const malls = stores
    .map((store) => mallGroup.groupMallName(store.mall, city || store.city))
    .filter(Boolean);
  if (malls.length && malls.every((mall) => mall === malls[0])) return malls[0];
  return `${stores[0].name}等`;
}

// 按筛选后门店的实际坐标聚合，不修改、不偏移坐标；保持排序后的首次出现顺序
function groupStoresByCoordinate(stores, city) {
  const groups = [];
  const byKey = new Map();
  for (const store of stores) {
    const key = coordinateKey(store);
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        latitude: store.latitude,
        longitude: store.longitude,
        stores: [],
        count: 0,
        title: '',
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.stores.push(store);
  }
  for (const group of groups) {
    group.count = group.stores.length;
    group.title = groupTitle(group.stores, city);
  }
  return groups;
}

function districtOf(store) {
  const text = String((store && store.address) || '').trim();
  if (!text) return '';
  const withoutProvince = text.replace(/^[\u4e00-\u9fa5]{2,8}?(?:省|自治区)/, '');
  let rest = withoutProvince;
  for (let i = 0; i < CITY_PREFIXES.length; i++) {
    const prefix = CITY_PREFIXES[i];
    if (rest.indexOf(prefix) === 0) {
      rest = rest.slice(prefix.length);
      break;
    }
  }
  const match = /^([\u4e00-\u9fa5]{1,6}?(?:新区|区|县))/.exec(rest);
  return match ? match[1] : '';
}

function compareText(a, b) {
  try {
    return a.localeCompare(b, 'zh-Hans-CN');
  } catch (err) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
}

// 商场 → 楼层导览分组；先按同一商场当前集合计算等价标题，再按输入顺序入组，
// 最后排序商场与楼层组（地下到地上，未知楼层放最后）。
function buildFloorGuide(stores, city) {
  const malls = [];
  const byMall = Object.create(null);
  for (const store of stores || []) {
    const rawMall = String(store.mall || '').trim() || '商场待确认';
    const mall = mallGroup.groupMallName(rawMall, city || store.city);
    let group = byMall[mall];
    if (!group) {
      group = { mall, floors: [], byFloor: Object.create(null), stores: [], count: 0, rawFloors: [] };
      byMall[mall] = group;
      malls.push(group);
    }
    group.rawFloors.push(floorOrder.floorText(store));
  }
  for (const group of malls) {
    const spellings = Object.create(null);
    for (const floor of group.rawFloors) {
      const info = floorOrder.floorGroupInfo(floor);
      if (!info.mergeable) continue;
      if (!spellings[info.key]) spellings[info.key] = Object.create(null);
      spellings[info.key][info.raw] = true;
    }
    group.floorDisplay = Object.create(null);
    for (const floor of group.rawFloors) {
      const info = floorOrder.floorGroupInfo(floor);
      const canMerge = info.mergeable && Object.keys(spellings[info.key]).length >= 2;
      group.floorDisplay[floor] = canMerge
        ? { key: 'floor:' + info.key, label: info.label }
        : { key: info.key, label: info.mergeable ? floor : info.label };
    }
  }
  for (const store of stores || []) {
    const rawMall = String(store.mall || '').trim() || '商场待确认';
    const mall = mallGroup.groupMallName(rawMall, city || store.city);
    const group = byMall[mall];
    const rawFloor = floorOrder.floorText(store);
    const display = group.floorDisplay[rawFloor];
    let floorGroup = group.byFloor[display.key];
    if (!floorGroup) {
      floorGroup = { floor: display.label, stores: [], count: 0 };
      group.byFloor[display.key] = floorGroup;
      group.floors.push(floorGroup);
    }
    floorGroup.stores.push({
      ...store,
      displayFloor: String(store.floor || '').trim() || '楼层待确认',
    });
    floorGroup.count = floorGroup.stores.length;
    group.stores.push(store);
    group.count = group.stores.length;
  }
  malls.sort((a, b) => compareText(a.mall, b.mall));
  for (const group of malls) {
    group.floors.sort((a, b) => floorOrder.compareFloor(a.floor, b.floor));
  }
  return malls;
}

function closedGroupPatch() {
  return {
    selectedGroupKey: '',
    selectedGroup: null,
    groupPanelOpen: false,
  };
}

function closedSelectionPatch() {
  return {
    activeStoreId: '',
    activeStoreName: '',
  };
}

function findCityMeta(cities, id) {
  for (let i = 0; i < cities.length; i++) {
    if (cities[i] && cities[i].id === id) return cities[i];
  }
  return null;
}

function nationalInfo() {
  try {
    return previewMode.getEnvironmentInfo();
  } catch (err) {
    return { preview: false, known: false };
  }
}

// DevTools/develop 预览或非上海城市：纯离线读取全国快照，不触发任何云端/HTTP 请求。
// 无设备信息的旧 Node 模拟且当前为上海时保留原远程数据链路。
function shouldUseNational(city) {
  const info = nationalInfo();
  return info.preview === true || city !== 'shanghai';
}

function boundsCenter(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4) return null;
  const values = bounds.map((v) => Number(v));
  for (let i = 0; i < values.length; i++) {
    if (!isFinite(values[i])) return null;
  }
  return {
    lat: (values[1] + values[3]) / 2,
    lng: (values[0] + values[2]) / 2,
  };
}

function filterUiState(state) {
  const more = [];
  if (state.mallFilter !== 'all') more.push(state.mallFilter);
  if (state.districtFilter !== 'all') more.push(state.districtFilter);
  const moreFilterCount = more.length;
  const hasAnyFilter =
    state.levelFilter !== 'all' ||
    state.verifyFilter !== 'all' ||
    moreFilterCount > 0 ||
    Boolean(state.obsOnly);
  return {
    filterSummaryText: more.join(' · '),
    moreFilterCount,
    moreFilterStatus: moreFilterCount > 0 ? '已选 ' + moreFilterCount + ' 项' : '未选商场或区域',
    filterToggleLabel: state.filterPanelOpen
      ? '收起筛选'
      : moreFilterCount > 0
        ? '筛选 · ' + moreFilterCount
        : '展开筛选',
    hasAnyFilter,
  };
}

Page({
  data: {
    city: config.defaultCity,
    cityName: '上海',
    stores: [],
    markers: [],
    markerStores: [],
    markerGroups: [],
    selectedGroupKey: '',
    selectedGroup: null,
    groupPanelOpen: false,
    activeStoreId: '',
    activeStoreName: '',
    mapCenter: { lat: 31.2304, lng: 121.4737 },
    mapScale: 12,
    loading: true,
    error: '',
    source: 'bundled',
    stale: false,
    version: '',
    updatedAt: '',
    visibleCount: 0,
    totalCount: 0,
    isEmptyCity: false,
    levelFilter: 'all',
    verifyFilter: 'all',
    mallFilter: 'all',
    districtFilter: 'all',
    obsOnly: false,
    guideMode: false,
    floorGuide: [],
    guideActive: false,
    guideCity: '',
    guideNotice: '',
    guideRestoreCityName: '',
    guideShareLabel: '分享本城导览',
    guideShareTitle: '',
    levelFilters: LEVEL_FILTERS,
    mallFilters: [{ value: 'all', label: '全部商圈' }],
    districtFilters: [{ value: 'all', label: '全部区域' }],
    filterPanelOpen: false,
    filterSummaryText: '',
    moreFilterCount: 0,
    moreFilterStatus: '未选商场或区域',
    filterToggleLabel: '展开筛选',
    hasAnyFilter: false,
    skeletonItems: [1, 2, 3],
  },

  onLoad(options) {
    this._guideBaseInitialized = false;
    this._guideBaseGlobal = '';
    this._guideBaseCity = '';
    this._guideOverride = '';
    this._guidePrefs = null;
    this._guidePendingSelection = null;
    this._guidePendingQuery = null;
    this._guidePendingToken = 0;
    this._guideTokenConsumed = 0;
    this._guideRouteSeq = 0;
    this._guideRestoreCityName = '';
    this._guideSelectionVersion = 0;
    try {
      const app = getApp();
      if (app && typeof app.confirmGuideEntry === 'function') {
        app.confirmGuideEntry(options || {});
      }
    } catch (err) {
      // ignore
    }
    this.capturePendingGuideRoute();
    const explicitQuery = Boolean(
      guideLink.extractGuideQuery(options || {}) ||
        (this._pendingGuideQuery && this._guidePendingToken !== this._guideTokenConsumed)
    );
    this.applyGuideRoute(options || {});
    const mallEntry = this.consumeMallGuideEntry();
    if (mallEntry && !explicitQuery) this.applyMallGuideEntry(mallEntry);
    return this.load();
  },

  onShow(options) {
    try {
      const app = getApp();
      if (app && typeof app.confirmGuideEntry === 'function') {
        app.confirmGuideEntry(options || {});
      }
      if (app && typeof app.discardGuideEntryCandidate === 'function') {
        app.discardGuideEntryCandidate();
      }
    } catch (err) {
      // ignore
    }
    this.capturePendingGuideRoute();
    const mallEntry = this.consumeMallGuideEntry();
    const app = getApp();
    const globalCity = (app && app.globalData && app.globalData.city) || config.defaultCity;
    if (this._guideOverride && this._guideBaseGlobal && globalCity && globalCity !== this._guideBaseGlobal && !mallEntry) {
      this.releaseGuideOverride();
      this._guidePendingSelection = null;
      this._guideRouteSeq = (this._guideRouteSeq || 0) + 1;
      this._guideSelectionVersion = this._guideRouteSeq;
      this.setData({
        guideActive: false,
        guideCity: '',
        guideNotice: '',
        guideRestoreCityName: '',
        guideMode: false,
      });
      this.syncGuideMeta();
      if (this.loaded) return this.load();
      return undefined;
    }
    let routeIntro = false;
    let explicitRoute = false;
    try {
      const hasFreshPending = Boolean(
        this._pendingGuideQuery &&
          this._guidePendingToken &&
          this._guidePendingToken !== this._guideTokenConsumed
      );
      if (this.loaded && !hasFreshPending) {
        if (app && typeof app.isGuideReplay === 'function' && app.isGuideReplay(options)) {
          routeIntro = false;
        } else {
          routeIntro = this.applyGuideRoute(options || {});
          explicitRoute = routeIntro;
        }
      } else {
        routeIntro = this.applyGuideRoute(options || {});
        explicitRoute = routeIntro;
      }
    } catch (err) {
      routeIntro = this.applyGuideRoute(options || {});
      explicitRoute = routeIntro;
    }
    if (!explicitRoute && mallEntry) {
      routeIntro = this.applyMallGuideEntry(mallEntry);
    }
    if (routeIntro) {
      return this.load();
    }
    if (this.loaded) return this.load();
    return undefined;
  },

  consumeMallGuideEntry() {
    let app = null;
    try {
      app = getApp();
    } catch (err) {
      app = null;
    }
    return guideLink.consumePendingMallGuideEntry(app);
  },

  applyMallGuideEntry(entry) {
    if (!entry || !guideLink.isKnownCity(entry.city) || typeof entry.mall !== 'string' || !entry.mall) {
      return false;
    }
    return this.applyGuideRoute({
      view: 'guide',
      city: entry.city,
      mall: encodeURIComponent(entry.mall),
    });
  },

  capturePendingGuideRoute() {
    try {
      const app = getApp();
      const pending = app && app.globalData && app.globalData.pendingGuideRoute;
      if (
        pending &&
        pending.query &&
        pending.token &&
        pending.token !== this._guideTokenConsumed &&
        pending.token !== this._guidePendingToken
      ) {
        this._pendingGuideQuery = pending.query;
        this._guidePendingToken = pending.token;
      }
    } catch (err) {
      // ignore
    }
  },

  captureGuidePrefs() {
    return {
      city: this.loaded ? this.city : '',
      levelFilter: this.data.levelFilter,
      verifyFilter: this.data.verifyFilter,
      mallFilter: this.data.mallFilter,
      districtFilter: this.data.districtFilter,
      obsOnly: Boolean(this.data.obsOnly),
      filterPanelOpen: Boolean(this.data.filterPanelOpen),
      guideMode: Boolean(this.data.guideMode),
    };
  },

  markUserFilterChange() {
    this._guideSelectionVersion = (this._guideSelectionVersion || 0) + 1;
  },

  releaseGuideOverride() {
    const prefs = this._guidePrefs || null;
    this._guideOverride = '';
    this._guideBaseGlobal = '';
    this._guideBaseCity = '';
    this._guidePrefs = null;
    return prefs;
  },

  applyGuideRoute(options) {
    let query = guideLink.extractGuideQuery(options);
    if (!query && this._pendingGuideQuery && this._guidePendingToken !== this._guideTokenConsumed) {
      query = this._pendingGuideQuery;
    }
    if (!query) return false;
    if (this._guidePendingToken && this._guidePendingToken !== this._guideTokenConsumed) {
      this._guideTokenConsumed = this._guidePendingToken;
    }
    this._pendingGuideQuery = null;
    const app = getApp();
    if (app && typeof app.clearGuideRoute === 'function') app.clearGuideRoute();
    const currentBase = (app && app.globalData && app.globalData.city) || config.defaultCity;
    if (this._guideOverride && this._guideBaseGlobal && currentBase && currentBase !== this._guideBaseGlobal) {
      this.releaseGuideOverride();
    }
    const resolvedBase = guideLink.parseGuideRoute({ view: 'guide' }, currentBase).city;
    if (!this._guideOverride) {
      this._guideBaseGlobal = currentBase;
      this._guideBaseCity = this.loaded ? this.city : resolvedBase;
      this._guidePrefs = this.captureGuidePrefs();
      if (!this._guidePrefs.city) this._guidePrefs.city = resolvedBase;
    }
    const route = guideLink.parseGuideRoute(query, currentBase);
    this._guideOverride = route.city;
    this._guidePendingSelection = {
      mall: route.mall || '',
      notice: route.notice || '',
    };
    this._guideRouteSeq = (this._guideRouteSeq || 0) + 1;
    this._guideSelectionVersion = this._guideRouteSeq;
    this._guideRestoreCityName = guideLink.cityNameFor(resolvedBase);
    this.setData({
      guideActive: true,
      guideMode: true,
      guideCity: route.city,
      guideNotice: route.notice || '',
      guideRestoreCityName: this._guideRestoreCityName,
    });
    return true;
  },

  exitGuide() {
    try {
      const app = getApp();
      if (app && typeof app.clearGuideRoute === 'function') app.clearGuideRoute();
    } catch (err) {
      // ignore
    }
    const prefs = this.releaseGuideOverride();
    this._guidePendingSelection = null;
    this._guidePendingQuery = null;
    this._guideRouteSeq = (this._guideRouteSeq || 0) + 1;
    this._guideSelectionVersion = this._guideRouteSeq;
    this.setData({
      guideActive: false,
      guideCity: '',
      guideNotice: '',
      guideRestoreCityName: '',
      guideMode: false,
    });
    this.syncGuideMeta();
    if (!this.loaded) return this.load({ resetFilters: true });
    return this.load({ restoreGuidePrefs: prefs });
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  syncGuideMeta() {
    if (!this.data.guideMode) {
      this.setData({
        guideShareLabel: '分享本城导览',
        guideShareTitle: '',
      });
      return;
    }
    const city = this.data.city || this._guideOverride || config.defaultCity;
    const mall =
      this.data.mallFilter && this.data.mallFilter !== 'all' ? this.data.mallFilter : '';
    const share = guideLink.buildGuideShare(city, this.data.cityName, mall);
    this.setData({
      guideShareLabel: mall ? '分享此商场导览' : '分享本城导览',
      guideShareTitle: share.ok ? share.title : '',
    });
  },

  loadNationalCity(city) {
    const cities = national.listCities();
    let meta = findCityMeta(cities, city);
    let resolvedCity = city;
    if (!meta) {
      resolvedCity = national.defaultCity();
      meta = findCityMeta(cities, resolvedCity);
      if (!meta) throw new Error('城市数据不存在');
      try {
        const app = getApp();
        if (app && app.globalData) app.globalData.city = resolvedCity;
      } catch (err) {
        // ignore
      }
    }
    const result = national.city(resolvedCity);
    return { result, meta, city: resolvedCity };
  },

  async load(options = {}) {
    const app = getApp();
    const baseCity =
      (app && app.globalData && app.globalData.city) || config.defaultCity;
    if (this._guideOverride && this._guideBaseGlobal && baseCity && baseCity !== this._guideBaseGlobal) {
      this.releaseGuideOverride();
      this._guidePendingSelection = null;
      this._guideRouteSeq = (this._guideRouteSeq || 0) + 1;
      this._guideSelectionVersion = this._guideRouteSeq;
      this.setData({
        guideActive: false,
        guideCity: '',
        guideNotice: '',
        guideRestoreCityName: '',
        guideMode: false,
      });
      this.syncGuideMeta();
    }
    const overrideCity =
      this._guideOverride && guideLink.isKnownCity(this._guideOverride)
        ? this._guideOverride
        : '';
    const safeBaseCity = guideLink.isKnownCity(baseCity)
      ? baseCity
      : guideLink.parseGuideRoute({ view: 'guide' }, baseCity).city;
    const pendingSelection = overrideCity && this._guidePendingSelection ? this._guidePendingSelection : null;
    const guidePending = Boolean(pendingSelection);
    const requestedCity = overrideCity || safeBaseCity;
    let city = requestedCity;
    const useNational = shouldUseNational(requestedCity);
    const cityChanged = Boolean(this.loaded && this.city && this.city !== requestedCity);
    const restorePrefs =
      options.restoreGuidePrefs && options.restoreGuidePrefs.city === requestedCity
        ? options.restoreGuidePrefs
        : null;
    const resetFilters = !restorePrefs && Boolean(options.resetFilters || !this.loaded || cityChanged);
    const effectiveReset = Boolean(resetFilters || guidePending);
    const seq = (this.loadSeq || 0) + 1;
    this.loadSeq = seq;
    const routeSeqAtStart = this._guideRouteSeq || 0;
    const selectionVersionAtStart = this._guideSelectionVersion || 0;
    const overrideAtStart = Boolean(overrideCity);
    const isStale = () => seq !== this.loadSeq;
    const isUserSelectionStale = () =>
      this._guideSelectionVersion !== selectionVersionAtStart ||
      (overrideAtStart && (this._guideRouteSeq || 0) !== routeSeqAtStart);
    this.setData({ loading: true, error: '' });
    try {
      let result;
      let meta = null;
      if (useNational) {
        const loaded = this.loadNationalCity(requestedCity);
        result = loaded.result;
        meta = loaded.meta;
        city = loaded.city;
      } else {
        result = await data.loadCityData(requestedCity);
      }
      if (isStale()) return;
      const cityPkg = result.cityPkg || {};
      const rawStores = Array.isArray(cityPkg.stores) ? cityPkg.stores : [];
      const observations = Array.isArray(cityPkg.observations) ? cityPkg.observations : [];
      const observationsAvailable = Array.isArray(cityPkg.observations);
      this.cityPkg = cityPkg;
      this.observations = observations;
      this.cityMeta = meta;
      this.city = city;
      this.loaded = true;
      const baseStores = rawStores.map((store) => {
        const branch = observationsAvailable
          ? recordScope.branchObservations(store, observations)
          : [];
        const branchCount = observationsAvailable
          ? branch.length
          : store.observation_count || 0;
        const rel = recordScope.relocation(store);
        return {
          ...store,
          levelLabel: LEVEL_LABELS[store.arknights_level] || '方舟相关度待核实',
          verifyLabel: VERIFY_LABELS[store.verification] || store.verification,
          statusLabel: STATUS_LABELS[store.status] || store.status,
          productsText: (store.product_types || [])
            .map((p) => PRODUCT_LABELS[p] || p)
            .join(' / '),
          // 全国/预览链路按分店级记录展示（排除品牌公告与旧址历史）；旧上海兼容链路保持原 observation_count 口径。
          recordText: recordCountText(useNational ? branchCount : store.observation_count || 0),
          branchCount,
          hasBranchObservation: branchCount > 0,
          isRelocated: Boolean(rel),
          relocationNotice: rel ? rel.notice : '',
          district: districtOf(store),
          verifyDateText: dateText(store.last_verified_at) || '未知',
          trusted: ['reviewed', 'published', 'corroborated'].includes(store.verification),
        };
      });
      this.allStores = baseStores;
      const malls = [];
      const districts = [];
      for (const store of baseStores) {
        const mall = mallGroup.groupMallName(store.mall, city || store.city);
        if (mall && !malls.includes(mall)) malls.push(mall);
        if (store.district && !districts.includes(store.district)) {
          districts.push(store.district);
        }
      }
      const mallFilters = [
        { value: 'all', label: '全部商圈' },
        ...malls.map((mall) => ({ value: mall, label: mall })),
      ];
      const districtFilters = [
        { value: 'all', label: '全部区域' },
        ...districts.map((district) => ({ value: district, label: district })),
      ];
      const wantedMall = guidePending
        ? pendingSelection.mall || 'all'
        : restorePrefs
          ? restorePrefs.mallFilter
          : this.data.mallFilter;
      const currentMall = mallGroup.groupMallName(wantedMall, city);
      const keepMall =
        (!effectiveReset || guidePending) && mallFilters.some((item) => item.value === currentMall)
          ? currentMall
          : 'all';
      const wantedDistrict = restorePrefs ? restorePrefs.districtFilter : this.data.districtFilter;
      const keepDistrict =
        !effectiveReset && districtFilters.some((item) => item.value === wantedDistrict)
          ? wantedDistrict
          : 'all';
      const selectionStale = isUserSelectionStale();
      const activeGuide = Boolean(this._guideOverride);
      if (guidePending) this._guidePendingSelection = null;
      this.setData(
        {
          city,
          cityName: cityPkg.city_name || (meta && meta.name) || city,
          loading: false,
          error: '',
          source: result.source || 'bundled',
          stale: Boolean(result.stale),
          version: (result.manifest && result.manifest.version) || '',
          updatedAt:
            dateText(cityPkg.updated_at) ||
            dateText(result.manifest && result.manifest.generated_at) ||
            '未知',
          levelFilter: selectionStale
            ? this.data.levelFilter
            : effectiveReset
              ? 'all'
              : restorePrefs
                ? restorePrefs.levelFilter
                : this.data.levelFilter,
          verifyFilter: selectionStale
            ? this.data.verifyFilter
            : effectiveReset
              ? 'all'
              : restorePrefs
                ? restorePrefs.verifyFilter
                : this.data.verifyFilter,
          mallFilter: selectionStale ? this.data.mallFilter : keepMall,
          districtFilter: selectionStale ? this.data.districtFilter : keepDistrict,
          obsOnly: selectionStale
            ? Boolean(this.data.obsOnly)
            : effectiveReset
              ? false
              : restorePrefs
                ? restorePrefs.obsOnly
                : Boolean(this.data.obsOnly),
          guideMode: activeGuide
            ? true
            : selectionStale
              ? Boolean(this.data.guideMode)
              : effectiveReset
                ? false
                : restorePrefs
                  ? Boolean(restorePrefs.guideMode)
                  : Boolean(this.data.guideMode),
          guideActive: activeGuide,
          guideCity: activeGuide ? this._guideOverride : '',
          guideNotice: activeGuide
            ? selectionStale
              ? this.data.guideNotice
              : guidePending
                ? pendingSelection.notice || ''
                : this.data.guideNotice || ''
            : '',
          guideRestoreCityName: activeGuide ? this._guideRestoreCityName : '',
          mallFilters,
          districtFilters,
          mapCenter: this.cityCenter(baseStores),
          mapScale: 12,
          totalCount: baseStores.length,
          isEmptyCity: baseStores.length === 0,
          filterPanelOpen: selectionStale
            ? Boolean(this.data.filterPanelOpen)
            : effectiveReset
              ? false
              : restorePrefs
                ? restorePrefs.filterPanelOpen
                : Boolean(this.data.filterPanelOpen),
          ...closedGroupPatch(),
          ...closedSelectionPatch(),
        },
        () => {
          this.applyFilters();
          this.syncGuideMeta();
        }
      );
    } catch (err) {
      if (isStale()) return;
      this.setData({
        loading: false,
        error: '门店信息加载失败',
      });
    }
  },

  cityCenter(stores) {
    const list =
      stores && stores.length ? stores : (this.cityPkg && this.cityPkg.stores) || [];
    if (!list.length) {
      if (this.cityMeta && Array.isArray(this.cityMeta.bounds)) {
        const center = boundsCenter(this.cityMeta.bounds);
        if (center) return center;
      }
      return { lat: DEFAULT_CENTER.lat, lng: DEFAULT_CENTER.lng };
    }
    return {
      lat: list.reduce((sum, s) => sum + s.latitude, 0) / list.length,
      lng: list.reduce((sum, s) => sum + s.longitude, 0) / list.length,
    };
  },

  applyFilters() {
    const { levelFilter, verifyFilter, mallFilter, districtFilter, obsOnly } = this.data;
    const city = this.city || '';
    const targetMall = mallFilter !== 'all' ? mallGroup.groupMallName(mallFilter, city) : 'all';
    const filtered = (this.allStores || []).filter((store) => {
      if (
        targetMall !== 'all' &&
        mallGroup.groupMallName(store.mall, city || store.city) !== targetMall
      ) {
        return false;
      }
      if (districtFilter !== 'all' && store.district !== districtFilter) {
        return false;
      }
      if (levelFilter === 'some-plus' && !['some', 'many', 'main'].includes(store.arknights_level)) {
        return false;
      }
      if (levelFilter === 'main-many' && !['main', 'many'].includes(store.arknights_level)) {
        return false;
      }
      if (verifyFilter === 'verified' && !store.trusted) {
        return false;
      }
      if (obsOnly && !store.hasBranchObservation) {
        return false;
      }
      return true;
    });
    const sorted = sortStores(filtered);
    const mapCenter = this.cityCenter(sorted.length ? sorted : this.allStores || []);
    const markerGroups = groupStoresByCoordinate(sorted, city)
      .slice(0, MAX_MARKER_LOCATIONS)
      .map((group, index) => ({ ...group, id: index }));
    const markers = markerGroups.map((group) => {
      const marker = {
        id: group.id,
        latitude: group.latitude,
        longitude: group.longitude,
        title: group.title,
        iconPath: '/assets/marker.png',
        width: 30,
        height: 30,
        callout: {
          content:
            group.count > 1
              ? `${group.title} · ${group.count}家门店，点击选择`
              : group.stores[0].name,
          display: 'BYCLICK',
          padding: 6,
          borderRadius: 6,
          fontSize: 12,
        },
      };
      if (group.count > 1) {
        marker.label = {
          content: String(group.count),
          color: '#ffffff',
          fontSize: 11,
          bgColor: '#096D66',
          borderRadius: 10,
          padding: 2,
          textAlign: 'center',
          anchorX: 12,
          anchorY: -6,
        };
      }
      return marker;
    });
    const markerStores = markerGroups.map((group) => group.stores[0]);
    const activeStoreId = this.data.activeStoreId;
    let activeStoreName = this.data.activeStoreName;
    if (activeStoreId && !sorted.some((store) => store.id === activeStoreId)) {
      activeStoreName = '';
    }
    this.setData({
      stores: sorted,
      markers,
      markerStores,
      markerGroups,
      ...closedGroupPatch(),
      activeStoreId: activeStoreName ? activeStoreId : '',
      activeStoreName,
      mapCenter,
      visibleCount: sorted.length,
      floorGuide: buildFloorGuide(sorted, city),
      ...filterUiState(this.data),
    });
  },

  toggleFilterPanel() {
    const filterPanelOpen = !this.data.filterPanelOpen;
    this.setData({
      filterPanelOpen,
      ...filterUiState({ ...this.data, filterPanelOpen }),
    });
  },

  clearMoreFilters() {
    this.markUserFilterChange();
    this.setData(
      {
        mallFilter: 'all',
        districtFilter: 'all',
        ...closedGroupPatch(),
      },
      () => {
        this.applyFilters();
        this.syncGuideMeta();
      }
    );
  },

  setLevelFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value || value === this.data.levelFilter) return;
    this.markUserFilterChange();
    this.setData({ levelFilter: value, ...closedGroupPatch() }, () => this.applyFilters());
  },

  setMallFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value) return;
    const next = value === 'all' ? 'all' : mallGroup.groupMallName(value, this.city || '');
    if (next === this.data.mallFilter) return;
    this.markUserFilterChange();
    if (this._guidePendingSelection) {
      this._guidePendingSelection = {
        mall: next === 'all' ? '' : next,
        notice: this.data.guideNotice || '',
      };
      this._guideRouteSeq = this._guideSelectionVersion;
    }
    this.setData({ mallFilter: next, ...closedGroupPatch() }, () => {
      this.applyFilters();
      this.syncGuideMeta();
    });
  },

  setDistrictFilter(e) {
    const value = e.currentTarget.dataset.value;
    if (!value || value === this.data.districtFilter) return;
    this.markUserFilterChange();
    this.setData({ districtFilter: value, ...closedGroupPatch() }, () => this.applyFilters());
  },

  toggleVerifyFilter() {
    this.markUserFilterChange();
    this.setData(
      {
        verifyFilter: this.data.verifyFilter === 'verified' ? 'all' : 'verified',
        ...closedGroupPatch(),
      },
      () => this.applyFilters()
    );
  },

  toggleObsOnly() {
    this.markUserFilterChange();
    this.setData(
      { obsOnly: !this.data.obsOnly, ...closedGroupPatch() },
      () => this.applyFilters()
    );
  },

  toggleGuideMode() {
    if (this.data.guideMode && this._guideOverride) {
      return this.exitGuide();
    }
    this.setData({ guideMode: !this.data.guideMode });
    this.syncGuideMeta();
  },

  clearFilters() {
    this.markUserFilterChange();
    this.setData(
      {
        levelFilter: 'all',
        verifyFilter: 'all',
        mallFilter: 'all',
        districtFilter: 'all',
        obsOnly: false,
        ...closedGroupPatch(),
      },
      () => {
        this.applyFilters();
        this.syncGuideMeta();
      }
    );
  },

  markerIdFromEvent(e) {
    if (!e) return undefined;
    if (e.detail && e.detail.markerId !== undefined) return e.detail.markerId;
    return e.markerId;
  },

  onMarkerTap(e) {
    this.handleMarkerTap(e);
  },

  onCalloutTap(e) {
    this.handleMarkerTap(e);
  },

  handleMarkerTap(e) {
    const markerId = this.markerIdFromEvent(e);
    const group = (this.data.markerGroups || [])[markerId];
    if (!group) return;
    if (group.count === 1) {
      this.setData({
        activeStoreId: group.stores[0].id,
        activeStoreName: group.stores[0].name,
        mapCenter: { lat: group.latitude, lng: group.longitude },
      });
      this.openStoreById(group.stores[0].id);
      return;
    }
    this.selectGroup(group.key);
  },

  selectGroup(key) {
    const group = (this.data.markerGroups || []).find((item) => item.key === key);
    if (!group) return;
    this.setData({
      selectedGroupKey: key,
      selectedGroup: group,
      groupPanelOpen: true,
      mapCenter: { lat: group.latitude, lng: group.longitude },
    });
  },

  toggleGroupPanel() {
    if (!this.data.selectedGroup) return;
    this.setData({ groupPanelOpen: !this.data.groupPanelOpen });
  },

  clearActiveStore() {
    this.setData({ activeStoreId: '', activeStoreName: '' });
  },

  // 列表卡片“地图定位”：选中门店并同步地图中心与所属聚合面板（不跳转详情）
  focusStoreOnMap(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    if (!id) return;
    const store = (this.allStores || []).find((item) => item.id === id);
    if (!store) return;
    const key = coordinateKey(store);
    const group = (this.data.markerGroups || []).find((item) => item.key === key);
    const patch = {
      activeStoreId: store.id,
      activeStoreName: store.name,
      mapCenter: { lat: store.latitude, lng: store.longitude },
      mapScale: 14,
    };
    if (group && group.count > 1) {
      patch.selectedGroupKey = group.key;
      patch.selectedGroup = group;
      patch.groupPanelOpen = true;
    } else {
      patch.selectedGroupKey = '';
      patch.selectedGroup = null;
      patch.groupPanelOpen = false;
    }
    this.setData(patch);
  },

  openStore(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    this.openStoreById(dataset.id);
  },

  openStoreById(id) {
    if (!id) return;
    const store = (this.allStores || []).find((item) => item.id === id);
    if (store) {
      this.setData({ activeStoreId: store.id, activeStoreName: store.name });
    }
    wx.navigateTo({ url: '/pages/store/store?id=' + encodeURIComponent(id) });
  },

  goCities() {
    wx.navigateTo({ url: '/pages/cities/cities' });
  },

  goSearch() {
    // 附近页顶部入口明确包含“全国”，切到搜索 tab 时激活全国范围。
    try {
      wx.setStorageSync('arkmap:searchScope', 'national');
    } catch (err) {
      // ignore
    }
    wx.switchTab({ url: '/pages/search/search' });
  },

  goSubmitNewStore() {
    const city = this.data.city || config.defaultCity;
    wx.navigateTo({
      url: '/pages/submit/submit?type=new-store&city=' + encodeURIComponent(city),
    });
  },

  goTrips(tab) {
    const city = this.data.city || (getApp() && getApp().globalData && getApp().globalData.city) || config.defaultCity;
    const safeTab = tab === 'favorites' ? 'favorites' : 'route';
    wx.navigateTo({
      url:
        '/pages/trips/trips?city=' +
        encodeURIComponent(city) +
        '&tab=' +
        safeTab,
    });
  },

  goRoute() {
    this.goTrips('route');
  },

  goFavorites() {
    this.goTrips('favorites');
  },

  onShareAppMessage() {
    if (this.data.guideMode) {
      const city = this.data.city || this._guideOverride || config.defaultCity;
      const mall =
        this.data.mallFilter && this.data.mallFilter !== 'all' ? this.data.mallFilter : '';
      const share = guideLink.buildGuideShare(city, this.data.cityName, mall);
      if (share.ok) {
        return {
          title: share.title,
          path: share.path,
        };
      }
    }
    return {
      title: 'arkmap：明日方舟非官方玩家共建谷店地图',
      path: '/pages/nearby/nearby',
    };
  },
});
